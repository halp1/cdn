import { beforeEach, expect, spyOn, test } from "bun:test";
import "./setup.mjs";
import { createApiKey } from "../src/lib/api-keys.ts";
import { db, statements } from "../src/lib/db/index.ts";

const { S3 } = await import("../src/lib/r2-server.ts");
const { handleWebDAV } = await import("../src/lib/webdav/handler.ts");
const { GET: getObject } = await import("../src/routes/obj/[...path]/+server.ts");

beforeEach(() => db.exec("DELETE FROM api_keys; DELETE FROM files; DELETE FROM folders;"));

const publicFile = (path, user = null, headers = {}) =>
  getObject({
    params: { path },
    locals: { user },
    setHeaders: () => {},
    request: new Request("http://localhost/obj/" + encodeURIComponent(path), { headers })
  });

const davFile = (method, headers = {}) => {
  const { key } = createApiKey({ name: "dav", permissions: ["read"], scopedPaths: ["/"] });
  const url = new URL("http://localhost/webdav/sample.txt");
  const request = new Request(url, {
    method,
    headers: { ...headers, Authorization: `Basic ${Buffer.from(`user:${key}`).toString("base64")}` }
  });
  return handleWebDAV(request, url);
};

const objectBody = (text) => ({ transformToWebStream: () => new Response(text).body });

test("public URLs render HTML and SVG sandboxed and download other active types", async () => {
  const send = spyOn(S3, "send").mockResolvedValue({
    ContentLength: 12,
    Body: objectBody("<p>hello</p>")
  });
  const cases = [
    ["text/html; charset=utf-8", "text/html", "inline"],
    ["image/svg+xml", "image/svg+xml", "inline"],
    ["application/xhtml+xml", "application/octet-stream", "attachment"],
    ["text/javascript", "application/octet-stream", "attachment"]
  ];
  try {
    for (const [index, [stored, served, disposition]] of cases.entries()) {
      const id = `object-${index}`;
      const name = `${id}.txt`;
      statements.createFile.run(id, name, "txt", 12, stored);
      const response = await publicFile(name);
      expect(response.status).toBe(200);
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("content-type")).toBe(served);
      expect(response.headers.get("content-disposition")).toStartWith(disposition);
      expect(response.headers.get("content-security-policy")).toBe(
        disposition === "inline" ? "sandbox" : null
      );
      expect(await response.text()).toBe("<p>hello</p>");
    }
    send.mockResolvedValueOnce({
      ContentType: "image/png",
      ContentLength: 1,
      Body: objectBody("x")
    });
    statements.createFile.run("image", "sample.png", "png", 1, "image/png");
    const image = await publicFile("sample.png");
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("content-disposition")).toStartWith("inline");
    expect(image.headers.get("content-security-policy")).toBeNull();
    await image.body.cancel();
  } finally {
    send.mockRestore();
  }
});

test("public files over 1 GiB redirect GETs to a signed R2 URL", async () => {
  const size = 1024 ** 3 + 1;
  statements.createFile.run("movie", "movie.mp4", "mp4", size, "video/mp4");
  statements.createFile.run("page", "page.html", "html", size, "text/html");
  statements.createFile.run("edge", "edge.mp4", "mp4", 1024 ** 3, "video/mp4");
  const send = spyOn(S3, "send").mockResolvedValue({ ContentLength: 1, Body: objectBody("x") });
  try {
    const signed = async (path) => {
      const response = await publicFile(path);
      expect(response.status).toBe(302);
      expect(response.headers.get("cache-control")).toContain("no-store");
      return new URL(response.headers.get("location")).searchParams;
    };
    const movie = await signed("movie.mp4");
    expect(movie.get("response-content-type")).toBe("video/mp4");
    expect(movie.get("response-content-disposition")).toStartWith("inline");
    const page = await signed("page.html");
    expect(page.get("response-content-type")).toBe("application/octet-stream");
    expect(page.get("response-content-disposition")).toStartWith("attachment");
    expect(send).not.toHaveBeenCalled();

    expect((await publicFile("edge.mp4")).status).toBe(200);
    const head = await getObject({
      params: { path: "movie.mp4" },
      locals: { user: null },
      setHeaders: () => {},
      request: new Request("http://localhost/obj/movie.mp4", { method: "HEAD" })
    });
    expect(head.status).toBe(200);
  } finally {
    send.mockRestore();
  }
});

test("public routes accept a percent sign that SvelteKit already decoded", async () => {
  statements.createFile.run("percent", "100%.txt", "txt", 1, "text/plain");
  const send = spyOn(S3, "send").mockResolvedValue({ ContentLength: 1, Body: objectBody("x") });
  try {
    expect(await (await publicFile("100%.txt")).text()).toBe("x");
  } finally {
    send.mockRestore();
  }
});

