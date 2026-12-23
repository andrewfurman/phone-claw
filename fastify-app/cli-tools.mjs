import { execFile } from "node:child_process";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { htmlToText } from "html-to-text";
import {
  analyzeImagesWithGateway,
  DEFAULT_VISION_MODEL,
  resolveVisionGatewayConfig,
} from "./ai-gateway-vision.mjs";

const DEFAULT_TIMEOUT_MS = 25_000;
const DEFAULT_MAX_BUFFER_BYTES = 1_000_000;
const DEFAULT_MAX_RAW_BYTES = 200_000;
const MAX_RAW_BYTES = 750_000;
const MAX_LIST_RESULTS = 50;
const DEFAULT_GITHUB_REPO_LIST_LIMIT = 20;
const MAX_GITHUB_REPO_LIST_RESULTS = 50;
const MAX_EMAIL_LIST_PAGES = 200;
const DEFAULT_EMAIL_LIST_MAX_ITEMS = 200;
const MAX_EMAIL_LIST_ITEMS = 1_000;
const DEFAULT_EMAIL_READ_BODY_CHARS = 8_000;
const MAX_EMAIL_READ_BODY_CHARS = 40_000;
const DEFAULT_EMAIL_IMAGE_MAX_IMAGES = 12;
const MAX_EMAIL_IMAGE_MAX_IMAGES = 30;
const DEFAULT_EMAIL_IMAGE_MAX_BYTES = 250_000;
const MAX_EMAIL_IMAGE_MAX_BYTES = 1_000_000;
const DEFAULT_EMAIL_IMAGE_MAX_ORIGINAL_BYTES = 2_000_000;
const MAX_EMAIL_IMAGE_MAX_ORIGINAL_BYTES = 5_000_000;
const DEFAULT_EMAIL_IMAGE_INSPECT_MAX_IMAGES = 3;
const MAX_EMAIL_IMAGE_INSPECT_MAX_IMAGES = 5;
const DEFAULT_EMAIL_IMAGE_INSPECT_PROMPT =
  "Describe this email image briefly and extract any readable text (OCR). Prefer exact wording for signs, screenshots, codes, amounts, and labels.";
const DEFAULT_IMAGE_INSPECT_PROMPT =
  "Describe this image briefly and extract any readable text (OCR). Prefer exact wording for signs, screenshots, codes, amounts, and labels.";
const DEFAULT_HIMALAYA_SEND_TIMEOUT_MS = 8_000;
const DEFAULT_FORWARD_MAX_ORIGINAL_BYTES = 600_000;
const MAX_FORWARD_ORIGINAL_BYTES = 1_500_000;
const DEFAULT_URL_FETCH_BODY_CHARS = 12_000;
const MAX_URL_FETCH_BODY_CHARS = 80_000;
const DEFAULT_URL_FETCH_BYTES = 1_500_000;
const MAX_URL_FETCH_BYTES = 3_000_000;
const DEFAULT_URL_FETCH_TIMEOUT_MS = 12_000;
const MAX_URL_FETCH_TIMEOUT_MS = 25_000;
const DEFAULT_PUBLIC_IMAGE_MAX_BYTES = DEFAULT_EMAIL_IMAGE_MAX_BYTES;
const MAX_PUBLIC_IMAGE_MAX_BYTES = MAX_EMAIL_IMAGE_MAX_BYTES;
const DEFAULT_PUBLIC_IMAGE_TIMEOUT_MS = DEFAULT_URL_FETCH_TIMEOUT_MS;
const MAX_PUBLIC_IMAGE_TIMEOUT_MS = MAX_URL_FETCH_TIMEOUT_MS;
const MAX_URL_REDIRECTS = 5;
const MAX_CLI_ARGUMENT_BYTES = 60_000;

export async function himalayaEmailList({
  query = "",
  folder = "INBOX",
  account,
  page = 1,
  pageSize = 10,
  allPages = false,
  maxPages = MAX_EMAIL_LIST_PAGES,
  maxItems = DEFAULT_EMAIL_LIST_MAX_ITEMS,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
} = {}) {
  const normalizedFolder = normalizeString(folder, "INBOX");
  const normalizedQuery = normalizeString(query);
  const shouldFetchAllPages = toBoolean(allPages);
  const normalizedPage = clampInteger(page, 1, 100, 1);
  const normalizedPageSize = clampInteger(
    pageSize,
    1,
    MAX_LIST_RESULTS,
    shouldFetchAllPages ? MAX_LIST_RESULTS : 10
  );
  const normalizedMaxPages = clampInteger(maxPages, 1, MAX_EMAIL_LIST_PAGES, MAX_EMAIL_LIST_PAGES);
  const normalizedMaxItems = clampInteger(
    maxItems,
    1,
    MAX_EMAIL_LIST_ITEMS,
    DEFAULT_EMAIL_LIST_MAX_ITEMS
  );

  if (shouldFetchAllPages) {
    return himalayaEmailListAllPages({
      query: normalizedQuery,
      folder: normalizedFolder,
      account,
      pageSize: normalizedPageSize,
      maxPages: normalizedMaxPages,
      maxItems: normalizedMaxItems,
      maxRawBytes,
    });
  }

  const result = await runHimalayaEnvelopeListPage({
    query: normalizedQuery,
    folder: normalizedFolder,
    account,
    page: normalizedPage,
    pageSize: normalizedPageSize,
    maxRawBytes,
  });

  const envelopes = Array.isArray(result.parsed_json)
    ? result.parsed_json.map(compactEnvelope)
    : [];
  const exact = normalizedPage === 1 && envelopes.length < normalizedPageSize;

  return {
    ...compactCliResult(result),
    command: "himalaya envelope list",
    folder: normalizedFolder,
    query: normalizedQuery,
    all_pages: false,
    page: normalizedPage,
    page_size: normalizedPageSize,
    returned_count: envelopes.length,
    total_count: exact ? envelopes.length : null,
    pages_scanned: 1,
    max_items: null,
    has_more: exact ? false : null,
    complete: exact,
    exact,
    capped: false,
    items: envelopes,
    answer_text: result.ok
      ? formatEmailListAnswer(envelopes, normalizedFolder, {
          page: normalizedPage,
          pageSize: normalizedPageSize,
          allPages: false,
          exact,
        })
      : result.answer_text,
  };
}

export async function himalayaEmailRead({
  id,
  folder = "INBOX",
  account,
  includeHeaders = true,
  markSeen = false,
  includeRaw = false,
  maxBodyChars = DEFAULT_EMAIL_READ_BODY_CHARS,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
} = {}) {
  const messageId = normalizeString(id);
  if (!messageId) {
    return missingField("id", "A Himalaya envelope id is required.");
  }

  const args = [
    "-o",
    "json",
    "message",
    "read",
    "--folder",
    normalizeString(folder, "INBOX"),
  ];

  if (!toBoolean(markSeen)) args.push("--preview");
  if (!toBoolean(includeHeaders, true)) args.push("--no-headers");
  if (account) args.push("--account", normalizeString(account));
  args.push(messageId);

  const result = await runCli({
    command: process.env.HIMALAYA_BIN || "himalaya",
    args,
    maxRawBytes,
  });

  if (!result.ok) {
    return {
      ...compactCliResult(result),
      command: "himalaya message read",
      folder: normalizeString(folder, "INBOX"),
      id: messageId,
      answer_text: result.answer_text,
    };
  }

  const compactMessage = compactEmailReadResult({
    rawMessage: normalizeHimalayaReadOutput(result),
    includeHeaders,
    maxBodyChars,
  });

  // Parse any inline or MIME-attached `.ics` / `text/calendar` invites so Teams/Outlook
  // calendar invitations sent to Gmail expose their dates/times cleanly.
  let calendarInvites = extractIcsCalendarInvites(normalizeHimalayaReadOutput(result));
  if (
    calendarInvites.length === 0 &&
    looksLikeCalendarInviteEmail(compactMessage)
  ) {
    try {
      const exported = await exportHimalayaRawMessage({
        id: messageId,
        folder: normalizeString(folder, "INBOX"),
        account,
        maxOriginalBytes: 512 * 1024,
      });
      if (exported?.ok && exported.rawMessage) {
        calendarInvites = extractIcsCalendarInvites(exported.rawMessage);
      }
    } catch {
      // Best-effort only; never fail email read if raw MIME export fails.
    }
  }

  const baseAnswer = formatEmailReadAnswer(compactMessage);
  const calendarSuffix = calendarInvites.length
    ? ` Calendar invite: ${calendarInvites
        .slice(0, 2)
        .map(inv =>
          [inv.summary || "Meeting", inv.start ? `starts ${inv.start}` : "", inv.end ? `ends ${inv.end}` : "", inv.location ? `at ${inv.location}` : ""]
            .filter(Boolean)
            .join(", ")
        )
        .join("; ")}.`
    : "";

  return {
    ...compactCliResult(result),
    command: "himalaya message read",
    folder: normalizeString(folder, "INBOX"),
    id: messageId,
    ...compactMessage,
    ...(calendarInvites.length ? { calendar_invites: calendarInvites } : {}),
    raw_json: toBoolean(includeRaw) ? result.raw_json : "",
    raw_truncated: toBoolean(includeRaw) ? result.raw_truncated : false,
    answer_text: `${baseAnswer}${calendarSuffix}`,
  };
}

function looksLikeCalendarInviteEmail(compactMessage) {
  const haystack = [
    compactMessage?.subject || "",
    compactMessage?.body_text || "",
    compactMessage?.body_preview || "",
  ].join("\n");
  return /\b(invite|invitation|teams|microsoft teams|zoom|webex|google meet|meeting id|calendar|\.ics)\b/i.test(
    haystack
  );
}

