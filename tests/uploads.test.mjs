import { beforeEach, expect, spyOn, test } from "bun:test";
import "./setup.mjs";
import { createApiKey } from "../src/lib/api-keys.ts";
import { db, statements } from "../src/lib/db/index.ts";

const { getUploadUrl } = await import("../src/lib/api/r2.remote.ts");
const { getPresignedUploadUrl } = await import("../src/lib/api/upload.remote.ts");
const { S3 } = await import("../src/lib/r2-server.ts");
const { handlePut } = await import("../src/lib/webdav/methods/put.ts");
const { POST: createUpload } = await import("../src/routes/api/v1/upload/+server.ts");
beforeEach(() =>
  db.exec(
    "DELETE FROM api_keys; DELETE FROM files; DELETE FROM one_time_links; DELETE FROM browser_uploads;"
  )
);

const requestUpload = (key, body) =>
  createUpload({
    request: new Request("http://localhost/api/v1/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: JSON.stringify(body)
    })
  });

const uploadKey = () =>
  createApiKey({ name: "write", permissions: ["write"], scopedPaths: ["/"] }).key;

test("the bearer upload stores a canonical path", async () => {
  const response = await requestUpload(uploadKey(), {
    path: "/team/",
    filename: "notes.txt",
    size: 3
  });
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result.fileKey).toBe("team/notes.txt");
});

test("a presigned upload binds its exact object length", async () => {
  const response = await requestUpload(uploadKey(), {
    path: "team",
    filename: "note.txt",
    size: 3
  });
  const result = await response.json();
  expect(new URL(result.uploadUrl).searchParams.get("X-Amz-SignedHeaders")).toContain(
    "content-length"
  );
});

test("invalid upload sizes are rejected before a file row is created", async () => {
  const key = uploadKey();
  for (const [index, size] of [undefined, -1, 0.5, 5 * 1024 ** 3].entries()) {
    const response = await requestUpload(key, { path: "team", filename: `test-${index}`, size });
    expect([400, 413]).toContain(response.status);
  }
  expect(statements.getAllFiles.all()).toEqual([]);
});

test("upload directory paths reject relative dot segments", async () => {
  const response = await requestUpload(uploadKey(), {
    path: "drafts/./notes",
    filename: "note.txt",
    size: 1
  });
  expect(response.status).toBe(400);
  expect(statements.getAllFiles.all()).toEqual([]);
});

test("concurrent upload URL requests consume the remaining link allowance once", async () => {
  const token = "single-use";
  statements.createOneTimeLink.run(token, "inbox", Math.floor(Date.now() / 1000) + 600, 1);
  const results = await Promise.allSettled(
    ["one.txt", "two.txt"].map((filename) =>
      getPresignedUploadUrl({ token, filename, fileType: "text/plain", size: 1 })
    )
  );
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find((r) => r.status === "rejected")?.reason.status).toBe(403);
  expect(statements.getAllFiles.all()).toHaveLength(1);
});

test("requesting a browser upload URL keeps the existing object available", async () => {
  statements.createFile.run("original", "notes.txt", "txt", 5, "text/plain");
  const send = spyOn(S3, "send").mockResolvedValue({});
  try {
    await getUploadUrl({ path: "notes.txt", contentType: "text/plain", size: 3 });
    expect(statements.getFileByPath.get("notes.txt")?.id).toBe("original");
    expect(send).not.toHaveBeenCalled();
  } finally {
    send.mockRestore();
  }
});

test("WebDAV rejects invalid and oversized lengths before contacting storage", async () => {
  const send = spyOn(S3, "send").mockResolvedValue({});
  try {
    for (const [length, status] of [
      ["12junk", 400],
      [String(5 * 1024 ** 3), 413]
    ]) {
      const request = new Request("http://localhost/webdav/item.txt", {
        method: "PUT",
        headers: { "Content-Length": length },
        body: "a"
      });
      expect((await handlePut("item.txt", request)).status).toBe(status);
    }
    expect(send).not.toHaveBeenCalled();
    expect(statements.getAllFiles.all()).toEqual([]);
  } finally {
    send.mockRestore();
  }
});

