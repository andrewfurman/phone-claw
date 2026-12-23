import { execFile } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DEFAULT_TIMEOUT_MS = 25_000;
const DEFAULT_MAX_BUFFER_BYTES = 1_000_000;
const DEFAULT_LIST_LIMIT = 10;
const MAX_LIST_LIMIT = 50;
const DEFAULT_STATUS_MESSAGES = 5;
const MAX_STATUS_MESSAGES = 20;
const CONFIRMATION_TTL_MS = 2 * 60 * 1000;

const PROVIDER_ALIASES = new Map([
  ["claude", "claudeAgent"],
  ["claude-code", "claudeAgent"],
  ["claude_code", "claudeAgent"],
  ["claude code", "claudeAgent"],
  ["claudeagent", "claudeAgent"],
  ["antigravity", "antigravity"],
  ["anti-gravity", "antigravity"],
  ["google-antigravity", "antigravity"],
  ["google antigravity", "antigravity"],
  ["google anti-gravity", "antigravity"],
  ["agy", "antigravity"],
  ["codex", "codex"],
  ["openai", "codex"],
]);

// In-memory confirmation store for T3 Code session starts (preview -> confirm).
const pendingConfirmations = new Map();

export function normalizeProvider(provider) {
  const raw = normalizeString(provider);
  if (!raw) return "";
  return PROVIDER_ALIASES.get(raw.toLowerCase()) || raw;
}

export function buildEffortOption(provider, effort) {
  const eff = normalizeString(effort);
  if (!eff) return "";
  const prov = normalizeProvider(provider).toLowerCase();
  if (prov === "codex" || prov.startsWith("codex")) {
    return `reasoningEffort=${eff}`;
  }
  if (prov === "antigravity" || prov.startsWith("antigravity")) {
    return `thought_level=${eff}`;
  }
  return `effort=${eff}`;
}

export async function t3Environments({ baseDir, deps = {} } = {}) {
  const baseArgs = baseDirArgs(baseDir);
  const [nameRes, listRes] = await Promise.all([
    runT3({ args: ["environment", "name", ...baseArgs], deps }),
    runT3({ args: ["environment", "list", ...baseArgs, "--json"], deps }),
  ]);

  if (!nameRes.ok && !listRes.ok) {
    return t3Failure(listRes.ok ? nameRes : listRes, {
      status: "t3_environments_failed",
      action: "t3_environments",
    });
  }

  const localName = normalizeString(nameRes.stdout, "local");
  const linked = Array.isArray(listRes.parsed_json) ? listRes.parsed_json : [];
  return {
    ok: true,
    status: "ok",
    action: "t3_environments",
    provider: "t3",
    local_environment: localName,
    linked_environments: linked,
    answer_text: linked.length
      ? `Local environment is ${localName}, with ${linked.length} linked environment${linked.length === 1 ? "" : "s"}.`
      : `Local environment is ${localName}. No additional linked environments.`,
  };
}

export async function t3SessionsList({
  project,
  status,
  limit = DEFAULT_LIST_LIMIT,
  baseDir,
  deps = {},
} = {}) {
  const bounded = clampInteger(limit, 1, MAX_LIST_LIMIT, DEFAULT_LIST_LIMIT);
  const statusFilter = normalizeString(status).toLowerCase();
  const projects = project
    ? [{ project_id: normalizeString(project), title: normalizeString(project) }]
    : await discoverT3Projects({ baseDir, deps });

  if (!projects.length) {
    return {
      ok: true,
      status: "ok",
      action: "t3_list",
      provider: "t3",
      returned_count: 0,
      sessions: [],
      answer_text: "No T3 Code projects or sessions found.",
    };
  }

  const baseArgs = baseDirArgs(baseDir);
  const results = await Promise.all(
    projects.map(async proj => {
      const res = await runT3({
        args: ["thread", "list", ...baseArgs, "--project", proj.project_id, "--json"],
        deps,
      });
      if (!res.ok) return { ok: false, proj, res };
      const items = Array.isArray(res.parsed_json) ? res.parsed_json : [];
      return {
        ok: true,
        proj,
        items: items.map(item => summarizeSession(item, proj.title)),
      };
    }),
  );

  const succeeded = results.filter(r => r.ok);
  if (!succeeded.length) {
    return t3Failure(results[0].res, { status: "t3_list_failed", action: "t3_list" });
  }

  let sessions = succeeded.flatMap(r => r.items);
  if (statusFilter) {
    sessions = sessions.filter(s => s.status.toLowerCase() === statusFilter);
  }
  sessions.sort((a, b) => Date.parse(b.updated_at || 0) - Date.parse(a.updated_at || 0));
  const sliced = sessions.slice(0, bounded);

  const summaryBits = sliced
    .slice(0, 5)
    .map(s => `"${s.title || s.thread_id}" (${s.status}${s.model ? `, ${s.model}` : ""})`);

  return {
    ok: true,
    status: "ok",
    action: "t3_list",
    provider: "t3",
    total_count: sessions.length,
    returned_count: sliced.length,
    sessions: sliced,
    answer_text: sliced.length
      ? `Found ${sessions.length} T3 Code session${sessions.length === 1 ? "" : "s"}. Latest: ${summaryBits.join("; ")}.`
      : "No matching T3 Code sessions found.",
  };
}