test("private downloads require a session and prohibit shared caching", async () => {
  statements.createFile.run("sample", "sample.txt", "txt", 1, "text/plain");
  statements.updateFilePrivate.run(1, "sample.txt");
  const send = spyOn(S3, "send").mockResolvedValue({ ContentLength: 1, Body: objectBody("x") });
  try {
    await expect(publicFile("sample.txt")).rejects.toMatchObject({ status: 404 });
    expect(send).not.toHaveBeenCalled();
    const response = await publicFile("sample.txt", { sub: "test", username: "test" });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.text()).toBe("x");
  } finally {
    send.mockRestore();
  }
});

test("WebDAV sends uploaded XHTML as an inert attachment", async () => {
  statements.createFile.run("sample", "sample.txt", "txt", 12, "application/xhtml+xml");
  const send = spyOn(S3, "send").mockResolvedValue({
    ContentType: "application/xhtml+xml",
    ContentLength: 12,
    Body: objectBody("<p>hello</p>")
  });
  try {
    const response = await davFile("GET");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("content-disposition")).toStartWith("attachment");
    expect(await response.text()).toBe("<p>hello</p>");
  } finally {
    send.mockRestore();
  }
});

test("WebDAV range responses use the actual R2 range and length", async () => {
  statements.createFile.run("sample", "sample.txt", "txt", 999, "text/plain");
  const send = spyOn(S3, "send").mockImplementation(async (command) => {
    if (command.input.Range === "bytes=1-2") {
      return { ContentRange: "bytes 1-2/5", ContentLength: 2, Body: objectBody("el") };
    }
    return { ContentLength: 5, Body: objectBody("hello") };
  });
  try {
    const response = await davFile("GET", { Range: "bytes=1-2" });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 1-2/5");
    expect(response.headers.get("content-length")).toBe("2");
    expect(await response.text()).toBe("el");

    const full = await davFile("GET", { Range: "bytes=1-2,3-4" });
    expect(full.status).toBe(200);
    expect(full.headers.get("content-length")).toBe("5");
    expect(await full.text()).toBe("hello");
  } finally {
    send.mockRestore();
  }
});

test("WebDAV HEAD reads storage metadata without opening an object body", async () => {
  statements.createFile.run("sample", "sample.txt", "txt", 999, "text/plain");
  const send = spyOn(S3, "send").mockResolvedValue({ ContentLength: 5, ETag: '"storage-tag"' });
  try {
    const response = await davFile("HEAD", { Range: "bytes=1-2" });
    expect(send.mock.calls[0][0].constructor.name).toBe("HeadObjectCommand");
    expect(response.headers.get("content-length")).toBe("5");
    expect(response.headers.get("etag")).toBe('"storage-tag"');
    expect(response.body).toBeNull();
  } finally {
    send.mockRestore();
  }
});

test("WebDAV returns 416 and the actual object length for an unsatisfiable range", async () => {
  statements.createFile.run("sample", "sample.txt", "txt", 999, "text/plain");
  const send = spyOn(S3, "send").mockImplementation(async (command) => {
    if (command.input.Range) {
      throw Object.assign(new Error("range"), {
        name: "InvalidRange",
        $metadata: { httpStatusCode: 416 }
      });
    }
    return { ContentLength: 5 };
  });
  try {
    const response = await davFile("GET", { Range: "bytes=9-" });
    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe("bytes */5");
  } finally {
    send.mockRestore();
  }
});

test("the bearer download API signs an attachment with a safe content type", async () => {
  const { GET } = await import("../src/routes/api/v1/download/+server.ts");
  statements.createFile.run("sample", "sample.html", "html", 1, "text/html");
  const { key } = createApiKey({ name: "download", permissions: ["read"], scopedPaths: ["/"] });
  const url = new URL("http://localhost/api/v1/download?key=sample.html");
  const request = new Request(url, { headers: { Authorization: `Bearer ${key}` } });
  const response = await GET({ url, request });
  const signed = new URL((await response.json()).downloadUrl);
  expect(signed.searchParams.get("response-content-type")).toBe("application/octet-stream");
  expect(signed.searchParams.get("response-content-disposition")).toStartWith("attachment");
});

test("ZIP export rejects an invalid archive entry before reading any objects", async () => {
  const { POST } = await import("../src/routes/api/internal/zip/+server.ts");
  statements.createFile.run("malformed", "notes/.", "", 1, "text/plain");
  const request = new Request("http://localhost/api/internal/zip", {
    method: "POST",
    body: JSON.stringify({ paths: ["notes/"] })
  });
  const send = spyOn(S3, "send").mockResolvedValue({
    Body: [Buffer.from("x")]
  });
  try {
    const response = await POST({ request, locals: { user: { sub: "test", username: "test" } } });
    expect(response.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  } finally {
    send.mockRestore();
  }
});
