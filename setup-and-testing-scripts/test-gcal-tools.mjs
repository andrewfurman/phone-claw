import assert from "node:assert/strict";
import { test } from "node:test";
import {
  gcalAgenda,
  gcalEventsList,
  gcalEventGet,
  gcalEventCreate,
  gcalEventRespond,
  gcalEventUpdate,
} from "../fastify-app/gcal-tools.mjs";

function makeFakeGws(handler) {
  const calls = [];
  const execFile = (bin, args, _opts, cb) => {
    calls.push({ bin, args });
    try {
      const out = handler(args);
      cb(null, typeof out === "string" ? out : JSON.stringify(out), "");
    } catch (err) {
      cb(err, "", err.message || "error");
    }
  };
  return { calls, deps: { execFile, gwsBin: "gws" } };
}

test("gcalAgenda calls gws calendar +agenda with JSON format and timezone", async () => {
  const { calls, deps } = makeFakeGws(() => ({
    events: [{ id: "ev1", summary: "Gymnastics", start: "2026-12-23T10:00:00-05:00" }],
  }));
  const res = await gcalAgenda({ today: true, deps });
  assert.equal(res.ok, true);
  assert.equal(res.returned_count, 1);
  assert.deepEqual(calls[0].args, [
    "calendar",
    "+agenda",
    "--format",
    "json",
    "--timezone",
    "America/New_York",
    "--today",
  ]);
});

test("gcalEventsList and gcalEventGet return summarized events", async () => {
  const { calls, deps } = makeFakeGws(args => {
    if (args[2] === "list") {
      return {
        items: [
          {
            id: "ev-123",
            summary: "Dentist",
            start: { dateTime: "2026-12-24T14:00:00-05:00" },
            end: { dateTime: "2026-12-24T15:00:00-05:00" },
            attendees: [{ email: "aifurman@gmail.com", self: true, responseStatus: "needsAction" }],
          },
        ],
      };
    }
    return {
      id: "ev-123",
      summary: "Dentist",
      start: { dateTime: "2026-12-24T14:00:00-05:00" },
      end: { dateTime: "2026-12-24T15:00:00-05:00" },
    };
  });
  const listRes = await gcalEventsList({ query: "Dentist", deps });
  assert.equal(listRes.ok, true);
  assert.equal(listRes.events[0].id, "ev-123");
  assert.equal(listRes.events[0].attendees[0].response_status, "needsAction");

  const getRes = await gcalEventGet({ eventId: "ev-123", deps });
  assert.equal(getRes.ok, true);
  assert.equal(getRes.event.summary, "Dentist");
  assert.equal(calls.length, 2);
});

test("gcalEventCreate requires preview confirmation before calling gws calendar events insert", async () => {
  const { calls, deps } = makeFakeGws(args => {
    const body = JSON.parse(args[args.indexOf("--json") + 1]);
    return { id: "new-ev-1", ...body };
  });

  const preview = await gcalEventCreate({
    summary: "☕ Coffee w/ Joe",
    start: "2026-12-24T09:00:00-05:00",
    end: "2026-12-24T09:45:00-05:00",
    location: "Tatte Bakery",
    attendees: ["joe@example.com"],
    confirmed: false,
    deps,
  });
  assert.equal(preview.ok, false);
  assert.equal(preview.status, "confirmation_required");
  assert.ok(preview.confirmation_id);
  assert.equal(calls.length, 0);

  // Mismatched payload with same confirmation_id is rejected
  const mismatch = await gcalEventCreate({
    summary: "Different title",
    start: "2026-12-24T09:00:00-05:00",
    end: "2026-12-24T09:45:00-05:00",
    location: "Tatte Bakery",
    attendees: ["joe@example.com"],
    confirmed: true,
    confirmationId: preview.confirmation_id,
    deps,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.status, "invalid_confirmation");
  assert.equal(calls.length, 0);

  // Matching confirmation executes insert
  const created = await gcalEventCreate({
    summary: "☕ Coffee w/ Joe",
    start: "2026-12-24T09:00:00-05:00",
    end: "2026-12-24T09:45:00-05:00",
    location: "Tatte Bakery",
    attendees: ["joe@example.com"],
    confirmed: true,
    confirmationId: preview.confirmation_id,
    deps,
  });
  assert.equal(created.ok, true);
  assert.equal(created.event.id, "new-ev-1");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[2], "insert");
  const params = JSON.parse(calls[0].args[calls[0].args.indexOf("--params") + 1]);
  assert.equal(params.sendUpdates, "all");
});

