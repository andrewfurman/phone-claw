import test from "node:test";
import assert from "node:assert/strict";
import { contextLatest } from "../fastify-app/context-tools.mjs";

test("contextLatest passes scope, attribution, max-age, and returns digest", async () => {
  let captured = null;
  const execFile = (bin, args, _opts, cb) => {
    captured = { bin, args };
    cb(null, "# Context Digest (all)\n\n## Slack Updates\n- DM from Alice", "");
  };
  const res = await contextLatest({
    scope: "all",
    caller: "phoneclaw-voice-call",
    trigger: "user",
    deps: { execFile, disableDedupe: true },
  });
  assert.equal(res.ok, true);
  assert.equal(res.status, "ok");
  assert.equal(res.action, "context_latest");
  assert.ok(res.digest.includes("DM from Alice"));
  assert.ok(captured.args.includes("--scope"));
  assert.ok(captured.args.includes("all"));
  assert.ok(captured.args.includes("--caller"));
  assert.ok(captured.args.includes("phoneclaw-voice-call"));
});

test("contextLatest treats exit code 1 with non-empty digest as partial_ok", async () => {
  const execFile = (_bin, _args, _opts, cb) => {
    const err = Object.assign(new Error("exit 1"), { code: 1 });
    cb(err, "# Context Digest (personal)\n\n## iMessage Updates\n- Hi", "wacli unauthenticated");
  };
  const res = await contextLatest({
    scope: "personal",
    deps: { execFile, disableDedupe: true },
  });
  assert.equal(res.ok, true);
  assert.equal(res.status, "partial_ok");
  assert.equal(res.partial_error, true);
  assert.ok(res.digest.includes("iMessage Updates"));
});

test("contextLatest deduplicates concurrent calls for the same scope", async () => {
  let execCount = 0;
  const execFile = (_bin, _args, _opts, cb) => {
    execCount += 1;
    setTimeout(() => cb(null, "# Context Digest (all)\n- Item 1", ""), 25);
  };
  const [a, b] = await Promise.all([
    contextLatest({ scope: "all", deps: { execFile } }),
    contextLatest({ scope: "all", deps: { execFile } }),
  ]);
  assert.equal(execCount, 1);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(a.digest, b.digest);
});

test("contextLatest triggers non-blocking stale-while-revalidate refresh when cache is >120s old", async () => {
  const calls = [];
  const execFile = (_bin, args, _opts, cb) => {
    calls.push(args);
    cb(null, "# Context Digest (all)\n- Cached item", "");
  };
  const res = await contextLatest({
    scope: "all",
    deps: {
      execFile,
      disableDedupe: true,
      stat: async () => ({ mtimeMs: Date.now() - 180_000 }),
    },
  });
  assert.equal(res.ok, true);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes("600"));
  assert.ok(calls[1].includes("0"));
  assert.ok(calls[1].includes("phoneclaw-stale-refresh"));
});

test("contextLatest rejects invalid scope", async () => {
  const res = await contextLatest({ scope: "bogus" });
  assert.equal(res.ok, false);
  assert.equal(res.status, "invalid_scope");
});
