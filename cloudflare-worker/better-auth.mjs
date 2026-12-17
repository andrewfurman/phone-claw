import { betterAuth } from "better-auth";
import { Kysely } from "kysely";
import { D1Dialect } from "kysely-d1";

const DEFAULT_TRUSTED_ORIGINS = [
  "https://phoneclaw.aifurman.com",
  "https://webhooks.aifurman.com",
];

export function isBetterAuthConfigured(env) {
  return Boolean(env?.PHONECLAW_DB && env?.BETTER_AUTH_SECRET);
}

export function createVisualizerAuth(env, baseURL) {
  if (!isBetterAuthConfigured(env)) return null;

  const db = new Kysely({
    dialect: new D1Dialect({ database: env.PHONECLAW_DB }),
  });

  const trustedOrigins = [...DEFAULT_TRUSTED_ORIGINS];
  if (baseURL && !trustedOrigins.includes(baseURL)) {
    trustedOrigins.push(baseURL);
  }

  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL,
    basePath: "/api/auth",
    trustedOrigins,
    database: {
      db,
      type: "sqlite",
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
    },
    advanced: {
      useSecureCookies: baseURL ? baseURL.startsWith("https://") : true,
    },
  });
}
