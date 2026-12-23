const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;
const MAX_CONTEXT_CONVERSATIONS = 10;
const MAX_KEYWORDS = 50;
const MAX_SUMMARY_WORDS = 100;
const DEFAULT_TRANSCRIPT_EXCERPT_TURNS = 12;
const MAX_TRANSCRIPT_EXCERPT_TURNS = 50;
const DEFAULT_TOOL_DETAIL_ITEMS = 12;
const MAX_TOOL_DETAIL_ITEMS = 50;
const MAX_TRANSCRIPT_TURN_WORDS = 80;
const MAX_TOOL_RESULT_PREVIEW_WORDS = 50;
const MAX_D1_ROW_PAYLOAD_BYTES = 900_000;
const D1_REQUEST_TIMEOUT_MS = 15_000;

let schemaReady;
let testClient;

export function conversationHistoryConfigured() {
  return Boolean(d1Config());
}

/** Test-only: inject a fake `{ query }` client (e.g. in-memory). Pass null to clear. */
export function setConversationHistoryClientForTests(client) {
  testClient = client || null;
  schemaReady = Boolean(client?.schemaReady);
  if (!client) schemaReady = false;
}

export function resetConversationHistoryStateForTests() {
  testClient = null;
  schemaReady = false;
}

export async function ensureConversationHistorySchema() {
  if (!conversationHistoryConfigured() && !testClient) return false;
  if (schemaReady) return true;

  await db().query(`
    CREATE TABLE IF NOT EXISTS phoneclaw_conversations (
      conversation_id TEXT PRIMARY KEY,
      twilio_call_sid TEXT,
      caller_number TEXT,
      started_at TEXT,
      ended_at TEXT,
      duration_seconds INTEGER,
      status TEXT,
      transcript TEXT NOT NULL DEFAULT '[]',
      summary TEXT NOT NULL DEFAULT '',
      keywords TEXT NOT NULL DEFAULT '[]',
      tool_calls TEXT NOT NULL DEFAULT '[]',
      tool_results TEXT NOT NULL DEFAULT '[]',
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    )
  `);

  await db().query(`
    CREATE INDEX IF NOT EXISTS phoneclaw_conversations_started_at_idx
      ON phoneclaw_conversations (started_at DESC)
  `);

  schemaReady = true;
  return true;
}

export async function archiveElevenLabsConversation({
  apiBase = process.env.ELEVENLABS_API_BASE || "https://api.elevenlabs.io",
  apiKey = process.env.ELEVENLABS_API_KEY,
  conversationId,
  fetchImpl = fetch,
} = {}) {
  if (!conversationHistoryConfigured() && !testClient) return notConfiguredResponse();
  if (!apiKey) return missingField("elevenlabs_api_key", "ELEVENLABS_API_KEY is not configured.");

  const id = normalizeString(conversationId);
  if (!id) return missingField("conversation_id", "An ElevenLabs conversation_id is required.");

  const response = await fetchImpl(`${apiBase}/v1/convai/conversations/${encodeURIComponent(id)}`, {
    headers: { "xi-api-key": apiKey },
  });
  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    return {
      ok: false,
      status: "elevenlabs_conversation_fetch_failed",
      conversation_id: id,
      upstream_status: response.status,
      message: body.detail || body.message || "ElevenLabs conversation fetch failed.",
      answer_text: "I could not fetch that ElevenLabs conversation.",
    };
  }

  const record = normalizeElevenLabsConversation(body, id);
  await upsertConversation(record);

  return {
    ok: true,
    status: "archived",
    conversation_id: record.conversation_id,
    started_at: record.started_at,
    duration_seconds: record.duration_seconds,
    keyword_count: record.keywords.length,
    tool_call_count: record.tool_calls.length,
    answer_text: `Archived conversation ${record.conversation_id}.`,
  };
}

