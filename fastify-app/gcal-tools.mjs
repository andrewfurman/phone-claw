import { execFile } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";

const DEFAULT_TIMEOUT_MS = 25_000;
const DEFAULT_MAX_BUFFER_BYTES = 1_000_000;
const DEFAULT_TIMEZONE = "America/New_York";
const DEFAULT_CALENDAR_ID = "primary";
const CONFIRMATION_TTL_MS = 2 * 60 * 1000;
const VALID_SEND_UPDATES = new Set(["all", "externalOnly", "none"]);

const RESPONSE_STATUS_ALIASES = new Map([
  ["accept", "accepted"],
  ["accepted", "accepted"],
  ["yes", "accepted"],
  ["decline", "declined"],
  ["declined", "declined"],
  ["no", "declined"],
  ["tentative", "tentative"],
  ["maybe", "tentative"],
]);

// In-memory confirmation store for Google Calendar writes (preview -> confirm).
const pendingConfirmations = new Map();

export async function gcalAgenda({
  today,
  tomorrow,
  week,
  days,
  timezone = DEFAULT_TIMEZONE,
  calendarId,
  deps = {},
} = {}) {
  const args = ["calendar", "+agenda", "--format", "json"];
  const tz = normalizeString(timezone, DEFAULT_TIMEZONE);
  if (tz) args.push("--timezone", tz);
  if (toBoolean(today)) args.push("--today");
  else if (toBoolean(tomorrow)) args.push("--tomorrow");
  else if (toBoolean(week)) args.push("--week");
  else if (days !== undefined && days !== null && days !== "") {
    const n = clampInteger(days, 1, 30, 3);
    args.push("--days", String(n));
  }
  const cal = normalizeString(calendarId);
  if (cal) args.push("--calendar", cal);

  const result = await runGws({ args, deps });
  if (!result.ok) {
    return gcalFailure(result, { status: "gcal_agenda_failed", action: "gcal_agenda" });
  }
  const events = Array.isArray(result.parsed_json?.events)
    ? result.parsed_json.events
    : Array.isArray(result.parsed_json)
      ? result.parsed_json
      : [];
  return {
    ok: true,
    status: "ok",
    action: "gcal_agenda",
    provider: "gws",
    timezone: tz,
    returned_count: events.length,
    events,
    answer_text: events.length
      ? `Found ${events.length} upcoming Google Calendar event${events.length === 1 ? "" : "s"}.`
      : "No upcoming Google Calendar events found.",
  };
}

export async function gcalEventsList({
  calendarId = DEFAULT_CALENDAR_ID,
  timeMin,
  timeMax,
  query,
  maxResults = 20,
  singleEvents = true,
  deps = {},
} = {}) {
  const cal = normalizeString(calendarId, DEFAULT_CALENDAR_ID);
  const limit = clampInteger(maxResults, 1, 100, 20);
  const params = {
    calendarId: cal,
    maxResults: limit,
    singleEvents: toBoolean(singleEvents, true),
  };
  if (params.singleEvents) params.orderBy = "startTime";
  const tMin = normalizeString(timeMin);
  const tMax = normalizeString(timeMax);
  const q = normalizeString(query);
  if (tMin) params.timeMin = tMin;
  if (tMax) params.timeMax = tMax;
  if (q) params.q = q;

  const result = await runGws({
    args: ["calendar", "events", "list", "--params", JSON.stringify(params)],
    deps,
  });
  if (!result.ok) {
    return gcalFailure(result, { status: "gcal_events_list_failed", action: "gcal_events_list" });
  }
  const rawItems = Array.isArray(result.parsed_json?.items) ? result.parsed_json.items : [];
  const events = rawItems.map(summarizeEvent);
  return {
    ok: true,
    status: "ok",
    action: "gcal_events_list",
    provider: "gws",
    calendar_id: cal,
    returned_count: events.length,
    events,
    answer_text: events.length
      ? `Found ${events.length} Google Calendar event${events.length === 1 ? "" : "s"}.`
      : "No matching Google Calendar events found.",
  };
}