test("browser confirmation publishes only an uploaded replacement and preserves file privacy", async () => {
  statements.createFile.run("original", "notes.txt", "txt", 5, "text/plain");
  statements.updateFilePrivate.run(1, "notes.txt");
  const { confirmBrowserUpload } = await import("../src/lib/api/r2.remote.ts");
  const send = spyOn(S3, "send").mockResolvedValue({ ContentLength: 2, ContentType: "text/plain" });
  try {
    const { uploadId } = await getUploadUrl({
      path: "notes.txt",
      contentType: "text/plain",
      size: 3
    });
    expect(typeof uploadId).toBe("string");
    await expect(confirmBrowserUpload({ uploadId })).rejects.toMatchObject({ status: 409 });
    expect(statements.getFileByPath.get("notes.txt")?.id).toBe("original");

    send.mockResolvedValueOnce({ ContentLength: 3, ContentType: "text/plain" });
    await confirmBrowserUpload({ uploadId });
    expect(statements.getFileByPath.get("notes.txt")).toMatchObject({
      id: uploadId,
      size: 3,
      is_private: 1
    });
    await expect(confirmBrowserUpload({ uploadId })).resolves.toEqual({ success: true });
  } finally {
    send.mockRestore();
  }
});

test("WebDAV updates the original storage key and metadata after a rename", async () => {
  statements.createFile.run("original", "renamed.txt", "bin", 10, "application/octet-stream");
  const send = spyOn(S3, "send").mockResolvedValue({});
  try {
    const request = new Request("http://localhost/webdav/renamed.txt", {
      method: "PUT",
      headers: { "Content-Length": "3", "Content-Type": "text/plain" },
      body: "new"
    });
    expect((await handlePut("renamed.txt", request)).status).toBe(204);
    expect(send.mock.calls[0][0].input.Key).toBe("original.bin");
    expect(statements.getFileByPath.get("renamed.txt")).toMatchObject({
      id: "original",
      extension: "bin",
      size: 3,
      content_type: "text/plain"
    });
  } finally {
    send.mockRestore();
  }
});

test("WebDAV PUT refuses invalid filename segments before writing an alias", async () => {
  const { handleWebDAV } = await import("../src/lib/webdav/handler.ts");
  const send = spyOn(S3, "send").mockResolvedValue({});
  try {
    const url = new URL("http://localhost/webdav/quarter%3A1.txt");
    const request = new Request(url, {
      method: "PUT",
      headers: {
        Authorization: `Basic ${Buffer.from(`user:${uploadKey()}`).toString("base64")}`,
        "Content-Length": "1"
      },
      body: "x"
    });
    expect((await handleWebDAV(request, url)).status).toBe(400);
    expect(send).not.toHaveBeenCalled();
    expect(statements.getAllFiles.all()).toEqual([]);
  } finally {
    send.mockRestore();
  }
});

test("bearer confirmation checks that the expected object exists", async () => {
  const { POST: confirm } = await import("../src/routes/api/v1/upload/confirm/+server.ts");
  const key = uploadKey();
  statements.createFile.run("pending", "docs/note.txt", "txt", 1, "text/plain");
  const request = new Request("http://localhost/api/v1/upload/confirm", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: JSON.stringify({ fileKey: "docs/note.txt" })
  });
  const send = spyOn(S3, "send").mockRejectedValue(
    Object.assign(new Error("missing"), { $metadata: { httpStatusCode: 404 } })
  );
  try {
    expect((await confirm({ request })).status).toBe(409);
  } finally {
    send.mockRestore();
  }
});

test("an anonymous upload URL signs a create-only condition", async () => {
  const token = "guest";
  statements.createOneTimeLink.run(token, "inbox", Math.floor(Date.now() / 1000) + 300, 1);
  const result = await getPresignedUploadUrl({
    token,
    filename: "hello.txt",
    size: 0,
    fileType: "text/plain"
  });
  const signed = new URL(result.uploadUrl).searchParams;
  expect(signed.get("X-Amz-SignedHeaders").split(";")).toContain("if-none-match");
  expect(signed.get("X-Amz-SignedHeaders").split(";")).toContain("content-length");
});

test("an invalid percent character in an already decoded upload token returns 404", async () => {
  const { load } = await import("../src/routes/(public)/upload/[token]/+page.server.ts");
  await expect(load({ params: { token: "missing%" } })).rejects.toMatchObject({ status: 404 });
});

test("a new upload link rejects a fractional quota before persisting it", async () => {
  const { createUploadLink } = await import("../src/lib/api/upload-links.remote.ts");
  const result = await createUploadLink({
    upload_path: "inbox",
    max_uploads: 1.5,
    expires_in_hours: 1
  }).catch((error) => error);
  expect(statements.getAllOneTimeLinks.all()).toHaveLength(0);
  expect(result.status).toBe(400);
});