export async function archiveLatestElevenLabsConversations({
  apiBase = process.env.ELEVENLABS_API_BASE || "https://api.elevenlabs.io",
  apiKey = process.env.ELEVENLABS_API_KEY,
  agentId = process.env.ELEVENLABS_AGENT_ID,
  limit = DEFAULT_LIMIT,
  fetchImpl = fetch,
} = {}) {
  if (!conversationHistoryConfigured() && !testClient) return notConfiguredResponse();
  if (!apiKey) return missingField("elevenlabs_api_key", "ELEVENLABS_API_KEY is not configured.");
  if (!agentId) return missingField("elevenlabs_agent_id", "ELEVENLABS_AGENT_ID is not configured.");

  const boundedLimit = clampInteger(limit, 1, MAX_LIMIT, DEFAULT_LIMIT);
  const url = new URL(`${apiBase}/v1/convai/conversations`);
  url.searchParams.set("agent_id", agentId);
  url.searchParams.set("page_size", String(boundedLimit));

  const response = await fetchImpl(url.toString(), {
    headers: { "xi-api-key": apiKey },
  });
  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    return {
      ok: false,
      status: "elevenlabs_conversation_list_failed",
      upstream_status: response.status,
      message: body.detail || body.message || "ElevenLabs conversation list failed.",
      answer_text: "I could not fetch the latest ElevenLabs conversations.",
    };
  }

  const conversations = body.conversations || body.items || body.data || [];
  const archived = [];
  for (const conversation of conversations.slice(0, boundedLimit)) {
    const conversationId = conversation.conversation_id || conversation.id;
    if (!conversationId) continue;
    archived.push(await archiveElevenLabsConversation({ apiBase, apiKey, conversationId, fetchImpl }));
  }

  return {
    ok: true,
    status: "archived_latest",
    requested_count: boundedLimit,
    archived_count: archived.filter((item) => item.ok).length,
    results: archived,
    answer_text: `Archived ${archived.filter((item) => item.ok).length} recent ElevenLabs conversations.`,
  };
}

export async function conversationRecentContext({ limit = MAX_CONTEXT_CONVERSATIONS } = {}) {
  if (!conversationHistoryConfigured() && !testClient) return notConfiguredResponse();
  await ensureConversationHistorySchema();

  const boundedLimit = clampInteger(limit, 1, MAX_CONTEXT_CONVERSATIONS, MAX_CONTEXT_CONVERSATIONS);
  const result = await db().query(
    `
      SELECT conversation_id, started_at, summary, keywords
      FROM phoneclaw_conversations
      ORDER BY started_at DESC NULLS LAST, updated_at DESC
      LIMIT ?
    `,
    [boundedLimit]
  );
  const items = result.rows.map(compactConversationRow);

  return {
    ok: true,
    status: "ok",
    returned_count: items.length,
    items,
    context_text: formatRecentContext(items),
    answer_text: `Loaded ${items.length} recent conversation summaries.`,
  };
}

export async function conversationHistorySearch({
  query = "",
  startDate,
  endDate,
  limit = DEFAULT_LIMIT,
} = {}) {
  if (!conversationHistoryConfigured() && !testClient) return notConfiguredResponse();
  await ensureConversationHistorySchema();

  const boundedLimit = clampInteger(limit, 1, MAX_LIMIT, DEFAULT_LIMIT);
  const values = [];
  const conditions = [];
  const normalizedQuery = normalizeString(query);

  if (normalizedQuery) {
    const pattern = `%${normalizedQuery}%`;
    values.push(pattern, pattern, pattern);
    conditions.push(`(
      LOWER(summary) LIKE LOWER(?)
      OR LOWER(transcript) LIKE LOWER(?)
      OR LOWER(keywords) LIKE LOWER(?)
    )`);
  }

  const start = normalizeDate(startDate);
  if (start) {
    values.push(start);
    conditions.push(`started_at >= ?`);
  }

  const end = normalizeDate(endDate);
  if (end) {
    values.push(end);
    conditions.push(`started_at <= ?`);
  }

  values.push(boundedLimit);
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await db().query(
    `
      SELECT conversation_id, twilio_call_sid, caller_number, started_at, ended_at,
        duration_seconds, status, summary, keywords,
        json_array_length(tool_calls) AS tool_call_count
      FROM phoneclaw_conversations
      ${where}
      ORDER BY started_at DESC NULLS LAST, updated_at DESC
      LIMIT ?
    `,
    values
  );

  const items = result.rows.map(compactConversationRow);
  return {
    ok: true,
    status: "ok",
    query: normalizedQuery,
    start_date: start || "",
    end_date: end || "",
    returned_count: items.length,
    items,
    answer_text: `Found ${items.length} matching archived conversations.`,
  };
}