export async function gcalEventGet({
  eventId,
  calendarId = DEFAULT_CALENDAR_ID,
  deps = {},
} = {}) {
  const id = normalizeString(eventId);
  if (!id) return missingField("event_id", "An event_id is required.");
  const cal = normalizeString(calendarId, DEFAULT_CALENDAR_ID);

  const result = await runGws({
    args: ["calendar", "events", "get", "--params", JSON.stringify({ calendarId: cal, eventId: id })],
    deps,
  });
  if (!result.ok) {
    return gcalFailure(result, { status: "gcal_event_get_failed", action: "gcal_event_get" });
  }
  const event = summarizeEvent(result.parsed_json || {});
  return {
    ok: true,
    status: "ok",
    action: "gcal_event_get",
    provider: "gws",
    calendar_id: cal,
    event,
    answer_text: event.summary
      ? `Event "${event.summary}" (${event.start || "no start time"}).`
      : `Loaded Google Calendar event ${id}.`,
  };
}

export async function gcalEventCreate({
  calendarId = DEFAULT_CALENDAR_ID,
  summary,
  start,
  end,
  location,
  description,
  attendees,
  recurrence,
  timezone = DEFAULT_TIMEZONE,
  sendUpdates,
  confirmed = false,
  confirmationId,
  deps = {},
} = {}) {
  const title = normalizeString(summary);
  const startRaw = normalizeString(start);
  const endRaw = normalizeString(end);
  if (!title) return missingField("summary", "An event summary/title is required.");
  if (!startRaw) return missingField("start", "An event start time (ISO 8601 or YYYY-MM-DD) is required.");
  if (!endRaw) return missingField("end", "An event end time (ISO 8601 or YYYY-MM-DD) is required.");

  const cal = normalizeString(calendarId, DEFAULT_CALENDAR_ID);
  const tz = normalizeString(timezone, DEFAULT_TIMEZONE);
  const startObj = buildEventTime(startRaw, tz);
  const endObj = buildEventTime(endRaw, tz);
  if (!startObj || !endObj) {
    return {
      ok: false,
      status: "invalid_time",
      action: "gcal_create",
      message: "Start and end must be RFC 3339 date-times (e.g. 2026-12-23T14:00:00-05:00) or YYYY-MM-DD dates.",
      answer_text: "Provide valid ISO 8601 start and end times for the calendar event.",
    };
  }

  const attendeeList = normalizeAttendees(attendees);
  const recurrenceList = normalizeStringList(recurrence);
  const effectiveSendUpdates = normalizeSendUpdates(
    sendUpdates,
    attendeeList.length > 0 ? "all" : "none",
  );
  if (!effectiveSendUpdates) {
    return {
      ok: false,
      status: "invalid_send_updates",
      action: "gcal_create",
      message: "send_updates must be all, externalOnly, or none.",
      answer_text: "send_updates must be all, externalOnly, or none.",
    };
  }

  const body = {
    summary: title,
    start: startObj,
    end: endObj,
  };
  const loc = normalizeString(location);
  const desc = normalizeString(description);
  if (loc) body.location = loc;
  if (desc) body.description = desc;
  if (attendeeList.length) body.attendees = attendeeList.map(email => ({ email }));
  if (recurrenceList.length) body.recurrence = recurrenceList;

  const params = { calendarId: cal, sendUpdates: effectiveSendUpdates };
  const preview = {
    calendar_id: cal,
    summary: title,
    start: startRaw,
    end: endRaw,
    timezone: tz,
    location: loc || null,
    description: desc || null,
    attendees: attendeeList,
    recurrence: recurrenceList,
    send_updates: effectiveSendUpdates,
  };

  const hash = payloadHash({ action: "gcal_create", params, body });
  const gate = checkConfirmation({
    action: "gcal_create",
    confirmed,
    confirmationId,
    hash,
    preview,
    answerText: buildCreatePreviewText(preview),
  });
  if (gate) return gate;

  const result = await runGws({
    args: [
      "calendar",
      "events",
      "insert",
      "--params",
      JSON.stringify(params),
      "--json",
      JSON.stringify(body),
    ],
    deps,
  });
  if (!result.ok) {
    return gcalFailure(result, { status: "gcal_create_failed", action: "gcal_create" });
  }
  const created = summarizeEvent(result.parsed_json || {});
  return {
    ok: true,
    status: "ok",
    action: "gcal_create",
    provider: "gws",
    calendar_id: cal,
    event: created,
    answer_text: `Created Google Calendar event "${created.summary || title}".`,
  };
}

