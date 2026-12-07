import { beforeEach, expect, mock, spyOn, test } from "bun:test";
import "./setup.mjs";
import { db, statements } from "../src/lib/db/index.ts";

const { GET: callback } = await import("../src/routes/api/auth/google/callback/+server.ts");
const { GET: start } = await import("../src/routes/api/auth/google/+server.ts");

beforeEach(() => db.exec("DELETE FROM oauth_tokens; DELETE FROM api_keys;"));

const user = { sub: "test", username: "test" };
const eventFor = (path, user, jar = new Map()) => ({
  locals: { user },
  url: new URL(path, "http://localhost"),
  cookies: {
    get: (name) => jar.get(name),
    set: (name, value) => jar.set(name, value),
    delete: (name) => jar.delete(name)
  }
});

test("the Google callback requires a signed-in user and a matching state", async () => {
  await expect(callback(eventFor("/api/auth/google/callback", null))).rejects.toMatchObject({
    status: 401
  });
  await expect(
    callback(eventFor("/api/auth/google/callback?error=access_denied", user))
  ).rejects.toMatchObject({ status: 400 });
});

test("Google authorization returns state that is accepted once by the initiating session", async () => {
  const callbackPath = "/api/auth/google/callback";
  statements.setOAuthToken.run(
    "google",
    "",
    null,
    null,
    "test",
    "dummy",
    "http://localhost" + callbackPath,
    null
  );
  const jar = new Map();
  let state;
  try {
    await start(eventFor("/api/auth/google", user, jar));
  } catch (err) {
    expect(err.status).toBe(302);
    state = new URL(err.location).searchParams.get("state");
  }
  expect(state).toBeTruthy();
  const url = `${callbackPath}?error=access_denied&state=${state}`;

  await expect(
    callback(eventFor(url, { sub: "other", username: "other" }, jar))
  ).rejects.toMatchObject({
    status: 400
  });
  await expect(callback(eventFor(url, user, jar))).rejects.toMatchObject({ status: 302 });
  await expect(callback(eventFor(url, user, jar))).rejects.toMatchObject({ status: 400 });
});

test("startup leaves API key issuance to a signed-in user", async () => {
  mock.module("$app/environment", () => ({ building: false }));
  mock.module("$env/dynamic/private", () => ({ env: {} }));
  mock.module("../src/lib/backup-server.ts", () => ({ startBackupScheduler: () => {} }));
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    await import("../src/hooks.server.ts");
    expect(statements.getAllApiKeys.all()).toHaveLength(0);
  } finally {
    log.mockRestore();
  }
});
