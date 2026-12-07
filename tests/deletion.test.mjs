import { beforeEach, expect, spyOn, test } from "bun:test";
import "./setup.mjs";
import { db, statements } from "../src/lib/db/index.ts";

const { S3 } = await import("../src/lib/r2-server.ts");
const { handleDelete } = await import("../src/lib/webdav/methods/delete.ts");
const { deleteObjectCommand } = await import("../src/lib/api/r2.remote.ts");

beforeEach(() => db.exec("DELETE FROM files; DELETE FROM folders; DELETE FROM expire_times;"));

test("WebDAV deletes browser and implicit folders by exact path segment", async () => {
  statements.createFolder.run("docs/");
  statements.createFolder.run("docs/child/");
  statements.createFolder.run("docs-extra/");
  for (const path of ["docs/readme.txt", "docs-extra/readme.txt", "implicit/file.txt"]) {
    statements.createFile.run(crypto.randomUUID(), path, "txt", 1, "text/plain");
  }

  const send = spyOn(S3, "send").mockResolvedValue({});
  try {
    expect((await handleDelete("docs")).status).toBe(204);
    expect((await handleDelete("implicit")).status).toBe(204);
    expect(statements.getAllFiles.all().map((file) => file.path)).toEqual([
      "docs-extra/readme.txt"
    ]);
    expect(statements.getAllFolders.all().map((folder) => folder.path)).toEqual(["docs-extra/"]);
  } finally {
    send.mockRestore();
  }
});

test("WebDAV leaves failed collection deletes available for retry", async () => {
  statements.createFolder.run("docs");
  statements.createFile.run("one", "docs/a.txt", "txt", 1, "text/plain");
  statements.createFile.run("two", "docs/b.txt", "txt", 1, "text/plain");
  const send = spyOn(S3, "send")
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error("storage"));
  try {
    expect((await handleDelete("docs")).status).toBe(502);
    expect(statements.getAllFiles.all().map((file) => file.path)).toEqual(["docs/b.txt"]);
    expect(statements.getAllFolders.all().map((folder) => folder.path)).toEqual(["docs"]);

    send.mockResolvedValue({});
    expect((await handleDelete("docs")).status).toBe(204);
    expect(statements.getAllFiles.all()).toEqual([]);
    expect(statements.getAllFolders.all()).toEqual([]);
  } finally {
    send.mockRestore();
  }
});

test("a delete in flight does not unlink a replacement at the same path", async () => {
  statements.createFile.run("original", "note.txt", "txt", 1, "text/plain");
  statements.createExpireTime.run("original", 42);
  const send = spyOn(S3, "send").mockImplementation(async () => {
    statements.replaceFileById.run("replacement", "txt", 2, "text/plain", "original");
  });
  try {
    await deleteObjectCommand({ path: "note.txt" });
    expect(statements.getFileByPath.get("note.txt")?.id).toBe("replacement");
    expect(statements.getExpireTime.get("original")).toBeFalsy();
  } finally {
    send.mockRestore();
  }
});

test("a failed WebDAV COPY retains the destination and its privacy setting", async () => {
  const { handleCopy } = await import("../src/lib/webdav/methods/copy.ts");
  statements.createFile.run("source", "source.txt", "txt", 1, "text/plain");
  statements.createFile.run("dest", "dest.txt", "txt", 1, "text/plain");
  statements.updateFilePrivate.run(1, "dest.txt");
  const request = new Request("http://localhost/webdav/source.txt", {
    method: "COPY",
    headers: { Destination: "/webdav/dest.txt" }
  });
  const send = spyOn(S3, "send").mockRejectedValue(new Error("storage"));
  try {
    expect((await handleCopy("source.txt", request)).status).toBe(502);
    expect(statements.getFileByPath.get("dest.txt")).toMatchObject({ id: "dest", is_private: 1 });
  } finally {
    send.mockRestore();
  }
});

test("WebDAV MOVE preserves private folder markers from the browser", async () => {
  const { handleMove } = await import("../src/lib/webdav/methods/move.ts");
  statements.createFolder.run("inbox/");
  statements.updateFolderPrivate.run(1, "inbox/");
  statements.createFile.run("one", "inbox/note.txt", "txt", 1, "text/plain");
  const request = new Request("http://localhost/webdav/inbox", {
    method: "MOVE",
    headers: { Destination: "/webdav/old-inbox" }
  });
  expect((await handleMove("inbox", request)).status).toBe(201);
  expect(statements.getFolderByPath.get("old-inbox/")?.is_private).toBe(1);
  expect(statements.getFileByPath.get("old-inbox/note.txt")?.id).toBe("one");
});

test("WebDAV MOVE removes the replaced storage object and expiry", async () => {
  const { handleMove } = await import("../src/lib/webdav/methods/move.ts");
  statements.createFile.run("source", "source.txt", "txt", 1, "text/plain");
  statements.createFile.run("dest", "dest.txt", "txt", 1, "text/plain");
  statements.createExpireTime.run("dest", 42);
  const request = new Request("http://localhost/webdav/source.txt", {
    method: "MOVE",
    headers: { Destination: "/webdav/dest.txt" }
  });
  const send = spyOn(S3, "send").mockResolvedValue({});
  try {
    expect((await handleMove("source.txt", request)).status).toBe(204);
    expect(statements.getFileByPath.get("dest.txt")?.id).toBe("source");
    expect(statements.getExpireTime.get("dest")).toBeFalsy();
    expect(send.mock.calls.map(([command]) => command.input.Key)).toEqual(["dest.txt"]);
  } finally {
    send.mockRestore();
  }
});