export async function gcalEventRespond({
  eventId,
  calendarId = DEFAULT_CALENDAR_ID,
  response,
  attendeeEmail,
  comment,
  sendUpdates = "all",
  confirmed = false,
  confirmationId,
  deps = {},
} = {}) {
  const id = normalizeString(eventId);
  if (!id) return missingField("event_id", "An event_id is required.");
  const responseStatus = RESPONSE_STATUS_ALIASES.get(normalizeString(response).toLowerCase());
  if (!responseStatus) {
    return {
      ok: false,
      status: "invalid_response",
      action: "gcal_respond",
      message: "response must be accepted, declined, or tentative.",
      answer_text: "Specify whether to accept, decline, or mark tentative on the invite.",
    };
  }
  const effectiveSendUpdates = normalizeSendUpdates(sendUpdates, "all");
  if (!effectiveSendUpdates) {
    return {
      ok: false,
      status: "invalid_send_updates",
      action: "gcal_respond",
      message: "send_updates must be all, externalOnly, or none.",
      answer_text: "send_updates must be all, externalOnly, or none.",
    };
  }
  const cal = normalizeString(calendarId, DEFAULT_CALENDAR_ID);

  // Fetch existing event so we preserve all other attendees and show an accurate preview.
  const existingRes = await runGws({
    args: ["calendar", "events", "get", "--params", JSON.stringify({ calendarId: cal, eventId: id })],
    deps,
  });
  if (!existingRes.ok) {
    return gcalFailure(existingRes, { status: "gcal_event_get_failed", action: "gcal_respond" });
  }
  const existing = existingRes.parsed_json || {};
  const existingAttendees = Array.isArray(existing.attendees) ? existing.attendees : [];
  const requestedEmail = normalizeString(attendeeEmail).toLowerCase();
  const fallbackEmail = normalizeString(
    process.env.GOOGLE_CALENDAR_EMAIL || (cal.includes("@") ? cal : "aifurman@gmail.com"),
  ).toLowerCase();

  let targetIdx = -1;
  if (requestedEmail) {
    targetIdx = existingAttendees.findIndex(
      a => normalizeString(a?.email).toLowerCase() === requestedEmail,
    );
  }
  if (targetIdx === -1) {
    targetIdx = existingAttendees.findIndex(a => a?.self === true);
  }
  if (targetIdx === -1 && fallbackEmail) {
    targetIdx = existingAttendees.findIndex(
      a => normalizeString(a?.email).toLowerCase() === fallbackEmail,
    );
  }

  const resolvedEmail =
    (targetIdx >= 0 ? normalizeString(existingAttendees[targetIdx]?.email) : "") ||
    requestedEmail ||
    fallbackEmail;
  const note = normalizeString(comment);

  const updatedAttendees = existingAttendees.map((a, idx) => {
    if (idx !== targetIdx) return a;
    const next = { ...a, responseStatus };
    if (note) next.comment = note;
    return next;
  });
  if (targetIdx === -1) {
    const added = { email: resolvedEmail, responseStatus };
    if (note) added.comment = note;
    updatedAttendees.push(added);
  }

  const params = { calendarId: cal, eventId: id, sendUpdates: effectiveSendUpdates };
  const body = { attendees: updatedAttendees };
  const summary = normalizeString(existing.summary, id);
  const start = existing?.start?.dateTime || existing?.start?.date || "";
  const preview = {
    calendar_id: cal,
    event_id: id,
    summary,
    start,
    attendee_email: resolvedEmail,
    previous_status: targetIdx >= 0 ? existingAttendees[targetIdx]?.responseStatus || null : null,
    response_status: responseStatus,
    comment: note || null,
    send_updates: effectiveSendUpdates,
  };

  const hash = payloadHash({ action: "gcal_respond", params, body });
  const gate = checkConfirmation({
    action: "gcal_respond",
    confirmed,
    confirmationId,
    hash,
    preview,
    answerText: `Ready to respond "${responseStatus}" to "${summary}"${start ? ` (${start})` : ""} as ${resolvedEmail}. Please confirm.`,
  });
  if (gate) return gate;

  const result = await runGws({
    args: [
      "calendar",
      "events",
      "patch",
      "--params",
      JSON.stringify(params),
      "--json",
      JSON.stringify(body),
    ],
    deps,
  });
  if (!result.ok) {
    return gcalFailure(result, { status: "gcal_respond_failed", action: "gcal_respond" });
  }
  const updated = summarizeEvent(result.parsed_json || {});
  return {
    ok: true,
    status: "ok",
    action: "gcal_respond",
    provider: "gws",
    calendar_id: cal,
    response_status: responseStatus,
    event: updated,
    answer_text: `Marked "${updated.summary || summary}" as ${responseStatus}.`,
  };
}

