import crypto from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { loadPhoneclawEnv } from "../shared/load-env-file.mjs";

loadPhoneclawEnv();

const apiBase = (process.env.CONVERSATION_D1_API_BASE || "https://api.cloudflare.com/client/v4").replace(
  /\/+$/,
  ""
);
const accountId = process.env.CONVERSATION_D1_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID || "";
const apiToken = process.env.CONVERSATION_D1_API_TOKEN || process.env.CLOUDFLARE_API_TOKEN || "";
const databaseId = process.env.CONVERSATION_D1_DATABASE_ID || "";
const email = String(process.env.VISUALIZER_EMAIL || "").trim().toLowerCase();
const name = String(process.env.VISUALIZER_NAME || "Andrew Furman").trim();
const password = String(process.env.VISUALIZER_PASSWORD || "");

if (!accountId || !apiToken || !databaseId) {
  console.error("Missing CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, or CONVERSATION_D1_DATABASE_ID.");
  process.exit(1);
}
if (!email || !password) {
  console.error("Missing VISUALIZER_EMAIL or VISUALIZER_PASSWORD.");
  process.exit(1);
}

const d1Url = `${apiBase}/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}/query`;

async function d1(sql, params = []) {
  const response = await fetch(d1Url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ sql, params }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) {
    throw new Error(`D1 query failed (${response.status}): ${JSON.stringify(body.errors || body)}`);
  }
  return body.result?.[0] || { results: [] };
}

const schemaStatements = [
  `CREATE TABLE IF NOT EXISTS "user" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL UNIQUE,
    "emailVerified" INTEGER NOT NULL DEFAULT 0,
    "image" TEXT,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS "session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "expiresAt" TEXT NOT NULL,
    "token" TEXT NOT NULL UNIQUE,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS "session_userId_idx" ON "session" ("userId")`,
  `CREATE TABLE IF NOT EXISTS "account" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "idToken" TEXT,
    "accessTokenExpiresAt" TEXT,
    "refreshTokenExpiresAt" TEXT,
    "scope" TEXT,
    "password" TEXT,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS "account_userId_idx" ON "account" ("userId")`,
  `CREATE TABLE IF NOT EXISTS "verification" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS "verification_identifier_idx" ON "verification" ("identifier")`,
];

for (const sql of schemaStatements) {
  await d1(sql);
}

const now = new Date().toISOString();
const hashed = await hashPassword(password);

const existingUser = await d1(`SELECT "id" FROM "user" WHERE LOWER("email") = LOWER(?)`, [email]);
let userId = existingUser.results?.[0]?.id;
let created = false;
if (!userId) {
  userId = crypto.randomUUID();
  created = true;
  await d1(
    `INSERT INTO "user" ("id", "name", "email", "emailVerified", "image", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, NULL, ?, ?)`,
    [userId, name, email, now, now]
  );
} else {
  await d1(`UPDATE "user" SET "name" = ?, "emailVerified" = 1, "updatedAt" = ? WHERE "id" = ?`, [
    name,
    now,
    userId,
  ]);
}

const existingAccount = await d1(
  `SELECT "id" FROM "account" WHERE "userId" = ? AND "providerId" = ?`,
  [userId, "credential"]
);
if (!existingAccount.results?.[0]?.id) {
  await d1(
    `INSERT INTO "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [crypto.randomUUID(), userId, "credential", userId, hashed, now, now]
  );
} else {
  await d1(`UPDATE "account" SET "password" = ?, "updatedAt" = ? WHERE "id" = ?`, [
    hashed,
    now,
    existingAccount.results[0].id,
  ]);
}

console.log(JSON.stringify({ ok: true, created, email, user_id: userId }, null, 2));