export async function t3SessionStatus({
  threadId,
  messages = DEFAULT_STATUS_MESSAGES,
  baseDir,
  deps = {},
} = {}) {
  const id = normalizeString(threadId);
  if (!id) return missingField("thread_id", "A T3 Code thread_id is required.");
  const msgCount = clampInteger(messages, 1, MAX_STATUS_MESSAGES, DEFAULT_STATUS_MESSAGES);
  const baseArgs = baseDirArgs(baseDir);

  const result = await runT3({
    args: ["thread", "show", ...baseArgs, "--messages", String(msgCount), "--json", id],
    deps,
  });
  if (!result.ok) {
    return t3Failure(result, { status: "t3_status_failed", action: "t3_status" });
  }

  const payload = result.parsed_json || {};
  const thread = payload.thread || payload;
  const rawMessages = Array.isArray(payload.messages) ? payload.messages : [];
  const latestMessages = rawMessages.slice(-msgCount).map(m => ({
    role: m?.role || "",
    text: truncateText(extractMessageText(m), 300),
    created_at: m?.createdAt || null,
  }));

  const session = summarizeSession(thread);
  const statusDetail = session.waiting_for_input
    ? `${session.status} (waiting for input)`
    : session.status || "unknown";

  return {
    ok: true,
    status: "ok",
    action: "t3_status",
    provider: "t3",
    session,
    latest_messages: latestMessages,
    answer_text: `T3 Code session "${session.title || id}" is ${statusDetail}${session.model ? ` on ${session.model}` : ""}.`,
  };
}

