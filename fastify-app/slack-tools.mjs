import { execFile } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Buffer } from "node:buffer";
import { analyzeImagesWithGateway } from "./ai-gateway-vision.mjs";

const DEFAULT_TIMEOUT_MS = 25_000;
const DEFAULT_MAX_BUFFER_BYTES = 1_000_000;
const DEFAULT_MAX_RAW_BYTES = 120_000;
const MAX_RAW_BYTES = 250_000;
const DEFAULT_LIST_LIMIT = 200;
const MAX_LIST_LIMIT = 500;
const DEFAULT_READ_LIMIT = 10;
const MAX_READ_LIMIT = 500;
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 100;
const CONFIRMATION_TTL_MS = 2 * 60 * 1000; // 2 minutes
const MAX_INSPECT_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|heic|heif|tiff?)$/i;
const DEFAULT_SLACK_IMAGE_INSPECT_PROMPT =
  "Describe this Slack image or screenshot for a hands-free voice listener. Be specific yet succinct: state what is shown, any key visible text, numbers, errors, charts, or UI state, in 2-4 crisp sentences.";

// In-memory confirmation store for Slack sends (preview → confirm).
// Keyed by confirmationId; values carry a payload hash, expiry, and a used flag.
const pendingConfirmations = new Map();

export async function slackAuthStatus({ maxRawBytes = DEFAULT_MAX_RAW_BYTES, deps = {} } = {}) {
  const whoami = await runSlack({
    args: ["auth", "whoami"],
    maxRawBytes,
    deps,
  });
  const list = await runSlack({
    args: ["auth", "list", "--check", "--json"],
    maxRawBytes,
    deps,
  });

  const ok = whoami.ok || list.ok;
  const who = sanitizeOneLine(whoami.raw_json || whoami.stdout || "").slice(0, 400);
  const workspaces = Array.isArray(list.parsed_json) ? list.parsed_json : [];
  return {
    ok,
    status: ok ? "ok" : "slack_auth_check_failed",
    action: "slack_auth_status",
    provider: "slackcli",
    whoami: who,
    workspaces,
    stdout: "",
    stderr: "",
    exit_code: whoami.exit_code ?? list.exit_code ?? 0,
    answer_text: ok
      ? (who ? `Slack is signed in as ${who}.` : "Slack authentication looks OK.")
      : "Slack authentication check failed.",
  };
}

export async function slackConversationsList({
  types,
  limit = DEFAULT_LIST_LIMIT,
  excludeArchived = true,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
  deps = {},
} = {}) {
  const bounded = clampInteger(limit, 1, MAX_LIST_LIMIT, DEFAULT_LIST_LIMIT);
  const args = ["conversations", "list", "--limit", String(bounded), "--json"];
  if (excludeArchived) args.push("--exclude-archived");
  if (types) args.push("--types", String(types));
  const result = await runSlack({ args, maxRawBytes, deps });
  if (!result.ok) return slackFailure(result, { status: "slack_conversations_list_failed", action: "slack_conversations_list" });
  const conversations = Array.isArray(result.parsed_json) ? result.parsed_json : (result.parsed_json?.conversations || []);
  return {
    ...compactSlackResult(result),
    ok: true,
    status: "ok",
    action: "slack_conversations_list",
    provider: "slackcli",
    returned_count: conversations.length,
    conversations,
    answer_text: conversations.length
      ? `Found ${conversations.length} Slack conversations.`
      : "No Slack conversations matched.",
  };
}