test("gcalEventRespond preserves other attendees and previews before patching", async () => {
  const { calls, deps } = makeFakeGws(args => {
    if (args[2] === "get") {
      return {
        id: "inv-42",
        summary: "Family Dinner",
        start: { dateTime: "2026-12-25T18:00:00-05:00" },
        end: { dateTime: "2026-12-25T20:00:00-05:00" },
        attendees: [
          { email: "kate@example.com", responseStatus: "accepted" },
          { email: "aifurman@gmail.com", self: true, responseStatus: "needsAction" },
        ],
      };
    }
    const patch = JSON.parse(args[args.indexOf("--json") + 1]);
    return {
      id: "inv-42",
      summary: "Family Dinner",
      attendees: patch.attendees,
    };
  });

  const preview = await gcalEventRespond({
    eventId: "inv-42",
    response: "accept",
    confirmed: false,
    deps,
  });
  assert.equal(preview.ok, false);
  assert.equal(preview.status, "confirmation_required");
  assert.equal(preview.preview.response_status, "accepted");
  assert.equal(preview.preview.attendee_email, "aifurman@gmail.com");
  assert.equal(calls.length, 1); // only get, no patch

  const accepted = await gcalEventRespond({
    eventId: "inv-42",
    response: "accept",
    confirmed: true,
    confirmationId: preview.confirmation_id,
    deps,
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.response_status, "accepted");
  const patchCall = calls.find(c => c.args[2] === "patch");
  assert.ok(patchCall);
  const patchedBody = JSON.parse(patchCall.args[patchCall.args.indexOf("--json") + 1]);
  assert.equal(patchedBody.attendees.length, 2);
  assert.equal(patchedBody.attendees[0].email, "kate@example.com");
  assert.equal(patchedBody.attendees[1].responseStatus, "accepted");
});

test("gcalEventUpdate merges addAttendees and previews before patching", async () => {
  const { calls, deps } = makeFakeGws(args => {
    if (args[2] === "get") {
      return {
        id: "ev-99",
        summary: "Doctor",
        start: { dateTime: "2026-12-26T10:00:00-05:00" },
        end: { dateTime: "2026-12-26T11:00:00-05:00" },
        attendees: [{ email: "aifurman@gmail.com", self: true }],
      };
    }
    const patch = JSON.parse(args[args.indexOf("--json") + 1]);
    return { id: "ev-99", summary: patch.summary || "Doctor", ...patch };
  });

  const preview = await gcalEventUpdate({
    eventId: "ev-99",
    summary: "🏥 Pediatrician",
    location: "123 Main St",
    addAttendees: ["kate@example.com"],
    confirmed: false,
    deps,
  });
  assert.equal(preview.ok, false);
  assert.equal(preview.status, "confirmation_required");
  assert.equal(calls.length, 1);

  const updated = await gcalEventUpdate({
    eventId: "ev-99",
    summary: "🏥 Pediatrician",
    location: "123 Main St",
    addAttendees: ["kate@example.com"],
    confirmed: true,
    confirmationId: preview.confirmation_id,
    deps,
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.event.summary, "🏥 Pediatrician");
  const patchCall = calls.find(c => c.args[2] === "patch");
  const patchedBody = JSON.parse(patchCall.args[patchCall.args.indexOf("--json") + 1]);
  assert.equal(patchedBody.attendees.length, 2);
  assert.equal(patchedBody.location, "123 Main St");
});
