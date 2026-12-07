import { json } from "@sveltejs/kit";
import { extractApiKeyFromHeader, validateApiKeyAccess } from "$lib/api-keys";
import { deleteStoredFile } from "$lib/stored-file";
import { statements } from "$lib/db";
import type { RequestHandler } from "@sveltejs/kit";

export const DELETE: RequestHandler = async ({ request }) => {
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
  const { key } = body as Record<string, unknown>;
  if (typeof key !== "string") return json({ error: "key is required" }, { status: 400 });

  const validation = validateApiKeyAccess(apiKey, "delete", key);
  if (!validation.valid) return json({ error: validation.error }, { status: 403 });

  const file = statements.getFileByPath.get(key);
  if (!file) return json({ error: "File not found" }, { status: 404 });

  try {
    await deleteStoredFile(file);
  } catch {
    return json({ error: "Failed to delete file" }, { status: 502 });
  }
  return json({ success: true });
};
