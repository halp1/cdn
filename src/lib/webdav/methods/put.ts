import { PutObjectCommand } from "@aws-sdk/client-s3";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { S3, R2_BUCKET_NAME } from "../r2";
import { statements } from "$lib/db";
import { buildR2Key } from "$lib/r2-server";
import { uploadSizeError } from "$lib/upload-limits";
import { isRelativeObjectPath } from "$lib/object-path";
import { sanitizeFilename } from "$lib/filename-utils";

export const handlePut = async (logicalPath: string, request: Request): Promise<Response> => {
  if (!logicalPath) return new Response("Forbidden", { status: 403 });

  const filename = logicalPath.split("/").pop() ?? "";
  if (!isRelativeObjectPath(logicalPath) || sanitizeFilename(filename) !== filename) {
    return new Response("Invalid file path", { status: 400 });
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader === null) {
    return new Response("Length Required", { status: 411 });
  }

  const contentLength = /^\d+$/.test(contentLengthHeader) ? Number(contentLengthHeader) : NaN;
  const sizeError = uploadSizeError(contentLength);
  if (sizeError) return new Response("Invalid upload size", { status: sizeError });

  const contentType = request.headers.get("content-type") || "application/octet-stream";
  const existing = statements.getFileByPath.get(logicalPath);
  const dot = filename.lastIndexOf(".");
  const extension = existing?.extension ?? (dot > 0 ? filename.slice(dot + 1).toLowerCase() : "");
  const id = existing?.id ?? crypto.randomUUID();

  if (!existing) statements.createFile.run(id, logicalPath, extension, contentLength, contentType);

  try {
    await S3.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET_NAME,
        Key: buildR2Key(id, extension),
        Body: request.body ? Readable.fromWeb(request.body as ReadableStream) : undefined,
        ContentLength: contentLength,
        ContentType: contentType
      })
    );
  } catch {
    if (!existing) statements.deleteFileById.run(id);
    return new Response("Failed to upload to storage", { status: 502 });
  }

  if (existing) statements.updateFileMetadataById.run(contentLength, contentType, id);
  return new Response(null, { status: existing ? 204 : 201 });
};
