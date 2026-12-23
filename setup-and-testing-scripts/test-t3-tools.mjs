import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildEffortOption,
  normalizeProvider,
  t3Environments,
  t3SessionsList,
  t3SessionStatus,
  t3SessionStart,
} from "../fastify-app/t3-tools.mjs";
import { loadCliPrograms } from "../fastify-app/cli-programs.mjs";

function makeFakeT3(handler, projects = [{ project_id: "proj-1", title: "Main Project" }]) {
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
  return {
    calls,
    deps: {
      execFile,
      t3Bin: "t3",
      listProjects: async () => projects,
    },
  };
}

test("provider aliases and effort option mapping cover Claude Code, Google Antigravity, and Codex", () => {
  assert.equal(normalizeProvider("Claude Code"), "claudeAgent");
  assert.equal(normalizeProvider("Google Anti-Gravity"), "antigravity");
  assert.equal(normalizeProvider("codex"), "codex");
  assert.equal(buildEffortOption("Claude Code", "high"), "effort=high");
  assert.equal(buildEffortOption("Google Anti-Gravity", "medium"), "thought_level=medium");
  assert.equal(buildEffortOption("codex", "high"), "reasoningEffort=high");
});

test("t3Environments returns local name and linked environments", async () => {
  const { deps } = makeFakeT3(args => {
    if (args[1] === "name") return "EC2 Phone Claw Bridge";
    if (args[1] === "list") return [{ environmentId: "env-mac", name: "MacBook Pro", online: true }];
    return {};
  });
  const res = await t3Environments({ deps });
  assert.equal(res.ok, true);
  assert.equal(res.local_environment, "EC2 Phone Claw Bridge");
  assert.equal(res.linked_environments.length, 1);
});

test("t3SessionsList lists sessions across projects sorted newest first", async () => {
  const { calls, deps } = makeFakeT3(
    args => {
      const proj = args[args.indexOf("--project") + 1];
      if (proj === "proj-1") {
        return [
          {
            threadId: "t-old",
            projectId: "proj-1",
            title: "Older task",
            status: "idle",
            providerInstanceId: "claudeAgent",
            model: "claude-sonnet-4-6",
            updatedAt: "2026-12-22T12:00:00Z",
          },
        ];
      }
      return [
        {
          threadId: "t-new",
          projectId: "proj-2",
          title: "Morning PRs",
          status: "running",
          providerInstanceId: "antigravity",
          model: "gemini-4-neon",
          openPullRequestCount: 2,
          updatedAt: "2026-12-23T14:30:00Z",
        },
      ];
    },
    [
      { project_id: "proj-1", title: "Project One" },
      { project_id: "proj-2", title: "Project Two" },
    ],
  );
  const res = await t3SessionsList({ deps });
  assert.equal(res.ok, true);
  assert.equal(res.returned_count, 2);
  assert.equal(res.sessions[0].thread_id, "t-new");
  assert.equal(res.sessions[1].thread_id, "t-old");
  assert.equal(calls.length, 2);
});

test("t3SessionStatus calls t3 thread show and summarizes latest messages", async () => {
  const { calls, deps } = makeFakeT3(() => ({
    thread: {
      threadId: "t-123",
      title: "Fix tests",
      status: "running",
      providerInstanceId: "claudeAgent",
      model: "claude-opus-4-7",
      waitingForInput: false,
      updatedAt: "2026-12-23T14:35:00Z",
    },
    messages: [
      { role: "user", text: "Fix the failing tests." },
      { role: "assistant", text: "Running the suite now." },
    ],
  }));
  const res = await t3SessionStatus({ threadId: "t-123", messages: 3, deps });
  assert.equal(res.ok, true);
  assert.equal(res.session.status, "running");
  assert.equal(res.latest_messages.length, 2);
  assert.deepEqual(calls[0].args, ["thread", "show", "--messages", "3", "--json", "t-123"]);
});

test("t3SessionStart requires preview confirmation and passes provider, model, and effort", async () => {
  const { calls, deps } = makeFakeT3(args => {
    if (args[0] === "environment" && args[1] === "name") return "EC2 Phone Claw Bridge";
    if (args[0] === "environment" && args[1] === "list") return [];
    if (args[0] === "thread" && args[1] === "start") {
      return { threadId: "t-new-99", link: "https://app.t3.codes/threads/env/t-new-99" };
    }
    return {};
  });

  const preview = await t3SessionStart({
    environment: "EC2 Phone Claw Bridge",
    project: "proj-1",
    message: "Investigate flaky CI",
    provider: "Claude Code",
    model: "claude-opus-4-7",
    effort: "high",
    confirmed: false,
    deps,
  });
  assert.equal(preview.ok, false);
  assert.equal(preview.status, "confirmation_required");
  assert.ok(preview.confirmation_id);
  assert.equal(preview.preview.provider, "claudeAgent");
  assert.deepEqual(preview.preview.options, ["effort=high"]);
  assert.equal(calls.filter(c => c.args[1] === "start").length, 0);

  // Mismatched confirmation is rejected
  const bad = await t3SessionStart({
    environment: "EC2 Phone Claw Bridge",
    project: "proj-1",
    message: "Different prompt",
    provider: "Claude Code",
    model: "claude-opus-4-7",
    effort: "high",
    confirmed: true,
    confirmationId: preview.confirmation_id,
    deps,
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, "invalid_confirmation");

  // Matching confirmation starts the thread
  const started = await t3SessionStart({
    environment: "EC2 Phone Claw Bridge",
    project: "proj-1",
    message: "Investigate flaky CI",
    provider: "Claude Code",
    model: "claude-opus-4-7",
    effort: "high",
    confirmed: true,
    confirmationId: preview.confirmation_id,
    deps,
  });
  assert.equal(started.ok, true);
  assert.equal(started.thread_id, "t-new-99");
  const startCall = calls.find(c => c.args[0] === "thread" && c.args[1] === "start");
  assert.ok(startCall);
  assert.deepEqual(startCall.args, [
    "thread",
    "start",
    "--provider",
    "claudeAgent",
    "--model",
    "claude-opus-4-7",
    "--option",
    "effort=high",
    "--json",
    "proj-1",
    "Investigate flaky CI",
  ]);
});

test("cli-programs registers t3 with safe readOnlyArgs and blocked auth/uninstall args", () => {
  const previous = process.env.GENERIC_CLI_PROGRAMS_PATH;
  delete process.env.GENERIC_CLI_PROGRAMS_PATH;
  try {
    const programs = loadCliPrograms();
    assert.ok(programs.t3);
    const allowed = new Set((programs.t3.readOnlyArgs || []).map(a => JSON.stringify(a)));
    assert.equal(allowed.has(JSON.stringify(["environment", "list", "--json"])), true);
    assert.equal(allowed.has(JSON.stringify(["status"])), true);
    const blocked = new Set((programs.t3.blockedArgs || []).map(a => JSON.stringify(a)));
    assert.equal(blocked.has(JSON.stringify(["auth"])), true);
    assert.equal(blocked.has(JSON.stringify(["uninstall"])), true);
  } finally {
    if (previous === undefined) delete process.env.GENERIC_CLI_PROGRAMS_PATH;
    else process.env.GENERIC_CLI_PROGRAMS_PATH = previous;
  }
});
