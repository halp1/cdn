import { json } from "@sveltejs/kit";
import { extractApiKeyFromHeader, validateApiKeyAccess } from "$lib/api-keys";
import { generateUploadUrl } from "$lib/r2-server";
import { statements } from "$lib/db";
import { directoryPrefix } from "$lib/object-path";
import { uploadSizeError } from "$lib/upload-limits";
import { sanitizeFilename } from "$lib/filename-utils";
import type { RequestHandler } from "@sveltejs/kit";

export const POST: RequestHandler = async ({ request }) => {
  const apiKey = extractApiKeyFromHeader(request.headers.get("authorization"));
  if (!apiKey) return json({ error: "API key required" }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (typeof body !== "object" || body === null)
    return json({ error: "Invalid body" }, { status: 400 });
  const { path, filename, fileType, size } = body as Record<string, unknown>;

  if (typeof path !== "string" || typeof filename !== "string") {
    return json({ error: "path and filename are required" }, { status: 400 });
  }

  const targetPath = directoryPrefix(path);
  if (targetPath === null) return json({ error: "Invalid directory path" }, { status: 400 });

  const sanitizedFilename = sanitizeFilename(filename);
  const fileKey = targetPath + sanitizedFilename;
  const validation = validateApiKeyAccess(apiKey, "write", fileKey);
  if (!validation.valid) return json({ error: validation.error }, { status: 403 });

  const sizeError = uploadSizeError(size);
  if (typeof size !== "number" || sizeError) {
    return json({ error: "Invalid upload size" }, { status: sizeError ?? 400 });
  }
  const resolvedType = typeof fileType === "string" ? fileType : "application/octet-stream";

  const id = crypto.randomUUID();
  const ext = sanitizedFilename.includes(".")
    ? sanitizedFilename.split(".").pop()!.toLowerCase()
    : "";
  const uploadUrl = await generateUploadUrl(id, ext, resolvedType, size);
  if (statements.getFileByPath.get(fileKey)) {
    return json({ error: "File already exists" }, { status: 409 });
  }
  statements.createFile.run(id, fileKey, ext, size, resolvedType);

  return json({
    success: true,
    uploadUrl,
    fileKey,
    originalName: filename,
    sanitizedName: sanitizedFilename
  });
};