export function extractIcsCalendarInvites(rawText) {
  const source = String(rawText || "");
  if (!source) return [];
  const blobs = [];

  // 1. Direct VCALENDAR / VEVENT text
  if (/BEGIN:VEVENT/i.test(source)) {
    blobs.push(source);
  }

  // 2. Base64 or quoted-printable `text/calendar` MIME parts
  const mimePartRe = /Content-Type:\s*text\/calendar[^\r\n]*(?:\r?\n[ \t]+[^\r\n]*)*([\s\S]*?)(?:\r?\n--[^\r\n]+|$)/gi;
  let match;
  while ((match = mimePartRe.exec(source)) !== null) {
    const part = match[0];
    const sep = part.search(/\r?\n\r?\n/);
    if (sep === -1) continue;
    const headers = part.slice(0, sep);
    const body = part.slice(sep).trim();
    if (/Content-Transfer-Encoding:\s*base64/i.test(headers)) {
      try {
        const decoded = Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
        if (/BEGIN:VEVENT/i.test(decoded)) blobs.push(decoded);
      } catch {
        // ignore malformed base64
      }
    } else if (/Content-Transfer-Encoding:\s*quoted-printable/i.test(headers)) {
      const decoded = body
        .replace(/=\r?\n/g, "")
        .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
      if (/BEGIN:VEVENT/i.test(decoded)) blobs.push(decoded);
    } else if (/BEGIN:VEVENT/i.test(body)) {
      blobs.push(body);
    }
  }

  const invites = [];
  const seen = new Set();
  for (const blob of blobs) {
    // Unfold RFC 5545 continuation lines (CRLF + single space/tab)
    const unfolded = blob.replace(/\r?\n[ \t]/g, "");
    const methodMatch = unfolded.match(/^METHOD:([^\r\n]+)/im);
    const method = methodMatch ? methodMatch[1].trim() : null;
    const eventRe = /BEGIN:VEVENT([\s\S]*?)END:VEVENT/gi;
    let evMatch;
    while ((evMatch = eventRe.exec(unfolded)) !== null) {
      const block = evMatch[1];
      const getProp = (name) => {
        const re = new RegExp(`^${name}(?:;[^:\\r\\n]*)?:([^\\r\\n]+)`, "im");
        const m = block.match(re);
        return m ? m[1].trim().replace(/\\n/g, " ").replace(/\\,/g, ",").replace(/\\;/g, ";") : "";
      };
      const getPropWithTz = (name) => {
        const re = new RegExp(`^${name}(?:;([^:\\r\\n]*))?:([^\\r\\n]+)`, "im");
        const m = block.match(re);
        if (!m) return "";
        const params = m[1] || "";
        const val = m[2].trim();
        const tzMatch = params.match(/TZID=([^;]+)/i);
        const formatted = formatIcsDateTime(val);
        return tzMatch ? `${formatted} (${tzMatch[1].replace(/^"|"$/g, "")})` : formatted;
      };
      const uid = getProp("UID");
      const summary = getProp("SUMMARY");
      const start = getPropWithTz("DTSTART");
      const end = getPropWithTz("DTEND");
      const location = getProp("LOCATION");
      const organizer = getProp("ORGANIZER").replace(/^mailto:/i, "");
      const status = getProp("STATUS");
      const key = `${uid}|${summary}|${start}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (summary || start || end) {
        invites.push({
          ...(uid ? { uid } : {}),
          ...(method ? { method } : {}),
          summary: summary || null,
          start: start || null,
          end: end || null,
          location: location || null,
          organizer: organizer || null,
          status: status || null,
        });
      }
    }
  }
  return invites;
}

function formatIcsDateTime(val) {
  const m = String(val || "").match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return val;
  const [, y, mo, d, h, mi, s, z] = m;
  if (!h) return `${y}-${mo}-${d}`;
  return `${y}-${mo}-${d}T${h}:${mi}:${s}${z || ""}`;
}

export async function himalayaEmailImages({
  id,
  folder = "INBOX",
  account,
  includeEmbedded = true,
  includeAttachments = true,
  includeData = false,
  maxImages = DEFAULT_EMAIL_IMAGE_MAX_IMAGES,
  maxImageBytes = DEFAULT_EMAIL_IMAGE_MAX_BYTES,
  maxOriginalBytes = DEFAULT_EMAIL_IMAGE_MAX_ORIGINAL_BYTES,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
} = {}) {
  const messageId = normalizeString(id);
  const sourceFolder = normalizeString(folder, "INBOX");
  if (!messageId) {
    return missingField("id", "A Himalaya envelope id is required.");
  }

  const boundedMaxImages = clampInteger(
    maxImages,
    1,
    MAX_EMAIL_IMAGE_MAX_IMAGES,
    DEFAULT_EMAIL_IMAGE_MAX_IMAGES
  );
  const boundedMaxImageBytes = clampInteger(
    maxImageBytes,
    1_000,
    MAX_EMAIL_IMAGE_MAX_BYTES,
    DEFAULT_EMAIL_IMAGE_MAX_BYTES
  );
  const boundedMaxOriginalBytes = clampInteger(
    maxOriginalBytes,
    20_000,
    MAX_EMAIL_IMAGE_MAX_ORIGINAL_BYTES,
    DEFAULT_EMAIL_IMAGE_MAX_ORIGINAL_BYTES
  );

  const originalExport = await exportHimalayaRawMessage({
    id: messageId,
    folder: sourceFolder,
    account,
    maxOriginalBytes: boundedMaxOriginalBytes,
    maxRawBytes,
  });
  if (!originalExport.ok) return originalExport;

  const rawMessage = originalExport.raw_message_buffer.toString("latin1");
  const inspection = inspectEmailImagesFromRawMessage(rawMessage, {
    includeEmbedded: toBoolean(includeEmbedded, true),
    includeAttachments: toBoolean(includeAttachments, true),
    includeData: toBoolean(includeData),
    maxImages: boundedMaxImages,
    maxImageBytes: boundedMaxImageBytes,
  });

  return {
    ...compactCliResult(originalExport),
    ok: true,
    status: "ok",
    command: "himalaya message export",
    id: messageId,
    folder: sourceFolder,
    message_size_bytes: originalExport.size_bytes,
    include_embedded: toBoolean(includeEmbedded, true),
    include_attachments: toBoolean(includeAttachments, true),
    include_data: toBoolean(includeData),
    max_images: boundedMaxImages,
    max_image_bytes: boundedMaxImageBytes,
    returned_count: inspection.images.length,
    html_image_count: inspection.html_images.length,
    has_more: inspection.has_more,
    images: inspection.images,
    html_images: inspection.html_images,
    answer_text: formatEmailImagesAnswer(inspection.images, inspection.html_images),
  };
}


export async function phoneclawImageInspect({
  id,
  envelopeId,
  envelope_id,
  url,
  href,
  folder = "INBOX",
  account,
  imageIndex,
  imageId,
  cid,
  prompt,
  maxImages = DEFAULT_EMAIL_IMAGE_INSPECT_MAX_IMAGES,
  maxImageBytes = DEFAULT_EMAIL_IMAGE_MAX_BYTES,
  maxOriginalBytes = DEFAULT_EMAIL_IMAGE_MAX_ORIGINAL_BYTES,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
  timeoutMs = DEFAULT_PUBLIC_IMAGE_TIMEOUT_MS,
  visionAnalyze = analyzeImagesWithGateway,
  emailImagesFn = himalayaEmailImages,
  fetchImpl = globalThis.fetch,
} = {}) {
  const messageId = normalizeString(id || envelopeId || envelope_id);
  const imageUrl = normalizeString(url || href);
  const hasEmail = Boolean(messageId);
  const hasUrl = Boolean(imageUrl);

  if (hasEmail === hasUrl) {
    return {
      ok: false,
      status: "invalid_arguments",
      command: "image inspect",
      message:
        "Provide exactly one source: email id/envelope_id, or a public https url.",
      answer_text:
        "Provide exactly one source: an email id, or a public https image URL.",
    };
  }

  if (hasUrl) {
    return inspectPublicImageUrl({
      url: imageUrl,
      prompt,
      maxImageBytes,
      timeoutMs,
      visionAnalyze,
      fetchImpl,
      commandName: "image inspect",
    });
  }

  return inspectEmailImagesWithVision({
    id: messageId,
    folder,
    account,
    imageIndex,
    imageId,
    cid,
    prompt,
    maxImages,
    maxImageBytes,
    maxOriginalBytes,
    maxRawBytes,
    visionAnalyze,
    emailImagesFn,
    commandName: "image inspect",
  });
}

export async function himalayaEmailImageInspect({
  id,
  folder = "INBOX",
  account,
  imageIndex,
  imageId,
  cid,
  prompt,
  maxImages = DEFAULT_EMAIL_IMAGE_INSPECT_MAX_IMAGES,
  maxImageBytes = DEFAULT_EMAIL_IMAGE_MAX_BYTES,
  maxOriginalBytes = DEFAULT_EMAIL_IMAGE_MAX_ORIGINAL_BYTES,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
  visionAnalyze = analyzeImagesWithGateway,
  emailImagesFn = himalayaEmailImages,
} = {}) {
  // Compat alias: keep the email-only command working for existing prompt/docs.
  return inspectEmailImagesWithVision({
    id,
    folder,
    account,
    imageIndex,
    imageId,
    cid,
    prompt,
    maxImages,
    maxImageBytes,
    maxOriginalBytes,
    maxRawBytes,
    visionAnalyze,
    emailImagesFn,
    commandName: "himalaya email-image-inspect",
  });
}

async function inspectEmailImagesWithVision({
  id,
  folder = "INBOX",
  account,
  imageIndex,
  imageId,
  cid,
  prompt,
  maxImages = DEFAULT_EMAIL_IMAGE_INSPECT_MAX_IMAGES,
  maxImageBytes = DEFAULT_EMAIL_IMAGE_MAX_BYTES,
  maxOriginalBytes = DEFAULT_EMAIL_IMAGE_MAX_ORIGINAL_BYTES,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
  visionAnalyze = analyzeImagesWithGateway,
  emailImagesFn = himalayaEmailImages,
  commandName = "image inspect",
} = {}) {
  const messageId = normalizeString(id);
  const sourceFolder = normalizeString(folder, "INBOX");
  if (!messageId) {
    return missingField("id", "A Himalaya envelope id is required.");
  }

  const gateway = resolveVisionGatewayConfig();
  if (!gateway.configured) {
    return {
      ok: false,
      status: "ai_gateway_not_configured",
      command: commandName,
      id: messageId,
      folder: sourceFolder,
      model: gateway.model,
      message:
        "AI gateway not configured. Set AI_GATEWAY_API_KEY on the bridge and restart phoneclaw-bridge.",
      answer_text:
        "AI gateway not configured. Set AI_GATEWAY_API_KEY on the bridge and restart phoneclaw-bridge.",
    };
  }

  const requestedMaxImages = clampInteger(
    maxImages,
    1,
    MAX_EMAIL_IMAGE_INSPECT_MAX_IMAGES,
    DEFAULT_EMAIL_IMAGE_INSPECT_MAX_IMAGES
  );
  // Pull enough metadata+bytes to resolve 0-based image_index / cid selection.
  const extractionMaxImages = clampInteger(
    Math.max(
      requestedMaxImages,
      Number.isInteger(Number(imageIndex)) ? Number(imageIndex) + 1 : 0,
      8
    ),
    1,
    MAX_EMAIL_IMAGE_MAX_IMAGES,
    8
  );

  const extraction = await emailImagesFn({
    id: messageId,
    folder: sourceFolder,
    account,
    includeEmbedded: true,
    includeAttachments: true,
    includeData: true,
    maxImages: extractionMaxImages,
    maxImageBytes,
    maxOriginalBytes,
    maxRawBytes,
  });
  if (!extraction.ok) return extraction;

  const selected = selectEmailImagesForInspect(extraction.images || [], {
    imageIndex,
    imageId,
    cid,
    maxImages: requestedMaxImages,
  });
  if (!selected.ok) {
    return {
      ok: false,
      status: selected.status,
      command: commandName,
      id: messageId,
      folder: sourceFolder,
      message: selected.message,
      answer_text: selected.message,
      available_count: extraction.returned_count,
      images: (extraction.images || []).map((image) => stripImageData(image)),
    };
  }

  const analysisPrompt = normalizeString(
    prompt,
    commandName === "himalaya email-image-inspect"
      ? DEFAULT_EMAIL_IMAGE_INSPECT_PROMPT
      : DEFAULT_IMAGE_INSPECT_PROMPT
  );
  const vision = await visionAnalyze({
    prompt: analysisPrompt,
    images: selected.images.map((image) => ({
      media_type: image.media_type,
      data_base64: image.data_base64,
      filename: image.filename,
      index: image.index,
      content_id: image.content_id,
    })),
  });
  if (!vision.ok) {
    return {
      ok: false,
      status: vision.status || "ai_gateway_error",
      command: commandName,
      id: messageId,
      folder: sourceFolder,
      model: vision.model || gateway.model,
      message: vision.message || "Vision analysis failed.",
      answer_text: vision.message || "Vision analysis failed.",
      inspected_count: selected.images.length,
      images: selected.images.map((image) => stripImageData(image)),
    };
  }

  const inspected = selected.images.map((image) => ({
    ...stripImageData(image),
    description: vision.description,
    ocr_text: vision.ocr_text,
  }));

  const answerText =
    normalizeString(vision.answer_text) ||
    normalizeString(vision.description) ||
    "I inspected the selected email image.";

  return {
    ...compactCliResult(extraction),
    ok: true,
    status: "ok",
    command: commandName,
    id: messageId,
    folder: sourceFolder,
    source: "email",
    model: vision.model || gateway.model,
    prompt: analysisPrompt,
    inspected_count: inspected.length,
    available_count: extraction.returned_count,
    has_more: extraction.has_more,
    description: vision.description || "",
    ocr_text: vision.ocr_text || "",
    images: inspected,
    usage: vision.usage || null,
    answer_text: answerText,
  };
}

async function inspectPublicImageUrl({
  url,
  prompt,
  maxImageBytes = DEFAULT_PUBLIC_IMAGE_MAX_BYTES,
  timeoutMs = DEFAULT_PUBLIC_IMAGE_TIMEOUT_MS,
  visionAnalyze = analyzeImagesWithGateway,
  fetchImpl = globalThis.fetch,
  commandName = "image inspect",
} = {}) {
  const gateway = resolveVisionGatewayConfig();
  if (!gateway.configured) {
    return {
      ok: false,
      status: "ai_gateway_not_configured",
      command: commandName,
      url,
      model: gateway.model,
      message:
        "AI gateway not configured. Set AI_GATEWAY_API_KEY on the bridge and restart phoneclaw-bridge.",
      answer_text:
        "AI gateway not configured. Set AI_GATEWAY_API_KEY on the bridge and restart phoneclaw-bridge.",
    };
  }

  const fetched = await fetchPublicImageBytes({
    url,
    maxImageBytes,
    timeoutMs,
    fetchImpl,
  });
  if (!fetched.ok) {
    return {
      ...fetched,
      command: commandName,
    };
  }

  const analysisPrompt = normalizeString(prompt, DEFAULT_IMAGE_INSPECT_PROMPT);
  const vision = await visionAnalyze({
    prompt: analysisPrompt,
    images: [
      {
        media_type: fetched.media_type,
        data_base64: fetched.data_base64,
        filename: fetched.filename,
        source_url: fetched.final_url || fetched.url,
      },
    ],
  });
  if (!vision.ok) {
    return {
      ok: false,
      status: vision.status || "ai_gateway_error",
      command: commandName,
      url: fetched.url,
      final_url: fetched.final_url,
      model: vision.model || gateway.model,
      message: vision.message || "Vision analysis failed.",
      answer_text: vision.message || "Vision analysis failed.",
      inspected_count: 1,
      images: [
        {
          index: 0,
          filename: fetched.filename,
          media_type: fetched.media_type,
          byte_length: fetched.byte_length,
          source_url: fetched.final_url || fetched.url,
          data_base64: "",
          returned_data_bytes: 0,
        },
      ],
    };
  }

  const answerText =
    normalizeString(vision.answer_text) ||
    normalizeString(vision.description) ||
    "I inspected the image URL.";

  return {
    ok: true,
    status: "ok",
    command: commandName,
    source: "url",
    url: fetched.url,
    final_url: fetched.final_url,
    model: vision.model || gateway.model,
    prompt: analysisPrompt,
    inspected_count: 1,
    description: vision.description || "",
    ocr_text: vision.ocr_text || "",
    images: [
      {
        index: 0,
        filename: fetched.filename,
        media_type: fetched.media_type,
        byte_length: fetched.byte_length,
        source_url: fetched.final_url || fetched.url,
        description: vision.description || "",
        ocr_text: vision.ocr_text || "",
        data_base64: "",
        returned_data_bytes: 0,
      },
    ],
    usage: vision.usage || null,
    answer_text: answerText,
  };
}

async function fetchPublicImageBytes({
  url,
  maxImageBytes = DEFAULT_PUBLIC_IMAGE_MAX_BYTES,
  timeoutMs = DEFAULT_PUBLIC_IMAGE_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
} = {}) {
  const requestedUrl = normalizeString(url);
  if (!requestedUrl) {
    return missingField("url", "A public https image URL is required.");
  }
  if (typeof fetchImpl !== "function") {
    return {
      ok: false,
      status: "fetch_unavailable",
      url: requestedUrl,
      message: "Fetch is unavailable in this runtime.",
      answer_text: "Fetch is unavailable in this runtime.",
    };
  }

  const maxBytes = clampInteger(
    maxImageBytes,
    1_000,
    MAX_PUBLIC_IMAGE_MAX_BYTES,
    DEFAULT_PUBLIC_IMAGE_MAX_BYTES
  );
  const timeout = clampInteger(
    timeoutMs,
    1_000,
    MAX_PUBLIC_IMAGE_TIMEOUT_MS,
    DEFAULT_PUBLIC_IMAGE_TIMEOUT_MS
  );

  const visited = [];
  let currentUrl = requestedUrl;
  let response = null;
  let responseBuffer = Buffer.alloc(0);
  let responseTruncated = false;

  for (let redirectCount = 0; redirectCount <= MAX_URL_REDIRECTS; redirectCount += 1) {
    const safety = await validatePublicHttpsImageUrl(currentUrl);
    if (!safety.ok) return safety;

    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), timeout);
    try {
      response = await fetchImpl(safety.url, {
        method: "GET",
        redirect: "manual",
        signal: abortController.signal,
        headers: {
          accept: "image/*,*/*;q=0.1",
          "user-agent": "phone-claw-image-inspect/1.0",
        },
      });
    } catch (error) {
      return {
        ok: false,
        status: error?.name === "AbortError" ? "url_fetch_timeout" : "url_fetch_failed",
        url: requestedUrl,
        final_url: currentUrl,
        message: error?.message || "Image URL fetch failed.",
        answer_text:
          error?.name === "AbortError"
            ? "The image URL fetch timed out."
            : "The image URL fetch failed.",
      };
    } finally {
      clearTimeout(timer);
    }

    visited.push({
      url: currentUrl,
      status_code: response.status,
      method: "GET",
    });

    if (isRedirectStatus(response.status)) {
      const location = response.headers.get("location") || "";
      if (!location) break;
      if (redirectCount >= MAX_URL_REDIRECTS) {
        return {
          ok: false,
          status: "too_many_redirects",
          url: requestedUrl,
          final_url: currentUrl,
          redirects: visited,
          message: "The image URL fetch stopped after too many redirects.",
          answer_text: "The image URL fetch stopped after too many redirects.",
        };
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    const body = await readResponseBuffer(response, maxBytes);
    responseBuffer = body.buffer;
    responseTruncated = body.truncated;
    break;
  }

  if (!response) {
    return {
      ok: false,
      status: "url_fetch_failed",
      url: requestedUrl,
      message: "The image URL fetch failed.",
      answer_text: "The image URL fetch failed.",
    };
  }

  if (!(response.status >= 200 && response.status < 300)) {
    return {
      ok: false,
      status: "http_error",
      url: requestedUrl,
      final_url: currentUrl,
      status_code: response.status,
      redirects: visited,
      message: `Image URL returned HTTP ${response.status}.`,
      answer_text: `The image URL returned HTTP ${response.status}.`,
    };
  }

  if (responseTruncated || responseBuffer.byteLength === 0) {
    return {
      ok: false,
      status: responseTruncated ? "image_too_large" : "no_images",
      url: requestedUrl,
      final_url: currentUrl,
      max_image_bytes: maxBytes,
      message: responseTruncated
        ? `The image exceeds the ${maxBytes} byte limit.`
        : "The image URL returned an empty body.",
      answer_text: responseTruncated
        ? "That image is too large to inspect."
        : "That image URL returned no image bytes.",
    };
  }

  const contentTypeHeader = response.headers.get("content-type") || "";
  const contentType = parseContentType(contentTypeHeader);
  const mediaType = normalizeImageMediaType(
    contentType.value,
    responseBuffer,
    currentUrl
  );
  if (!mediaType) {
    return {
      ok: false,
      status: "unsupported_content_type",
      url: requestedUrl,
      final_url: currentUrl,
      content_type: contentTypeHeader,
      message: "Only image/* responses are supported for image inspect.",
      answer_text: "That URL did not return an image content type.",
    };
  }

  let filename = "";
  try {
    const pathname = new URL(currentUrl).pathname || "";
    filename = decodeURIComponent(pathname.split("/").filter(Boolean).pop() || "");
  } catch {
    filename = "";
  }

  return {
    ok: true,
    status: "ok",
    url: requestedUrl,
    final_url: currentUrl,
    media_type: mediaType,
    byte_length: responseBuffer.byteLength,
    filename: filename || `image.${mediaType.split("/")[1] || "bin"}`,
    data_base64: responseBuffer.toString("base64"),
    redirects: visited,
  };
}

async function validatePublicHttpsImageUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value || ""));
  } catch {
    return {
      ok: false,
      status: "invalid_url",
      message: "The URL is invalid.",
      answer_text: "That URL is invalid.",
    };
  }
  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      status: "unsupported_url_protocol",
      url: value,
      message: "Only https image URLs are supported.",
      answer_text: "Only https image URLs are supported.",
    };
  }
  return validatePublicHttpUrl(value);
}

function normalizeImageMediaType(contentType, buffer, url) {
  const raw = String(contentType || "").trim().toLowerCase().split(";")[0];
  if (raw.startsWith("image/") && raw !== "image/*") return raw;
  // Fall back to magic bytes / extension when servers omit or use generic types.
  if (buffer?.length >= 3) {
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return "image/jpeg";
    }
    if (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    ) {
      return "image/png";
    }
    if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) {
      return "image/gif";
    }
    if (
      buffer[0] === 0x52 &&
      buffer[1] === 0x49 &&
      buffer[2] === 0x46 &&
      buffer[3] === 0x46
    ) {
      return "image/webp";
    }
  }
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    if (pathname.endsWith(".png")) return "image/png";
    if (pathname.endsWith(".jpg") || pathname.endsWith(".jpeg")) return "image/jpeg";
    if (pathname.endsWith(".gif")) return "image/gif";
    if (pathname.endsWith(".webp")) return "image/webp";
    if (pathname.endsWith(".svg")) return "image/svg+xml";
  } catch {
    // ignore
  }
  if (raw.startsWith("image/")) return raw === "image/*" ? "image/png" : raw;
  return "";
}

function stripImageData(image = {}) {
  const { data_base64, ...rest } = image;
  return {
    ...rest,
    data_base64: "",
    returned_data_bytes: 0,
  };
}

function selectEmailImagesForInspect(images, { imageIndex, imageId, cid, maxImages }) {
  const list = Array.isArray(images) ? images : [];
  if (list.length === 0) {
    return {
      ok: false,
      status: "no_images",
      message: "That email has no embedded images or image attachments to inspect.",
    };
  }

  const contentKey = normalizeString(imageId || cid).replace(/^<|>$/g, "").toLowerCase();
  if (contentKey) {
    const match = list.find((image) => {
      const contentId = normalizeString(image.content_id).replace(/^<|>$/g, "").toLowerCase();
      return contentId && contentId === contentKey;
    });
    if (!match) {
      return {
        ok: false,
        status: "image_not_found",
        message: `No email image matched content id ${contentKey}.`,
      };
    }
    if (!normalizeString(match.data_base64)) {
      return {
        ok: false,
        status: "image_data_unavailable",
        message: "The selected email image could not be decoded for vision analysis.",
      };
    }
    return { ok: true, images: [match] };
  }

  if (imageIndex !== undefined && imageIndex !== null && imageIndex !== "") {
    const index = Number.parseInt(imageIndex, 10);
    if (!Number.isInteger(index) || index < 0) {
      return {
        ok: false,
        status: "invalid_image_index",
        message: "image_index must be a non-negative integer (0-based).",
      };
    }
    const match = list[index];
    if (!match) {
      return {
        ok: false,
        status: "image_not_found",
        message: `No email image at image_index ${index}. This email has ${list.length} available image(s).`,
      };
    }
    if (!normalizeString(match.data_base64)) {
      return {
        ok: false,
        status: "image_data_unavailable",
        message: "The selected email image could not be decoded for vision analysis.",
      };
    }
    return { ok: true, images: [match] };
  }

  const bounded = list
    .filter((image) => normalizeString(image.data_base64))
    .slice(0, maxImages);
  if (bounded.length === 0) {
    return {
      ok: false,
      status: "image_data_unavailable",
      message: "Email image bytes were unavailable for vision analysis.",
    };
  }
  return { ok: true, images: bounded };
}

export function inspectEmailImagesFromRawMessage(rawMessage, {
  includeEmbedded = true,
  includeAttachments = true,
  includeData = false,
  maxImages = DEFAULT_EMAIL_IMAGE_MAX_IMAGES,
  maxImageBytes = DEFAULT_EMAIL_IMAGE_MAX_BYTES,
} = {}) {
  const root = parseMimeEntity(String(rawMessage || ""));
  const normalizedIncludeEmbedded = toBoolean(includeEmbedded, true);
  const normalizedIncludeAttachments = toBoolean(includeAttachments, true);
  const boundedMaxImages = clampInteger(
    maxImages,
    1,
    MAX_EMAIL_IMAGE_MAX_IMAGES,
    DEFAULT_EMAIL_IMAGE_MAX_IMAGES
  );
  const boundedMaxImageBytes = clampInteger(
    maxImageBytes,
    1_000,
    MAX_EMAIL_IMAGE_MAX_BYTES,
    DEFAULT_EMAIL_IMAGE_MAX_BYTES
  );
  const images = collectEmailImageParts(root, {
    includeEmbedded: normalizedIncludeEmbedded,
    includeAttachments: normalizedIncludeAttachments,
    includeData: toBoolean(includeData),
    maxImages: boundedMaxImages,
    maxImageBytes: boundedMaxImageBytes,
  });
  const htmlPart = findMimePart(root, "text/html");
  const html = htmlPart ? decodeMimePartBody(htmlPart) : "";
  const htmlImages = extractHtmlImageReferences(html, images);
  const totalImageCount = countEmailImageParts(root, {
    includeEmbedded: normalizedIncludeEmbedded,
    includeAttachments: normalizedIncludeAttachments,
  });

  return {
    images,
    html_images: htmlImages,
    has_more: totalImageCount > images.length,
    total_image_count: totalImageCount,
  };
}

export async function urlFetch({
  url,
  method = "GET",
  purpose = "read_page",
  confirmed = false,
  followRedirects = true,
  includeHtml = false,
  maxBodyChars = DEFAULT_URL_FETCH_BODY_CHARS,
  maxResponseBytes = DEFAULT_URL_FETCH_BYTES,
  timeoutMs = DEFAULT_URL_FETCH_TIMEOUT_MS,
  form,
  formData,
  body,
  contentType,
  headers,
  cookies,
  csrfToken,
  csrfField = "_csrf",
  extractCsrf = false,
} = {}) {
  const requestedUrl = normalizeString(url);
  if (!requestedUrl) {
    return missingField("url", "A URL is required.");
  }

  const normalizedMethod = normalizeString(method, "GET").toUpperCase();
  if (!["GET", "HEAD", "POST"].includes(normalizedMethod)) {
    return {
      ok: false,
      status: "unsupported_method",
      method: normalizedMethod,
      message: "Only GET, HEAD, and POST URL fetches are supported.",
      answer_text: "Only GET, HEAD, and POST URL fetches are supported.",
    };
  }

  const normalizedPurpose = normalizeEnum(
    purpose,
    ["read_page", "verify", "unsubscribe", "submit_form"],
    normalizedMethod === "POST" ? "submit_form" : "read_page"
  );
  const parsedSafety = await validatePublicHttpUrl(requestedUrl);
  if (!parsedSafety.ok) return parsedSafety;

  const needsConfirmation = urlFetchNeedsConfirmation(
    parsedSafety.url,
    normalizedPurpose,
    normalizedMethod
  );
  if (needsConfirmation && !toBoolean(confirmed)) {
    return confirmationRequired(
      normalizedMethod === "POST"
        ? "Confirm that Andrew wants to submit this HTTP POST. It may change account preferences, unsubscribe, or submit a form."
        : "Confirm that Andrew wants to open this URL. It looks like it may trigger an unsubscribe or account-preference action."
    );
  }

  const maxChars = clampInteger(
    maxBodyChars,
    1_000,
    MAX_URL_FETCH_BODY_CHARS,
    DEFAULT_URL_FETCH_BODY_CHARS
  );
  const maxBytes = clampInteger(
    maxResponseBytes,
    10_000,
    MAX_URL_FETCH_BYTES,
    DEFAULT_URL_FETCH_BYTES
  );
  const timeout = clampInteger(
    timeoutMs,
    1_000,
    MAX_URL_FETCH_TIMEOUT_MS,
    DEFAULT_URL_FETCH_TIMEOUT_MS
  );

  const preparedBody = prepareUrlFetchBody({
    method: normalizedMethod,
    form: form ?? formData,
    body,
    contentType,
    csrfToken,
    csrfField,
  });
  if (!preparedBody.ok) return preparedBody;

  const preparedHeaders = prepareUrlFetchHeaders({
    headers,
    cookies,
    contentType: preparedBody.contentType,
  });
  if (!preparedHeaders.ok) return preparedHeaders;

  return fetchPublicUrl({
    url: parsedSafety.url,
    method: normalizedMethod,
    purpose: normalizedPurpose,
    followRedirects: toBoolean(followRedirects, true),
    includeHtml: toBoolean(includeHtml),
    maxBodyChars: maxChars,
    maxResponseBytes: maxBytes,
    timeoutMs: timeout,
    requestBody: preparedBody.body,
    requestHeaders: preparedHeaders.headers,
    extractCsrf: toBoolean(extractCsrf) && normalizedMethod === "POST",
    csrfField: normalizeString(csrfField, "_csrf"),
    csrfToken: normalizeString(csrfToken),
  });
}

export async function himalayaEmailArchive({
  id,
  ids,
  folder = "INBOX",
  archiveFolder = process.env.HIMALAYA_ARCHIVE_FOLDER || "[Gmail]/All Mail",
  account,
  confirmed = false,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
} = {}) {
  const messageIds = normalizeIdList(ids, id);
  const sourceFolder = normalizeString(folder, "INBOX");
  const targetFolder = normalizeString(archiveFolder, "[Gmail]/All Mail");

  if (messageIds.length === 0) {
    return missingField("id", "A Himalaya envelope id is required.");
  }

  if (!toBoolean(confirmed)) {
    const countText =
      messageIds.length === 1 ? "the selected email" : `${messageIds.length} selected emails`;
    return confirmationRequired(
      `Confirm that Andrew wants to archive ${countText} from ${sourceFolder} to ${targetFolder}.`
    );
  }

  const results = [];
  for (const messageId of messageIds) {
    const args = [
      "-o",
      "json",
      "message",
      "move",
      "--folder",
      sourceFolder,
    ];
    if (account) args.push("--account", normalizeString(account));
    args.push(targetFolder, messageId);

    const result = await runCli({
      command: process.env.HIMALAYA_BIN || "himalaya",
      args,
      maxRawBytes,
    });

    results.push({
      id: messageId,
      ok: result.ok,
      status: result.status,
      exit_code: result.exit_code,
      answer_text: result.answer_text,
    });
  }

  const archivedCount = results.filter((result) => result.ok).length;
  const failedCount = results.length - archivedCount;
  const allArchived = failedCount === 0;

  return {
    ok: allArchived,
    status: allArchived ? "ok" : "email_archive_partial_failure",
    command: "himalaya message move",
    action: allArchived ? "archived" : "archive_partial_failure",
    id: messageIds[0],
    ids: messageIds,
    archived_count: archivedCount,
    failed_count: failedCount,
    results,
    source_folder: sourceFolder,
    target_folder: targetFolder,
    answer_text: allArchived
      ? `Archived ${archivedCount === 1 ? "the selected email" : `${archivedCount} selected emails`}.`
      : `Archived ${archivedCount} of ${messageIds.length} selected emails. ${failedCount} failed.`,
  };
}

export async function himalayaDraftCreate({
  to,
  cc,
  bcc,
  subject,
  body,
  draftFolder = process.env.HIMALAYA_DRAFTS_FOLDER || "[Gmail]/Drafts",
  account,
  confirmed = false,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
} = {}) {
  const normalizedTo = normalizeHeaderValue(to);
  const normalizedSubject = normalizeHeaderValue(subject);
  const normalizedBody = normalizeString(body);
  const normalizedDraftFolder = normalizeString(draftFolder, "[Gmail]/Drafts");

  if (!normalizedTo) {
    return missingField("to", "At least one recipient is required for a draft.");
  }
  if (!normalizedSubject) {
    return missingField("subject", "A subject is required for a draft.");
  }

  if (!toBoolean(confirmed)) {
    return confirmationRequired(
      `Confirm that Andrew wants to save a draft to ${normalizedTo} with subject "${normalizedSubject}".`
    );
  }

  const fromAddress = await getHimalayaFromAddress({ account, maxRawBytes });
  if (!fromAddress.ok) return fromAddress;

  const saved = await saveRawHimalayaMessage({
    rawMessage: buildRawEmailMessage({
      from: fromAddress.from,
      to: normalizedTo,
      cc: normalizeHeaderValue(cc),
      bcc: normalizeHeaderValue(bcc),
      subject: normalizedSubject,
      body: normalizedBody,
    }),
    draftFolder: normalizedDraftFolder,
    account,
    maxRawBytes,
  });

  return {
    ...saved,
    command: "himalaya message save",
    action: "draft_created",
    draft_id: savedHimalayaMessageId(saved),
    draft_folder: normalizedDraftFolder,
    to: normalizedTo,
    subject: normalizedSubject,
    answer_text: saved.ok
      ? `Saved a draft email to ${normalizedTo} with subject "${normalizedSubject}".`
      : saved.answer_text,
  };
}

export async function himalayaDraftReply({
  id,
  folder = "INBOX",
  body,
  replyAll = false,
  includeOriginalThread = false,
  draftFolder = process.env.HIMALAYA_DRAFTS_FOLDER || "[Gmail]/Drafts",
  account,
  confirmed = false,
  maxOriginalBytes = DEFAULT_FORWARD_MAX_ORIGINAL_BYTES,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
} = {}) {
  const messageId = normalizeString(id);
  const sourceFolder = normalizeString(folder, "INBOX");
  const normalizedDraftFolder = normalizeString(draftFolder, "[Gmail]/Drafts");
  const normalizedBody = normalizeString(body);
  const shouldReplyAll = toBoolean(replyAll);
  const shouldIncludeOriginalThread = toBoolean(includeOriginalThread);
  const boundedMaxOriginalBytes = clampInteger(
    maxOriginalBytes,
    10_000,
    MAX_FORWARD_ORIGINAL_BYTES,
    DEFAULT_FORWARD_MAX_ORIGINAL_BYTES
  );

  if (!messageId) {
    return missingField("id", "A Himalaya envelope id is required.");
  }

  if (!toBoolean(confirmed)) {
    return confirmationRequired(
      `Confirm that Andrew wants to save a ${shouldReplyAll ? "reply-all" : "reply"} draft for the selected email.`
    );
  }

  const original = await himalayaEmailRead({
    id: messageId,
    folder: sourceFolder,
    account,
    includeHeaders: true,
    markSeen: false,
    maxRawBytes,
  });
  if (!original.ok) return original;

  const originalHeaders = parseEmailHeaders(original.parsed_json || original.raw_json || "");
  const replyTemplate = await buildHimalayaTemplate({
    mode: "reply",
    id: messageId,
    folder: sourceFolder,
    replyAll: shouldReplyAll,
    account,
    maxRawBytes,
  });
  if (!replyTemplate.ok) return replyTemplate;

  const replyHeaders = parseEmailHeaders(replyTemplate.raw_json);
  let replyFrom = headerValue(replyHeaders, "from");
  if (!replyFrom) {
    const fromAddress = await getHimalayaFromAddress({ account, maxRawBytes });
    if (!fromAddress.ok) return fromAddress;
    replyFrom = fromAddress.from;
  }
  const replyTo =
    headerValue(replyHeaders, "to") ||
    headerValue(originalHeaders, "reply-to") ||
    headerValue(originalHeaders, "from");
  const replyCc = headerValue(replyHeaders, "cc");
  const replySubject =
    headerValue(replyHeaders, "subject") ||
    ensureReplySubject(headerValue(originalHeaders, "subject"));

  if (!replyTo) {
    return {
      ok: false,
      status: "missing_reply_recipient",
      message: "Could not determine a recipient for the reply draft.",
      answer_text: "I could not determine a recipient for that reply draft.",
    };
  }

  let parsedOriginal = null;
  if (shouldIncludeOriginalThread) {
    const originalExport = await exportHimalayaRawMessage({
      id: messageId,
      folder: sourceFolder,
      account,
      maxOriginalBytes: boundedMaxOriginalBytes,
      maxRawBytes,
    });
    if (!originalExport.ok) return originalExport;
    parsedOriginal = parseForwardOriginal(originalExport.raw_message_buffer);
  }

  const saved = await saveRawHimalayaMessage({
    rawMessage: parsedOriginal
      ? buildReplyRawEmailMessage({
          from: replyFrom,
          to: replyTo,
          cc: replyCc,
          subject: replySubject,
          body: normalizedBody,
          inReplyTo: headerValue(replyHeaders, "in-reply-to"),
          references:
            headerValue(replyHeaders, "references") || headerValue(replyHeaders, "in-reply-to"),
          original: parsedOriginal,
        })
      : buildRawEmailMessage({
          from: replyFrom,
          to: replyTo,
          cc: replyCc,
          subject: replySubject,
          body: normalizedBody,
          inReplyTo: headerValue(replyHeaders, "in-reply-to"),
          references:
            headerValue(replyHeaders, "references") || headerValue(replyHeaders, "in-reply-to"),
        }),
    draftFolder: normalizedDraftFolder,
    account,
    maxRawBytes,
  });

  return {
    ...saved,
    command: "himalaya message save",
    action: shouldReplyAll ? "reply_all_draft_created" : "reply_draft_created",
    draft_id: savedHimalayaMessageId(saved),
    id: messageId,
    source_folder: sourceFolder,
    draft_folder: normalizedDraftFolder,
    reply_all: shouldReplyAll,
    original_has_html: Boolean(parsedOriginal?.html),
    original_has_plain: Boolean(parsedOriginal?.plain),
    attached_original_eml: false,
    answer_text: saved.ok
      ? `Saved a ${shouldReplyAll ? "reply-all" : "reply"} draft for the selected email.`
      : saved.answer_text,
  };
}

export async function himalayaCreateReplyAllDraft({
  id,
  folder = "INBOX",
  body,
  message,
  draftFolder = process.env.HIMALAYA_DRAFTS_FOLDER || "[Gmail]/Drafts",
  account,
  confirmed = false,
  maxOriginalBytes = DEFAULT_FORWARD_MAX_ORIGINAL_BYTES,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
} = {}) {
  return himalayaDraftReply({
    id,
    folder,
    body: body || message,
    replyAll: true,
    includeOriginalThread: true,
    draftFolder,
    account,
    confirmed,
    maxOriginalBytes,
    maxRawBytes,
  });
}

export async function himalayaEmailForward({
  id,
  folder = "INBOX",
  to,
  cc,
  bcc,
  subject,
  body,
  message,
  draftFolder = process.env.HIMALAYA_DRAFTS_FOLDER || "[Gmail]/Drafts",
  account,
  confirmed = false,
  maxOriginalBytes = DEFAULT_FORWARD_MAX_ORIGINAL_BYTES,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
} = {}) {
  const messageId = normalizeString(id);
  const sourceFolder = normalizeString(folder, "INBOX");
  const normalizedTo = normalizeHeaderValue(to);
  const normalizedCc = normalizeHeaderValue(cc);
  const normalizedBcc = normalizeHeaderValue(bcc);
  const normalizedBody = normalizeString(body || message);
  const normalizedDraftFolder = normalizeString(draftFolder, "[Gmail]/Drafts");
  const boundedMaxOriginalBytes = clampInteger(
    maxOriginalBytes,
    10_000,
    MAX_FORWARD_ORIGINAL_BYTES,
    DEFAULT_FORWARD_MAX_ORIGINAL_BYTES
  );

  if (!messageId) {
    return missingField("id", "A Himalaya envelope id is required.");
  }
  if (!normalizedTo) {
    return missingField("to", "At least one forwarding recipient is required.");
  }
  if (!hasEmailAddress(normalizedTo)) {
    return missingField(
      "to",
      "The forwarding recipient must include at least one explicit email address."
    );
  }

  const preview = {
    id: messageId,
    source_folder: sourceFolder,
    to: normalizedTo,
    cc: normalizedCc,
    bcc: normalizedBcc,
    message: normalizedBody,
    draft_folder: normalizedDraftFolder,
  };

  if (!toBoolean(confirmed)) {
    return {
      ...confirmationRequired(
        `Confirm that Andrew wants to save a forward draft for email ${messageId} to ${normalizedTo}.`
      ),
      action: "email_forward_confirmation_required",
      requires_confirmation: true,
      preview,
    };
  }

  const fromAddress = await getHimalayaFromAddress({ account, maxRawBytes });
  if (!fromAddress.ok) return fromAddress;

  const original = await exportHimalayaRawMessage({
    id: messageId,
    folder: sourceFolder,
    account,
    maxOriginalBytes: boundedMaxOriginalBytes,
    maxRawBytes,
  });
  if (!original.ok) return original;

  const parsedOriginal = parseForwardOriginal(original.raw_message_buffer);
  const forwardSubject =
    normalizeHeaderValue(subject) ||
    ensureForwardSubject(decodedHeaderValue(headerValue(parsedOriginal.headers, "subject")));
  const rawMessage = buildForwardRawEmailMessage({
    from: fromAddress.from,
    to: normalizedTo,
    cc: normalizedCc,
    bcc: normalizedBcc,
    subject: forwardSubject,
    body: normalizedBody,
    original: parsedOriginal,
  });

  const saved = await saveRawHimalayaMessage({
    rawMessage,
    draftFolder: normalizedDraftFolder,
    account,
    maxRawBytes,
  });

  return {
    ...saved,
    command: "himalaya message save",
    action: "forward_draft_created",
    draft_id: savedHimalayaMessageId(saved),
    id: messageId,
    source_folder: sourceFolder,
    draft_folder: normalizedDraftFolder,
    to: normalizedTo,
    cc: normalizedCc,
    bcc: normalizedBcc,
    subject: forwardSubject,
    original_has_html: Boolean(parsedOriginal.html),
    original_has_plain: Boolean(parsedOriginal.plain),
    original_size_bytes: original.size_bytes,
    attached_original_eml: false,
    answer_text: saved.ok
      ? `Saved a forward draft to ${normalizedTo} with subject "${forwardSubject}".`
      : saved.answer_text,
  };
}

export async function himalayaCreateForwardDraft(options = {}) {
  return himalayaEmailForward(options);
}

export async function himalayaEmailSend({
  to,
  cc,
  bcc,
  subject,
  body,
  account,
  emergency = false,
  previewed = false,
  confirmed = false,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
} = {}) {
  const normalizedTo = normalizeHeaderValue(to);
  const normalizedCc = normalizeHeaderValue(cc);
  const normalizedBcc = normalizeHeaderValue(bcc);
  const normalizedSubject = normalizeHeaderValue(subject);
  const normalizedBody = normalizeString(body);
  const preview = {
    to: normalizedTo,
    cc: normalizedCc,
    bcc: normalizedBcc,
    subject: normalizedSubject,
    body: normalizedBody,
  };

  if (!normalizedTo) {
    return missingField("to", "At least one recipient is required before sending email.");
  }
  if (!hasEmailAddress(normalizedTo)) {
    return missingField(
      "to",
      "The recipient must include at least one explicit email address before sending."
    );
  }
  if (!normalizedSubject) {
    return missingField("subject", "A subject is required before sending email.");
  }
  if (!normalizedBody) {
    return missingField("body", "A non-empty email body is required before sending email.");
  }

  if (!toBoolean(emergency)) {
    return {
      ...confirmationRequired(
        "This send tool is emergency-only. Use the draft tools by default unless Andrew explicitly says this is an emergency send."
      ),
      action: "email_send_blocked_not_emergency",
      requires_emergency: true,
      preview,
    };
  }

  if (!toBoolean(previewed)) {
    return {
      ...confirmationRequired(
        `Before sending, read Andrew the exact email preview: To ${normalizedTo}; Subject "${normalizedSubject}"; Body "${normalizedBody}". Then ask, "Is this an emergency email, and do you want me to send it now?"`
      ),
      action: "email_send_preview_required",
      requires_preview: true,
      requires_confirmation: true,
      preview,
    };
  }

  if (!toBoolean(confirmed)) {
    return {
      ...confirmationRequired(
        `Confirm one more time that Andrew wants to send this emergency email now to ${normalizedTo} with subject "${normalizedSubject}".`
      ),
      action: "email_send_confirmation_required",
      requires_confirmation: true,
      preview,
    };
  }

  const fromAddress = await getHimalayaFromAddress({ account, maxRawBytes });
  if (!fromAddress.ok) return fromAddress;

  const sent = await sendRawHimalayaMessage({
    rawMessage: buildRawEmailMessage({
      from: fromAddress.from,
      to: normalizedTo,
      cc: normalizedCc,
      bcc: normalizedBcc,
      subject: normalizedSubject,
      body: normalizedBody,
    }),
    account,
    maxRawBytes,
  });

  const action = sent.ok
    ? "email_sent"
    : sent.status === "cli_timeout"
      ? "email_send_timeout"
      : "email_send_failed";

  return {
    ...sent,
    command: "himalaya message send",
    action,
    emergency: true,
    to: normalizedTo,
    cc: normalizedCc,
    bcc: normalizedBcc,
    subject: normalizedSubject,
    answer_text: emailSendAnswerText(sent, {
      to: normalizedTo,
      subject: normalizedSubject,
    }),
  };
}

export async function otterSpeechesList({
  source = "owned",
  days,
  pageSize = 10,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
} = {}) {
  const normalizedSource = normalizeEnum(source, ["owned", "shared", "all"], "owned");
  const args = [
    "speeches",
    "list",
    "--json",
    "--page-size",
    String(clampInteger(pageSize, 1, MAX_LIST_RESULTS, 10)),
    "--source",
    normalizedSource,
  ];

  const dayLimit = days === undefined || days === null || days === ""
    ? null
    : clampInteger(days, 1, 3650, 30);
  if (dayLimit) args.push("--days", String(dayLimit));

  const result = await runCli({
    command: process.env.OTTER_BIN || "otter",
    args,
    maxRawBytes,
  });

  const speeches = Array.isArray(result.parsed_json?.speeches)
    ? result.parsed_json.speeches.map(compactOtterSpeech)
    : [];

  return {
    ...result,
    command: "otter speeches list",
    source: normalizedSource,
    days: dayLimit,
    returned_count: speeches.length,
    items: speeches,
    answer_text: result.ok
      ? formatOtterListAnswer(speeches)
      : result.answer_text,
  };
}

export async function otterSpeechGet({
  speechId,
  id,
  maxRawBytes = 500_000,
} = {}) {
  const otid = normalizeString(speechId || id);
  if (!otid) {
    return missingField("speech_id", "An Otter speech otid is required.");
  }

  const result = await runCli({
    command: process.env.OTTER_BIN || "otter",
    args: ["speeches", "get", "--json", otid],
    timeoutMs: 45_000,
    maxRawBytes,
  });

  const speech = compactOtterSpeech(result.parsed_json?.speech || {});

  return {
    ...result,
    command: "otter speeches get",
    speech_id: otid,
    speech,
    answer_text: result.ok
      ? `I retrieved the raw Otter JSON for ${speech.title || otid}.`
      : result.answer_text,
  };
}

export async function otterSpeechSearch({
  speechId,
  id,
  query,
  speaker,
  size = 20,
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
} = {}) {
  const otid = normalizeString(speechId || id);
  const normalizedQuery = normalizeString(query);
  const normalizedSpeaker = normalizeString(speaker);
  if (!otid) {
    return missingField("speech_id", "An Otter speech otid is required.");
  }
  if (!normalizedQuery && !normalizedSpeaker) {
    return missingField("query", "A search query or speaker name is required.");
  }

  if (normalizedSpeaker) {
    const transcript = await otterSpeechGet({
      speechId: otid,
      maxRawBytes: Math.max(maxRawBytes, 500_000),
    });
    if (!transcript.ok) return transcript;

    const items = searchOtterTranscriptSegments(transcript.parsed_json, {
      query: normalizedQuery,
      speaker: normalizedSpeaker,
      size,
    });
    const raw = truncateUtf8(JSON.stringify({ items }, null, 2), maxRawBytes);

    return {
      ...transcript,
      command: "otter speeches search",
      speech_id: otid,
      query: normalizedQuery,
      speaker: normalizedSpeaker,
      returned_count: items.length,
      items,
      raw_json: raw.value,
      raw_truncated: raw.truncated,
      answer_text:
        items.length > 0
          ? `I found ${items.length} Otter transcript segments matching speaker ${normalizedSpeaker}.`
          : `I found no Otter transcript segments matching speaker ${normalizedSpeaker}.`,
    };
  }

  const result = await runCli({
    command: process.env.OTTER_BIN || "otter",
    args: [
      "speeches",
      "search",
      "--json",
      "--size",
      String(clampInteger(size, 1, 100, 20)),
      normalizedQuery,
      otid,
    ],
    maxRawBytes,
  });

  return {
    ...result,
    command: "otter speeches search",
    speech_id: otid,
    query: normalizedQuery,
    speaker: "",
    answer_text: result.ok
      ? "I searched that Otter transcript. Use the raw JSON results to answer."
      : result.answer_text,
  };
}

export async function githubCliCommon({
  action,
  repo,
  owner,
  number,
  state = "open",
  query,
  limit = 10,
  visibility,
  includeArchived = false,
  includeForks = true,
  sort = "pushed",
  maxRawBytes = DEFAULT_MAX_RAW_BYTES,
} = {}) {
  const normalizedAction = normalizeEnum(
    action,
    [
      "repo_list",
      "repo_view",
      "issue_list",
      "issue_view",
      "pr_list",
      "pr_view",
      "search_issues",
      "search_prs",
    ],
    ""
  );
  if (!normalizedAction) {
    return missingField(
      "action",
      "Use one of repo_list, repo_view, issue_list, issue_view, pr_list, pr_view, search_issues, or search_prs."
    );
  }

  if (normalizedAction === "repo_list") {
    return githubRepoList({
      owner: normalizeString(owner || (repo && !String(repo).includes("/") ? repo : "")),
      query: normalizeString(query),
      visibility,
      includeArchived,
      includeForks,
      sort,
      limit,
      maxRawBytes,
    });
  }

  const args = githubArgsFor({
    action: normalizedAction,
    repo: normalizeString(repo),
    number,
    state,
    query: normalizeString(query),
    limit,
  });

  if (args.error) return args.error;

  const result = await runCli({
    command: process.env.GH_BIN || "gh",
    args: args.value,
    maxRawBytes,
  });

  return {
    ...result,
    command: "gh",
    action: normalizedAction,
    gh_equivalent: `gh ${args.value.map(shellWord).join(" ")}`,
    answer_text: result.ok
      ? formatGithubCliAnswer(normalizedAction, result.parsed_json)
      : result.answer_text,
  };
}

function githubArgsFor({ action, repo, number, state, query, limit }) {
  const boundedLimit = String(clampInteger(limit, 1, MAX_LIST_RESULTS, 10));
  const normalizedState = normalizeEnum(state, ["open", "closed", "all"], "open");
  const issueFields =
    "number,title,state,author,labels,assignees,comments,createdAt,updatedAt,url";
  const issueSearchFields =
    "number,title,state,author,labels,assignees,commentsCount,createdAt,updatedAt,url,repository";
  const issueViewFields = `${issueFields},body`;
  const prFields =
    "number,title,state,author,labels,assignees,createdAt,updatedAt,url,reviewDecision,isDraft";
  const prViewFields = `${prFields},body,mergeStateStatus,headRefName,baseRefName,files,comments,reviews`;
  const prSearchFields =
    "number,title,state,author,labels,assignees,commentsCount,createdAt,updatedAt,url,repository";

  if (["repo_view", "issue_list", "issue_view", "pr_list", "pr_view"].includes(action)) {
    if (!repo) return { error: missingField("repo", "A GitHub repo in owner/name format is required.") };
  }

  if (action === "repo_view") {
    return {
      value: [
        "repo",
        "view",
        repo,
        "--json",
        "nameWithOwner,description,defaultBranchRef,isPrivate,url,pushedAt,updatedAt",
      ],
    };
  }

  if (action === "issue_list") {
    return {
      value: [
        "issue",
        "list",
        "--repo",
        repo,
        "--state",
        normalizedState,
        "--limit",
        boundedLimit,
        "--json",
        issueFields,
      ],
    };
  }

  if (action === "issue_view") {
    const issueNumber = normalizeIssueNumber(number);
    if (!issueNumber) return { error: missingField("number", "A GitHub issue number is required.") };
    return {
      value: ["issue", "view", issueNumber, "--repo", repo, "--json", issueViewFields],
    };
  }

  if (action === "pr_list") {
    return {
      value: [
        "pr",
        "list",
        "--repo",
        repo,
        "--state",
        normalizedState,
        "--limit",
        boundedLimit,
        "--json",
        prFields,
      ],
    };
  }

  if (action === "pr_view") {
    const prNumber = normalizeIssueNumber(number);
    if (!prNumber) return { error: missingField("number", "A GitHub pull request number is required.") };
    return {
      value: ["pr", "view", prNumber, "--repo", repo, "--json", prViewFields],
    };
  }

  if (action === "search_issues" || action === "search_prs") {
    if (!query) return { error: missingField("query", "A GitHub search query is required.") };
    const queryArgs = splitSearchQuery(query);
    return {
      value: [
        "search",
        action === "search_prs" ? "prs" : "issues",
        ...queryArgs,
        "--limit",
        boundedLimit,
        "--json",
        action === "search_prs" ? prSearchFields : issueSearchFields,
      ],
    };
  }

  return { error: missingField("action", "Unsupported GitHub CLI action.") };
}

async function githubRepoList({
  owner,
  query,
  visibility,
  includeArchived,
  includeForks,
  sort,
  limit,
  maxRawBytes,
}) {
  const boundedLimit = clampInteger(
    limit,
    1,
    MAX_GITHUB_REPO_LIST_RESULTS,
    DEFAULT_GITHUB_REPO_LIST_LIMIT
  );
  const normalizedVisibility = normalizeEnum(visibility, ["public", "private", "internal"], "");
  const normalizedSort = normalizeEnum(sort, ["pushed", "updated", "name"], "pushed");
  const normalizedIncludeArchived = toBoolean(includeArchived);
  const normalizedIncludeForks = toBoolean(includeForks, true);
  const fetchLimit = owner
    ? boundedLimit
    : Math.min(100, Math.max(50, boundedLimit * 3));
  const args = githubRepoListArgs({
    owner,
    fetchLimit,
    visibility: normalizedVisibility,
    includeArchived: normalizedIncludeArchived,
  });
  const result = await runCli({
    command: process.env.GH_BIN || "gh",
    args,
    maxRawBytes,
  });

  if (!result.ok) {
    return {
      ...compactCliResult(result),
      command: "gh",
      action: "repo_list",
      gh_equivalent: `gh ${args.map(shellWord).join(" ")}`,
      owner,
      query,
      visibility: normalizedVisibility,
      include_archived: normalizedIncludeArchived,
      include_forks: normalizedIncludeForks,
      sort: normalizedSort,
      limit: boundedLimit,
      returned_count: 0,
      total_count: null,
      available_count: 0,
      has_more: false,
      items: [],
      answer_text: result.answer_text,
    };
  }

  const normalized = normalizeGithubRepoList(result.parsed_json);
  const filtered = filterGithubRepos(normalized.items, {
    query,
    visibility: normalizedVisibility,
    includeArchived: normalizedIncludeArchived,
    includeForks: normalizedIncludeForks,
  });
  const sorted = sortGithubRepos(filtered, normalizedSort);
  const items = sorted.slice(0, boundedLimit);
  const totalCount = typeof normalized.totalCount === "number" ? normalized.totalCount : null;

  return {
    ...compactCliResult(result),
    command: "gh",
    action: "repo_list",
    gh_equivalent: `gh ${args.map(shellWord).join(" ")}`,
    owner,
    query,
    visibility: normalizedVisibility,
    include_archived: normalizedIncludeArchived,
    include_forks: normalizedIncludeForks,
    sort: normalizedSort,
    limit: boundedLimit,
    returned_count: items.length,
    total_count: totalCount,
    available_count: filtered.length,
    has_more: sorted.length > items.length || (totalCount !== null && totalCount > items.length),
    items,
    answer_text: formatGithubRepoListAnswer({
      items,
      owner,
      query,
      visibility: normalizedVisibility,
      sort: normalizedSort,
      totalCount,
      availableCount: filtered.length,
    }),
  };
}

function githubRepoListArgs({ owner, fetchLimit, visibility, includeArchived }) {
  const fields = [
    "nameWithOwner",
    "description",
    "isPrivate",
    "visibility",
    "isArchived",
    "isFork",
    "pushedAt",
    "updatedAt",
    "url",
    "primaryLanguage",
    "owner",
    "viewerPermission",
  ].join(",");

  if (owner) {
    const args = ["repo", "list", owner, "--limit", String(fetchLimit), "--json", fields];
    if (!includeArchived) args.push("--no-archived");
    if (visibility) args.push("--visibility", visibility);
    return args;
  }

  return [
    "api",
    "graphql",
    "-f",
    `query=${githubRepoListGraphqlQuery()}`,
    "-F",
    `first=${fetchLimit}`,
  ];
}

function githubRepoListGraphqlQuery() {
  return `
query($first: Int!) {
  viewer {
    login
    repositories(
      first: $first
      ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER]
      orderBy: { field: PUSHED_AT, direction: DESC }
    ) {
      totalCount
      nodes {
        nameWithOwner
        description
        isPrivate
        visibility
        isArchived
        isFork
        pushedAt
        updatedAt
        url
        primaryLanguage { name }
        owner { login }
        viewerPermission
      }
    }
  }
}`;
}

function runCli({ command, args, timeoutMs = DEFAULT_TIMEOUT_MS, maxRawBytes, input }) {
  const rawLimit = clampInteger(maxRawBytes, 1_000, MAX_RAW_BYTES, DEFAULT_MAX_RAW_BYTES);

  return new Promise((resolve) => {
    let child;
    try {
      child = execFile(
        command,
        args,
        {
          env: {
            ...process.env,
            NO_COLOR: "1",
          },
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
              message: cleanStderr.trim() || error.message || "CLI command failed.",
              raw_json: truncated.value,
              raw_truncated: truncated.truncated,
              stderr: truncateUtf8(cleanStderr, 10_000).value,
              parsed_json: parsed,
              answer_text:
                cleanStderr.trim() || error.message || "The CLI command failed.",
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
            answer_text: "The CLI command completed successfully.",
          });
        }
      );
    } catch (error) {
      resolve({
        ok: false,
        status: "cli_spawn_failed",
        timeout_ms: timeoutMs,
        exit_code: null,
        signal: null,
        message: error?.message || "CLI command failed to start.",
        raw_json: "",
        raw_truncated: false,
        stderr: "",
        parsed_json: null,
        answer_text: error?.message || "The CLI command failed to start.",
      }
      );
      return;
    }

    if (input != null) {
      child.stdin?.end(input);
    }
  });
}

async function buildHimalayaTemplate({
  mode,
  id,
  folder,
  replyAll = false,
  headers = {},
  body = "",
  account,
  maxRawBytes,
}) {
  const args = ["template", mode];
  if (mode === "reply") {
    args.push("--folder", normalizeString(folder, "INBOX"));
    if (toBoolean(replyAll)) args.push("--all");
  }
  for (const [key, value] of Object.entries(headers)) {
    if (!value) continue;
    args.push("--header", `${key}:${value}`);
  }
  if (account) args.push("--account", normalizeString(account));
  if (mode === "reply") args.push(normalizeString(id));
  if (body) args.push(body);

  const result = await runCli({
    command: process.env.HIMALAYA_BIN || "himalaya",
    args,
    maxRawBytes,
  });

  if (!result.ok) {
    return {
      ...result,
      command: `himalaya template ${mode}`,
    };
  }

  return {
    ...result,
    command: `himalaya template ${mode}`,
    answer_text: "Generated an email draft template.",
  };
}

async function saveHimalayaTemplate({
  template,
  draftFolder,
  account,
  maxRawBytes,
}) {
  if (!template) {
    return {
      ok: false,
      status: "empty_template",
      message: "Himalaya did not return a template to save.",
      answer_text: "Himalaya did not return a template to save.",
    };
  }

  const args = [
    "template",
    "save",
    "--folder",
    normalizeString(draftFolder, "[Gmail]/Drafts"),
  ];
  if (account) args.push("--account", normalizeString(account));
  args.push(template);

  return runCli({
    command: process.env.HIMALAYA_BIN || "himalaya",
    args,
    timeoutMs: 35_000,
    maxRawBytes,
  });
}

async function getHimalayaFromAddress({ account, maxRawBytes }) {
  const configured = normalizeHeaderValue(process.env.HIMALAYA_FROM_EMAIL);
  if (configured) {
    return {
      ok: true,
      from: configured,
    };
  }

  const template = await buildHimalayaTemplate({
    mode: "write",
    account,
    maxRawBytes,
  });
  if (!template.ok) return template;

  const headers = parseEmailHeaders(template.raw_json);
  const from = headerValue(headers, "from");
  if (!from) {
    return {
      ok: false,
      status: "missing_from_address",
      message: "Could not determine the configured Himalaya From address.",
      answer_text: "I could not determine the configured email From address.",
    };
  }

  return {
    ok: true,
    from,
  };
}

async function saveRawHimalayaMessage({
  rawMessage,
  draftFolder,
  account,
  maxRawBytes,
}) {
  if (!rawMessage) {
    return {
      ok: false,
      status: "empty_message",
      message: "No raw email message was generated to save.",
      answer_text: "No email draft content was generated to save.",
    };
  }

  const args = [
    "-o",
    "json",
    "message",
    "save",
    "--folder",
    normalizeString(draftFolder, "[Gmail]/Drafts"),
  ];
  if (account) args.push("--account", normalizeString(account));
  args.push(...splitCliArgument(rawMessage));

  return runCli({
    command: process.env.HIMALAYA_BIN || "himalaya",
    args,
    timeoutMs: 20_000,
    maxRawBytes,
  });
}

function splitCliArgument(value, maxBytes = MAX_CLI_ARGUMENT_BYTES) {
  const text = String(value || "");
  if (Buffer.byteLength(text) <= maxBytes) return [text];

  const chunks = [];
  let chunk = "";
  let chunkBytes = 0;

  for (const char of text) {
    const charBytes = Buffer.byteLength(char);
    if (chunk && chunkBytes + charBytes > maxBytes) {
      chunks.push(chunk);
      chunk = char;
      chunkBytes = charBytes;
    } else {
      chunk += char;
      chunkBytes += charBytes;
    }
  }

  if (chunk) chunks.push(chunk);
  return chunks;
}

function savedHimalayaMessageId(result) {
  const parsed = result?.parsed_json;
  if (!parsed || typeof parsed !== "object") return "";

  const candidate =
    parsed.id ||
    parsed.envelope?.id ||
    parsed.message?.id ||
    (Array.isArray(parsed) ? parsed[0]?.id : "");

  return candidate == null ? "" : String(candidate);
}

async function sendRawHimalayaMessage({
  rawMessage,
  account,
  maxRawBytes,
}) {
  if (!rawMessage) {
    return {
      ok: false,
      status: "empty_message",
      message: "No raw email message was generated to send.",
      answer_text: "No email content was generated to send.",
    };
  }

  const args = ["-o", "json", "message", "send"];
  if (account) args.push("--account", normalizeString(account));

  return runCli({
    command: process.env.HIMALAYA_BIN || "himalaya",
    args,
    timeoutMs: clampInteger(
      process.env.HIMALAYA_SEND_TIMEOUT_MS,
      2_000,
      40_000,
      DEFAULT_HIMALAYA_SEND_TIMEOUT_MS
    ),
    maxRawBytes,
    input: rawMessage,
  });
}

async function exportHimalayaRawMessage({
  id,
  folder,
  account,
  maxOriginalBytes,
  maxRawBytes,
}) {
  const tmpDir = await mkdtemp(path.join(tmpdir(), "phoneclaw-forward-"));
  const destination = path.join(tmpDir, "original.eml");

  try {
    const args = [
      "message",
      "export",
      "--folder",
      normalizeString(folder, "INBOX"),
      "--full",
      "--destination",
      destination,
    ];
    if (account) args.push("--account", normalizeString(account));
    args.push(normalizeString(id));

    const result = await runCli({
      command: process.env.HIMALAYA_BIN || "himalaya",
      args,
      timeoutMs: 30_000,
      maxRawBytes,
    });

    if (!result.ok) {
      return {
        ...result,
        command: "himalaya message export",
      };
    }

    const fileStat = await stat(destination);
    if (fileStat.size > maxOriginalBytes) {
      return {
        ok: false,
        status: "original_email_too_large",
        command: "himalaya message export",
        size_bytes: fileStat.size,
        max_original_bytes: maxOriginalBytes,
        message:
          "The original email is too large to safely embed in a Himalaya draft command.",
        answer_text:
          "That email is too large to safely forward as a preserved draft with the current Himalaya wrapper.",
      };
    }

    const rawMessageBuffer = await readFile(destination);
    return {
      ...compactCliResult(result),
      ok: true,
      status: "ok",
      command: "himalaya message export",
      size_bytes: rawMessageBuffer.byteLength,
      raw_message_buffer: rawMessageBuffer,
      answer_text: "Exported the original email for forwarding.",
    };
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

function emailSendAnswerText(result, { to, subject }) {
  if (result.ok) {
    return `Sent the emergency email to ${to} with subject "${subject}".`;
  }
  if (result.status === "cli_timeout") {
    return "The emergency email send timed out before Himalaya confirmed completion. I cannot claim it was sent; check Sent Mail before retrying.";
  }
  return result.answer_text || "The emergency email send failed.";
}

function buildRawEmailMessage({
  from,
  to,
  cc,
  bcc,
  subject,
  body,
  inReplyTo,
  references,
}) {
  const headers = [
    ["From", normalizeHeaderValue(from)],
    ["To", normalizeHeaderValue(to)],
    ["Cc", normalizeHeaderValue(cc)],
    ["Bcc", normalizeHeaderValue(bcc)],
    ["Subject", normalizeHeaderValue(subject)],
    ["In-Reply-To", normalizeHeaderValue(inReplyTo)],
    ["References", normalizeHeaderValue(references)],
    ["Date", new Date().toUTCString()],
    ["Message-ID", generatedMessageId()],
    ["MIME-Version", "1.0"],
    ["Content-Type", "text/plain; charset=UTF-8"],
    ["Content-Transfer-Encoding", "8bit"],
  ]
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}: ${value}`);

  return `${headers.join("\r\n")}\r\n\r\n${normalizeEmailBody(body)}\r\n`;
}