export async function gcalEventUpdate({
  eventId,
  calendarId = DEFAULT_CALENDAR_ID,
  summary,
  start,
  end,
  location,
  description,
  attendees,
  addAttendees,
  timezone = DEFAULT_TIMEZONE,
  sendUpdates = "all",
  confirmed = false,
  confirmationId,
  deps = {},
} = {}) {
  const id = normalizeString(eventId);
  if (!id) return missingField("event_id", "An event_id is required.");
  const cal = normalizeString(calendarId, DEFAULT_CALENDAR_ID);
  const tz = normalizeString(timezone, DEFAULT_TIMEZONE);
  const effectiveSendUpdates = normalizeSendUpdates(sendUpdates, "all");
  if (!effectiveSendUpdates) {
    return {
      ok: false,
      status: "invalid_send_updates",
      action: "gcal_update",
      message: "send_updates must be all, externalOnly, or none.",
      answer_text: "send_updates must be all, externalOnly, or none.",
    };
  }

  const patch = {};
  if (summary !== undefined) {
    const val = normalizeString(summary);
    if (!val) return missingField("summary", "summary cannot be empty when provided.");
    patch.summary = val;
  }
  if (start !== undefined) {
    const obj = buildEventTime(normalizeString(start), tz);
    if (!obj) {
      return {
        ok: false,
        status: "invalid_time",
        action: "gcal_update",
        message: "start must be an RFC 3339 date-time or YYYY-MM-DD date.",
        answer_text: "Provide a valid ISO 8601 start time.",
      };
    }
    patch.start = obj;
  }
  if (end !== undefined) {
    const obj = buildEventTime(normalizeString(end), tz);
    if (!obj) {
      return {
        ok: false,
        status: "invalid_time",
        action: "gcal_update",
        message: "end must be an RFC 3339 date-time or YYYY-MM-DD date.",
        answer_text: "Provide a valid ISO 8601 end time.",
      };
    }
    patch.end = obj;
  }
  if (location !== undefined) patch.location = String(location ?? "").trim();
  if (description !== undefined) patch.description = String(description ?? "").trim();

  const existingRes = await runGws({
    args: ["calendar", "events", "get", "--params", JSON.stringify({ calendarId: cal, eventId: id })],
    deps,
  });
  if (!existingRes.ok) {
    return gcalFailure(existingRes, { status: "gcal_event_get_failed", action: "gcal_update" });
  }
  const existing = existingRes.parsed_json || {};

  if (attendees !== undefined) {
    patch.attendees = normalizeAttendees(attendees).map(email => ({ email }));
  } else if (addAttendees !== undefined) {
    const extras = normalizeAttendees(addAttendees);
    if (extras.length) {
      const current = Array.isArray(existing.attendees) ? existing.attendees : [];
      const seen = new Set(current.map(a => normalizeString(a?.email).toLowerCase()).filter(Boolean));
      const merged = [...current];
      for (const email of extras) {
        if (!seen.has(email.toLowerCase())) {
          merged.push({ email });
          seen.add(email.toLowerCase());
        }
      }
      patch.attendees = merged;
    }
  }

  if (Object.keys(patch).length === 0) {
    return {
      ok: false,
      status: "no_changes",
      action: "gcal_update",
      message: "Provide at least one field to update (summary, start, end, location, description, attendees, or add_attendees).",
      answer_text: "Tell me what you want to change on the calendar event.",
    };
  }

  const params = { calendarId: cal, eventId: id, sendUpdates: effectiveSendUpdates };
  const currentSummary = normalizeString(existing.summary, id);
  const preview = {
    calendar_id: cal,
    event_id: id,
    current_summary: currentSummary,
    changes: patch,
    send_updates: effectiveSendUpdates,
  };

  const hash = payloadHash({ action: "gcal_update", params, patch });
  const gate = checkConfirmation({
    action: "gcal_update",
    confirmed,
    confirmationId,
    hash,
    preview,
    answerText: `Ready to update "${currentSummary}" (${Object.keys(patch).join(", ")}). Please confirm to apply these changes.`,
  });
  if (gate) return gate;

  const result = await runGws({
    args: [
      "calendar",
      "events",
      "patch",
      "--params",
      JSON.stringify(params),
      "--json",
      JSON.stringify(patch),
    ],
    deps,
  });
  if (!result.ok) {
    return gcalFailure(result, { status: "gcal_update_failed", action: "gcal_update" });
  }
  const updated = summarizeEvent(result.parsed_json || {});
  return {
    ok: true,
    status: "ok",
    action: "gcal_update",
    provider: "gws",
    calendar_id: cal,
    event: updated,
    answer_text: `Updated Google Calendar event "${updated.summary || currentSummary}".`,
  };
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
        message: "The confirmation_id is missing, expired, already used, or does not match these event details. Preview the action again first.",
        answer_text: "That calendar confirmation expired or changed. Please preview and confirm again.",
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

function buildCreatePreviewText(preview) {
  const attendeesText = preview.attendees.length
    ? ` inviting ${preview.attendees.join(", ")}`
    : "";
  const locText = preview.location ? ` at ${preview.location}` : "";
  return `Ready to create Google Calendar event "${preview.summary}" from ${preview.start} to ${preview.end}${locText}${attendeesText}. Please confirm to create it.`;
}

function buildEventTime(raw, timeZone) {
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return { date: raw };
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/.test(raw)) {
    const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw) ? `${raw}:00` : raw;
    return { dateTime: normalized, timeZone };
  }
  return null;
}