export async function slackRead({
  channel,
  conversation,
  permalink,
  thread_ts,
  limit = DEFAULT_READ_LIMIT,
  exclude_replies,
  exclude_replies_bool,
  exclude_self,
  exclude_self_bool,
  oldest,
  latest,
  fields,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
  deps = {},
} = {}) {
  const target = normalizeString(channel || conversation || permalink);
  if (!target) return missingField("channel", "A channel id, #name, user id/@handle/email, or permalink is required.");
  const bounded = clampInteger(limit, 1, MAX_READ_LIMIT, DEFAULT_READ_LIMIT);
  const args = ["conversations", "read"];
  if (/^https?:\/\//.test(target)) args.push("--permalink", target);
  else args.push(target);
  // Honor caller-provided limit and keep output voice-friendly by default.
  args.push("--limit", String(bounded));
  if (thread_ts) args.push("--thread-ts", String(thread_ts));
  if (toBoolean(exclude_replies ?? exclude_replies_bool)) args.push("--exclude-replies");
  if (toBoolean(exclude_self ?? exclude_self_bool)) args.push("--exclude-self");
  if (oldest) args.push("--oldest", String(oldest));
  if (latest) args.push("--latest", String(latest));
  args.push("--json");
  if (fields) args.push("--fields", String(fields));

  const result = await runSlack({ args, maxRawBytes, deps });
  if (!result.ok) return slackFailure(result, { status: "slack_read_failed", action: "slack_read" });

  const body = result.parsed_json || {};
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const withTimes = messages.map((m) => addNyTime(m));
  // Trim to compact, voice-friendly objects and defensively enforce the limit.
  const users = Array.isArray(body.users) ? body.users : [];
  const trimmed = trimSlackMessages(withTimes.slice(0, bounded), users);
  return {
    ...compactSlackResult(result),
    ok: true,
    status: "ok",
    action: thread_ts ? "slack_thread_read" : "slack_read",
    provider: "slackcli",
    returned_count: trimmed.length,
    time_zone: "America/New_York",
    messages: trimmed,
    next_oldest: body.next_oldest ?? null,
    has_more: Boolean(body.has_more),
    answer_text: withTimes.length
      ? `${withTimes.length} Slack message${withTimes.length === 1 ? "" : "s"} returned.`
      : "No Slack messages matched.",
  };
}

export async function slackSearchMessages({
  query,
  in_: inOpt,
  from,
  limit = DEFAULT_SEARCH_LIMIT,
  sort,
  sort_dir,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
  deps = {},
} = {}) {
  const q = normalizeString(query);
  if (!q) return missingField("query", "A search query is required.");
  const bounded = clampInteger(limit, 1, MAX_SEARCH_LIMIT, DEFAULT_SEARCH_LIMIT);
  const args = ["search", "messages", q, "--limit", String(bounded), "--json"];
  if (inOpt) args.push("--in", String(inOpt));
  if (from) args.push("--from", String(from));
  if (sort) args.push("--sort", String(sort));
  if (sort_dir) args.push("--sort-dir", String(sort_dir));
  const result = await runSlack({ args, maxRawBytes, deps });
  if (!result.ok) return slackFailure(result, { status: "slack_search_failed", action: "slack_search" });
  const body = result.parsed_json || {};
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const withTimes = messages.map((m) => addNyTime(m));
  return {
    ...compactSlackResult(result),
    ok: true,
    status: "ok",
    action: "slack_search",
    provider: "slackcli",
    query: q,
    returned_count: withTimes.length,
    page: body.page ?? null,
    pages: body.pages ?? null,
    time_zone: "America/New_York",
    messages: withTimes,
    answer_text: withTimes.length
      ? `${withTimes.length} Slack search result${withTimes.length === 1 ? "" : "s"}.`
      : "Slack search returned no results.",
  };
}

export async function slackUnreadSummary({
  types,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
  deps = {},
} = {}) {
  const args = ["conversations", "unread", "--json"];
  if (types) args.push("--types", String(types));
  const result = await runSlack({ args, maxRawBytes, deps });
  if (!result.ok) return slackFailure(result, { status: "slack_unread_failed", action: "slack_unread" });
  const body = result.parsed_json || {};
  return {
    ...compactSlackResult(result),
    ok: true,
    status: "ok",
    action: "slack_unread",
    provider: "slackcli",
    unread_channels: Array.isArray(body.unread_channels) ? body.unread_channels : [],
    threads: body.threads || undefined,
    answer_text: formatUnreadAnswer(body),
  };
}

export async function slackUserInfo({
  user,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
  deps = {},
} = {}) {
  const target = normalizeString(user);
  if (!target) return missingField("user", "A Slack user id, @handle, or email is required.");
  const result = await runSlack({ args: ["users", "info", target, "--json"], maxRawBytes, deps });
  if (!result.ok) return slackFailure(result, { status: "slack_user_info_failed", action: "slack_user_info" });
  const body = result.parsed_json || {};
  return {
    ...compactSlackResult(result),
    ok: true,
    status: "ok",
    action: "slack_user_info",
    provider: "slackcli",
    user: body,
    answer_text: body?.profile?.real_name ? `User: ${body.profile.real_name}.` : "User info returned.",
  };
}

export async function slackMessageSend({
  to,
  text,
  thread_ts,
  permalink,
  emoji, // optional follow-up reaction on success
  previewed,
  confirmation_id,
  confirm_id,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
  deps = {},
} = {}, context = {}) {
  const recipient = normalizeString(to);
  const body = normalizeString(text);
  const previewedBool = toBoolean(previewed, false);
  const confirmed = context?.confirmed === true || context?.confirmed === "true";
  const providedConfirmationId = normalizeString(confirm_id || confirmation_id);

  if (!recipient) return missingField("to", "A Slack channel id/#name, user id/@handle/email, or Slack URL is required.");
  if (!body) return missingField("text", "A non-empty message text is required.");
  if (body.length > 40_000) {
    return {
      ok: false,
      status: "message_too_long",
      action: "slack_send_message_too_long",
      message: "Slack message text must be 40,000 characters or fewer.",
      answer_text: "The Slack message is too long.",
    };
  }

  const destinationLabel = destinationPreviewLabel(recipient);
  const preview = {
    to: destinationLabel,
    text: body,
    ...(thread_ts ? { thread_ts: String(thread_ts) } : {}),
    ...(permalink ? { permalink: String(permalink) } : {}),
  };

  const normalizedPayload = { to: recipient, text: body, thread_ts: thread_ts || "", permalink: permalink || "" };
  const payloadHash = hashPayload(normalizedPayload);

  // Preview step
  if (!previewedBool || !providedConfirmationId) {
    const id = issueConfirmationId({ payloadHash, deps });
    return {
      ok: false,
      status: "confirmation_required",
      action: "slack_send_preview_required",
      requires_preview: true,
      requires_confirmation: true,
      preview,
      confirmation_id: id,
      message: `Read this aloud exactly: "Slack ${destinationLabel}: ${body}". Ask "Do you want me to send this Slack message now?" Only after Andrew says yes, call again with the same content, previewed=true, confirmed=true, and confirmation_id="${id}".`,
      answer_text: `Preview ready for Slack ${destinationLabel}. Ask if you should send it now.`,
    };
  }

  // Confirmation required on the outer envelope as well.
  if (!confirmed) {
    return {
      ok: false,
      status: "confirmation_required",
      action: "slack_send_confirmation_required",
      requires_confirmation: true,
      preview,
      message: `Ask Andrew: "Do you want me to send this Slack message to ${destinationLabel} now?" Then call again with previewed=true, confirmed=true, and the provided confirmation_id.`,
      answer_text: `Ask for confirmation before sending to ${destinationLabel}.`,
    };
  }

  const check = consumeConfirmationId({ id: providedConfirmationId, payloadHash, deps });
  if (!check.ok) {
    return {
      ok: false,
      status: check.status,
      action: "slack_send_invalid_confirmation",
      message: check.message,
      preview,
      answer_text: check.message,
    };
  }

  // Send
  const args = ["messages", "send"];
  if (permalink) args.push("--permalink", String(permalink));
  else args.push("--recipient-id", recipient);
  if (thread_ts) args.push("--thread-ts", String(thread_ts));
  args.push("--message", body, "--json");
  const result = await runSlack({ args, maxRawBytes, deps });
  if (!result.ok) return slackFailure(result, { status: "slack_send_failed", action: "slack_send" });

  const bodyJson = result.parsed_json || {};
  const sentChannelId = bodyJson.channel_id || "";
  const sentTs = bodyJson.ts || "";
  const sentPermalink = bodyJson.permalink || "";

  // Optional reaction after a successful send.
  if (emoji) {
    await runSlack({
      args: reactArgs({ emoji, permalink: sentPermalink, channel_id: sentChannelId, ts: sentTs }),
      maxRawBytes,
      deps,
    });
  }

  return {
    ...compactSlackResult(result),
    ok: true,
    status: "ok",
    action: "slack_message_sent",
    provider: "slackcli",
    channel_id: sentChannelId || null,
    ts: sentTs || null,
    permalink: sentPermalink || null,
    preview,
    answer_text: `Sent Slack message to ${destinationLabel}.`,
  };
}

export async function slackReact({
  emoji,
  channel_id,
  timestamp,
  permalink,
  previewed,
  confirmation_id,
  confirm_id,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
  deps = {},
} = {}, context = {}) {
  const targetEmoji = normalizeString(emoji);
  const confirmed = context?.confirmed === true || context?.confirmed === "true";
  const providedConfirmationId = normalizeString(confirm_id || confirmation_id);

  if (!targetEmoji) return missingField("emoji", "An emoji name is required for a reaction.");
  const labeledTarget = permalink ? "the linked message" : (channel_id && timestamp ? `${channel_id} at ${timestamp}` : "the message");
  const preview = { emoji: targetEmoji, channel_id: channel_id || "", timestamp: timestamp || "", permalink: permalink || "" };
  const normalizedPayload = { emoji: targetEmoji, channel_id: channel_id || "", timestamp: timestamp || "", permalink: permalink || "" };
  const payloadHash = hashPayload(normalizedPayload);

  if (!toBoolean(previewed, false) || !providedConfirmationId) {
    const id = issueConfirmationId({ payloadHash, deps });
    return {
      ok: false,
      status: "confirmation_required",
      action: "slack_react_preview_required",
      requires_preview: true,
      requires_confirmation: true,
      preview,
      confirmation_id: id,
      message: `Add :${targetEmoji}: to ${labeledTarget}? Ask Andrew to confirm first. Then call again with previewed=true, confirmed=true and confirmation_id="${id}".`,
      answer_text: `Preview ready to react with :${targetEmoji}:.`,
    };
  }
  if (!confirmed) {
    return {
      ok: false,
      status: "confirmation_required",
      action: "slack_react_confirmation_required",
      requires_confirmation: true,
      preview,
      message: `Ask Andrew to confirm adding :${targetEmoji}: to ${labeledTarget} before calling with confirmed=true.`,
      answer_text: "Ask for confirmation first.",
    };
  }
  const check = consumeConfirmationId({ id: providedConfirmationId, payloadHash, deps });
  if (!check.ok) {
    return {
      ok: false,
      status: check.status,
      action: "slack_react_invalid_confirmation",
      message: check.message,
      preview,
      answer_text: check.message,
    };
  }

  const args = reactArgs({ emoji: targetEmoji, permalink, channel_id, ts: timestamp });
  const result = await runSlack({ args, maxRawBytes, deps });
  if (!result.ok) return slackFailure(result, { status: "slack_react_failed", action: "slack_react" });
  return {
    ...compactSlackResult(result),
    ok: true,
    status: "ok",
    action: "slack_reacted",
    provider: "slackcli",
    preview,
    answer_text: `Added :${targetEmoji}: reaction.`,
  };
}

// ---------------------
// Internals
// ---------------------

function reactArgs({ emoji, permalink, channel_id, ts }) {
  const args = ["messages", "react", "--emoji", String(emoji)];
  if (permalink) args.push("--permalink", String(permalink));
  else {
    if (channel_id) args.push("--channel-id", String(channel_id));
    if (ts) args.push("--timestamp", String(ts));
  }
  return args;
}

function issueConfirmationId({ payloadHash, deps }) {
  const id = (deps?.randomId?.() ?? randomBytes(16).toString("hex")).slice(0, 32);
  const now = deps?.nowMs?.() ?? Date.now();
  pendingConfirmations.set(id, { payloadHash, expiresAt: now + CONFIRMATION_TTL_MS, used: false });
  return id;
}

function consumeConfirmationId({ id, payloadHash, deps }) {
  const now = deps?.nowMs?.() ?? Date.now();
  const entry = pendingConfirmations.get(id);
  if (!entry) return { ok: false, status: "invalid_confirmation", message: "This confirmation id is not valid. Preview again first." };
  if (entry.used) return { ok: false, status: "confirmation_already_used", message: "This confirmation id was already used. Preview again first." };
  if (entry.expiresAt < now) {
    pendingConfirmations.delete(id);
    return { ok: false, status: "confirmation_expired", message: "This confirmation id expired. Preview again first." };
  }
  if (entry.payloadHash !== payloadHash) {
    return { ok: false, status: "confirmation_mismatch", message: "Content changed. Preview again first with the exact recipient and message." };
  }
  entry.used = true;
  pendingConfirmations.set(id, entry);
  return { ok: true };
}

function hashPayload(obj) {
  const text = JSON.stringify(obj);
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function runSlack({ args, timeoutMs = DEFAULT_TIMEOUT_MS, maxRawBytes = DEFAULT_MAX_RAW_BYTES, deps = {} }) {
  const rawLimit = clampInteger(maxRawBytes, 1_000, MAX_RAW_BYTES, DEFAULT_MAX_RAW_BYTES);
  const executable = deps.slackBin || process.env.SLACKCLI_BIN || "/usr/local/bin/slackcli";
  const homeDir = deps.home || process.env.SLACKCLI_HOME || "/home/phoneclaw";
  const env = {
    ...process.env,
    HOME: homeDir,
    NO_COLOR: "1",
  };
  const execImpl = deps.execFile || execFile;
  return new Promise((resolve) => {
    execImpl(
      executable,
      args,
      {
        env,
        timeout: timeoutMs,
        maxBuffer: DEFAULT_MAX_BUFFER_BYTES,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const cleanStdout = redact(stdout || "");
        const cleanStderr = redact(stderr || "");
        const truncated = truncateUtf8(cleanStdout, rawLimit);
        const parsed = parseMaybeJson(cleanStdout);

        if (error) {
          resolve({
            ok: false,
            status: error.killed ? "cli_timeout" : "cli_failed",
            timeout_ms: timeoutMs,
            exit_code: typeof error.code === "number" ? error.code : null,
            signal: error.signal || null,
            message: cleanStderr.trim() || error.message || "Slack CLI command failed.",
            raw_json: truncated.value,
            raw_truncated: truncated.truncated,
            stderr: truncateUtf8(cleanStderr, 10_000).value,
            parsed_json: parsed,
            answer_text: cleanStderr.trim() || error.message || "The Slack CLI command failed.",
          });
          return;
        }

        resolve({
          ok: true,
          status: "ok",
          timeout_ms: timeoutMs,
          exit_code: 0,
          raw_json: truncated.value,
          raw_truncated: truncated.truncated,
          stderr: truncateUtf8(cleanStderr, 10_000).value,
          parsed_json: parsed,
          answer_text: "The Slack CLI command completed successfully.",
        });
      }
    );
  });
}

function slackFailure(result, extra = {}) {
  return {
    ...compactSlackResult(result),
    ok: false,
    status: extra.status || result.status || "slack_cli_failed",
    action: extra.action || "slack_failed",
    message: result.message || "Slack CLI request failed.",
    answer_text: result.answer_text || "The Slack CLI request failed.",
  };
}

function compactSlackResult(result) {
  const { raw_json, raw_truncated, parsed_json, stderr, ...compact } = result;
  return {
    ...compact,
    raw_json: "",
    raw_truncated: false,
    stderr: stderr ? truncateUtf8(stderr, 1_000).value : "",
  };
}

function addNyTime(message) {
  const ts = String(message?.ts || "");
  const ny = ts ? formatNyTime(ts) : "";
  return ny ? { ...message, time_ny: ny } : message;
}

function trimSlackMessages(messages, users) {
  const userIndex = indexSlackUsers(users);
  return messages.map(m => {
    const name =
      m?.user_profile?.real_name ||
      m?.user_profile?.name ||
      userIndex.get(String(m?.user || "")) ||
      String(m?.username || "");
    const base = {
      user_name: name || undefined,
      text: String(m?.text ?? ""),
      time_ny: String(m?.time_ny || ""),
      ts: m?.ts ? String(m.ts) : undefined,
    };
    if (m?.thread_ts) base.thread_ts = String(m.thread_ts);
    if (typeof m?.reply_count === "number") base.reply_count = m.reply_count;
    if (Array.isArray(m?.files) && m.files.length > 0) {
      base.files = m.files
        .filter((f) => f && typeof f === "object")
        .map((f) => ({
          id: f.id ? String(f.id) : undefined,
          name: f.name ? String(f.name) : undefined,
          title: f.title ? String(f.title) : undefined,
          mimetype: f.mimetype ? String(f.mimetype) : undefined,
          size: typeof f.size === "number" ? f.size : undefined,
        }));
    }
    return base;
  });
}

function isImageFile(file) {
  const mime = String(file?.mimetype || "").toLowerCase();
  if (mime.startsWith("image/")) return true;
  const name = String(file?.name || file?.title || "");
  return IMAGE_EXT_RE.test(name);
}

function inferImageMediaType(file) {
  const mime = String(file?.mimetype || "").toLowerCase().trim();
  if (mime.startsWith("image/")) return mime;
  const name = String(file?.name || file?.title || "").toLowerCase();
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  if (name.endsWith(".webp")) return "image/webp";
  if (name.endsWith(".gif")) return "image/gif";
  return "image/png";
}

function normalizeSlackFileMeta(file) {
  return {
    id: file?.id ? String(file.id) : "",
    name: file?.name ? String(file.name) : "",
    title: file?.title ? String(file.title) : "",
    mimetype: inferImageMediaType(file),
    size: typeof file?.size === "number" ? file.size : null,
  };
}

export async function slackInspectImage({
  file_id,
  file,
  url,
  channel,
  conversation,
  permalink,
  thread_ts,
  ts,
  message_ts,
  index = 0,
  limit = 15,
  prompt,
  workspace,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
  deps = {},
} = {}) {
  let targetFile = normalizeString(file_id || file || url);
  let discoveredMeta = null;

  if (!targetFile) {
    const channelTarget = normalizeString(channel || conversation || permalink);
    if (!channelTarget) {
      return missingField(
        "file_id",
        "Provide a Slack file_id (F...), Slack file url, or a channel/conversation to inspect its latest image."
      );
    }
    const boundedLimit = clampInteger(limit, 1, 50, 15);
    const readArgs = ["conversations", "read"];
    if (/^https?:\/\//.test(channelTarget)) readArgs.push("--permalink", channelTarget);
    else readArgs.push(channelTarget);
    readArgs.push("--limit", String(boundedLimit));
    if (thread_ts) readArgs.push("--thread-ts", String(thread_ts));
    if (workspace) readArgs.push("--workspace", String(workspace));
    readArgs.push("--json");

    const readRes = await runSlack({ args: readArgs, maxRawBytes, deps });
    if (!readRes.ok) {
      return slackFailure(readRes, {
        status: "slack_read_failed",
        action: "slack_inspect_image",
      });
    }
    const messages = Array.isArray(readRes.parsed_json?.messages)
      ? readRes.parsed_json.messages
      : [];
    const targetTs = normalizeString(ts || message_ts);
    const candidates = [];
    for (const m of messages) {
      if (targetTs && String(m?.ts || "") !== targetTs) continue;
      if (!Array.isArray(m?.files)) continue;
      for (const f of m.files) {
        if (f && isImageFile(f) && (f.id || f.permalink)) {
          candidates.push(f);
        }
      }
    }
    if (!candidates.length) {
      const msg = targetTs
        ? `No image attachment was found on Slack message ${targetTs}.`
        : "No image attachments were found in the recent Slack messages.";
      return {
        ok: false,
        status: "image_not_found",
        action: "slack_inspect_image",
        message: msg,
        answer_text: msg,
      };
    }
    const pickIdx = clampInteger(index, 0, candidates.length - 1, 0);
    discoveredMeta = candidates[pickIdx];
    targetFile = normalizeString(discoveredMeta.id || discoveredMeta.permalink);
  }

  const infoArgs = ["files", "info", targetFile, "--json"];
  if (workspace) infoArgs.push("--workspace", String(workspace));
  const infoRes = await runSlack({ args: infoArgs, maxRawBytes, deps });
  if (!infoRes.ok) {
    return slackFailure(infoRes, {
      status: "slack_file_info_failed",
      action: "slack_inspect_image",
    });
  }

  const rawMeta = infoRes.parsed_json?.file || infoRes.parsed_json || discoveredMeta || {};
  if (!isImageFile(rawMeta)) {
    const label = rawMeta?.mimetype || rawMeta?.name || targetFile;
    const msg = `That Slack file (${label}) is not an image.`;
    return {
      ok: false,
      status: "not_an_image",
      action: "slack_inspect_image",
      file: normalizeSlackFileMeta(rawMeta),
      message: msg,
      answer_text: msg,
    };
  }
  if (typeof rawMeta?.size === "number" && rawMeta.size > MAX_INSPECT_IMAGE_BYTES) {
    const msg = "That Slack image is too large to inspect (over 10 MB).";
    return {
      ok: false,
      status: "image_too_large",
      action: "slack_inspect_image",
      file: normalizeSlackFileMeta(rawMeta),
      message: msg,
      answer_text: msg,
    };
  }

  const meta = normalizeSlackFileMeta(rawMeta);
  const safeName = (meta.name || "slack-image.png").replace(/[^A-Za-z0-9._-]+/g, "_");
  const tempDir = await mkdtemp(join(tmpdir(), "phoneclaw-slack-img-"));
  const outPath = join(tempDir, safeName);

  try {
    const dlArgs = ["files", "download", targetFile, "--output", outPath, "--yes"];
    if (workspace) dlArgs.push("--workspace", String(workspace));
    const dlRes = await runSlack({ args: dlArgs, maxRawBytes, deps });
    if (!dlRes.ok) {
      return slackFailure(dlRes, {
        status: "slack_file_download_failed",
        action: "slack_inspect_image",
      });
    }

    const bytes = deps.readFile ? await deps.readFile(outPath) : await readFile(outPath);
    if (!bytes || bytes.length === 0) {
      const msg = "Downloaded Slack image was empty.";
      return {
        ok: false,
        status: "empty_image",
        action: "slack_inspect_image",
        file: meta,
        message: msg,
        answer_text: msg,
      };
    }
    if (bytes.length > MAX_INSPECT_IMAGE_BYTES) {
      const msg = "That Slack image is too large to inspect (over 10 MB).";
      return {
        ok: false,
        status: "image_too_large",
        action: "slack_inspect_image",
        file: meta,
        message: msg,
        answer_text: msg,
      };
    }

    const visionAnalyze = deps.visionAnalyze || analyzeImagesWithGateway;
    const vision = await visionAnalyze({
      provider: "openrouter",
      prompt: normalizeString(prompt, DEFAULT_SLACK_IMAGE_INSPECT_PROMPT),
      images: [
        {
          media_type: meta.mimetype,
          data_base64: Buffer.from(bytes).toString("base64"),
          filename: meta.name || safeName,
        },
      ],
    });
    if (!vision?.ok) {
      const msg = vision?.message || "Vision analysis failed.";
      return {
        ok: false,
        status: vision?.status || "vision_error",
        action: "slack_inspect_image",
        file: meta,
        message: msg,
        answer_text: msg,
      };
    }

    return {
      ok: true,
      status: "ok",
      action: "slack_inspect_image",
      file: meta,
      provider: vision.provider || "",
      upstream_provider: vision.upstream_provider || "",
      model: vision.model || "",
      usage: vision.usage || null,
      description: vision.description || "",
      ocr_text: vision.ocr_text || "",
      answer_text: vision.answer_text || vision.description || "I inspected the Slack image.",
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

function indexSlackUsers(users) {
  const map = new Map();
  for (const u of Array.isArray(users) ? users : []) {
    const id = String(u?.id || "");
    const name =
      u?.profile?.real_name ||
      u?.real_name ||
      u?.profile?.display_name ||
      u?.name ||
      "";
    if (id && name) map.set(id, String(name));
  }
  return map;
}

function formatNyTime(slackTs) {
  // Slack ts: "1234567890.123456" (seconds.micros) or epoch seconds.
  const seconds = Number.parseFloat(String(slackTs));
  if (!Number.isFinite(seconds)) return "";
  const date = new Date(Math.floor(seconds * 1000));
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
      .format(date)
      .replaceAll("\u200E", "");
  } catch {
    return date.toISOString().replace("T", " ").slice(0, 16);
  }
}

function destinationPreviewLabel(to) {
  const value = String(to || "");
  if (/^#/.test(value)) return value;
  if (/^C[A-Z0-9]/i.test(value)) return `channel ${value}`;
  if (/^@/.test(value)) return `DM with ${value.slice(1)}`;
  if (/^U[A-Z0-9]/i.test(value)) return `DM with ${value}`;
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) return `DM with ${value}`;
  if (/^https?:\/\//.test(value)) return "linked conversation";
  return value;
}

function formatUnreadAnswer(body) {
  const channels = Array.isArray(body.unread_channels) ? body.unread_channels : [];
  const threadNote = body.threads?.has_unreads
    ? body.threads?.mention_count
      ? " Threads: unread replies, with mentions."
      : " Threads: unread replies."
    : body.threads?.mention_count
      ? " Threads: no replies, but mentions are unread."
      : "";
  if (!channels.length && !threadNote) return "All caught up.";
  const first = channels[0]?.name || channels[0]?.id || "";
  const more = channels.length > 1 ? ` and ${channels.length - 1} more` : "";
  return channels.length ? `Unread in ${first}${more}.${threadNote}` : `No channels unread.${threadNote}`;
}

function sanitizeOneLine(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function missingField(field, message) {
  return {
    ok: false,
    status: "missing_field",
    action: "slack_missing_field",
    field,
    message,
    answer_text: message,
  };
}

function toBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return Boolean(value);
}

function clampInteger(value, min, max, fallback = min) {
  const number = Number.parseInt(value, 10);
  if (Number.isNaN(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function parseMaybeJson(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function truncateUtf8(value, maxBytes) {
  const text = String(value || "");
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return { value: text, truncated: false };
  }
  return {
    value: Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8"),
    truncated: true,
  };
}

function redact(value) {
  return String(value || "")
    .replace(/xox[bp]-[A-Za-z0-9-]+/g, "xox[bp]-[redacted]")
    .replace(/"access_token"\s*:\s*"[^"]+"/gi, '"access_token":"[redacted]"')
    .replace(/"refresh_token"\s*:\s*"[^"]+"/gi, '"refresh_token":"[redacted]"');
}

function normalizeString(value, fallback = "") {
  const normalized = String(value ?? "").trim();
  return normalized || fallback;
}