function buildForwardRawEmailMessage({
  from,
  to,
  cc,
  bcc,
  subject,
  body,
  original,
}) {
  const alternativeBoundary = mimeBoundary("phoneclaw-forward-alt");
  const plainBody = buildForwardPlainBody({ body, original });
  const htmlBody = buildForwardHtmlBody({ body, original });

  const headers = [
    ["From", normalizeHeaderValue(from)],
    ["To", normalizeHeaderValue(to)],
    ["Cc", normalizeHeaderValue(cc)],
    ["Bcc", normalizeHeaderValue(bcc)],
    ["Subject", normalizeHeaderValue(subject)],
    ["Date", new Date().toUTCString()],
    ["Message-ID", generatedMessageId()],
    ["MIME-Version", "1.0"],
    ["Content-Type", `multipart/alternative; boundary="${alternativeBoundary}"`],
  ]
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}: ${value}`);

  return [
    headers.join("\r\n"),
    "",
    `--${alternativeBoundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    plainBody,
    "",
    `--${alternativeBoundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    htmlBody,
    "",
    `--${alternativeBoundary}--`,
    "",
  ].join("\r\n");
}

function buildReplyRawEmailMessage({
  from,
  to,
  cc,
  subject,
  body,
  inReplyTo,
  references,
  original,
}) {
  const alternativeBoundary = mimeBoundary("phoneclaw-reply-alt");
  const plainBody = buildReplyPlainBody({ body, original });
  const htmlBody = buildReplyHtmlBody({ body, original });

  const headers = [
    ["From", normalizeHeaderValue(from)],
    ["To", normalizeHeaderValue(to)],
    ["Cc", normalizeHeaderValue(cc)],
    ["Subject", normalizeHeaderValue(subject)],
    ["In-Reply-To", normalizeHeaderValue(inReplyTo)],
    ["References", normalizeHeaderValue(references)],
    ["Date", new Date().toUTCString()],
    ["Message-ID", generatedMessageId()],
    ["MIME-Version", "1.0"],
    ["Content-Type", `multipart/alternative; boundary="${alternativeBoundary}"`],
  ]
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}: ${value}`);

  return [
    headers.join("\r\n"),
    "",
    `--${alternativeBoundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    plainBody,
    "",
    `--${alternativeBoundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    htmlBody,
    "",
    `--${alternativeBoundary}--`,
    "",
  ].join("\r\n");
}

