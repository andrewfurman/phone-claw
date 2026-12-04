import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";

const DEFAULT_TIMEOUT_MS = 35_000;
const DEFAULT_MAX_AGE_SECONDS = 600;
const DEFAULT_STALE_REFRESH_SECONDS = 120;
const DEFAULT_MAX_WORDS = 2500;
const DEFAULT_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const VALID_SCOPES = new Set(["all", "work", "personal"]);

// Deduplicates concurrent context fetches per scope so a call-start warmup,
// stale-while-revalidate refresh, and the agent's immediate `phoneclaw context latest`
// call share one CLI execution.
const inFlightByKey = new Map();

function cacheFilePath(homeDir, scope, only) {
  const key = only ? `only-${only.split(",").map((s) => s.trim()).filter(Boolean).join("-")}` : scope;
  const safe = key.replace(/[^A-Za-z0-9_-]/g, "_");
  return join(homeDir, ".cache", "get-latest-context", `latest-${safe}.json`);
}

async function cacheAgeSeconds(homeDir, scope, only, statImpl = stat) {
  try {
    const info = await statImpl(cacheFilePath(homeDir, scope, only));
    return Math.max(0, (Date.now() - info.mtimeMs) / 1000);
  } catch {
    return null;
  }
}

function normalizeScope(scope) {
  const value = String(scope || "all").trim().toLowerCase();
  return VALID_SCOPES.has(value) ? value : null;
}

function clampInteger(value, min, max, fallback) {
  const n = Number.parseInt(String(value ?? ""), 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function toBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  if (value === true || value === "true" || value === 1 || value === "1") return true;
  if (value === false || value === "false" || value === 0 || value === "0") return false;
  return Boolean(value);
}

export async function contextLatest({
  scope = "all",
  fresh = false,
  maxAge,
  maxWords = DEFAULT_MAX_WORDS,
  caller = "phoneclaw-voice-call",
  trigger = "user",
  only,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  deps = {},
} = {}) {
  const normalizedScope = normalizeScope(scope);
  if (!normalizedScope) {
    const msg = "Invalid scope. Use all, work, or personal.";
    return {
      ok: false,
      status: "invalid_scope",
      action: "context_latest",
      message: msg,
      answer_text: msg,
    };
  }

  const effectiveMaxAge = toBoolean(fresh)
    ? 0
    : clampInteger(maxAge, 0, 3600, DEFAULT_MAX_AGE_SECONDS);
  const effectiveMaxWords = clampInteger(maxWords, 200, 10_000, DEFAULT_MAX_WORDS);
  const effectiveTimeoutMs = clampInteger(timeoutMs, 5_000, 55_000, DEFAULT_TIMEOUT_MS);
  const onlyList = String(only || "").trim();
  const homeDir = deps.home || process.env.PHONECLAW_HOME || "/home/phoneclaw";
  const normalizedCaller = String(caller || "phoneclaw-voice-call").trim() || "phoneclaw-voice-call";
  const normalizedTrigger =
    String(trigger || "user").trim().toLowerCase() === "automated" ? "automated" : "user";
  const dedupeKey = `${normalizedScope}:${onlyList}:${effectiveMaxAge === 0 ? "fresh" : "cached"}`;

  if (!deps.disableDedupe && inFlightByKey.has(dedupeKey)) {
    return inFlightByKey.get(dedupeKey);
  }

  const runPromise = runContextCli({
    scope: normalizedScope,
    only: onlyList,
    maxAge: effectiveMaxAge,
    maxWords: effectiveMaxWords,
    caller: normalizedCaller,
    trigger: normalizedTrigger,
    timeoutMs: effectiveTimeoutMs,
    deps,
  });

  if (!deps.disableDedupe) {
    inFlightByKey.set(dedupeKey, runPromise);
  }

  try {
    const result = await runPromise;
    // Stale-while-revalidate: if we served a fast cached snapshot that is older
    // than DEFAULT_STALE_REFRESH_SECONDS, kick off a non-blocking background refresh
    // so subsequent turns get an even fresher snapshot without blocking this call.
    if (result.ok && effectiveMaxAge > 0 && !deps.disableBackgroundRefresh) {
      const age = await cacheAgeSeconds(homeDir, normalizedScope, onlyList, deps.stat);
      const refreshKey = `${normalizedScope}:${onlyList}:fresh`;
      if (age !== null && age >= DEFAULT_STALE_REFRESH_SECONDS && !inFlightByKey.has(refreshKey)) {
        const bg = runContextCli({
          scope: normalizedScope,
          only: onlyList,
          maxAge: 0,
          maxWords: effectiveMaxWords,
          caller: "phoneclaw-stale-refresh",
          trigger: "automated",
          timeoutMs: effectiveTimeoutMs,
          deps,
        }).finally(() => {
          if (inFlightByKey.get(refreshKey) === bg) inFlightByKey.delete(refreshKey);
        });
        inFlightByKey.set(refreshKey, bg);
      }
    }
    return result;
  } finally {
    if (inFlightByKey.get(dedupeKey) === runPromise) {
      inFlightByKey.delete(dedupeKey);
    }
  }
}

function runContextCli({ scope, only, maxAge, maxWords, caller, trigger, timeoutMs, deps }) {
  const bin =
    deps.contextBin ||
    process.env.GET_LATEST_CONTEXT_BIN ||
    "/usr/local/bin/andrew-furman-get-latest-context";
  const homeDir = deps.home || process.env.PHONECLAW_HOME || "/home/phoneclaw";
  const args = [
    "--scope",
    scope,
    "--max-age",
    String(maxAge),
    "--max-words",
    String(maxWords),
    "--caller",
    caller,
    "--trigger",
    trigger,
    "--timeout",
    String(Math.max(5, Math.floor((timeoutMs - 3000) / 1000))),
  ];
  if (only) {
    args.push("--only", only);
  }

  const env = {
    ...process.env,
    HOME: homeDir,
    NO_COLOR: "1",
  };
  const execImpl = deps.execFile || execFile;

  return new Promise((resolve) => {
    execImpl(
      bin,
      args,
      {
        env,
        timeout: timeoutMs,
        maxBuffer: DEFAULT_MAX_BUFFER_BYTES,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const digest = String(stdout || "").trim();
        const errText = String(stderr || "").trim();
        // `andrew-furman-get-latest-context` exits 1 if one optional source errored
        // even when the full digest succeeded for the remaining sources.
        if (digest) {
          resolve({
            ok: true,
            status: error ? "partial_ok" : "ok",
            action: "context_latest",
            scope,
            caller_agent: caller,
            partial_error: Boolean(error),
            digest,
            stderr: errText.slice(0, 1000),
            answer_text: digest,
          });
          return;
        }
        const msg = errText || error?.message || "Failed to pull latest context.";
        resolve({
          ok: false,
          status: error?.killed ? "cli_timeout" : "context_failed",
          action: "context_latest",
          scope,
          message: msg,
          answer_text: "I could not pull your latest context right now.",
        });
      }
    );
  });
}
