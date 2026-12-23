import assert from "node:assert/strict";
import { test } from "node:test";
import { extractIcsCalendarInvites } from "../fastify-app/cli-tools.mjs";
import {
  conversationHistoryGet,
  archiveElevenLabsConversation,
  setConversationHistoryClientForTests,
  resetConversationHistoryStateForTests,
} from "../fastify-app/conversation-history.mjs";

test("extractIcsCalendarInvites parses inline and base64 text/calendar VEVENT blocks", () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    "UID:evt-123@example.com",
    "SUMMARY:Andrew/Kara Intro - IBX Prep",
    "DTSTART;TZID=America/New_York:20270105T140000",
    "DTEND;TZID=America/New_York:20270105T143000",
    "LOCATION:Microsoft Teams Meeting",
    "ORGANIZER:mailto:sean@example.com",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const b64 = Buffer.from(ics, "utf8").toString("base64");
  const mime = [
    "--boundary123",
    "Content-Type: text/calendar; charset=utf-8; method=REQUEST",
    "Content-Transfer-Encoding: base64",
    "",
    b64,
    "--boundary123--",
  ].join("\r\n");

  const parsed = extractIcsCalendarInvites(mime);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].summary, "Andrew/Kara Intro - IBX Prep");
  assert.equal(parsed[0].start, "2027-01-05T14:00:00 (America/New_York)");
  assert.equal(parsed[0].end, "2027-01-05T14:30:00 (America/New_York)");
  assert.equal(parsed[0].organizer, "sean@example.com");
  assert.equal(parsed[0].method, "REQUEST");
});

test("conversationHistory archives and returns redacted run_cli params_summary and tool_results", async () => {
  const rows = new Map();
  setConversationHistoryClientForTests({
    schemaReady: true,
    async query(sql, params = []) {
      if (sql.includes("INSERT INTO phoneclaw_conversations")) {
        rows.set(params[0], {
          conversation_id: params[0],
          twilio_call_sid: params[1],
          caller_number: params[2],
          started_at: params[3],
          ended_at: params[4],
          duration_seconds: params[5],
          status: params[6],
          transcript: params[7],
          summary: params[8],
          keywords: params[9],
          tool_calls: params[10],
          tool_results: params[11],
          metadata: params[12],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("WHERE conversation_id = ?")) {
        const row = rows.get(params[0]);
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      return { rows: [], rowCount: 0 };
    },
  });

  try {
    await archiveElevenLabsConversation({
      apiKey: "test-key",
      conversationId: "conv_test_1",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          conversation_id: "conv_test_1",
          status: "done",
          start_time_unix_secs: 1766500000,
          metadata: { call_duration_secs: 45 },
          transcript: [
            {
              role: "agent",
              message: "Checking your calendar.",
              tool_calls: [
                {
                  tool_name: "run_cli",
                  params_as_json: JSON.stringify({
                    command: "phoneclaw",
                    args: ["gcal", "agenda"],
                    confirmed: false,
                    api_key: "super-secret",
                  }),
                },
              ],
              tool_results: [
                {
                  tool_name: "run_cli",
                  is_error: false,
                  result_value: JSON.stringify({
                    ok: true,
                    status: "ok",
                    action: "gcal_agenda",
                    answer_text: "Found 2 upcoming events.",
                  }),
                },
              ],
            },
          ],
        }),
      }),
    });

    const got = await conversationHistoryGet({
      conversationId: "conv_test_1",
      includeTools: true,
    });
    assert.equal(got.ok, true);
    assert.equal(got.conversation.tool_calls.length, 1);
    assert.equal(got.conversation.tool_calls[0].params_summary.command, "phoneclaw");
    assert.deepEqual(got.conversation.tool_calls[0].params_summary.args, ["gcal", "agenda"]);
    assert.equal(got.conversation.tool_results.length, 1);
    assert.equal(got.conversation.tool_results[0].action, "gcal_agenda");
    assert.equal(got.conversation.tool_results[0].answer_text, "Found 2 upcoming events.");
  } finally {
    resetConversationHistoryStateForTests();
  }
});