function buildForwardPlainBody({ body, original }) {
  const metadata = forwardedMetadata(original);
  const originalPlain =
    original.plain ||
    (original.html
      ? htmlToText(original.html, { wordwrap: false, selectors: [{ selector: "a", options: { ignoreHref: true } }] })
      : "");

  return [
    normalizeEmailBody(body),
    "",
    "-------- Forwarded Message --------",
    ...metadata.map(([label, value]) => `${label}: ${value}`),
    "",
    normalizeEmailBody(originalPlain),
  ]
    .filter((line, index, lines) => line || index < lines.length - 1)
    .join("\r\n")
    .trimEnd();
}

function buildReplyPlainBody({ body, original }) {
  const originalPlain = originalPlainText(original);
  const intro = replyIntro(original);
  const quoted = normalizeEmailBody(originalPlain)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\r\n");

  return [
    normalizeEmailBody(body),
    "",
    intro,
    quoted,
  ]
    .filter((line, index, lines) => line || index < lines.length - 1)
    .join("\r\n")
    .trimEnd();
}

function buildForwardHtmlBody({ body, original }) {
  const metadataRows = forwardedMetadata(original)
    .map(
      ([label, value]) =>
        `<tr><th style="text-align:left;vertical-align:top;padding:2px 10px 2px 0;color:#555;">${escapeHtml(label)}</th><td style="padding:2px 0;">${escapeHtml(value)}</td></tr>`
    )
    .join("");
  const noteHtml = normalizeEmailBody(body)
    ? `<div>${textToHtml(normalizeEmailBody(body))}</div><br>`
    : "";
  const originalHtml = original.html
    ? htmlBodyFragment(original.html)
    : `<pre style="white-space:pre-wrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">${escapeHtml(original.plain || "")}</pre>`;

  return [
    "<!doctype html>",
    '<html><body style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;font-size:14px;line-height:1.45;color:#111;">',
    noteHtml,
    '<div class="phoneclaw-forwarded-message">',
    '<hr style="border:0;border-top:1px solid #ddd;margin:18px 0;">',
    '<p style="margin:0 0 8px 0;color:#555;">Forwarded message</p>',
    `<table style="border-collapse:collapse;margin:0 0 14px 0;">${metadataRows}</table>`,
    '<blockquote style="margin:0;padding:0 0 0 14px;border-left:3px solid #ddd;">',
    originalHtml,
    "</blockquote>",
    "</div>",
    "</body></html>",
  ].join("");
}