export async function conversationHistoryGet({
  conversationId,
  includeTranscript = false,
  includeToolDetails = false,
  includeTools = false,
  maxTranscriptTurns = DEFAULT_TRANSCRIPT_EXCERPT_TURNS,
  maxToolItems = DEFAULT_TOOL_DETAIL_ITEMS,
} = {}) {
  if (!conversationHistoryConfigured() && !testClient) return notConfiguredResponse();
  await ensureConversationHistorySchema();

  const id = normalizeString(conversationId);
  if (!id) return missingField("conversation_id", "A conversation_id is required.");

  const result = await db().query(
    `
      SELECT conversation_id, twilio_call_sid, caller_number, started_at, ended_at,
        duration_seconds, status, transcript, summary, keywords, tool_calls,
        tool_results, metadata
      FROM phoneclaw_conversations
      WHERE conversation_id = ?
    `,
    [id]
  );

  if (result.rowCount === 0) {
    return {
      ok: false,
      status: "conversation_not_found",
      conversation_id: id,
      answer_text: `I could not find archived conversation ${id}.`,
    };
  }

  const row = result.rows[0];
  const transcript = parseJsonArray(row.transcript);
  const toolCalls = parseJsonArray(row.tool_calls);
  const toolResults = parseJsonArray(row.tool_results);
  const metadata = parseJsonObject(row.metadata);
  const transcriptLimit = clampInteger(
    maxTranscriptTurns,
    1,
    MAX_TRANSCRIPT_EXCERPT_TURNS,
    DEFAULT_TRANSCRIPT_EXCERPT_TURNS
  );
  const toolLimit = clampInteger(
    maxToolItems,
    1,
    MAX_TOOL_DETAIL_ITEMS,
    DEFAULT_TOOL_DETAIL_ITEMS
  );
  const transcriptExcerpt = compactTranscriptTurns(transcript, transcriptLimit);

  const conversation = {
    ...compactConversationRow({
      ...row,
      tool_call_count: toolCalls.length,
    }),
    transcript_turn_count: transcript.length,
    transcript_excerpt: transcriptExcerpt,
    transcript_truncated: transcript.length > transcriptExcerpt.length,
    tool_calls: compactToolCalls(toolCalls, toolLimit),
    tool_call_truncated: toolCalls.length > toolLimit,
    tool_result_count: toolResults.length,
    tool_results: toBoolean(includeToolDetails) || toBoolean(includeTools)
      ? compactToolResults(toolResults, toolLimit)
      : [],
    tool_results_truncated: toolResults.length > toolLimit,
    metadata: compactConversationMetadata(metadata),
  };

  if (toBoolean(includeTranscript)) {
    conversation.transcript = transcriptExcerpt;
  }

  return {
    ok: true,
    status: "ok",
    conversation,
    answer_text: "Retrieved the archived conversation summary and a compact transcript excerpt.",
  };
}

function db() {
  if (testClient) return testClient;
  return {
    async query(sql, params = []) {
      return d1Query(sql, params);
    },
  };
}

function d1Config() {
  const databaseId = normalizeString(process.env.CONVERSATION_D1_DATABASE_ID);
  const accountId = normalizeString(
    process.env.CONVERSATION_D1_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID
  );
  const apiToken = normalizeString(
    process.env.CONVERSATION_D1_API_TOKEN || process.env.CLOUDFLARE_API_TOKEN
  );
  const apiBase = normalizeString(
    process.env.CONVERSATION_D1_API_BASE,
    "https://api.cloudflare.com/client/v4"
  ).replace(/\/+$/, "");

  if (!databaseId || !accountId || !apiToken) return null;
  return { databaseId, accountId, apiToken, apiBase };
}

