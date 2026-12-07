import { beforeEach, expect, spyOn, test } from "bun:test";
import "./setup.mjs";
import { createApiKey } from "../src/lib/api-keys.ts";
import { db, statements } from "../src/lib/db/index.ts";
import { GET as list } from "../src/routes/api/v1/list/+server.ts";
import { sanitizeFilename, makeUniqueFilename } from "../src/lib/filename-utils.ts";

beforeEach(() => db.exec("DELETE FROM api_keys; DELETE FROM files;"));

test("listing accepts a directory without a trailing slash and matches literal case", async () => {
  const { key } = createApiKey({ name: "list", permissions: ["list"], scopedPaths: ["team_a"] });
  for (const [id, path] of [
    ["one", "team_a/note.txt"],
    ["two", "team_ab/note.txt"],
    ["three", "Team_a/note.txt"],
    ["four", "teamXa/note.txt"]
  ]) {
    statements.createFile.run(id, path, "txt", 1, "text/plain");
  }
  const url = new URL("http://localhost/api/v1/list?path=team_a");
  const request = new Request(url, { headers: { Authorization: `Bearer ${key}` } });
  const response = await list({ request, url });
  expect(response.status).toBe(200);
  expect((await response.json()).objects.map((object) => object.key)).toEqual(["team_a/note.txt"]);
});

test("sanitizing removes control characters and leaves no standalone dot", () => {
  expect(sanitizeFilename("report\u0000\r\n.txt")).toBe("report___.txt");
  expect(sanitizeFilename(".")).toBe("unnamed-file");
});

test("long extensions and duplicate names stay within the UTF-8 filename limit", () => {
  const cases = [`log.${"x".repeat(300)}`, `${"文".repeat(200)}.txt`, `${"x".repeat(251)}.txt`];
  for (const filename of cases) {
    const sanitized = sanitizeFilename(filename);
    const unique = makeUniqueFilename(filename, [sanitized]);
    expect(Buffer.byteLength(sanitized)).toBeLessThanOrEqual(255);
    expect(Buffer.byteLength(unique)).toBeLessThanOrEqual(255);
    expect(unique).not.toBe(sanitized);
  }
});

test("a bearer key scoped to a file can confirm that file", async () => {
  const { POST: confirm } = await import("../src/routes/api/v1/upload/confirm/+server.ts");
  const { key } = createApiKey({
    name: "file",
    permissions: ["write"],
    scopedPaths: ["team/note.txt"]
  });
  statements.createFile.run("one", "team/note.txt", "txt", 1, "text/plain");
  const request = new Request("http://localhost/api/v1/upload/confirm", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: JSON.stringify({ fileKey: "team/note.txt" })
  });
  const { S3 } = await import("../src/lib/r2-server.ts");
  const send = spyOn(S3, "send").mockResolvedValue({ ContentLength: 1 });
  try {
    expect((await confirm({ request })).status).toBe(200);
  } finally {
    send.mockRestore();
  }
});

test("WebDAV COPY needs read permission on the source and write on the destination", async () => {
  const { authenticateWebDav } = await import("../src/lib/webdav/auth.ts");
  const copy = (permissions) => {
    const { key } = createApiKey({ name: "copy", permissions, scopedPaths: ["/"] });
    const auth = `Basic ${Buffer.from(`user:${key}`).toString("base64")}`;
    return authenticateWebDav(auth, "COPY", "docs/note.txt", "backup/note.txt");
  };
  expect(copy(["write"])).toEqual({ ok: false, status: 403 });
  expect(copy(["read", "write"])).toEqual({ ok: true });
});

test("WebDAV MOVE needs delete permission on the source", async () => {
  const { authenticateWebDav } = await import("../src/lib/webdav/auth.ts");
  const { key } = createApiKey({ name: "move", permissions: ["write"], scopedPaths: ["/"] });
  const auth = `Basic ${Buffer.from(`user:${key}`).toString("base64")}`;
  expect(authenticateWebDav(auth, "MOVE", "docs/note.txt", "backup/note.txt")).toEqual({
    ok: false,
    status: 403
  });
});

test("recursive browser deletion leaves similarly named and case-distinct folders intact", async () => {
  const { S3 } = await import("../src/lib/r2-server.ts");
  const { deleteFolderCommand } = await import("../src/lib/api/r2.remote.ts");
  const send = spyOn(S3, "send").mockResolvedValue({});
  try {
    for (const name of ["notes_1", "notesX1", "Notes_1"]) {
      statements.createFolder.run(`${name}/`);
      statements.createFile.run(name, `${name}/test.txt`, "txt", 1, "text/plain");
    }
    await deleteFolderCommand({ path: "notes_1/" });
    expect(statements.getFileByPath.get("notes_1/test.txt")).toBeFalsy();
    expect(statements.getAllFiles.all().map((file) => file.path)).toEqual([
      "Notes_1/test.txt",
      "notesX1/test.txt"
    ]);
    expect(statements.getAllFolders.all().map((folder) => folder.path)).toEqual([
      "Notes_1/",
      "notesX1/"
    ]);
  } finally {
    send.mockRestore();
  }
});

test("moving a private folder preserves its privacy and metadata", async () => {
  const { isPathPrivate } = await import("../src/lib/db/index.ts");
  const { moveFolderCommand } = await import("../src/lib/api/r2.remote.ts");
  statements.createFolder.run("private/");
  statements.updateFolderPrivate.run(1, "private/");
  statements.createFolder.run("private/child/");
  statements.updateFolderPrivate.run(0, "private/child/");
  statements.createFile.run("one", "private/notes.txt", "txt", 1, "text/plain");
  statements.createFile.run("two", "private/child/notes.txt", "txt", 1, "text/plain");

  await moveFolderCommand({ sourcePrefix: "private/", destPrefix: "moved/" });
  expect(statements.getFileByPath.get("moved/notes.txt")?.id).toBe("one");
  expect(isPathPrivate("moved/notes.txt")).toBe(true);
  expect(statements.getFolderByPath.get("moved/child/")?.is_private).toBe(0);
  expect(isPathPrivate("moved/child/notes.txt")).toBe(false);
});

test("WebDAV destinations must resolve to the same origin and route namespace", async () => {
  const { parseDestinationHeader, stripDavPrefix } = await import("../src/lib/webdav/path.ts");
  const origin = "http://localhost";
  expect(parseDestinationHeader("/webdav/docs/caf%C3%A9.txt", origin)).toBe("docs/café.txt");
  expect(parseDestinationHeader("/not-webdav/note.txt", origin)).toBeNull();
  expect(parseDestinationHeader("https://example.invalid/webdav/note.txt", origin)).toBeNull();
  expect(stripDavPrefix("/webdav-backup/note.txt")).toBe("/webdav-backup/note.txt");
});

test("list rejects negative limits instead of returning almost every object", async () => {
  const { key } = createApiKey({ name: "list", permissions: ["list"], scopedPaths: ["/"] });
  statements.createFile.run("one", "one.txt", "txt", 1, "text/plain");
  statements.createFile.run("two", "two.txt", "txt", 1, "text/plain");
  const url = new URL("http://localhost/api/v1/list?limit=-1");
  const request = new Request(url, { headers: { Authorization: `Bearer ${key}` } });
  expect((await list({ request, url })).status).toBe(400);
});