function buildReplyHtmlBody({ body, original }) {
  const noteHtml = normalizeEmailBody(body)
    ? `<div>${textToHtml(normalizeEmailBody(body))}</div><br>`
    : "";
  const originalHtml = original.html
    ? htmlBodyFragment(original.html)
    : `<pre style="white-space:pre-wrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">${escapeHtml(original.plain || "")}</pre>`;

  return [
    "<!doctype html>",
    '<html><body style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;font-size:14px;line-height:1.45;color:#111;">',
    noteHtml,
    `<div style="margin:0 0 8px 0;color:#555;">${escapeHtml(replyIntro(original))}</div>`,
    '<blockquote style="margin:0;padding:0 0 0 14px;border-left:3px solid #ddd;">',
    originalHtml,
    "</blockquote>",
    "</body></html>",
  ].join("");
}

function parseForwardOriginal(rawMessageBuffer) {
  const rawMessage = rawMessageBuffer.toString("latin1");
  const root = parseMimeEntity(rawMessage);
  const htmlPart = findMimePart(root, "text/html");
  const plainPart = findMimePart(root, "text/plain");

  return {
    headers: root.headers,
    html: htmlPart ? decodeMimePartBody(htmlPart) : "",
    plain: plainPart ? decodeMimePartBody(plainPart) : "",
  };
}

function compactEmailReadResult({ rawMessage, includeHeaders = true, maxBodyChars }) {
  const message = String(rawMessage || "");
  const boundedBodyChars = clampInteger(
    maxBodyChars,
    500,
    MAX_EMAIL_READ_BODY_CHARS,
    DEFAULT_EMAIL_READ_BODY_CHARS
  );
  const root = parseMimeEntity(message);
  const htmlPart = findMimePart(root, "text/html");
  const plainPart = findMimePart(root, "text/plain");
  const html = htmlPart ? decodeMimePartBody(htmlPart) : "";
  const plain = plainPart ? decodeMimePartBody(plainPart) : fallbackPlainEmailBody(message);
  const bodyText = normalizeEmailBody(
    plain ||
      (html
        ? htmlToText(html, {
            wordwrap: false,
            selectors: [{ selector: "a", options: { ignoreHref: true } }],
          })
        : "")
  );
  const bodyExcerpt = truncateUtf8(bodyText, boundedBodyChars);
  const headers = toBoolean(includeHeaders, true) ? compactEmailHeaders(root.headers) : {};

  return {
    message_size_chars: message.length,
    max_body_chars: boundedBodyChars,
    body_text_chars: bodyText.length,
    body_text_truncated: bodyExcerpt.truncated,
    has_plain: Boolean(plain),
    has_html: Boolean(html),
    headers,
    subject: headers.subject || "",
    from: headers.from || "",
    to: headers.to || "",
    cc: headers.cc || "",
    date: headers.date || "",
    body_text: bodyExcerpt.value,
  };
}

function normalizeHimalayaReadOutput(result) {
  const parsed = result?.parsed_json;
  if (typeof parsed === "string") return parsed;
  if (parsed && typeof parsed === "object") {
    const message =
      parsed.raw ||
      parsed.content ||
      parsed.body ||
      parsed.message ||
      parsed.text ||
      parsed.email ||
      "";
    if (typeof message === "string") return message;
  }

  const raw = result?.raw_json;
  if (typeof raw !== "string") return "";
  const decoded = parseMaybeJson(raw);
  return typeof decoded === "string" ? decoded : raw;
}

function fallbackPlainEmailBody(rawMessage) {
  const { body } = splitMimeHeadersAndBody(rawMessage);
  return body || rawMessage || "";
}

function compactEmailHeaders(headers) {
  return {
    subject: decodedHeaderValue(headerValue(headers, "subject")),
    from: decodedHeaderValue(headerValue(headers, "from")),
    to: decodedHeaderValue(headerValue(headers, "to")),
    cc: decodedHeaderValue(headerValue(headers, "cc")),
    date: decodedHeaderValue(headerValue(headers, "date")),
    message_id: decodedHeaderValue(headerValue(headers, "message-id")),
    content_type: decodedHeaderValue(headerValue(headers, "content-type")),
  };
}

function formatEmailReadAnswer(message) {
  const subject = message.subject ? ` "${message.subject}"` : "";
  const truncation = message.body_text_truncated
    ? ` Returned the first ${message.max_body_chars} characters of the readable body.`
    : "";
  return `Read email${subject}. The compact response includes headers and a readable body excerpt.${truncation}`;
}

function parseEmailHeaders(value) {
  const text = String(value || "");
  const headerText = text.split(/\r?\n\r?\n/, 1)[0] || "";
  const headers = {};
  let currentKey = "";

  for (const line of headerText.split(/\r?\n/)) {
    if (/^\s/.test(line) && currentKey) {
      headers[currentKey] = `${headers[currentKey]} ${line.trim()}`.trim();
      continue;
    }

    const match = line.match(/^([^:]+):\s*(.*)$/);
    if (!match) continue;
    currentKey = match[1].trim().toLowerCase();
    headers[currentKey] = match[2].trim();
  }

  return headers;
}

function headerValue(headers, key) {
  return normalizeHeaderValue(headers?.[String(key).toLowerCase()]);
}

function ensureReplySubject(subject) {
  const normalized = normalizeHeaderValue(subject);
  if (!normalized) return "Re:";
  return /^re:/i.test(normalized) ? normalized : `Re: ${normalized}`;
}

function ensureForwardSubject(subject) {
  const normalized = normalizeHeaderValue(subject);
  if (!normalized) return "Fwd:";
  return /^(fwd?|fw):/i.test(normalized) ? normalized : `Fwd: ${normalized}`;
}

function normalizeEmailBody(value) {
  return String(value || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trimEnd();
}

function forwardedMetadata(original) {
  const headers = original?.headers || {};
  return [
    ["Date", decodedHeaderValue(headerValue(headers, "date"))],
    ["From", decodedHeaderValue(headerValue(headers, "from"))],
    ["To", decodedHeaderValue(headerValue(headers, "to"))],
    ["Cc", decodedHeaderValue(headerValue(headers, "cc"))],
    ["Subject", decodedHeaderValue(headerValue(headers, "subject"))],
  ].filter(([, value]) => value);
}

function replyIntro(original) {
  const headers = original?.headers || {};
  const date = decodedHeaderValue(headerValue(headers, "date"));
  const from = decodedHeaderValue(headerValue(headers, "from"));
  if (date && from) return `On ${date}, ${from} wrote:`;
  if (from) return `${from} wrote:`;
  return "Previous message:";
}

function originalPlainText(original) {
  if (original?.plain) return original.plain;
  if (!original?.html) return "";
  return htmlToText(original.html, {
    wordwrap: false,
    selectors: [{ selector: "a", options: { ignoreHref: true } }],
  });
}

function parseMimeEntity(rawEntity) {
  const { headerText, body } = splitMimeHeadersAndBody(rawEntity);
  const headers = parseEmailHeaders(headerText);
  const contentType = parseContentType(headerValue(headers, "content-type"));
  const entity = {
    headers,
    content_type: contentType.value,
    content_type_params: contentType.params,
    transfer_encoding: headerValue(headers, "content-transfer-encoding").toLowerCase(),
    body,
    parts: [],
  };

  if (entity.content_type.startsWith("multipart/") && contentType.params.boundary) {
    entity.parts = splitMultipartBody(body, contentType.params.boundary).map(parseMimeEntity);
  }

  return entity;
}

function findMimePart(entity, contentType) {
  if (!entity) return null;
  if (entity.content_type === contentType) return entity;

  for (const part of entity.parts || []) {
    const match = findMimePart(part, contentType);
    if (match) return match;
  }

  return null;
}

function decodeMimePartBody(part) {
  const bytes = decodeTransferToBuffer(part.body, part.transfer_encoding);
  return decodeTextBuffer(bytes, part.content_type_params.charset || "utf-8");
}

function collectEmailImageParts(
  entity,
  {
    includeEmbedded,
    includeAttachments,
    includeData,
    maxImages,
    maxImageBytes,
    path = "",
    images = [],
  }
) {
  if (!entity || images.length >= maxImages) return images;

  if (entity.content_type.startsWith("image/")) {
    const disposition = parseContentDisposition(headerValue(entity.headers, "content-disposition"));
    const source = emailImageSource({ entity, disposition });
    const shouldInclude =
      (source === "attachment" && includeAttachments) ||
      (source !== "attachment" && includeEmbedded);

    if (shouldInclude) {
      const bytes = decodeTransferToBuffer(entity.body, entity.transfer_encoding);
      const boundedBytes = bytes.subarray(0, maxImageBytes);
      const dimensions = imageDimensions(entity.content_type, bytes);
      const filename =
        decodedHeaderValue(disposition.params.filename) ||
        decodedHeaderValue(entity.content_type_params.name) ||
        "";
      const contentId = normalizeContentId(headerValue(entity.headers, "content-id"));

      images.push({
        index: images.length + 1,
        source,
        media_type: entity.content_type,
        disposition: disposition.value,
        filename,
        content_id: contentId,
        content_location: decodedHeaderValue(headerValue(entity.headers, "content-location")),
        size_bytes: bytes.byteLength,
        returned_data_bytes: includeData ? boundedBytes.byteLength : 0,
        data_truncated: includeData ? bytes.byteLength > boundedBytes.byteLength : false,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        width: dimensions.width,
        height: dimensions.height,
        path,
        data_base64: includeData ? boundedBytes.toString("base64") : "",
      });
    }
  }

  for (const [index, part] of (entity.parts || []).entries()) {
    collectEmailImageParts(part, {
      includeEmbedded,
      includeAttachments,
      includeData,
      maxImages,
      maxImageBytes,
      path: `${path}/${index}`,
      images,
    });
    if (images.length >= maxImages) break;
  }

  return images;
}

function countEmailImageParts(entity, { includeEmbedded, includeAttachments }) {
  if (!entity) return 0;
  let count = 0;

  if (entity.content_type.startsWith("image/")) {
    const disposition = parseContentDisposition(headerValue(entity.headers, "content-disposition"));
    const source = emailImageSource({ entity, disposition });
    if (
      (source === "attachment" && includeAttachments) ||
      (source !== "attachment" && includeEmbedded)
    ) {
      count += 1;
    }
  }

  for (const part of entity.parts || []) {
    count += countEmailImageParts(part, { includeEmbedded, includeAttachments });
  }

  return count;
}

function emailImageSource({ entity, disposition }) {
  if (disposition.value === "attachment") return "attachment";
  if (disposition.value === "inline") return "embedded";
  if (headerValue(entity.headers, "content-id")) return "embedded";
  return "embedded";
}

function parseContentDisposition(value) {
  const parts = splitHeaderParameters(value);
  const type = normalizeString(parts.shift()).toLowerCase();
  const params = {};

  for (const part of parts) {
    const equalIndex = part.indexOf("=");
    if (equalIndex < 0) continue;
    const key = part.slice(0, equalIndex).trim().toLowerCase();
    const rawValue = part.slice(equalIndex + 1).trim();
    params[key] = unquoteHeaderValue(rawValue);
  }

  return { value: type, params };
}

function normalizeContentId(value) {
  return normalizeHeaderValue(value).replace(/^<|>$/g, "");
}

function extractHtmlImageReferences(html, imageParts) {
  const htmlText = String(html || "");
  if (!htmlText) return [];

  const byContentId = new Map(
    imageParts
      .filter((image) => image.content_id)
      .map((image) => [image.content_id.toLowerCase(), image.index])
  );
  const references = [];
  const imgPattern = /<img\b[^>]*>/gi;
  let match;

  while ((match = imgPattern.exec(htmlText))) {
    const attrs = htmlAttributes(match[0]);
    const src = attrs.src || "";
    const cid = src.toLowerCase().startsWith("cid:")
      ? normalizeContentId(src.slice(4))
      : "";

    references.push({
      index: references.length + 1,
      src,
      alt: attrs.alt || "",
      title: attrs.title || "",
      width: attrs.width || "",
      height: attrs.height || "",
      is_cid: Boolean(cid),
      embedded_image_index: cid ? byContentId.get(cid.toLowerCase()) || null : null,
    });
  }

  return references.slice(0, 50);
}

function htmlAttributes(tag) {
  const attrs = {};
  const pattern = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+)/g;
  let match;
  while ((match = pattern.exec(String(tag || "")))) {
    const key = match[1].toLowerCase();
    const raw = match[2] || "";
    attrs[key] = htmlDecode(raw.replace(/^["']|["']$/g, ""));
  }
  return attrs;
}

function htmlDecode(value) {
  return String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function imageDimensions(mediaType, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 10) return { width: null, height: null };
  const type = normalizeString(mediaType).toLowerCase();

  if (type === "image/png" && bytes.length >= 24 && bytes.toString("ascii", 1, 4) === "PNG") {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }

  if (type === "image/gif" && bytes.length >= 10 && bytes.toString("ascii", 0, 3) === "GIF") {
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  }

  if (type === "image/jpeg" || type === "image/jpg") {
    return jpegDimensions(bytes);
  }

  if (type === "image/webp") {
    return webpDimensions(bytes);
  }

  return { width: null, height: null };
}

function jpegDimensions(bytes) {
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1];
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2) break;
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    ) {
      return {
        width: bytes.readUInt16BE(offset + 7),
        height: bytes.readUInt16BE(offset + 5),
      };
    }
    offset += 2 + length;
  }
  return { width: null, height: null };
}

