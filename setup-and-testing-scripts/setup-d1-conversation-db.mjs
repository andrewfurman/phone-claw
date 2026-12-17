import { loadPhoneclawEnv } from "../shared/load-env-file.mjs";

loadPhoneclawEnv();

const apiBase = (process.env.CONVERSATION_D1_API_BASE || "https://api.cloudflare.com/client/v4").replace(
  /\/+$/,
  ""
);
const accountId = process.env.CONVERSATION_D1_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID || "";
const apiToken = process.env.CONVERSATION_D1_API_TOKEN || process.env.CLOUDFLARE_API_TOKEN || "";
const databaseName = process.env.CONVERSATION_D1_DATABASE_NAME || "phoneclaw-conversations";
const locationHint = process.env.CONVERSATION_D1_LOCATION_HINT || "enam";

if (!accountId || !apiToken) {
  console.error(
    "Missing CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN (or CONVERSATION_D1_ACCOUNT_ID / CONVERSATION_D1_API_TOKEN)."
  );
  process.exit(1);
}

const existing = await findDatabaseByName(databaseName);
const database = existing || (await createDatabase());
await ensureSchema(database.uuid);

console.log(
  JSON.stringify(
    {
      ok: true,
      database_id: database.uuid,
      database_name: database.name,
      created: !existing,
      env_config_names: [
        "CONVERSATION_D1_DATABASE_ID",
        "CLOUDFLARE_ACCOUNT_ID",
        "CLOUDFLARE_API_TOKEN",
      ],
      next_step:
        `Set CONVERSATION_D1_DATABASE_ID=${database.uuid} (along with CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN) in /etc/phoneclaw/bridge.env, then restart phoneclaw-bridge.`,
    },
    null,
    2
  )
);

async function findDatabaseByName(name) {
  const body = await cfJson(`/accounts/${encodeURIComponent(accountId)}/d1/database`);
  return (body.result || []).find((db) => db.name === name) || null;
}

async function createDatabase() {
  const body = await cfJson(`/accounts/${encodeURIComponent(accountId)}/d1/database`, {
    method: "POST",
    body: JSON.stringify({
      name: databaseName,
      primary_location_hint: locationHint,
    }),
  });
  return body.result;
}

async function ensureSchema(databaseId) {
  const statements = [
    `CREATE TABLE IF NOT EXISTS phoneclaw_conversations (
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
    )`,
    `CREATE INDEX IF NOT EXISTS phoneclaw_conversations_started_at_idx
      ON phoneclaw_conversations (started_at DESC)`,
  ];

  for (const sql of statements) {
    await cfJson(
      `/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}/query`,
      {
        method: "POST",
        body: JSON.stringify({ sql }),
      }
    );
  }
}

async function cfJson(path, options = {}) {
  const response = await fetch(`${apiBase}${path}`, {
    ...options,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${apiToken}`,
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  if (!response.ok || body?.success === false) {
    throw new Error(
      `Cloudflare API failed (${response.status}): ${typeof body === "string" ? body : JSON.stringify(body)}`
    );
  }
  return body;
}