export async function t3SessionStart({
  project,
  message,
  title,
  environment,
  provider,
  model,
  effort,
  options,
  worktree,
  branch,
  baseDir,
  confirmed = false,
  confirmationId,
  deps = {},
} = {}) {
  const prompt = normalizeString(message);
  if (!prompt) return missingField("message", "A message/prompt is required to start a T3 Code session.");

  const resolvedEnv = await resolveEnvironment({ environment, baseDir, deps });
  if (!resolvedEnv.ok) return resolvedEnv;

  let resolvedProject = normalizeString(project || process.env.T3_DEFAULT_PROJECT);
  if (!resolvedProject) {
    const projects = await discoverT3Projects({ baseDir: resolvedEnv.baseDir, deps });
    if (projects.length) resolvedProject = projects[0].project_id;
  }
  if (!resolvedProject) {
    return missingField(
      "project",
      "A project id or directory path is required to start a T3 Code session.",
    );
  }

  const normalizedProvider = normalizeProvider(provider);
  const normalizedModel = normalizeString(model);
  const normalizedEffort = normalizeString(effort);
  const optionList = normalizeOptions(options);
  if (normalizedEffort) {
    const effOpt = buildEffortOption(normalizedProvider, normalizedEffort);
    if (effOpt && !optionList.some(o => o.startsWith(`${effOpt.split("=")[0]}=`))) {
      optionList.push(effOpt);
    }
  }

  if ((normalizedProvider && !normalizedModel) || (!normalizedProvider && normalizedModel)) {
    return {
      ok: false,
      status: "invalid_model_selection",
      action: "t3_start",
      message: "Specify both provider and model together when overriding the default model.",
      answer_text: "Please specify both the provider and model when choosing a specific model.",
    };
  }
  if (optionList.length > 0 && (!normalizedProvider || !normalizedModel)) {
    return {
      ok: false,
      status: "invalid_model_selection",
      action: "t3_start",
      message: "Effort/model options require both provider and model to be specified.",
      answer_text: "Specify the provider and model along with the effort level.",
    };
  }

  const args = ["thread", "start", ...baseDirArgs(resolvedEnv.baseDir)];
  const titleStr = normalizeString(title);
  const worktreeStr = normalizeString(worktree);
  const branchStr = normalizeString(branch);
  if (titleStr) args.push("--title", titleStr);
  if (normalizedProvider) args.push("--provider", normalizedProvider);
  if (normalizedModel) args.push("--model", normalizedModel);
  for (const opt of optionList) args.push("--option", opt);
  if (worktreeStr) args.push("--worktree", worktreeStr);
  if (branchStr) args.push("--branch", branchStr);
  args.push("--json", resolvedProject, prompt);

  const preview = {
    environment: resolvedEnv.name,
    project: resolvedProject,
    title: titleStr || null,
    provider: normalizedProvider || "default",
    model: normalizedModel || "default",
    effort: normalizedEffort || null,
    options: optionList,
    worktree: worktreeStr || null,
    branch: branchStr || null,
    message: truncateText(prompt, 300),
  };

  const hash = payloadHash({ action: "t3_start", args });
  const gate = checkConfirmation({
    action: "t3_start",
    confirmed,
    confirmationId,
    hash,
    preview,
    answerText: buildStartPreviewText(preview),
  });
  if (gate) return gate;

  const result = await runT3({ args, deps });
  if (!result.ok) {
    return t3Failure(result, { status: "t3_start_failed", action: "t3_start" });
  }

  const data = result.parsed_json || {};
  const threadId = data.threadId || data.id || normalizeString(result.stdout);
  return {
    ok: true,
    status: "ok",
    action: "t3_start",
    provider: "t3",
    environment: resolvedEnv.name,
    thread_id: threadId,
    project: resolvedProject,
    selected_provider: normalizedProvider || null,
    selected_model: normalizedModel || null,
    options: optionList,
    link: data.link || null,
    answer_text: `Started T3 Code session${titleStr ? ` "${titleStr}"` : ""} (${threadId}) on ${resolvedEnv.name}${normalizedModel ? ` using ${normalizedModel}` : ""}.`,
  };
}

async function resolveEnvironment({ environment, baseDir, deps }) {
  const requested = normalizeString(environment);
  const explicitBaseDir = normalizeString(baseDir);
  if (!requested) {
    const nameRes = await runT3({ args: ["environment", "name", ...baseDirArgs(explicitBaseDir)], deps });
    return {
      ok: true,
      name: normalizeString(nameRes.stdout, "local"),
      baseDir: explicitBaseDir,
    };
  }

  // Optional operator mapping: T3_ENV_BASE_DIRS='{"env-name":"/path/to/base-dir"}'
  if (process.env.T3_ENV_BASE_DIRS) {
    try {
      const mapping = JSON.parse(process.env.T3_ENV_BASE_DIRS);
      for (const [key, dir] of Object.entries(mapping || {})) {
        if (key.toLowerCase() === requested.toLowerCase() && typeof dir === "string" && dir.trim()) {
          return { ok: true, name: key, baseDir: dir.trim() };
        }
      }
    } catch {
      // ignore malformed env mapping
    }
  }

  const envInfo = await t3Environments({ baseDir: explicitBaseDir, deps });
  if (envInfo.ok) {
    const localName = envInfo.local_environment;
    if (
      requested.toLowerCase() === "local" ||
      requested.toLowerCase() === localName.toLowerCase()
    ) {
      return { ok: true, name: localName, baseDir: explicitBaseDir };
    }
    const matched = (envInfo.linked_environments || []).find(e => {
      const n = normalizeString(e?.name || e?.title).toLowerCase();
      const id = normalizeString(e?.environmentId || e?.id).toLowerCase();
      return n === requested.toLowerCase() || id === requested.toLowerCase();
    });
    if (matched) {
      return {
        ok: false,
        status: "remote_environment_unsupported_by_cli",
        action: "t3_start",
        environment: matched.name || matched.environmentId || requested,
        message: `Linked environment "${matched.name || requested}" was found, but this T3 Code CLI version only starts threads on the local server or a configured --base-dir (T3_ENV_BASE_DIRS).`,
        answer_text: `I found linked environment ${matched.name || requested}, but starting threads directly on remote linked environments is not supported by this t3 CLI build yet.`,
      };
    }
    return {
      ok: false,
      status: "unknown_environment",
      action: "t3_start",
      available_environments: [localName, ...(envInfo.linked_environments || []).map(e => e?.name || e?.environmentId).filter(Boolean)],
      message: `Unknown T3 Code environment "${requested}". Available: ${localName}.`,
      answer_text: `I could not find a T3 Code environment named ${requested}. The available environment is ${localName}.`,
    };
  }

  return { ok: true, name: requested, baseDir: explicitBaseDir };
}