async function d1Query(sql, params = []) {
  const config = d1Config();
  if (!config) {
    throw new Error(
      "Cloudflare D1 conversation history is not configured (set CONVERSATION_D1_DATABASE_ID, CLOUDFLARE_ACCOUNT_ID, and CLOUDFLARE_API_TOKEN)."
    );
  }

  const url = `${config.apiBase}/accounts/${encodeURIComponent(config.accountId)}/d1/database/${encodeURIComponent(config.databaseId)}/query`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      sql,
      params: params.map((value) => (value === undefined ? null : value)),
    }),
    signal: AbortSignal.timeout(D1_REQUEST_TIMEOUT_MS),
  });

  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) {
    const detail = Array.isArray(body.errors) && body.errors.length > 0
      ? body.errors.map((error) => error.message || JSON.stringify(error)).join("; ")
      : body.message || `HTTP ${response.status}`;
    throw new Error(`Cloudflare D1 query failed: ${detail}`);
  }

  const statementResult = Array.isArray(body.result) ? body.result[0] : body.result;
  if (statementResult && statementResult.success === false) {
    throw new Error(`Cloudflare D1 statement failed: ${statementResult.error || "unknown error"}`);
  }

  const rows = Array.isArray(statementResult?.results) ? statementResult.results : [];
  return { rowCount: rows.length, rows };
}

async function upsertConversation(record) {
  await ensureConversationHistorySchema();

  const transcriptJson = JSON.stringify(record.transcript ?? []);
  const keywordsJson = JSON.stringify(record.keywords ?? []);
  const toolCallsJson = JSON.stringify(record.tool_calls ?? []);
  const toolResultsJson = JSON.stringify(record.tool_results ?? []);
  let metadataJson = JSON.stringify(record.metadata ?? {});

  // Keep rows well under D1's row size limit by dropping duplicate transcript inside raw metadata when huge.
  const payloadBytes =
    transcriptJson.length + toolCallsJson.length + toolResultsJson.length + metadataJson.length;
  if (payloadBytes > MAX_D1_ROW_PAYLOAD_BYTES && record.metadata && typeof record.metadata === "object") {
    const trimmedMeta = { ...record.metadata };
    delete trimmedMeta.transcript;
    metadataJson = JSON.stringify(trimmedMeta);
  }

  await db().query(
    `
      INSERT INTO phoneclaw_conversations (
        conversation_id, twilio_call_sid, caller_number, started_at, ended_at,
        duration_seconds, status, transcript, summary, keywords, tool_calls,
        tool_results, metadata
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (conversation_id) DO UPDATE SET
        twilio_call_sid = excluded.twilio_call_sid,
        caller_number = excluded.caller_number,
        started_at = excluded.started_at,
        ended_at = excluded.ended_at,
        duration_seconds = excluded.duration_seconds,
        status = excluded.status,
        transcript = excluded.transcript,
        summary = excluded.summary,
        keywords = excluded.keywords,
        tool_calls = excluded.tool_calls,
        tool_results = excluded.tool_results,
        metadata = excluded.metadata,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    `,
    [
      record.conversation_id,
      record.twilio_call_sid,
      record.caller_number,
      record.started_at,
      record.ended_at,
      record.duration_seconds,
      record.status,
      transcriptJson,
      record.summary,
      keywordsJson,
      toolCallsJson,
      toolResultsJson,
      metadataJson,
    ]
  );
}

