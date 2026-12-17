import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import "./styles.css";

const AUTO_REFRESH_MS = 5000;

function App() {
  return (
    <BrowserRouter basename="/visualizer">
      <Routes>
        <Route path="/" element={<Shell activeTab="logs" />} />
        <Route path="/conversation/:conversationId" element={<Shell activeTab="logs" />} />
        <Route path="/output" element={<Shell activeTab="output" />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

function Shell({ activeTab }) {
  const location = useLocation();
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [bridgeOk, setBridgeOk] = useState(null);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <Link className="brand" to="/">
            <span className="brand-dot" aria-hidden="true" />
            <span>PhoneClaw</span>
          </Link>
          <nav className="top-tabs" aria-label="Primary views">
            <Link
              className={`top-tab ${activeTab === "logs" ? "active" : ""}`}
              to="/"
              aria-current={activeTab === "logs" ? "page" : undefined}
            >
              Conversation Logs
            </Link>
            <Link
              className={`top-tab ${activeTab === "output" ? "active" : ""}`}
              to="/output"
              aria-current={activeTab === "output" ? "page" : undefined}
            >
              Sync Output
            </Link>
          </nav>
        </div>

        <div className="topbar-right">
          {bridgeOk !== null ? (
            <span className={`conn-pill ${bridgeOk ? "ok" : "warn"}`}>
              <span className="conn-dot" aria-hidden="true" />
              {bridgeOk ? "Bridge online" : "Bridge offline"}
            </span>
          ) : null}
          {activeTab === "logs" ? (
            <label className="live-toggle">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(event) => setAutoRefresh(event.target.checked)}
              />
              <span>Live</span>
            </label>
          ) : null}
          <a className="logout-link" href="/visualizer/logout">
            Sign out
          </a>
        </div>
      </header>

      {activeTab === "output" ? (
        <SyncOutputView key={location.pathname} onHealthChange={setBridgeOk} />
      ) : (
        <ConversationLogsView autoRefresh={autoRefresh} onHealthChange={setBridgeOk} />
      )}
    </div>
  );
}

function ConversationLogsView({ autoRefresh, onHealthChange }) {
  const navigate = useNavigate();
  const { conversationId } = useParams();
  const isMobile = useIsMobile();
  const [mobileView, setMobileView] = useState("list");
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [bootstrap, setBootstrap] = useState(null);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [error, setError] = useState("");

  const loadBootstrap = async () => {
    const params = new URLSearchParams({ limit: "30" });
    if (submittedQuery) params.set("query", submittedQuery);

    setError("");
    const data = await requestJson(`/visualizer/api/bootstrap?${params}`);
    setBootstrap(data);
    onHealthChange?.(Boolean(data?.health?.cli_bridge_configured));
    setLoading(false);

    const nextId = conversationId || mergedConversations(data)[0]?.conversation_id;
    if (!conversationId && nextId) {
      navigate(`/conversation/${encodeURIComponent(nextId)}`, { replace: true });
    }
  };

  const loadConversationDetail = async (id, { showLoading = false } = {}) => {
    if (!id) return;
    if (showLoading) setDetailLoading(true);
    try {
      const data = await requestJson(`/visualizer/api/conversations/${encodeURIComponent(id)}`);
      setSelected(data.conversation || null);
    } finally {
      if (showLoading) setDetailLoading(false);
    }
  };

  useEffect(() => {
    loadBootstrap().catch((err) => {
      setLoading(false);
      setError(err.message);
    });
  }, [submittedQuery]);

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const timer = setInterval(() => {
      loadBootstrap().catch((err) => setError(err.message));
    }, AUTO_REFRESH_MS);
    return () => clearInterval(timer);
  }, [autoRefresh, submittedQuery, conversationId]);

  const conversations = useMemo(() => mergedConversations(bootstrap), [bootstrap]);
  const effectiveConversationId = conversationId || conversations[0]?.conversation_id || "";
  const summaryConversation =
    conversations.find((item) => item.conversation_id === effectiveConversationId) || null;
  const selectedConversation =
    selected?.conversation_id === effectiveConversationId
      ? mergeSelectedConversation(summaryConversation, selected)
      : summaryConversation;
  const twilioEvents = bootstrap?.twilio_events?.events || [];
  const selectedEvents = selectedConversation?.twilio_call_sid
    ? twilioEvents.filter((event) => event.call_sid === selectedConversation.twilio_call_sid)
    : twilioEvents;
  const toolItems = allToolItems(selectedConversation);
  const quickLinks = extractQuickLinks(selectedConversation);

  const onSearchSubmit = (event) => {
    event.preventDefault();
    setSubmittedQuery(query.trim());
  };

  const onArchiveLatest = async () => {
    setArchiving(true);
    setError("");
    try {
      await requestJson("/visualizer/api/archive-latest", { method: "POST" });
      await loadBootstrap();
    } catch (err) {
      setError(err.message);
    } finally {
      setArchiving(false);
    }
  };

  useEffect(() => {
    if (!effectiveConversationId) {
      setSelected(null);
      return undefined;
    }

    let cancelled = false;
    setDetailLoading(true);
    requestJson(`/visualizer/api/conversations/${encodeURIComponent(effectiveConversationId)}`)
      .then((data) => {
        if (!cancelled) setSelected(data.conversation || null);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [effectiveConversationId]);

  useEffect(() => {
    if (!autoRefresh || !effectiveConversationId) return undefined;
    const timer = setInterval(() => {
      loadConversationDetail(effectiveConversationId).catch((err) => setError(err.message));
    }, AUTO_REFRESH_MS);
    return () => clearInterval(timer);
  }, [autoRefresh, effectiveConversationId]);

  return (
    <div className="logs-layout">
      {error ? <div className="error-banner">{error}</div> : null}

      {isMobile ? (
        <div className="mobile-switch">
          <button
            type="button"
            className={mobileView === "list" ? "active" : ""}
            onClick={() => setMobileView("list")}
          >
            Calls ({conversations.length})
          </button>
          <button
            type="button"
            className={mobileView === "detail" ? "active" : ""}
            onClick={() => setMobileView("detail")}
          >
            Transcript
          </button>
        </div>
      ) : null}

      <div className={`workspace ${isMobile ? `mobile-${mobileView}` : ""}`}>
        <aside className="sidebar" aria-label="Conversations">
          <div className="sidebar-controls">
            <form className="search-form" onSubmit={onSearchSubmit}>
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search calls, transcripts..."
                aria-label="Search conversations"
              />
              {query ? (
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => {
                    setQuery("");
                    setSubmittedQuery("");
                  }}
                >
                  Clear
                </button>
              ) : null}
            </form>
            <div className="sidebar-subbar">
              <span className="muted-count">
                {loading ? "Loading..." : `${conversations.length} calls`}
              </span>
              <button
                type="button"
                className="subtle-btn"
                disabled={archiving}
                onClick={onArchiveLatest}
              >
                {archiving ? "Syncing..." : "Sync calls"}
              </button>
            </div>
          </div>

          <div className="list-items">
            {conversations.map((conversation) => (
              <ConversationListItem
                key={`${conversation.source}-${conversation.conversation_id}`}
                conversation={conversation}
                selected={conversation.conversation_id === effectiveConversationId}
                onSelect={() => {
                  if (isMobile) setMobileView("detail");
                }}
              />
            ))}
            {!loading && conversations.length === 0 ? (
              <div className="empty-state">No conversations found.</div>
            ) : null}
          </div>
        </aside>

        <section className="detail-pane" aria-label="Selected conversation">
          {selectedConversation ? (
            <>
              <ConversationHeader conversation={selectedConversation} loading={detailLoading} />
              {selectedConversation.summary ? (
                <div className="summary-callout">{selectedConversation.summary}</div>
              ) : null}
              <div className="detail-body">
                <section className="transcript-col">
                  <div className="section-label">
                    <span>Transcript</span>
                    <span className="muted-count">{turnsFor(selectedConversation).length} turns</span>
                  </div>
                  <Transcript conversation={selectedConversation} />
                </section>
                <aside className="meta-col">
                  <QuickLinksPanel links={quickLinks} />
                  <ToolCalls items={toolItems} />
                  <TwilioEvents events={selectedEvents} />
                </aside>
              </div>
            </>
          ) : (
            <div className="empty-detail">Select a conversation to view its transcript.</div>
          )}
        </section>
      </div>
    </div>
  );
}

function SyncOutputView({ onHealthChange }) {
  const [scope, setScope] = useState("all");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [wrapLines, setWrapLines] = useState(true);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  const fetchOutput = async ({ targetScope = scope, fresh = false } = {}) => {
    setError("");
    if (fresh) setRefreshing(true);
    else setLoading(true);
    try {
      const params = new URLSearchParams({ scope: targetScope });
      if (fresh) params.set("fresh", "1");
      const res = await requestJson(`/visualizer/api/sync-output?${params}`);
      setData(res);
      onHealthChange?.(res.status !== "cli_bridge_not_configured");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchOutput({ targetScope: scope, fresh: false });
  }, [scope]);

  const rawText = data?.output || "";
  const lines = useMemo(() => (rawText ? rawText.split("\n") : []), [rawText]);
  const wordCount = useMemo(
    () => (rawText ? rawText.trim().split(/\s+/).filter(Boolean).length : 0),
    [rawText]
  );

  const onCopy = async () => {
    if (!rawText) return;
    try {
      await navigator.clipboard.writeText(rawText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="terminal-page">
      <div className="terminal-toolbar">
        <div className="terminal-toolbar-left">
          <div className="scope-group" role="tablist" aria-label="Sync scope">
            {["all", "work", "personal"].map((option) => (
              <button
                key={option}
                type="button"
                role="tab"
                aria-selected={scope === option}
                className={scope === option ? "active" : ""}
                onClick={() => setScope(option)}
              >
                {option.charAt(0).toUpperCase() + option.slice(1)}
              </button>
            ))}
          </div>
          <label className="wrap-toggle">
            <input
              type="checkbox"
              checked={wrapLines}
              onChange={(event) => setWrapLines(event.target.checked)}
            />
            <span>Wrap</span>
          </label>
        </div>

        <div className="terminal-toolbar-right">
          <button
            type="button"
            className="subtle-btn"
            disabled={!rawText}
            onClick={onCopy}
          >
            {copied ? "Copied" : "Copy raw"}
          </button>
          <button
            type="button"
            className="primary-btn"
            disabled={loading || refreshing}
            onClick={() => fetchOutput({ targetScope: scope, fresh: true })}
          >
            {refreshing ? "Running sync..." : "Run fresh sync"}
          </button>
        </div>
      </div>

      {error ? <div className="error-banner">{error}</div> : null}

      <section className="terminal-window" aria-label="Sync command terminal output">
        <div className="terminal-chrome">
          <div className="terminal-dots" aria-hidden="true">
            <span className="dot red" />
            <span className="dot yellow" />
            <span className="dot green" />
          </div>
          <div className="terminal-title">
            phoneclaw@ec2-bridge — andrew-furman-get-latest-context
          </div>
          <div className="terminal-status-badge">
            {loading || refreshing ? (
              <span className="term-pill running">running</span>
            ) : data?.ok ? (
              <span className={`term-pill ${data.partial_error ? "warn" : "ok"}`}>
                {data.partial_error ? "partial_ok" : "exit 0"}
              </span>
            ) : (
              <span className="term-pill err">error</span>
            )}
          </div>
        </div>

        <div className={`terminal-screen ${wrapLines ? "wrap" : "nowrap"}`}>
          <div className="term-prompt-line">
            <span className="term-user">phoneclaw@bridge</span>
            <span className="term-sep">:</span>
            <span className="term-path">~</span>
            <span className="term-dollar">$</span>{" "}
            <span className="term-cmd">
              {data?.command || `andrew-furman-get-latest-context --scope ${scope} --max-age 600 --max-words 2500`}
            </span>
          </div>

          {loading ? (
            <div className="term-loading">
              <span className="term-muted">Fetching latest context snapshot from bridge...</span>
            </div>
          ) : lines.length > 0 ? (
            <pre className="term-output">
              {lines.map((line, index) => (
                <TerminalLine key={index} line={line} />
              ))}
            </pre>
          ) : (
            <div className="term-loading">
              <span className="term-err">
                {data?.message || "No output returned from sync command."}
              </span>
            </div>
          )}

          {data?.stderr ? (
            <div className="term-stderr">
              <div className="term-stderr-label">stderr</div>
              <pre>{data.stderr}</pre>
            </div>
          ) : null}

          <div className="term-prompt-line term-end">
            <span className="term-user">phoneclaw@bridge</span>
            <span className="term-sep">:</span>
            <span className="term-path">~</span>
            <span className="term-dollar">$</span>{" "}
            <span className="term-cursor" aria-hidden="true" />
          </div>
        </div>

        <footer className="terminal-footer">
          <span>{lines.length} lines</span>
          <span>{wordCount.toLocaleString()} words</span>
          {data?.elapsed_ms != null ? <span>{data.elapsed_ms} ms</span> : null}
          {data?.fetched_at ? <span>Synced {formatDateTime(data.fetched_at)}</span> : null}
        </footer>
      </section>
    </div>
  );
}

function TerminalLine({ line }) {
  if (line.startsWith("# ")) {
    return <span className="term-line term-h1">{line}{"\n"}</span>;
  }
  if (line.startsWith("## ")) {
    return <span className="term-line term-h2">{line}{"\n"}</span>;
  }
  if (line.startsWith("_") && line.endsWith("_")) {
    return <span className="term-line term-meta">{line}{"\n"}</span>;
  }
  if (line.startsWith("  > ") || line.startsWith("> ")) {
    return <span className="term-line term-quote">{linkifyTerminalLine(line)}{"\n"}</span>;
  }
  if (line.startsWith("- ")) {
    return <span className="term-line term-bullet">{linkifyTerminalLine(line)}{"\n"}</span>;
  }
  return <span className="term-line">{linkifyTerminalLine(line)}{"\n"}</span>;
}

function linkifyTerminalLine(line) {
  const parts = line.split(/(https?:\/\/[^\s)<>"]+)/g);
  if (parts.length === 1) return line;
  return parts.map((part, index) =>
    /^https?:\/\//.test(part) ? (
      <a
        key={index}
        className="term-link"
        href={part}
        target="_blank"
        rel="noreferrer"
      >
        {part}
      </a>
    ) : (
      <React.Fragment key={index}>{part}</React.Fragment>
    )
  );
}

function ConversationListItem({ conversation, selected, onSelect }) {
  return (
    <Link
      className={`conversation-row ${selected ? "selected" : ""}`}
      to={`/conversation/${encodeURIComponent(conversation.conversation_id)}`}
      onClick={onSelect}
    >
      <div className="row-top">
        <span className="row-time">
          {formatDateTime(conversation.started_at || conversation.updated_at)}
        </span>
        <span className={`source-tag ${conversation.source === "live" ? "live" : ""}`}>
          {conversation.source === "live" ? "Live" : "D1"}
        </span>
      </div>
      <div className="row-summary">
        {conversation.summary || conversationLabel(conversation)}
      </div>
      <div className="row-foot">
        {conversation.duration_seconds != null ? (
          <span>{formatDuration(conversation.duration_seconds)}</span>
        ) : null}
        <span>{toolCount(conversation)} tools</span>
      </div>
    </Link>
  );
}

function ConversationHeader({ conversation, loading }) {
  return (
    <header className="detail-header">
      <div className="detail-header-main">
        <h2>{conversationLabel(conversation)}</h2>
        <div className="header-meta">
          <span>{formatDateTime(conversation.started_at || conversation.updated_at)}</span>
          {conversation.duration_seconds != null ? (
            <span>{formatDuration(conversation.duration_seconds)}</span>
          ) : null}
          <span>{turnsFor(conversation).length} turns</span>
          {conversation.twilio_call_sid ? (
            <span className="mono">{conversation.twilio_call_sid}</span>
          ) : null}
        </div>
      </div>
      <Badge value={loading ? "syncing" : conversation.status || "archived"} />
    </header>
  );
}

function Transcript({ conversation }) {
  const turns = turnsFor(conversation);
  if (turns.length === 0) return <div className="empty-state">No transcript recorded.</div>;

  return (
    <div className="transcript">
      {turns.map((turn, index) => (
        <article className={`turn ${turn.role || "event"}`} key={turn.id || index}>
          <div className="turn-header">
            <span className="turn-role">{turn.role === "user" ? "Andrew" : turn.role || "Agent"}</span>
            <time>{formatLocalTime(timestampForTurn(turn, conversation))}</time>
          </div>
          <div className="turn-body">
            {turn.message ? <p>{turn.message}</p> : <p className="muted">Tool invocation</p>}
            {Array.isArray(turn.tool_calls) && turn.tool_calls.length > 0 ? (
              <div className="inline-tools">
                {turn.tool_calls.map((call, callIndex) => (
                  <ToolCallCard
                    item={normalizeToolItem(call, "call", turn, conversation)}
                    key={call.id || callIndex}
                  />
                ))}
              </div>
            ) : null}
            {Array.isArray(turn.tool_results) && turn.tool_results.length > 0 ? (
              <div className="inline-tools">
                {turn.tool_results.map((result, resultIndex) => (
                  <ToolCallCard
                    item={normalizeToolItem(result, "result", turn, conversation)}
                    key={result.id || resultIndex}
                  />
                ))}
              </div>
            ) : null}
          </div>
        </article>
      ))}
    </div>
  );
}

function ToolCalls({ items }) {
  return (
    <section className="meta-section">
      <div className="section-label">
        <span>Tool activity</span>
        <span className="muted-count">{items.length}</span>
      </div>
      {items.length === 0 ? (
        <div className="empty-state">No tool calls recorded.</div>
      ) : (
        <div className="tool-stack">
          {items.map((item, index) => (
            <ToolCallCard item={item} key={`${item.type}-${item.name}-${index}`} />
          ))}
        </div>
      )}
    </section>
  );
}

function ToolCallCard({ item }) {
  return (
    <div className={`tool-card ${item.type}`}>
      <div className="tool-card-header">
        <span className="tool-name">{displayToolName(item.name)}</span>
        <div className="tool-card-meta">
          <time>{formatLocalTime(item.happenedAt)}</time>
          <Badge value={item.type} />
        </div>
      </div>
      <div className="tool-summary">{toolSummary(item)}</div>
      {item.links.length ? <LinkChips links={item.links} compact /> : null}
      <details className="payload-details">
        <summary>Payload</summary>
        <pre>{JSON.stringify(item.preview, null, 2)}</pre>
      </details>
    </div>
  );
}

function QuickLinksPanel({ links }) {
  if (links.length === 0) return null;
  const groups = groupLinks(links);
  return (
    <section className="meta-section">
      <div className="section-label">
        <span>Action links</span>
        <span className="muted-count">{links.length}</span>
      </div>
      <div className="quick-link-groups">
        {groups.map((group) => (
          <div className="quick-link-group" key={group.label}>
            <h3>{group.label}</h3>
            <LinkChips links={group.links} />
          </div>
        ))}
      </div>
    </section>
  );
}

function LinkChips({ links, compact = false }) {
  return (
    <div className={`link-chips ${compact ? "compact" : ""}`}>
      {links.map((link, index) => (
        <a
          className={`link-chip ${link.type}`}
          href={link.href}
          target="_blank"
          rel="noreferrer"
          key={`${link.href}-${index}`}
        >
          <span>{link.label}</span>
          {link.detail ? <small>{link.detail}</small> : null}
        </a>
      ))}
    </div>
  );
}

function TwilioEvents({ events }) {
  return (
    <section className="meta-section">
      <div className="section-label">
        <span>Twilio events</span>
        <span className="muted-count">{events.length}</span>
      </div>
      {events.length === 0 ? (
        <div className="empty-state">No recent Twilio events.</div>
      ) : (
        <div className="events-list">
          {events.map((event) => (
            <div className="event-row" key={event.id || `${event.received_at}-${event.event_type}`}>
              <div className="event-top">
                <strong>{event.event_type || event.stream_event || event.call_status}</strong>
                <span>{formatDateTime(event.received_at)}</span>
              </div>
              <small className="mono">{event.call_sid || event.stream_sid || event.source}</small>
              {event.stream_error ? <p>{event.stream_error}</p> : null}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function Badge({ value }) {
  return <span className="badge">{value}</span>;
}

function mergedConversations(data) {
  if (!data) return [];
  const map = new Map();
  for (const item of data.archived_conversations?.items || []) {
    if (item?.conversation_id) {
      map.set(item.conversation_id, { ...item, source: "archive" });
    }
  }
  for (const item of data.live_conversations?.items || []) {
    if (item?.conversation_id) {
      map.set(item.conversation_id, { ...map.get(item.conversation_id), ...item, source: "live" });
    }
  }
  return [...map.values()].sort((left, right) =>
    String(right.started_at || right.updated_at || "").localeCompare(
      String(left.started_at || left.updated_at || "")
    )
  );
}

function mergeSelectedConversation(summary, detail) {
  if (!summary) return detail;
  if (!detail) return summary;
  return {
    ...summary,
    ...detail,
    started_at: detail.started_at || summary.started_at,
    updated_at: detail.updated_at || summary.updated_at,
    ended_at: detail.ended_at || summary.ended_at,
    duration_seconds: detail.duration_seconds ?? summary.duration_seconds,
    status: detail.status || summary.status,
    source: detail.source || summary.source,
  };
}

function turnsFor(conversation) {
  return (
    conversation?.transcript ||
    conversation?.transcript_excerpt ||
    conversation?.details?.transcript ||
    []
  );
}

function allToolItems(conversation) {
  const turns = turnsFor(conversation);
  const items = [];
  for (const turn of turns) {
    for (const call of turn.tool_calls || []) {
      items.push(normalizeToolItem(call, "call", turn, conversation));
    }
    for (const result of turn.tool_results || []) {
      items.push(normalizeToolItem(result, "result", turn, conversation));
    }
  }
  for (const call of conversation?.tool_calls || []) {
    items.push(normalizeToolItem(call, "call", turnForToolItem(call, turns), conversation));
  }
  for (const result of conversation?.tool_results || []) {
    items.push(normalizeToolItem(result, "result", turnForToolItem(result, turns), conversation));
  }
  return dedupeToolItems(items);
}

function normalizeToolItem(item, type, turn, conversation) {
  const parsedParams = parseJson(item.params_as_json || item.params || item.parameters || {});
  const parsedResult = parseJson(item.result_value || item.result || item.value || {});
  const name = item.tool_name || item.name || parsedResult?.tool_name || "";
  const domainResult = name === "run_cli" && parsedResult?.data && !parsedResult.data_truncated ? parsedResult.data : parsedResult;
  const raw = type === "result" ? domainResult : parsedParams;
  const normalized = {
    type,
    name,
    action: domainResult?.action || parsedParams?.action || "",
    raw,
    preview: compactPreview(raw),
    happenedAt: timestampForToolItem(item, turn, conversation),
    latencySeconds: item.tool_latency_secs ?? null,
    links: [],
  };
  normalized.links = extractToolLinks(normalized);
  return normalized;
}

function turnForToolItem(item, turns) {
  const index = Number(item?.transcript_index ?? item?.turn_index);
  if (Number.isInteger(index) && index >= 0 && index < turns.length) return turns[index];
  if (item?.request_id) {
    return turns.find((turn) =>
      [...(turn.tool_calls || []), ...(turn.tool_results || [])].some(
        (toolItem) => toolItem.request_id === item.request_id
      )
    );
  }
  return null;
}

function dedupeToolItems(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = `${item.type}:${item.name}:${JSON.stringify(item.preview).slice(0, 500)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function extractQuickLinks(conversation) {
  return dedupeLinks(allToolItems(conversation).flatMap((item) => item.links));
}

function extractToolLinks(item) {
  const links = [];
  const raw = item.raw || {};
  const objects = collectObjects(raw);

  for (const object of objects) {
    const url = firstString(
      object.url,
      object.html_url,
      object.web_url,
      object.article_url,
      object.external_url,
      object.link
    );
    if (!url || !isHttpUrl(url)) continue;

    if (isGithubIssueUrl(url)) {
      links.push({
        type: "github_issue",
        label: githubIssueLabel(object, url),
        detail: object.repo || "GitHub issue",
        href: url,
      });
      continue;
    }

    if (isGithubUrl(url)) {
      links.push({
        type: "github",
        label: object.title || object.name || "Open GitHub",
        detail: object.repo || "GitHub",
        href: url,
      });
      continue;
    }

    if (isRssArticleObject(object)) {
      links.push({
        type: "rss_article",
        label: object.title || object.name || "Open article",
        detail: formatDateTime(object.published_at || object.date || object.created_at),
        href: url,
      });
    }
  }

  const action = raw.action || item.action || "";
  if (["draft_created", "reply_draft_created", "forward_draft_created"].includes(action)) {
    const subject = raw.subject || "";
    links.push({
      type: "gmail_draft",
      label: draftLabel(action),
      detail: subject || raw.draft_id || "Gmail drafts",
      href: gmailDraftSearchHref(subject),
    });
  }

  return dedupeLinks(links);
}

function collectObjects(value, depth = 0) {
  if (depth > 4 || value == null) return [];
  if (Array.isArray(value)) return value.flatMap((item) => collectObjects(item, depth + 1));
  if (typeof value !== "object") return [];

  const nestedKeys = [
    "issue",
    "pull_request",
    "entry",
    "article",
    "items",
    "articles",
    "results",
    "entries",
  ];
  const nested = nestedKeys.flatMap((key) => collectObjects(value[key], depth + 1));
  return [value, ...nested];
}

function compactPreview(value) {
  if (value == null || typeof value !== "object") return compactPrimitive(value);
  if (Array.isArray(value)) return value.slice(0, 4).map((item) => compactPreview(item));

  const output = {};
  const preferred = [
    "action",
    "status",
    "ok",
    "provider",
    "source",
    "repo",
    "path",
    "query",
    "to",
    "cc",
    "bcc",
    "subject",
    "id",
    "draft_id",
    "entry_id",
    "returned_count",
    "total_count",
    "content_source",
    "full_text_chars",
    "answer_text",
    "error",
    "message",
  ];

  for (const key of preferred) {
    if (value[key] != null && value[key] !== "") output[key] = compactPrimitive(value[key]);
  }

  if (value.issue && typeof value.issue === "object") output.issue = compactLinkedObject(value.issue);
  if (value.entry && typeof value.entry === "object") output.entry = compactLinkedObject(value.entry);
  if (Array.isArray(value.items)) {
    output.items = value.items.slice(0, 4).map((item) => compactLinkedObject(item));
  }

  if (Object.keys(output).length) return output;

  for (const [key, item] of Object.entries(value).slice(0, 14)) {
    if (["full_text", "content", "raw_json", "raw_message", "result_value"].includes(key)) continue;
    output[key] = compactPrimitive(item);
  }
  return output;
}

function compactLinkedObject(value) {
  if (!value || typeof value !== "object") return compactPrimitive(value);
  const keys = [
    "title",
    "name",
    "number",
    "state",
    "repo",
    "url",
    "html_url",
    "article_url",
    "published_at",
    "entry_id",
    "id",
    "author",
    "source",
  ];
  const output = {};
  for (const key of keys) {
    if (value[key] != null && value[key] !== "") output[key] = compactPrimitive(value[key]);
  }
  return Object.keys(output).length ? output : compactPreview(value);
}

function compactPrimitive(value) {
  if (typeof value !== "string") return value;
  return value.length > 700 ? `${value.slice(0, 700)}...` : value;
}

function groupLinks(links) {
  const labels = {
    github_issue: "GitHub issues",
    github: "GitHub",
    gmail_draft: "Gmail drafts",
    rss_article: "RSS articles",
  };
  const order = ["github_issue", "gmail_draft", "rss_article", "github"];
  const groups = [];
  for (const type of order) {
    const groupLinksForType = links.filter((link) => link.type === type);
    if (groupLinksForType.length) groups.push({ label: labels[type], links: groupLinksForType });
  }
  const other = links.filter((link) => !order.includes(link.type));
  if (other.length) groups.push({ label: "Other links", links: other });
  return groups;
}

function dedupeLinks(links) {
  const seen = new Set();
  return links.filter((link) => {
    if (!link?.href) return false;
    const key = `${link.type}:${link.href}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function toolSummary(item) {
  const value = item.raw || {};
  if (item.type === "call") {
    const target = value.query || value.repo || value.to || value.subject || value.entry_id || value.path || "";
    return target ? `Requested ${displayToolName(item.name)} for ${target}.` : `Requested ${displayToolName(item.name)}.`;
  }

  if (value.issue?.url) {
    return `${capitalize(value.action || "created")} GitHub issue #${value.issue.number}: ${value.issue.title || ""}`;
  }
  if (["draft_created", "reply_draft_created", "forward_draft_created"].includes(value.action)) {
    return `${draftLabel(value.action)} saved${value.subject ? `: ${value.subject}` : ""}.`;
  }
  if (item.name?.startsWith("rss_") && Array.isArray(value.items)) {
    return `Returned ${value.items.length} RSS article${value.items.length === 1 ? "" : "s"}.`;
  }
  if (item.name === "rss_get_article_text") {
    return `Fetched ${value.full_text_chars || 0} characters from ${value.entry?.title || "the article"}.`;
  }
  if (value.answer_text) return value.answer_text;
  if (value.status) return `Finished with status ${value.status}.`;
  return "Tool result received.";
}

function displayToolName(value) {
  return String(value || "tool").replaceAll("_", " ");
}

function conversationLabel(conversation) {
  return (
    conversation?.summary?.split(".")[0]?.slice(0, 90) ||
    conversation?.conversation_id ||
    "Conversation"
  );
}

function toolCount(conversation) {
  return conversation?.tool_call_count ?? allToolItems(conversation).filter((item) => item.type === "call").length;
}

function linkTypeSummary(links) {
  if (!links.length) return "none yet";
  const counts = links.reduce((acc, link) => {
    acc[link.type] = (acc[link.type] || 0) + 1;
    return acc;
  }, {});
  return Object.entries(counts)
    .map(([type, count]) => `${count} ${type.replace("_", " ")}`)
    .join(", ");
}

function githubIssueLabel(object, url) {
  const number = object.number || url.match(/\/issues\/(\d+)/)?.[1];
  return number ? `Issue #${number}` : object.title || "Open issue";
}

function draftLabel(action) {
  if (action === "forward_draft_created") return "Forward draft";
  if (action === "reply_draft_created") return "Reply draft";
  return "New draft";
}

function gmailDraftSearchHref(subject) {
  const query = subject ? `in:drafts "${subject}"` : "in:drafts";
  return `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(query)}`;
}

function firstString(...values) {
  return values.find((value) => typeof value === "string" && value.trim()) || "";
}

function isHttpUrl(value) {
  return /^https?:\/\//i.test(String(value || ""));
}

function isGithubUrl(value) {
  return /^https:\/\/github\.com\//i.test(String(value || ""));
}

function isGithubIssueUrl(value) {
  return /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+/i.test(String(value || ""));
}

function isRssArticleObject(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value.feed_id || value.feed_title || value.content_source) &&
      (value.url || value.article_url || value.link)
  );
}

function realText(value) {
  const text = String(value || "").trim();
  return text && text !== "...";
}

function parseJson(value) {
  if (!value || typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      accept: "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  const body = parseJson(text);
  if (!response.ok || body?.ok === false) {
    throw new Error(body?.message || body?.status || `Request failed (${response.status})`);
  }
  return body;
}

function timestampForToolItem(item, turn, conversation) {
  const exact = firstString(
    item?.happened_at,
    item?.created_at,
    item?.started_at,
    item?.received_at,
    item?.timestamp
  );
  if (exact) return exact;

  const unixSeconds = numberOrNull(
    item?.time_unix_secs ??
      item?.start_time_unix_secs ??
      item?.created_at_unix_secs ??
      item?.timestamp_unix_secs
  );
  if (unixSeconds != null) return new Date(unixSeconds * 1000).toISOString();

  const offsetSeconds = numberOrNull(item?.time_in_call_secs);
  if (offsetSeconds != null) return timestampFromConversationOffset(conversation, offsetSeconds);

  return timestampForTurn(turn, conversation);
}

function timestampForTurn(turn, conversation) {
  const exact = firstString(
    turn?.happened_at,
    turn?.created_at,
    turn?.started_at,
    turn?.received_at,
    turn?.timestamp
  );
  if (exact) return exact;

  const unixSeconds = numberOrNull(
    turn?.time_unix_secs ??
      turn?.start_time_unix_secs ??
      turn?.created_at_unix_secs ??
      turn?.timestamp_unix_secs
  );
  if (unixSeconds != null) return new Date(unixSeconds * 1000).toISOString();

  const offsetSeconds = numberOrNull(turn?.time_in_call_secs);
  if (offsetSeconds != null) return timestampFromConversationOffset(conversation, offsetSeconds);

  return conversation?.started_at || conversation?.updated_at || "";
}

function timestampFromConversationOffset(conversation, offsetSeconds) {
  const start = dateOrNull(conversation?.started_at || conversation?.created_at);
  if (!start) return conversation?.started_at || conversation?.updated_at || "";
  return new Date(start.getTime() + offsetSeconds * 1000).toISOString();
}

function formatDateTime(value) {
  if (!value) return "unknown time";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function formatLocalTime(value) {
  const date = dateOrNull(value);
  if (!date) return "local time pending";
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "long",
  }).format(date);
}

function formatDuration(seconds) {
  const total = Number(seconds);
  if (!Number.isFinite(total)) return "";
  const minutes = Math.floor(total / 60);
  const rest = Math.round(total % 60);
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function capitalize(value) {
  const text = String(value || "");
  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : "";
}

function dateOrNull(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia("(max-width: 720px)").matches
  );

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const query = window.matchMedia("(max-width: 720px)");
    const update = () => setIsMobile(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  return isMobile;
}

createRoot(document.getElementById("root")).render(<App />);