async function discoverT3Projects({ baseDir, deps = {} } = {}) {
  if (typeof deps.listProjects === "function") {
    return deps.listProjects();
  }
  const envProjects = normalizeString(process.env.T3_PROJECTS);
  if (envProjects) {
    return envProjects
      .split(",")
      .map(s => s.trim())
      .filter(Boolean)
      .map(id => ({ project_id: id, title: id }));
  }

  const home = deps.home || process.env.T3CODE_HOME || join(homedir(), ".t3");
  const rootDir = normalizeString(baseDir) || home;
  const dbPath = join(rootDir, "userdata", "statev2.sqlite");
  if (existsSync(dbPath)) {
    try {
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const rows = db
          .prepare(
            "SELECT project_id, title, workspace_root FROM projection_projects WHERE deleted_at IS NULL AND archived_at IS NULL ORDER BY updated_at DESC",
          )
          .all();
        if (rows.length) {
          return rows.map(r => ({
            project_id: String(r.project_id),
            title: String(r.title || r.workspace_root || r.project_id),
            workspace_root: String(r.workspace_root || ""),
          }));
        }
      } finally {
        db.close();
      }
    } catch {
      // Fall back to current directory if sqlite read fails.
    }
  }
  return [{ project_id: ".", title: "current directory" }];
}

function summarizeSession(item, projectTitle = null) {
  const prs = Array.isArray(item?.pullRequests)
    ? item.pullRequests.map(pr => ({
        repository: pr?.repository || "",
        number: pr?.number ?? null,
        state: pr?.state || "",
        url: pr?.url || "",
      }))
    : [];
  return {
    thread_id: item?.threadId || item?.id || "",
    project_id: item?.projectId || "",
    project_title: projectTitle || item?.projectTitle || null,
    title: item?.title || "",
    status: item?.status || "unknown",
    provider: item?.providerInstanceId || item?.provider || null,
    model: item?.model || null,
    waiting_for_input: Boolean(item?.waitingForInput),
    pending_request_count: Number(item?.pendingRequestCount || 0),
    open_pr_count: Number(item?.openPullRequestCount || 0),
    pull_requests: prs,
    created_at: item?.createdAt || null,
    updated_at: item?.updatedAt || null,
    link: item?.link || null,
  };
}

function extractMessageText(msg) {
  if (!msg) return "";
  if (typeof msg.text === "string") return msg.text;
  if (typeof msg.content === "string") return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .map(part => (typeof part === "string" ? part : part?.text || ""))
      .filter(Boolean)
      .join(" ");
  }
  return "";
}

function buildStartPreviewText(preview) {
  const modelPart =
    preview.provider !== "default"
      ? ` using ${preview.provider}/${preview.model}${preview.effort ? ` (${preview.effort} effort)` : ""}`
      : "";
  const titlePart = preview.title ? ` titled "${preview.title}"` : "";
  return `Ready to start a new T3 Code session${titlePart} on ${preview.environment}${modelPart}: "${truncateText(preview.message, 120)}". Please confirm to start it.`;
}