function normalizeElevenLabsConversation(body, fallbackId) {
  const transcript = Array.isArray(body.transcript) ? body.transcript : [];
  const metadata = body.metadata || {};
  const startedAt = unixSecondsToIso(
    body.start_time_unix_secs || metadata.start_time_unix_secs || body.created_at_unix_secs
  );
  const duration = Number(metadata.call_duration_secs || body.duration_secs || body.call_duration_secs);
  const durationSeconds = Number.isFinite(duration) ? Math.round(duration) : null;
  const endedAt =
    startedAt && durationSeconds !== null
      ? new Date(new Date(startedAt).getTime() + durationSeconds * 1000).toISOString()
      : null;
  const toolCalls = transcript.flatMap((turn, index) =>
    (turn.tool_calls || []).map((call) => ({
      transcript_index: index,
      tool_name: call.tool_name || call.name || "",
      params: redactToolParams(
        parseMaybeJson(call.params_as_json) ||
          parseMaybeJson(call.arguments) ||
          call.params ||
          call.tool_details?.body ||
          {}
      ),
    }))
  );
  const toolResults = transcript.flatMap((turn, index) =>
    (turn.tool_results || []).map((result) => ({
      transcript_index: index,
      tool_name: result.tool_name || result.name || "",
      is_error: Boolean(result.is_error),
      result:
        parseMaybeJson(result.result_value) ??
        parseMaybeJson(result.result) ??
        result.result_value ??
        result.result ??
        result.response ??
        null,
    }))
  );
  const summary =
    body.analysis?.transcript_summary ||
    body.summary ||
    summarizeTranscript(transcript, MAX_SUMMARY_WORDS);
  const transcriptText = transcript
    .map((turn) => `${turn.role || "unknown"}: ${turn.message || ""}`)
    .join("\n");

  return {
    conversation_id: body.conversation_id || body.id || fallbackId,
    twilio_call_sid: metadata.twilio_call_sid || metadata.call_sid || "",
    caller_number: metadata.caller_number || "",
    started_at: startedAt,
    ended_at: endedAt,
    duration_seconds: durationSeconds,
    status: body.status || "",
    transcript,
    summary: limitWords(summary, MAX_SUMMARY_WORDS),
    keywords: extractKeywords(transcriptText, MAX_KEYWORDS),
    tool_calls: toolCalls,
    tool_results: toolResults,
    metadata: body,
  };
}

function summarizeTranscript(transcript, maxWords) {
  const userTurns = transcript
    .filter((turn) => turn.role === "user" && turn.message)
    .map((turn) => turn.message);
  const source = userTurns.length > 0 ? userTurns.join(" ") : transcript.map((turn) => turn.message || "").join(" ");
  return limitWords(source, maxWords);
}

function extractKeywords(text, maxKeywords) {
  const stopWords = new Set([
    "about",
    "after",
    "again",
    "also",
    "andrew",
    "because",
    "before",
    "could",
    "from",
    "have",
    "just",
    "like",
    "make",
    "that",
    "this",
    "what",
    "when",
    "with",
    "would",
    "yeah",
    "your",
  ]);
  const counts = new Map();
  for (const word of String(text || "").toLowerCase().match(/[a-z][a-z0-9_-]{2,}/g) || []) {
    if (stopWords.has(word)) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, maxKeywords)
    .map(([word]) => word);
}

function compactConversationRow(row) {
  return {
    conversation_id: row.conversation_id,
    twilio_call_sid: row.twilio_call_sid || "",
    caller_number: row.caller_number || "",
    started_at: row.started_at ? new Date(row.started_at).toISOString() : "",
    ended_at: row.ended_at ? new Date(row.ended_at).toISOString() : "",
    duration_seconds: row.duration_seconds ?? null,
    status: row.status || "",
    summary: row.summary || "",
    keywords: parseJsonArray(row.keywords),
    tool_call_count: Number(row.tool_call_count || 0),
  };
}

function compactTranscriptTurns(transcript, maxTurns) {
  return transcript.slice(-maxTurns).map((turn, index) => ({
    excerpt_index: index,
    role: turn.role || "unknown",
    message: limitWords(turn.message || "", MAX_TRANSCRIPT_TURN_WORDS),
    tool_calls: (turn.tool_calls || []).map((call) => ({
      tool_name: call.tool_name || "",
    })),
    tool_results: (turn.tool_results || []).map((result) => ({
      tool_name: result.tool_name || "",
      is_error: Boolean(result.is_error),
    })),
  }));
}