function webpDimensions(bytes) {
  if (
    bytes.length < 30 ||
    bytes.toString("ascii", 0, 4) !== "RIFF" ||
    bytes.toString("ascii", 8, 12) !== "WEBP"
  ) {
    return { width: null, height: null };
  }

  const subtype = bytes.toString("ascii", 12, 16);
  if (subtype === "VP8X" && bytes.length >= 30) {
    return {
      width: 1 + bytes.readUIntLE(24, 3),
      height: 1 + bytes.readUIntLE(27, 3),
    };
  }
  if (subtype === "VP8 " && bytes.length >= 30) {
    return {
      width: bytes.readUInt16LE(26) & 0x3fff,
      height: bytes.readUInt16LE(28) & 0x3fff,
    };
  }
  if (subtype === "VP8L" && bytes.length >= 25) {
    const bits = bytes.readUInt32LE(21);
    return {
      width: 1 + (bits & 0x3fff),
      height: 1 + ((bits >> 14) & 0x3fff),
    };
  }
  return { width: null, height: null };
}

function formatEmailImagesAnswer(images, htmlImages) {
  if (images.length === 0 && htmlImages.length === 0) {
    return "I found no image attachments or embedded image references in that email.";
  }

  const parts = [];
  if (images.length > 0) {
    const names = images
      .slice(0, 5)
      .map((image) => image.filename || image.media_type || `image ${image.index}`)
      .join("; ");
    parts.push(`I found ${images.length} embedded or attached image files: ${names}.`);
  }
  if (htmlImages.length > 0) {
    parts.push(`The HTML body references ${htmlImages.length} image URLs or cid images.`);
  }
  return parts.join(" ");
}

async function fetchPublicUrl({
  url,
  method,
  purpose,
  followRedirects,
  includeHtml,
  maxBodyChars,
  maxResponseBytes,
  timeoutMs,
  requestBody = "",
  requestHeaders = {},
  extractCsrf = false,
  csrfField = "_csrf",
  csrfToken = "",
}) {
  const cookieJar = createCookieJar(requestHeaders.cookie || requestHeaders.Cookie || "");
  let effectiveHeaders = { ...requestHeaders };
  let effectiveBody = requestBody;
  let csrfExtraction = null;

  if (extractCsrf) {
    const prepared = await preparePostWithSimpleCsrf({
      url,
      followRedirects,
      maxBodyChars,
      maxResponseBytes,
      timeoutMs,
      requestHeaders: effectiveHeaders,
      requestBody: effectiveBody,
      cookieJar,
      csrfField,
      csrfToken,
    });
    if (!prepared.ok) return prepared;
    effectiveHeaders = prepared.requestHeaders;
    effectiveBody = prepared.requestBody;
    csrfExtraction = prepared.csrfExtraction;
  }

  const visited = [];
  let currentUrl = url;
  let currentMethod = method;
  let currentBody = currentMethod === "POST" ? effectiveBody : undefined;
  let response = null;
  let responseBuffer = Buffer.alloc(0);
  let responseTruncated = false;

  for (let redirectCount = 0; redirectCount <= MAX_URL_REDIRECTS; redirectCount += 1) {
    const safety = await validatePublicHttpUrl(currentUrl);
    if (!safety.ok) return safety;

    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), timeoutMs);
    const cookieHeader = serializeCookieJar(cookieJar);
    const headers = {
      accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.8,*/*;q=0.3",
      "user-agent": "phone-claw-url-fetch/1.0",
      ...effectiveHeaders,
    };
    if (cookieHeader) headers.cookie = cookieHeader;
    if (currentMethod !== "POST") {
      delete headers["content-type"];
      delete headers["Content-Type"];
    }

    try {
      response = await fetch(safety.url, {
        method: currentMethod,
        redirect: "manual",
        signal: abortController.signal,
        headers,
        body: currentMethod === "POST" ? currentBody || "" : undefined,
      });
    } catch (error) {
      return {
        ok: false,
        status: error?.name === "AbortError" ? "url_fetch_timeout" : "url_fetch_failed",
        url,
        final_url: currentUrl,
        method,
        purpose,
        message: error?.message || "URL fetch failed.",
        answer_text:
          error?.name === "AbortError"
            ? "The URL fetch timed out."
            : "The URL fetch failed.",
        csrf_extraction: csrfExtraction,
      };
    } finally {
      clearTimeout(timeout);
    }

    mergeSetCookieHeaders(cookieJar, response.headers);
    visited.push({
      url: currentUrl,
      status_code: response.status,
      method: currentMethod,
    });

    if (isRedirectStatus(response.status)) {
      const location = response.headers.get("location") || "";
      if (!location || !followRedirects) break;
      const nextUrl = new URL(location, currentUrl).toString();
      if (redirectCount >= MAX_URL_REDIRECTS) {
        return {
          ok: false,
          status: "too_many_redirects",
          url,
          final_url: currentUrl,
          method,
          purpose,
          redirects: visited,
          answer_text: "The URL fetch stopped after too many redirects.",
          csrf_extraction: csrfExtraction,
        };
      }
      const redirectAsGet = [301, 302, 303].includes(response.status);
      if (redirectAsGet) {
        currentMethod = "GET";
        currentBody = undefined;
      }
      currentUrl = nextUrl;
      continue;
    }

    if (currentMethod !== "HEAD") {
      const body = await readResponseBuffer(response, maxResponseBytes);
      responseBuffer = body.buffer;
      responseTruncated = body.truncated;
    }
    break;
  }

  if (!response) {
    return {
      ok: false,
      status: "url_fetch_failed",
      url,
      method,
      purpose,
      answer_text: "The URL fetch failed.",
      csrf_extraction: csrfExtraction,
    };
  }

  const contentTypeHeader = response.headers.get("content-type") || "";
  const contentType = parseContentType(contentTypeHeader);
  const decodedBody = responseBuffer.length
    ? decodeTextBuffer(responseBuffer, contentType.params.charset || "utf-8")
    : "";
  const isHtml = contentType.value.includes("html");
  const isText =
    isHtml ||
    contentType.value.startsWith("text/") ||
    contentType.value.includes("json") ||
    contentType.value.includes("xml");
  const readableText = isHtml
    ? htmlToText(decodedBody, {
        wordwrap: false,
        selectors: [{ selector: "a", options: { hideLinkHrefIfSameAsText: true } }],
      })
    : isText
      ? decodedBody
      : "";
  const excerpt = truncateUtf8(normalizeEmailBody(readableText), maxBodyChars);
  const htmlExcerpt = includeHtml && isHtml ? truncateUtf8(decodedBody, maxBodyChars) : null;
  const links = isHtml ? extractHtmlLinks(decodedBody, currentUrl) : [];
  const pageTitle = isHtml ? htmlTitle(decodedBody) : "";
  const needsBrowser = urlFetchNeedsBrowserFallback({
    html: isHtml ? decodedBody : "",
    bodyText: excerpt.value,
    contentType: contentTypeHeader,
    statusCode: response.status,
  });
  const answerText = formatUrlFetchAnswer({
    statusCode: response.status,
    title: pageTitle,
    bodyText: excerpt.value,
    linkCount: links.length,
    finalUrl: currentUrl,
    method,
    needsBrowser,
  });

  return {
    ok: response.status >= 200 && response.status < 400,
    status: response.status >= 200 && response.status < 400 ? "ok" : "http_error",
    command: "fetch URL",
    url,
    final_url: currentUrl,
    method,
    purpose,
    status_code: response.status,
    status_text: response.statusText,
    content_type: contentTypeHeader,
    content_length: response.headers.get("content-length") || "",
    response_bytes: responseBuffer.byteLength,
    response_truncated: responseTruncated,
    body_text_chars: readableText.length,
    max_body_chars: maxBodyChars,
    body_text_truncated: excerpt.truncated || responseTruncated,
    body_text: excerpt.value,
    html: htmlExcerpt ? htmlExcerpt.value : "",
    html_truncated: htmlExcerpt ? htmlExcerpt.truncated || responseTruncated : false,
    title: pageTitle,
    description: isHtml ? htmlMetaDescription(decodedBody) : "",
    links,
    redirects: visited,
    request_content_type: effectiveHeaders["content-type"] || "",
    request_body_chars: currentMethod === "POST" || method === "POST" ? String(effectiveBody || "").length : 0,
    cookies_sent: Boolean(serializeCookieJar(cookieJar)),
    csrf_extraction: csrfExtraction,
    needs_browser: needsBrowser,
    browser_fallback: needsBrowser ? "claude_code_playwright" : "",
    answer_text: answerText,
  };
}

async function validatePublicHttpUrl(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return {
      ok: false,
      status: "invalid_url",
      message: "The URL is invalid.",
      answer_text: "That URL is invalid.",
    };
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    return {
      ok: false,
      status: "unsupported_url_protocol",
      url: value,
      message: "Only http and https URLs are supported.",
      answer_text: "Only http and https URLs are supported.",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      status: "url_credentials_not_allowed",
      url: value,
      message: "URLs with embedded credentials are not allowed.",
      answer_text: "URLs with embedded credentials are not allowed.",
    };
  }

  const hostname = parsed.hostname.replace(/\.$/, "").toLowerCase();
  if (isBlockedHostname(hostname)) {
    return {
      ok: false,
      status: "blocked_private_url",
      url: value,
      message: "Localhost and private-network URLs are blocked.",
      answer_text: "That URL points at localhost or a private network, so I blocked it.",
    };
  }

  if (!isIP(hostname)) {
    let addresses;
    try {
      addresses = await lookup(hostname, { all: true, verbatim: false });
    } catch (error) {
      return {
        ok: false,
        status: "dns_lookup_failed",
        url: value,
        message: error?.message || "DNS lookup failed.",
        answer_text: "DNS lookup failed for that URL.",
      };
    }

    if (addresses.some((entry) => isPrivateIp(entry.address))) {
      return {
        ok: false,
        status: "blocked_private_url",
        url: value,
        message: "The URL resolves to a private-network address.",
        answer_text: "That URL resolves to a private network, so I blocked it.",
      };
    }
  }

  return { ok: true, url: parsed.toString() };
}

function isBlockedHostname(hostname) {
  if (!hostname) return true;
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
  if (isIP(hostname)) return isPrivateIp(hostname);
  return false;
}

function isPrivateIp(address) {
  const ipVersion = isIP(address);
  if (ipVersion === 4) {
    const parts = address.split(".").map((part) => Number.parseInt(part, 10));
    if (parts.length !== 4 || parts.some((part) => Number.isNaN(part))) return true;
    const [a, b] = parts;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }

  if (ipVersion === 6) {
    const normalized = address.toLowerCase();
    return (
      normalized === "::" ||
      normalized === "::1" ||
      normalized.startsWith("fc") ||
      normalized.startsWith("fd") ||
      normalized.startsWith("fe80:") ||
      normalized.startsWith("::ffff:127.") ||
      normalized.startsWith("::ffff:10.") ||
      normalized.startsWith("::ffff:192.168.") ||
      normalized.startsWith("::ffff:169.254.")
    );
  }

  return true;
}

function prepareUrlFetchBody({
  method,
  form,
  body,
  contentType,
  csrfToken,
  csrfField,
}) {
  if (method !== "POST") {
    if (form != null || body != null) {
      return {
        ok: false,
        status: "unsupported_method",
        message: "Form or body payloads are only supported with POST.",
        answer_text: "Form or body payloads are only supported with POST.",
      };
    }
    return { ok: true, body: "", contentType: "" };
  }

  const explicitContentType = normalizeString(contentType).toLowerCase();
  const formObject = normalizeFormObject(form);
  if (!formObject.ok) return formObject;

  let payloadObject = formObject.value ? { ...formObject.value } : null;
  const token = normalizeString(csrfToken);
  const field = normalizeString(csrfField, "_csrf");
  if (payloadObject && token) {
    payloadObject[field] = token;
  }

  if (payloadObject) {
    if (explicitContentType.includes("application/json")) {
      return {
        ok: true,
        body: JSON.stringify(payloadObject),
        contentType: "application/json",
      };
    }
    return {
      ok: true,
      body: encodeFormUrlEncoded(payloadObject),
      contentType: "application/x-www-form-urlencoded",
    };
  }

  if (body == null || body === "") {
    return {
      ok: true,
      body: token ? encodeFormUrlEncoded({ [field]: token }) : "",
      contentType: token
        ? "application/x-www-form-urlencoded"
        : explicitContentType || "application/x-www-form-urlencoded",
    };
  }

  if (typeof body === "object" && !Buffer.isBuffer(body)) {
    if (explicitContentType.includes("application/json") || explicitContentType === "") {
      const merged = token ? { ...body, [field]: token } : body;
      return {
        ok: true,
        body: JSON.stringify(merged),
        contentType: explicitContentType || "application/json",
      };
    }
    const merged = token ? { ...body, [field]: token } : body;
    return {
      ok: true,
      body: encodeFormUrlEncoded(merged),
      contentType: explicitContentType || "application/x-www-form-urlencoded",
    };
  }

  let bodyText = String(body);
  if (token && !explicitContentType.includes("application/json")) {
    const params = new URLSearchParams(bodyText);
    params.set(field, token);
    bodyText = params.toString();
    return {
      ok: true,
      body: bodyText,
      contentType: explicitContentType || "application/x-www-form-urlencoded",
    };
  }

  return {
    ok: true,
    body: bodyText,
    contentType: explicitContentType || "text/plain;charset=UTF-8",
  };
}

function prepareUrlFetchHeaders({ headers, cookies, contentType }) {
  const normalized = normalizeHeaderMap(headers);
  if (!normalized.ok) return normalized;

  const result = { ...normalized.value };
  if (contentType) result["content-type"] = contentType;

  const cookieHeader = normalizeCookieHeader(cookies);
  if (!cookieHeader.ok) return cookieHeader;
  if (cookieHeader.value) result.cookie = cookieHeader.value;

  return { ok: true, headers: result };
}

function normalizeFormObject(form) {
  if (form == null || form === "") return { ok: true, value: null };
  if (typeof form === "object" && !Array.isArray(form)) {
    return { ok: true, value: sanitizeFormEntries(form) };
  }

  const text = normalizeString(form);
  if (!text) return { ok: true, value: null };

  if (text.startsWith("{")) {
    const parsed = parseMaybeJson(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        status: "invalid_form_payload",
        message: "form must be an object or URL-encoded string.",
        answer_text: "The form payload was invalid.",
      };
    }
    return { ok: true, value: sanitizeFormEntries(parsed) };
  }

  try {
    const params = new URLSearchParams(text);
    const value = {};
    for (const [key, entry] of params.entries()) {
      if (!normalizeString(key)) continue;
      value[key] = entry;
    }
    return { ok: true, value: sanitizeFormEntries(value) };
  } catch {
    return {
      ok: false,
      status: "invalid_form_payload",
      message: "form must be an object or URL-encoded string.",
      answer_text: "The form payload was invalid.",
    };
  }
}

function sanitizeFormEntries(form) {
  const result = {};
  for (const [key, value] of Object.entries(form || {})) {
    const normalizedKey = normalizeString(key);
    if (!normalizedKey) continue;
    if (value == null) {
      result[normalizedKey] = "";
      continue;
    }
    if (typeof value === "object") {
      result[normalizedKey] = JSON.stringify(value);
      continue;
    }
    result[normalizedKey] = String(value);
  }
  return result;
}

function encodeFormUrlEncoded(form) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(form || {})) {
    params.append(key, value == null ? "" : String(value));
  }
  return params.toString();
}

const BLOCKED_URL_FETCH_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "proxy-authorization",
  "proxy-connection",
]);

function normalizeHeaderMap(headers) {
  if (headers == null || headers === "") return { ok: true, value: {} };

  let source = headers;
  if (typeof headers === "string") {
    const parsed = parseMaybeJson(headers);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        status: "invalid_headers",
        message: "headers must be an object or JSON object string.",
        answer_text: "The custom headers were invalid.",
      };
    }
    source = parsed;
  }

  if (typeof source !== "object" || Array.isArray(source)) {
    return {
      ok: false,
      status: "invalid_headers",
      message: "headers must be an object or JSON object string.",
      answer_text: "The custom headers were invalid.",
    };
  }

  const result = {};
  let count = 0;
  for (const [key, value] of Object.entries(source)) {
    const name = normalizeString(key).toLowerCase();
    if (!name) continue;
    if (BLOCKED_URL_FETCH_HEADERS.has(name)) continue;
    if (name === "user-agent") continue;
    const headerValue = normalizeHeaderValue(value);
    if (!headerValue) continue;
    if (headerValue.length > 4_000) {
      return {
        ok: false,
        status: "invalid_headers",
        message: "A custom header value is too long.",
        answer_text: "A custom header value is too long.",
      };
    }
    result[name] = headerValue;
    count += 1;
    if (count > 20) {
      return {
        ok: false,
        status: "invalid_headers",
        message: "Too many custom headers were provided.",
        answer_text: "Too many custom headers were provided.",
      };
    }
  }

  return { ok: true, value: result };
}

function normalizeCookieHeader(cookies) {
  if (cookies == null || cookies === "") return { ok: true, value: "" };
  if (typeof cookies === "string") {
    const value = normalizeHeaderValue(cookies);
    if (value.length > 4_000) {
      return {
        ok: false,
        status: "invalid_cookies",
        message: "The cookie header is too long.",
        answer_text: "The cookie header is too long.",
      };
    }
    return { ok: true, value };
  }
  if (typeof cookies !== "object" || Array.isArray(cookies)) {
    return {
      ok: false,
      status: "invalid_cookies",
      message: "cookies must be a string or object.",
      answer_text: "The cookies value was invalid.",
    };
  }

  const parts = [];
  for (const [key, value] of Object.entries(cookies)) {
    const name = normalizeString(key);
    if (!name) continue;
    parts.push(`${name}=${normalizeHeaderValue(value)}`);
  }
  const value = parts.join("; ");
  if (value.length > 4_000) {
    return {
      ok: false,
      status: "invalid_cookies",
      message: "The cookie header is too long.",
      answer_text: "The cookie header is too long.",
    };
  }
  return { ok: true, value };
}

function createCookieJar(cookieHeader = "") {
  const jar = new Map();
  const text = normalizeString(cookieHeader);
  if (!text) return jar;
  for (const part of text.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const equalIndex = trimmed.indexOf("=");
    if (equalIndex <= 0) continue;
    const name = trimmed.slice(0, equalIndex).trim();
    const value = trimmed.slice(equalIndex + 1).trim();
    if (name) jar.set(name, value);
  }
  return jar;
}

function mergeSetCookieHeaders(jar, headers) {
  if (!jar || !headers || typeof headers.getSetCookie !== "function") {
    const single = headers?.get?.("set-cookie");
    if (!single) return;
    const equalIndex = single.indexOf("=");
    if (equalIndex <= 0) return;
    const name = single.slice(0, equalIndex).trim();
    const rest = single.slice(equalIndex + 1);
    const value = rest.split(";")[0].trim();
    if (name) jar.set(name, value);
    return;
  }

  for (const entry of headers.getSetCookie()) {
    const equalIndex = entry.indexOf("=");
    if (equalIndex <= 0) continue;
    const name = entry.slice(0, equalIndex).trim();
    const rest = entry.slice(equalIndex + 1);
    const value = rest.split(";")[0].trim();
    if (name) jar.set(name, value);
  }
}

function serializeCookieJar(jar) {
  if (!jar || jar.size === 0) return "";
  return Array.from(jar.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

async function preparePostWithSimpleCsrf({
  url,
  followRedirects,
  maxResponseBytes,
  timeoutMs,
  requestHeaders,
  requestBody,
  cookieJar,
  csrfField,
  csrfToken,
}) {
  mergeCookieStringIntoJar(cookieJar, requestHeaders.cookie || "");

  const preview = await loadHtmlAndCookiesForPost({
    url,
    followRedirects,
    timeoutMs,
    maxResponseBytes,
    cookieJar,
    requestHeaders,
  });
  if (!preview.ok) return preview;

  const extraction = extractSimpleCsrfFromHtml(preview.html || "", csrfField);
  const token = normalizeString(csrfToken) || extraction.token;
  const field = normalizeString(extraction.field, csrfField || "_csrf");
  let nextBody = requestBody || "";
  let nextHeaders = { ...requestHeaders };
  delete nextHeaders.cookie;
  delete nextHeaders.Cookie;
  const contentType = normalizeString(nextHeaders["content-type"]).toLowerCase();

  if (token) {
    if (contentType.includes("application/json")) {
      const parsed = parseMaybeJson(nextBody) || {};
      parsed[field] = token;
      nextBody = JSON.stringify(parsed);
    } else {
      const params = new URLSearchParams(nextBody || "");
      params.set(field, token);
      nextBody = params.toString();
      nextHeaders["content-type"] = contentType || "application/x-www-form-urlencoded";
    }

    if (extraction.header_name && !nextHeaders[extraction.header_name.toLowerCase()]) {
      nextHeaders[extraction.header_name.toLowerCase()] = token;
    } else if (!nextHeaders["x-csrf-token"] && !nextHeaders["x-xsrf-token"]) {
      nextHeaders["x-csrf-token"] = token;
    }
  }

  const xsrfCookie = cookieJar.get("XSRF-TOKEN") || cookieJar.get("xsrf-token");
  if (xsrfCookie && !nextHeaders["x-xsrf-token"]) {
    try {
      nextHeaders["x-xsrf-token"] = decodeURIComponent(xsrfCookie);
    } catch {
      nextHeaders["x-xsrf-token"] = xsrfCookie;
    }
  }

  return {
    ok: true,
    requestBody: nextBody,
    requestHeaders: nextHeaders,
    csrfExtraction: {
      found: Boolean(token),
      field,
      header_name: extraction.header_name || (token ? "x-csrf-token" : ""),
      source: normalizeString(csrfToken) ? "request" : extraction.source,
      cookies_captured: cookieJar.size,
    },
  };
}

async function loadHtmlAndCookiesForPost({
  url,
  followRedirects,
  timeoutMs,
  maxResponseBytes,
  cookieJar,
  requestHeaders,
}) {
  let currentUrl = url;
  for (let redirectCount = 0; redirectCount <= MAX_URL_REDIRECTS; redirectCount += 1) {
    const safety = await validatePublicHttpUrl(currentUrl);
    if (!safety.ok) {
      return {
        ...safety,
        message: safety.message || "Could not prepare CSRF/cookies for the POST.",
        answer_text:
          safety.answer_text ||
          "I could not load the form page to collect a CSRF token or cookies before posting.",
      };
    }

    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), timeoutMs);
    let response;
    try {
      response = await fetch(safety.url, {
        method: "GET",
        redirect: "manual",
        signal: abortController.signal,
        headers: {
          accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.8,*/*;q=0.3",
          "user-agent": "phone-claw-url-fetch/1.0",
          ...requestHeaders,
          cookie: serializeCookieJar(cookieJar),
        },
      });
    } catch (error) {
      return {
        ok: false,
        status: error?.name === "AbortError" ? "url_fetch_timeout" : "url_fetch_failed",
        message: error?.message || "Could not prepare CSRF/cookies for the POST.",
        answer_text:
          error?.name === "AbortError"
            ? "The CSRF preparation GET timed out."
            : "I could not load the form page to collect a CSRF token or cookies before posting.",
      };
    } finally {
      clearTimeout(timeout);
    }

    mergeSetCookieHeaders(cookieJar, response.headers);

    if (isRedirectStatus(response.status) && followRedirects) {
      const location = response.headers.get("location") || "";
      if (!location) {
        return {
          ok: false,
          status: "url_fetch_failed",
          message: "CSRF preparation redirect was missing a Location header.",
          answer_text: "I could not follow redirects while preparing the form POST.",
        };
      }
      if (redirectCount >= MAX_URL_REDIRECTS) {
        return {
          ok: false,
          status: "too_many_redirects",
          message: "Too many redirects while preparing CSRF/cookies.",
          answer_text: "The form page redirected too many times before I could POST.",
        };
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    const body = await readResponseBuffer(response, maxResponseBytes);
    const contentTypeHeader = response.headers.get("content-type") || "";
    const contentType = parseContentType(contentTypeHeader);
    const decodedBody = body.buffer.length
      ? decodeTextBuffer(body.buffer, contentType.params.charset || "utf-8")
      : "";
    return {
      ok: true,
      html: contentType.value.includes("html") ? decodedBody : "",
      status_code: response.status,
    };
  }

  return {
    ok: false,
    status: "too_many_redirects",
    message: "Too many redirects while preparing CSRF/cookies.",
    answer_text: "The form page redirected too many times before I could POST.",
  };
}

