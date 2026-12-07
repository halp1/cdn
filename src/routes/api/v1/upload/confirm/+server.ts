import { json } from "@sveltejs/kit";
import { extractApiKeyFromHeader, validateApiKeyAccess } from "$lib/api-keys";
import { getObjectMetadata, getStorageStatus } from "$lib/r2-server";
import { statements } from "$lib/db";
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
  const { fileKey } = body as Record<string, unknown>;
  if (typeof fileKey !== "string") return json({ error: "fileKey is required" }, { status: 400 });

  const validation = validateApiKeyAccess(apiKey, "write", fileKey);
  if (!validation.valid) return json({ error: validation.error }, { status: 403 });

  const file = statements.getFileByPath.get(fileKey);
  if (!file) return json({ error: "File not found" }, { status: 404 });

  try {
    const metadata = await getObjectMetadata(file.id, file.extension);
    if (
      metadata.ContentLength == null ||
      (file.size !== 0 && metadata.ContentLength !== file.size)
    ) {
      return json({ error: "Upload length does not match" }, { status: 409 });
    }
    statements.updateFileMetadataById.run(
      metadata.ContentLength,
      metadata.ContentType ?? file.content_type,
      file.id
    );
  } catch (failure) {
    if (getStorageStatus(failure) === 404) {
      return json({ error: "Upload has not reached storage" }, { status: 409 });
    }
    return json({ error: "Storage unavailable" }, { status: 502 });
  }

  return json({ success: true, fileKey });
};