function compactToolCalls(toolCalls, maxItems) {
  return toolCalls.slice(0, maxItems).map((call) => {
    const params = redactToolParams(call.params || {});
    const summary = {};
    if (typeof params.command === "string" && params.command) summary.command = params.command;
    if (Array.isArray(params.args)) {
      summary.args = params.args.slice(0, 6).map((a) => String(a).slice(0, 120));
    }
    if (typeof params.confirmed === "boolean") summary.confirmed = params.confirmed;
    return {
      transcript_index: call.transcript_index,
      tool_name: call.tool_name || "",
      param_keys: Object.keys(params).slice(0, 20),
      ...(Object.keys(summary).length ? { params_summary: summary } : {}),
    };
  });
}

function redactToolParams(value) {
  if (!value || typeof value !== "object") return {};
  if (Array.isArray(value)) return value.slice(0, 20);
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    if (/(token|secret|password|passwd|api_key|authorization|credential)/i.test(key)) {
      out[key] = "[redacted]";
    } else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      out[key] = redactToolParams(entry);
    } else {
      out[key] = entry;
    }
  }
  return out;
}

function compactToolResults(toolResults, maxItems) {
  return toolResults.slice(0, maxItems).map((toolResult) => {
    const result = toolResult.result;
    const resultObject = result && typeof result === "object" ? result : {};
    return {
      transcript_index: toolResult.transcript_index,
      tool_name: toolResult.tool_name || "",
      is_error: Boolean(toolResult.is_error),
      status: normalizeString(resultObject.status),
      action: normalizeString(resultObject.action),
      returned_count: resultObject.returned_count ?? null,
      answer_text: limitWords(resultObject.answer_text || "", MAX_TOOL_RESULT_PREVIEW_WORDS),
      result_preview: limitWords(
        typeof result === "string" ? result : JSON.stringify(resultObject),
        MAX_TOOL_RESULT_PREVIEW_WORDS
      ),
    };
  });
}

function compactConversationMetadata(metadata) {
  const value = metadata && typeof metadata === "object" ? metadata : {};
  return {
    termination_reason: value.metadata?.termination_reason || value.termination_reason || "",
    error_code: value.metadata?.error?.code || value.error?.code || null,
    error_reason: value.metadata?.error?.reason || value.error?.reason || "",
    phone_call: {
      direction: value.metadata?.phone_call?.direction || value.phone_call?.direction || "",
      type: value.metadata?.phone_call?.type || value.phone_call?.type || "",
    },
  };
}

function formatRecentContext(items) {
  if (items.length === 0) return "No prior phone conversations are archived yet.";
  return items
    .map((item, index) => {
      const keywords = item.keywords?.length ? ` Keywords: ${item.keywords.slice(0, 12).join(", ")}.` : "";
      return `${index + 1}. ${item.started_at || "unknown date"} ${item.conversation_id}: ${item.summary}${keywords}`;
    })
    .join("\n");
}

function notConfiguredResponse() {
  return {
    ok: false,
    status: "conversation_history_not_configured",
    message:
      "CONVERSATION_D1_DATABASE_ID, CLOUDFLARE_ACCOUNT_ID, and CLOUDFLARE_API_TOKEN are not configured on the bridge.",
    answer_text: "Conversation history is not configured on the bridge yet.",
  };
}

function missingField(field, message) {
  return {
    ok: false,
    status: "missing_field",
    field,
    message,
    answer_text: message,
  };
}

function unixSecondsToIso(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return new Date(number * 1000).toISOString();
}

function limitWords(value, maxWords) {
  const words = String(value || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length <= maxWords) return words.join(" ");
  return `${words.slice(0, maxWords).join(" ")}...`;
}

function normalizeString(value, fallback = "") {
  const normalized = String(value ?? "").trim();
  return normalized || fallback;
}

function toBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return Boolean(value);
}

function normalizeDate(value) {
  const normalized = normalizeString(value);
  if (!normalized) return "";
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function clampInteger(value, min, max, fallback = min) {
  const number = Number.parseInt(value, 10);
  if (Number.isNaN(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function parseMaybeJson(value) {
  if (!value || typeof value !== "string") return value || null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  const parsed = parseMaybeJson(value);
  return Array.isArray(parsed) ? parsed : [];
}

function parseJsonObject(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  const parsed = parseMaybeJson(value);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}