function summarizeEvent(ev) {
  const attendees = Array.isArray(ev?.attendees)
    ? ev.attendees.map(a => ({
        email: a?.email || "",
        display_name: a?.displayName || null,
        response_status: a?.responseStatus || null,
        self: Boolean(a?.self),
      }))
    : [];
  return {
    id: ev?.id || "",
    summary: ev?.summary || "",
    status: ev?.status || "",
    start: ev?.start?.dateTime || ev?.start?.date || "",
    end: ev?.end?.dateTime || ev?.end?.date || "",
    location: ev?.location || "",
    description: ev?.description || "",
    organizer: ev?.organizer?.email || "",
    html_link: ev?.htmlLink || "",
    attendees,
  };
}

function normalizeAttendees(raw) {
  return normalizeStringList(raw).filter(v => v.includes("@"));
}

function normalizeStringList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map(v => String(v ?? "").trim()).filter(Boolean);
  }
  return String(raw)
    .split(",")
    .map(v => v.trim())
    .filter(Boolean);
}

function normalizeSendUpdates(value, fallback) {
  const v = normalizeString(value, fallback);
  return VALID_SEND_UPDATES.has(v) ? v : "";
}

function normalizeString(value, fallback = "") {
  if (value === undefined || value === null) return fallback;
  const s = String(value).trim();
  return s || fallback;
}

function toBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  if (value === true || value === "true" || value === 1 || value === "1") return true;
  if (value === false || value === "false" || value === 0 || value === "0") return false;
  return Boolean(value);
}

function clampInteger(value, min, max, fallback) {
  const n = Number.parseInt(String(value ?? ""), 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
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

function gcalFailure(result, { status, action }) {
  const detail = normalizeString(result.stderr || result.stdout || result.message, "Google Calendar command failed.");
  return {
    ok: false,
    status,
    action,
    provider: "gws",
    exit_code: result.exit_code ?? null,
    message: detail,
    answer_text: detail,
  };
}

function runGws({ args, timeoutMs = DEFAULT_TIMEOUT_MS, deps = {} }) {
  const bin = deps.gwsBin || process.env.GWS_BIN || "gws";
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
            message: err || error.message,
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