function checkConfirmation({ action, confirmed, confirmationId, hash, preview, answerText }) {
  pruneExpiredConfirmations();
  const isConfirmed = confirmed === true || confirmed === "true";
  const providedId = normalizeString(confirmationId);

  if (!isConfirmed) {
    const id = randomBytes(8).toString("hex");
    pendingConfirmations.set(id, {
      action,
      hash,
      expiresAt: Date.now() + CONFIRMATION_TTL_MS,
      used: false,
    });
    return {
      ok: false,
      status: "confirmation_required",
      action,
      confirmation_id: id,
      preview,
      message: answerText,
      answer_text: answerText,
    };
  }

  if (providedId) {
    const entry = pendingConfirmations.get(providedId);
    if (!entry || entry.used || entry.expiresAt < Date.now() || entry.action !== action || entry.hash !== hash) {
      return {
        ok: false,
        status: "invalid_confirmation",
        action,
        message: "The confirmation_id is missing, expired, already used, or does not match these session details. Preview again first.",
        answer_text: "That T3 Code confirmation expired or changed. Please preview and confirm again.",
      };
    }
    entry.used = true;
  }
  return null;
}

function pruneExpiredConfirmations() {
  const now = Date.now();
  for (const [id, entry] of pendingConfirmations.entries()) {
    if (entry.used || entry.expiresAt < now) pendingConfirmations.delete(id);
  }
}

function payloadHash(obj) {
  return createHash("sha256").update(JSON.stringify(obj)).digest("hex");
}

function baseDirArgs(baseDir) {
  const dir = normalizeString(baseDir);
  return dir ? ["--base-dir", dir] : [];
}

function normalizeOptions(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map(v => String(v ?? "").trim()).filter(v => v.includes("="));
  }
  if (typeof raw === "object") {
    return Object.entries(raw)
      .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "")
      .map(([k, v]) => `${k}=${String(v).trim()}`);
  }
  return String(raw)
    .split(",")
    .map(v => v.trim())
    .filter(v => v.includes("="));
}

function resolveT3Bin(deps = {}) {
  if (deps.t3Bin) return deps.t3Bin;
  if (process.env.T3_BIN) return process.env.T3_BIN;
  const localBin = join(homedir(), ".local", "bin", "t3");
  if (existsSync(localBin)) return localBin;
  return "t3";
}

function runT3({ args, timeoutMs = DEFAULT_TIMEOUT_MS, deps = {} }) {
  const bin = resolveT3Bin(deps);
  const execImpl = deps.execFile || execFile;
  return new Promise(resolve => {
    execImpl(
      bin,
      args,
      {
        env: { ...process.env, NO_COLOR: "1" },
        timeout: timeoutMs,
        maxBuffer: DEFAULT_MAX_BUFFER_BYTES,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const out = String(stdout || "").trim();
        const err = String(stderr || "").trim();
        if (error) {
          resolve({
            ok: false,
            exit_code: typeof error.code === "number" ? error.code : 1,
            stdout: out,
            stderr: err,
            message: err || out || error.message,
          });
          return;
        }
        let parsed = null;
        if (out) {
          try {
            parsed = JSON.parse(out);
          } catch {
            parsed = null;
          }
        }
        resolve({
          ok: true,
          exit_code: 0,
          stdout: out,
          stderr: err,
          parsed_json: parsed,
        });
      },
    );
  });
}

function t3Failure(result, { status, action }) {
  const detail = normalizeString(result?.stderr || result?.stdout || result?.message, "T3 Code CLI command failed.");
  return {
    ok: false,
    status,
    action,
    provider: "t3",
    exit_code: result?.exit_code ?? null,
    message: detail,
    answer_text: detail,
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

function normalizeString(value, fallback = "") {
  if (value === undefined || value === null) return fallback;
  const s = String(value).trim();
  return s || fallback;
}

function clampInteger(value, min, max, fallback) {
  const n = Number.parseInt(String(value ?? ""), 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function truncateText(text, maxChars) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}