function mergeCookieStringIntoJar(jar, cookieHeader) {
  const extra = createCookieJar(cookieHeader);
  for (const [name, value] of extra.entries()) jar.set(name, value);
}

export function extractSimpleCsrfFromHtml(html, preferredField = "_csrf") {
  const text = String(html || "");
  const metaPatterns = [
    /<meta\b[^>]*\bname\s*=\s*["']?csrf-token["']?[^>]*\bcontent\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i,
    /<meta\b[^>]*\bname\s*=\s*["']?csrf_token["']?[^>]*\bcontent\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i,
    /<meta\b[^>]*\bname\s*=\s*["']?xsrf-token["']?[^>]*\bcontent\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i,
  ];
  for (const pattern of metaPatterns) {
    const match = text.match(pattern);
    if (match) {
      return {
        token: htmlDecode((match[1] || "").replace(/^["']|["']$/g, "")),
        field: preferredField || "_csrf",
        header_name: "x-csrf-token",
        source: "meta",
        cookies_hint: "",
      };
    }
  }

  const fieldNames = [
    preferredField,
    "_csrf",
    "csrf_token",
    "csrfToken",
    "csrfmiddlewaretoken",
    "authenticity_token",
    "__RequestVerificationToken",
  ].filter(Boolean);

  for (const fieldName of fieldNames) {
    const pattern = new RegExp(
      `<input\\b[^>]*\\bname\\s*=\\s*["']?${escapeRegExp(fieldName)}["']?[^>]*>`,
      "i"
    );
    const match = text.match(pattern);
    if (!match) continue;
    const valueMatch = match[0].match(/\bvalue\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i);
    if (!valueMatch) continue;
    return {
      token: htmlDecode((valueMatch[1] || "").replace(/^["']|["']$/g, "")),
      field: fieldName,
      header_name: "",
      source: "hidden_input",
      cookies_hint: "",
    };
  }

  return {
    token: "",
    field: preferredField || "_csrf",
    header_name: "",
    source: "",
    cookies_hint: "",
  };
}

export function urlFetchNeedsBrowserFallback({
  html = "",
  bodyText = "",
  contentType = "",
  statusCode = 200,
} = {}) {
  const normalizedHtml = String(html || "");
  const normalizedText = normalizeEmailBody(bodyText || "");
  const lowerHtml = normalizedHtml.toLowerCase();
  const lowerText = normalizedText.toLowerCase();

  if (/enable javascript|javascript is required|requires javascript|turn on javascript|noscript/i.test(lowerText)) {
    return true;
  }
  if (/enable javascript|javascript is required|requires javascript|turn on javascript/i.test(lowerHtml)) {
    return true;
  }

  const scriptCount = (normalizedHtml.match(/<script\b/gi) || []).length;
  const hasSpaRoot =
    /<div[^>]+id=["']?(root|app|__next|__nuxt)["']?[^>]*>\s*<\/div>/i.test(normalizedHtml) ||
    /data-reactroot|ng-version=|id="__next"/i.test(normalizedHtml);
  if (scriptCount >= 3 && normalizedText.length < 180) return true;
  if (hasSpaRoot && normalizedText.length < 240) return true;

  const hasForm = /<form\b/i.test(normalizedHtml);
  const hasButton = /<button\b/i.test(normalizedHtml);
  if (
    (hasForm || hasButton) &&
    scriptCount >= 2 &&
    normalizedText.length < 120 &&
    String(contentType || "").includes("html")
  ) {
    return true;
  }

  if (statusCode === 200 && !normalizedText && scriptCount >= 2) return true;
  return false;
}

function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function urlFetchNeedsConfirmation(url, purpose, method = "GET") {
  if (String(method || "GET").toUpperCase() === "POST") return true;
  if (purpose === "unsubscribe" || purpose === "submit_form") return true;
  return /unsubscribe|opt[-_]?out|email-preference|preferences|subscription/i.test(url);
}

function isRedirectStatus(statusCode) {
  return [301, 302, 303, 307, 308].includes(statusCode);
}

async function readResponseBuffer(response, maxBytes) {
  if (!response.body) return { buffer: Buffer.alloc(0), truncated: false };
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    const chunk = Buffer.from(value);
    if (total + chunk.byteLength > maxBytes) {
      chunks.push(chunk.subarray(0, Math.max(0, maxBytes - total)));
      truncated = true;
      break;
    }
    chunks.push(chunk);
    total += chunk.byteLength;
  }

  try {
    await reader.cancel();
  } catch {
    // Ignore cancellation failures after collecting the bounded response body.
  }

  return { buffer: Buffer.concat(chunks), truncated };
}

function extractHtmlLinks(html, baseUrl) {
  const links = [];
  const anchorPattern = /<a\b[^>]*href\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+)[^>]*>([\s\S]*?)<\/a>/gi;
  let match;

  while ((match = anchorPattern.exec(String(html || "")))) {
    const rawHref = htmlDecode((match[1] || "").replace(/^["']|["']$/g, ""));
    if (!rawHref || rawHref.startsWith("#")) continue;
    let href = rawHref;
    try {
      href = new URL(rawHref, baseUrl).toString();
    } catch {
      // Keep the raw href if URL resolution fails.
    }
    const text = normalizeEmailBody(
      htmlToText(match[2] || "", { wordwrap: false })
    ).slice(0, 180);
    links.push({ text, href });
    if (links.length >= 40) break;
  }

  return links;
}

function htmlTitle(html) {
  const match = String(html || "").match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  return match ? normalizeEmailBody(htmlToText(match[1], { wordwrap: false })).slice(0, 300) : "";
}

function htmlMetaDescription(html) {
  const match = String(html || "").match(
    /<meta\b(?=[^>]*\bname\s*=\s*["']?description["']?)(?=[^>]*\bcontent\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))[^>]*>/i
  );
  return match ? htmlDecode((match[1] || "").replace(/^["']|["']$/g, "")).slice(0, 500) : "";
}

function formatUrlFetchAnswer({
  statusCode,
  title,
  bodyText,
  linkCount,
  finalUrl,
  method = "GET",
  needsBrowser = false,
}) {
  const verb = String(method || "GET").toUpperCase() === "POST" ? "Posted to" : "Fetched";
  const page = title ? ` "${title}"` : "";
  const content = bodyText ? " I returned a readable body excerpt." : "";
  const links = linkCount ? ` I also returned ${linkCount} page links.` : "";
  const fallback = needsBrowser
    ? " The page looks JavaScript-heavy, so fall back to claude_code with Playwright/headless browser automation if a simple HTTP request is not enough."
    : "";
  return `${verb}${page} with HTTP ${statusCode}.${content}${links}${fallback} Final URL: ${finalUrl}`;
}

function splitMimeHeadersAndBody(value) {
  const text = String(value || "");
  const match = text.match(/\r?\n\r?\n/);
  if (!match || match.index === undefined) {
    return { headerText: text, body: "" };
  }

  const headerText = text.slice(0, match.index);
  const body = text.slice(match.index + match[0].length);
  return { headerText, body };
}

function parseContentType(value) {
  const parts = splitHeaderParameters(value);
  const type = normalizeString(parts.shift(), "text/plain").toLowerCase();
  const params = {};

  for (const part of parts) {
    const equalIndex = part.indexOf("=");
    if (equalIndex < 0) continue;
    const key = part.slice(0, equalIndex).trim().toLowerCase();
    const rawValue = part.slice(equalIndex + 1).trim();
    params[key] = unquoteHeaderValue(rawValue);
  }

  return { value: type, params };
}

function splitHeaderParameters(value) {
  const text = String(value || "");
  const parts = [];
  let current = "";
  let inQuotes = false;
  let escaped = false;

  for (const char of text) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === "\\") {
      current += char;
      escaped = true;
      continue;
    }
    if (char === '"') {
      current += char;
      inQuotes = !inQuotes;
      continue;
    }
    if (char === ";" && !inQuotes) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }

  if (current.trim()) parts.push(current.trim());
  return parts;
}

function splitMultipartBody(body, boundary) {
  const marker = `--${boundary}`;
  const segments = String(body || "").split(marker).slice(1);
  const parts = [];

  for (const segment of segments) {
    if (segment.startsWith("--")) break;
    const cleaned = segment
      .replace(/^\r?\n/, "")
      .replace(/\r?\n$/, "");
    if (cleaned.trim()) parts.push(cleaned);
  }

  return parts;
}

function decodeTransferToBuffer(body, transferEncoding) {
  const normalized = normalizeString(transferEncoding).toLowerCase();
  if (normalized === "base64") {
    return Buffer.from(String(body || "").replace(/\s+/g, ""), "base64");
  }
  if (normalized === "quoted-printable") {
    return decodeQuotedPrintableToBuffer(body);
  }
  return Buffer.from(String(body || ""), "latin1");
}

function decodeQuotedPrintableToBuffer(value) {
  const bytes = [];
  const text = String(value || "").replace(/=\r?\n/g, "");

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const hex = text.slice(index + 1, index + 3);
    if (char === "=" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      index += 2;
    } else {
      bytes.push(text.charCodeAt(index) & 0xff);
    }
  }

  return Buffer.from(bytes);
}

function decodeTextBuffer(buffer, charset) {
  const label = normalizeString(charset, "utf-8").toLowerCase();
  try {
    return new TextDecoder(label).decode(buffer);
  } catch {
    return buffer.toString(label === "iso-8859-1" || label === "latin1" ? "latin1" : "utf8");
  }
}

function decodedHeaderValue(value) {
  return normalizeHeaderValue(decodeMimeWords(value));
}

function decodeMimeWords(value) {
  return String(value || "").replace(
    /=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g,
    (_match, charset, encoding, encoded) => {
      try {
        const bytes =
          encoding.toLowerCase() === "b"
            ? Buffer.from(encoded.replace(/\s+/g, ""), "base64")
            : decodeQuotedPrintableToBuffer(encoded.replace(/_/g, " "));
        return decodeTextBuffer(bytes, charset);
      } catch {
        return _match;
      }
    }
  );
}

function htmlBodyFragment(html) {
  const text = String(html || "");
  const styleTags = [...text.matchAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi)]
    .map((match) => match[0])
    .join("");
  const bodyMatch = text.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  return `${styleTags}${bodyMatch ? bodyMatch[1] : text}`;
}

function textToHtml(value) {
  return escapeHtml(value)
    .replace(/\n{2,}/g, (match) => "<br>".repeat(match.length))
    .replace(/\n/g, "<br>");
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function unquoteHeaderValue(value) {
  const text = String(value || "").trim();
  if (text.startsWith('"') && text.endsWith('"')) {
    return text.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return text;
}

function mimeBoundary(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function generatedMessageId() {
  const host = normalizeString(process.env.PHONECLAW_MESSAGE_ID_HOST, "aifurman.com")
    .replace(/^@+/, "")
    .replace(/[^A-Za-z0-9.-]/g, "")
    .replace(/^\.+|\.+$/g, "");
  const safeHost = host || "aifurman.com";
  return `<phoneclaw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}@${safeHost}>`;
}

function compactEnvelope(envelope) {
  return {
    id: envelope.id ?? "",
    subject: envelope.subject || "",
    from: summarizeAddressList(envelope.from),
    to: summarizeAddressList(envelope.to),
    date: envelope.date || "",
    flags: envelope.flags || [],
    has_attachment: Boolean(envelope.has_attachment),
  };
}

function compactOtterSpeech(speech) {
  return {
    otid: speech.otid || speech.speech_id || "",
    speech_id: speech.speech_id || "",
    title: speech.title || "",
    created_at: speech.created_at || speech.createdAt || null,
    modified_time: speech.modified_time || speech.modifiedTime || null,
    start_time: speech.start_time || speech.startTime || null,
    duration: speech.duration || null,
    owner_name: speech.owner?.name || speech.owner_name || "",
    summary_status: speech.summary_status || speech.speech_outline_status || "",
  };
}

function searchOtterTranscriptSegments(root, { query, speaker, size }) {
  const queryNeedle = normalizeSearchText(query);
  const speakerNeedle = normalizeSearchText(speaker);
  const limit = clampInteger(size, 1, 100, 20);
  const segments = collectOtterTranscriptSegments(root);
  const seen = new Set();
  const matches = [];

  for (const segment of segments) {
    const textHaystack = normalizeSearchText(segment.text);
    const speakerHaystack = normalizeSearchText(segment.speaker);
    if (queryNeedle && !textHaystack.includes(queryNeedle)) continue;
    if (speakerNeedle && !speakerHaystack.includes(speakerNeedle)) continue;

    const key = `${segment.speaker}\n${segment.start_time}\n${segment.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push(segment);
    if (matches.length >= limit) break;
  }

  return matches;
}

function collectOtterTranscriptSegments(value, path = "", segments = []) {
  if (!value || typeof value !== "object") return segments;

  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      collectOtterTranscriptSegments(item, `${path}/${index}`, segments)
    );
    return segments;
  }

  const text = otterSegmentText(value);
  if (text) {
    segments.push({
      text,
      speaker: otterSegmentSpeaker(value),
      start_time: otterTimeText(value.start_time ?? value.startTime ?? value.start ?? value.start_offset),
      end_time: otterTimeText(value.end_time ?? value.endTime ?? value.end ?? value.end_offset),
      path,
    });
  }

  for (const [key, child] of Object.entries(value)) {
    if (!child || typeof child !== "object") continue;
    collectOtterTranscriptSegments(child, `${path}/${key}`, segments);
  }

  return segments;
}

function otterTimeText(value) {
  if (value === undefined || value === null || value === "") return "";
  return String(value);
}

function otterSegmentText(value) {
  const direct =
    value.text ||
    value.transcript ||
    value.transcript_text ||
    value.display_text ||
    value.content ||
    value.sentence;
  if (typeof direct === "string" && direct.trim()) return direct.trim();

  if (Array.isArray(value.words)) {
    const words = value.words
      .map((word) => (typeof word === "string" ? word : word?.word || word?.text || ""))
      .filter(Boolean)
      .join(" ");
    if (words.trim()) return words.trim();
  }

  return "";
}

function otterSegmentSpeaker(value) {
  const direct =
    value.speaker_name ||
    value.speakerName ||
    value.speaker_label ||
    value.speakerLabel ||
    value.user_name ||
    value.userName ||
    value.person_name ||
    value.personName;
  if (direct) return String(direct);

  if (typeof value.speaker === "string") return value.speaker;
  if (value.speaker && typeof value.speaker === "object") {
    return (
      value.speaker.name ||
      value.speaker.display_name ||
      value.speaker.displayName ||
      value.speaker.label ||
      value.speaker.id ||
      ""
    );
  }

  return "";
}

function normalizeSearchText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function summarizeAddressList(value) {
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return values
    .map((item) => {
      if (typeof item === "string") return item;
      if (!item || typeof item !== "object") return "";
      const name = item.name || item.display_name || "";
      const address = item.address || item.email || "";
      return name && address ? `${name} <${address}>` : name || address;
    })
    .filter(Boolean)
    .join(", ");
}

async function himalayaEmailListAllPages({
  folder,
  query,
  account,
  pageSize,
  maxPages,
  maxItems,
  maxRawBytes,
}) {
  const items = [];
  let pagesScanned = 0;

  for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
    const result = await runHimalayaEnvelopeListPage({
      query,
      folder,
      account,
      page: pageNumber,
      pageSize,
      maxRawBytes,
    });

    if (!result.ok) {
      if (pageNumber > 1 && isHimalayaPageOutOfBounds(result)) {
        return emailListResponse({
          folder,
          query,
          items,
          pageSize,
          maxItems,
          pagesScanned,
          allPages: true,
          complete: true,
          capped: false,
          hasMore: false,
        });
      }

      return {
        ...compactCliResult(result),
        command: "himalaya envelope list",
        folder,
        query,
        all_pages: true,
        page_size: pageSize,
        returned_count: items.length,
        total_count: null,
        pages_scanned: pagesScanned,
        max_items: maxItems,
        has_more: null,
        complete: false,
        exact: false,
        capped: false,
        items,
        answer_text:
          result.answer_text || `Himalaya could not list every email in ${folder}.`,
      };
    }

    const pageItems = Array.isArray(result.parsed_json)
      ? result.parsed_json.map(compactEnvelope)
      : [];

    const remaining = maxItems - items.length;
    if (pageItems.length > remaining) {
      items.push(...pageItems.slice(0, remaining));
      pagesScanned = pageNumber;
      return emailListResponse({
        folder,
        query,
        items,
        pageSize,
        maxItems,
        pagesScanned,
        allPages: true,
        complete: false,
        capped: true,
        hasMore: true,
      });
    }

    items.push(...pageItems);
    pagesScanned = pageNumber;

    if (pageItems.length < pageSize) {
      return emailListResponse({
        folder,
        query,
        items,
        pageSize,
        maxItems,
        pagesScanned,
        allPages: true,
        complete: true,
        capped: false,
        hasMore: false,
      });
    }

    if (items.length >= maxItems) {
      const probe = await runHimalayaEnvelopeListPage({
        query,
        folder,
        account,
        page: pageNumber + 1,
        pageSize,
        maxRawBytes,
      });
      pagesScanned = pageNumber + 1;

      if (probe.ok) {
        const probeItems = Array.isArray(probe.parsed_json) ? probe.parsed_json : [];
        const hasMore = probeItems.length > 0;
        return emailListResponse({
          folder,
          query,
          items,
          pageSize,
          maxItems,
          pagesScanned,
          allPages: true,
          complete: !hasMore,
          capped: hasMore,
          hasMore,
        });
      }

      if (isHimalayaPageOutOfBounds(probe)) {
        return emailListResponse({
          folder,
          query,
          items,
          pageSize,
          maxItems,
          pagesScanned,
          allPages: true,
          complete: true,
          capped: false,
          hasMore: false,
        });
      }

      return emailListResponse({
        folder,
        query,
        items,
        pageSize,
        maxItems,
        pagesScanned,
        allPages: true,
        complete: false,
        capped: true,
        hasMore: null,
      });
    }
  }

  return emailListResponse({
    folder,
    query,
    items,
    pageSize,
    maxItems,
    pagesScanned,
    allPages: true,
    complete: false,
    capped: true,
    hasMore: null,
  });
}

function runHimalayaEnvelopeListPage({
  folder,
  query,
  account,
  page,
  pageSize,
  maxRawBytes,
}) {
  const args = [
    "-o",
    "json",
    "envelope",
    "list",
    "--folder",
    folder,
    "--page",
    String(page),
    "--page-size",
    String(pageSize),
  ];

  if (account) args.push("--account", normalizeString(account));
  if (query) args.push(query);

  return runCli({
    command: process.env.HIMALAYA_BIN || "himalaya",
    args,
    maxRawBytes,
  });
}

function emailListResponse({
  folder,
  query,
  items,
  pageSize,
  maxItems,
  pagesScanned,
  allPages,
  complete,
  capped,
  hasMore,
}) {
  return {
    ok: true,
    status: "ok",
    exit_code: 0,
    command: "himalaya envelope list",
    folder,
    query,
    all_pages: allPages,
    page_size: pageSize,
    returned_count: items.length,
    total_count: complete ? items.length : null,
    pages_scanned: pagesScanned,
    max_items: maxItems,
    has_more: hasMore,
    complete,
    exact: complete,
    capped,
    items,
    answer_text: formatEmailListAnswer(items, folder, {
      pageSize,
      maxItems,
      allPages,
      pagesScanned,
      exact: complete,
      capped,
      hasMore,
    }),
  };
}

function compactCliResult(result) {
  const { raw_json, raw_truncated, parsed_json, stderr, raw_message_buffer, ...compact } = result;
  return {
    ...compact,
    raw_json: "",
    raw_truncated: false,
    stderr: stderr ? truncateUtf8(stderr, 1_000).value : "",
  };
}

function isHimalayaPageOutOfBounds(result) {
  const text = `${result.message || ""}\n${result.stderr || ""}`.toLowerCase();
  return text.includes("out of bound") || text.includes("out of range");
}

function formatEmailListAnswer(
  envelopes,
  folder,
  {
    page,
    pageSize,
    maxItems,
    allPages = false,
    pagesScanned = 1,
    exact = false,
    capped = false,
    hasMore = false,
  } = {}
) {
  const moreText =
    hasMore === true
      ? " There are more matching emails beyond this cap."
      : hasMore === null
        ? " There may be more matching emails beyond this cap."
        : "";
  const qualifier = capped
    ? ` I stopped after ${pagesScanned} pages and returned at most ${maxItems || envelopes.length} emails.${moreText}`
    : "";

  if (envelopes.length === 0) {
    return allPages
      ? `Himalaya found no matching emails in ${folder}.${qualifier}`
      : `Himalaya found no matching emails on page ${page || 1} of ${folder}.`;
  }

  const lines = envelopes.slice(0, 5).map((item, index) => {
    const subject = item.subject || "(no subject)";
    const sender = item.from ? ` from ${item.from}` : "";
    return `${index + 1}. ${subject}${sender}, dated ${item.date || "unknown date"}.`;
  });

  if (allPages) {
    const totalText = exact
      ? `Himalaya returned all ${envelopes.length} email envelopes from ${folder}.`
      : `Himalaya returned ${envelopes.length} email envelopes from ${folder}, but this is capped and may be partial.`;
    return [totalText + qualifier, ...lines].filter(Boolean).join("\n");
  }

  const totalHint = exact
    ? ` Since page 1 returned fewer than the page size, this is the complete list for ${folder}.`
    : " Use all_pages=true on himalaya_email_list when Andrew asks for the complete list or total count.";

  return [
    `Himalaya returned ${envelopes.length} email envelopes from page ${page || 1} of ${folder}.${totalHint}`,
    pageSize ? `Page size: ${pageSize}.` : "",
    ...lines,
  ]
    .filter(Boolean)
    .join("\n");
}

function formatOtterListAnswer(speeches) {
  if (speeches.length === 0) {
    return "Otter returned no transcripts for that query.";
  }

  const lines = speeches.slice(0, 5).map((speech, index) => {
    const title = speech.title || "Untitled transcript";
    const date = speech.created_at || speech.modified_at || speech.date;
    return `${index + 1}. ${title}${date ? `, dated ${date}` : ""}.`;
  });
  return [
    `Otter returned ${speeches.length} transcripts. Use the structured tool result to pick a transcript if Andrew asks for raw JSON.`,
    ...lines,
  ].join("\n");
}

function formatGithubCliAnswer(action, parsed) {
  if (Array.isArray(parsed)) {
    return `GitHub CLI returned ${parsed.length} items for ${action}.`;
  }

  if (parsed && typeof parsed === "object") {
    const title = parsed.title || parsed.nameWithOwner || parsed.url || action;
    return `GitHub CLI returned data for ${title}.`;
  }

  return `GitHub CLI completed ${action}.`;
}

function normalizeGithubRepoList(parsed) {
  if (Array.isArray(parsed)) {
    return {
      totalCount: null,
      items: parsed.map(compactGithubRepo).filter(Boolean),
    };
  }

  const repos = parsed?.data?.viewer?.repositories;
  if (repos && Array.isArray(repos.nodes)) {
    return {
      totalCount: Number.isInteger(repos.totalCount) ? repos.totalCount : null,
      items: repos.nodes.map(compactGithubRepo).filter(Boolean),
    };
  }

  return { totalCount: null, items: [] };
}

function compactGithubRepo(repo) {
  if (!repo || typeof repo !== "object") return null;
  const nameWithOwner = repo.nameWithOwner || repo.fullName || "";
  if (!nameWithOwner) return null;
  return {
    name_with_owner: nameWithOwner,
    owner: repo.owner?.login || String(nameWithOwner).split("/")[0] || "",
    name: String(nameWithOwner).split("/").slice(1).join("/") || repo.name || "",
    description: normalizeString(repo.description),
    visibility: normalizeString(repo.visibility).toLowerCase(),
    is_private: Boolean(repo.isPrivate),
    is_archived: Boolean(repo.isArchived),
    is_fork: Boolean(repo.isFork),
    pushed_at: repo.pushedAt || "",
    updated_at: repo.updatedAt || "",
    url: repo.url || "",
    primary_language: repo.primaryLanguage?.name || repo.language || "",
    viewer_permission: repo.viewerPermission || "",
  };
}

function filterGithubRepos(items, { query, visibility, includeArchived, includeForks }) {
  const queryParts = normalizeString(query)
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  return items.filter((item) => {
    if (!includeArchived && item.is_archived) return false;
    if (!includeForks && item.is_fork) return false;
    if (visibility && item.visibility !== visibility) return false;
    if (queryParts.length === 0) return true;
    const haystack = [
      item.name_with_owner,
      item.description,
      item.owner,
      item.primary_language,
      item.viewer_permission,
      item.visibility,
    ]
      .join(" ")
      .toLowerCase();
    return queryParts.every((part) => haystack.includes(part));
  });
}

function sortGithubRepos(items, sort) {
  const timestampField = sort === "updated" ? "updated_at" : "pushed_at";
  return [...items].sort((left, right) => {
    if (sort === "name") {
      return left.name_with_owner.localeCompare(right.name_with_owner);
    }

    const rightTime = Date.parse(right[timestampField] || right.updated_at || "");
    const leftTime = Date.parse(left[timestampField] || left.updated_at || "");
    return (Number.isNaN(rightTime) ? 0 : rightTime) - (Number.isNaN(leftTime) ? 0 : leftTime);
  });
}

function formatGithubRepoListAnswer({
  items,
  owner,
  query,
  visibility,
  sort,
  totalCount,
  availableCount,
}) {
  const scope = owner
    ? `${owner} repositories`
    : "repositories across Andrew's personal, collaborator, and organization access";
  const filters = [
    visibility ? `${visibility} only` : "",
    query ? `matching ${query}` : "",
  ].filter(Boolean);
  const sortedBy = sort === "updated" ? "recent update" : sort === "name" ? "name" : "recent push";

  if (items.length === 0) {
    return `I found no ${scope}${filters.length ? ` ${filters.join(", ")}` : ""}.`;
  }

  const topItems = githubReposForVoiceSummary(items, { owner }).map((item) => {
    const privacy = item.is_private ? "private" : "public";
    const language = item.primary_language ? `, ${item.primary_language}` : "";
    return `${item.name_with_owner} (${privacy}${language})`;
  });
  const countText =
    typeof totalCount === "number"
      ? `${totalCount} total accessible`
      : `${availableCount} available in this result set`;
  const moreText = availableCount > items.length ? ` I returned ${items.length}; narrow by owner or query for more.` : "";

  return `GitHub returned ${items.length} ${scope}, sorted by ${sortedBy}. ${countText}. Top results: ${topItems.join("; ")}.${moreText}`;
}

function githubReposForVoiceSummary(items, { owner }) {
  const selected = items.slice(0, owner ? 6 : 5);
  if (owner) return selected;

  const selectedNames = new Set(selected.map((item) => item.name_with_owner));
  const selectedOwners = new Set(selected.map((item) => item.owner));
  for (const item of items) {
    if (selected.length >= 8) break;
    if (selectedOwners.has(item.owner) || selectedNames.has(item.name_with_owner)) continue;
    selected.push(item);
    selectedOwners.add(item.owner);
    selectedNames.add(item.name_with_owner);
  }

  return selected;
}

function splitSearchQuery(query) {
  return normalizeString(query)
    .match(/"[^"]+"|'[^']+'|\S+/g)
    ?.map((part) => part.replace(/^["']|["']$/g, ""))
    .filter(Boolean) || [];
}

function missingField(field, message) {
  return {
    ok: false,
    status: "missing_field",
    field,
    message,
    items: [],
    answer_text: message,
  };
}

function confirmationRequired(message) {
  return {
    ok: false,
    status: "confirmation_required",
    message,
    answer_text: message,
  };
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
    .replace(/github_pat_[A-Za-z0-9_]+/g, "github_pat_[redacted]")
    .replace(/gh[opsu]_[A-Za-z0-9_]+/g, "gh_[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/"access_token"\s*:\s*"[^"]+"/gi, '"access_token":"[redacted]"')
    .replace(/"refresh_token"\s*:\s*"[^"]+"/gi, '"refresh_token":"[redacted]"');
}

function normalizeString(value, fallback = "") {
  const normalized = String(value ?? "").trim();
  return normalized || fallback;
}

function normalizeIdList(ids, fallbackId) {
  const values = Array.isArray(ids)
    ? ids
    : normalizeString(ids)
      ? normalizeString(ids)
          .split(",")
          .map((value) => value.trim())
      : [];
  if (values.length === 0 && normalizeString(fallbackId)) values.push(fallbackId);
  return Array.from(
    new Set(values.map((value) => normalizeString(value)).filter(Boolean))
  );
}

function normalizeHeaderValue(value) {
  return normalizeString(value).replace(/[\r\n]+/g, " ").trim();
}

function hasEmailAddress(value) {
  return /[^\s@<>,"']+@[^\s@<>,"']+\.[^\s@<>,"']+/.test(String(value || ""));
}

function normalizeEnum(value, allowed, fallback) {
  const normalized = normalizeString(value).toLowerCase().replaceAll("-", "_");
  return allowed.includes(normalized) ? normalized : fallback;
}

function normalizeIssueNumber(value) {
  const number = Number.parseInt(value, 10);
  if (!Number.isInteger(number) || number <= 0) return "";
  return String(number);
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

function shellWord(value) {
  const text = String(value);
  if (/^[A-Za-z0-9_./:=@-]+$/.test(text)) return text;
  return JSON.stringify(text);
}
