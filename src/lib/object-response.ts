import { GetObjectCommand, type GetObjectCommandOutput } from "@aws-sdk/client-s3";
import { R2_BUCKET_NAME } from "$env/static/private";
import type { FileRecord } from "$lib/db/types";
import {
  contentDisposition,
  INLINE_SANDBOX_POLICY,
  needsSandbox,
  safeInlineType
} from "$lib/download-headers";
import {
  buildR2Key,
  generateDownloadUrl,
  getObjectMetadata,
  getStorageStatus,
  S3
} from "$lib/r2-server";

const DIRECT_DOWNLOAD_MIN_BYTES = 1024 ** 3;

// Presigned URLs are GET-only and cannot carry a CSP, so sandboxed types are sent as attachments.
export const directDownload = async (
  file: FileRecord,
  request: Request
): Promise<Response | null> => {
  if (request.method !== "GET" || file.size <= DIRECT_DOWNLOAD_MIN_BYTES) return null;
  const inlineType = safeInlineType(file.content_type);
  const url = await generateDownloadUrl(
    file.id,
    file.extension,
    file.path.split("/").pop() || "download",
    inlineType && !needsSandbox(inlineType) ? inlineType : null
  );
  return new Response(null, {
    status: 302,
    headers: { Location: url, "Cache-Control": "private, no-store" }
  });
};

export const serveObject = async (file: FileRecord, request: Request): Promise<Response> => {
  const headOnly = request.method === "HEAD";
  const rangeHeader = request.headers.get("range");
  // R2 accepts one range. A full response is safe when an If-Range validator is present.
  const range =
    !headOnly &&
    !request.headers.has("if-range") &&
    rangeHeader &&
    /^bytes=(?:\d+-\d*|-\d+)$/i.test(rangeHeader)
      ? rangeHeader.toLowerCase()
      : undefined;

  const metadata = () => getObjectMetadata(file.id, file.extension);
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff"
  });

  let result: GetObjectCommandOutput;
  try {
    result = headOnly
      ? await metadata()
      : await S3.send(
          new GetObjectCommand({
            Bucket: R2_BUCKET_NAME,
            Key: buildR2Key(file.id, file.extension),
            Range: range
          })
        );
  } catch (failure) {
    const status = getStorageStatus(failure);
    if (range && status === 416) {
      try {
        const { ContentLength } = await metadata();
        if (ContentLength != null) headers.set("Content-Range", `bytes */${ContentLength}`);
      } catch {
        // The object can disappear between the range request and metadata read.
      }
      return new Response(null, { status: 416, headers });
    }
    if (status === 404) return new Response("File not found", { status: 404, headers });
    return new Response("Storage unavailable", { status: 502, headers });
  }

  const filename = file.path.split("/").pop() || "download";
  const inlineType = safeInlineType(result.ContentType || file.content_type);
  headers.set("Content-Type", inlineType ?? "application/octet-stream");
  headers.set(
    "Content-Disposition",
    contentDisposition(inlineType ? "inline" : "attachment", filename)
  );
  if (inlineType && needsSandbox(inlineType)) {
    headers.set("Content-Security-Policy", INLINE_SANDBOX_POLICY);
  }
  if (result.ContentLength != null) headers.set("Content-Length", String(result.ContentLength));
  if (result.ETag) headers.set("ETag", result.ETag);
  if (result.LastModified) headers.set("Last-Modified", result.LastModified.toUTCString());
  if (result.ContentRange) headers.set("Content-Range", result.ContentRange);

  if (headOnly) return new Response(null, { headers });
  const stream = result.Body?.transformToWebStream();
  if (!stream) return new Response("File unavailable", { status: 502 });
  return new Response(stream, { status: result.ContentRange ? 206 : 200, headers });
};
