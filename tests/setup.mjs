import { mock } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const originalCwd = process.cwd();
const sandbox = mkdtempSync(join(tmpdir(), "cdn-tests-"));
process.chdir(sandbox);
const database = new Database(":memory:");
globalThis.__db = database;

export const requestEvent = { locals: { user: { sub: "test", username: "test" } } };

mock.module("$env/static/private", () => ({
  R2_ACCOUNT_ID: "test",
  R2_ACCESS_KEY_ID: "dummy",
  R2_SECRET_ACCESS_KEY: "dummy",
  R2_BUCKET_NAME: "test",
  R2_S3_ENDPOINT: "http://127.0.0.1:1"
}));
mock.module("$app/server", () => ({
  command: (_schema, handler) => handler,
  query: (schema, handler) => handler ?? schema,
  getRequestEvent: () => requestEvent
}));

await import("../src/lib/db/index.ts");
process.chdir(originalCwd);
const { S3 } = await import("../src/lib/r2-server.ts");
S3.config.requestHandler.handle = async () => {
  throw new Error("Storage network access is disabled in tests");
};

process.on("exit", () => {
  database.close();
  delete globalThis.__db;
  rmdirSync(join(sandbox, "data"));
  rmdirSync(sandbox);
});
