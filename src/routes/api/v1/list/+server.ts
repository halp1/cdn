import { json } from "@sveltejs/kit";
import { extractApiKeyFromHeader, validateApiKeyAccess } from "$lib/api-keys";
import { directoryPrefix } from "$lib/object-path";
import { statements } from "$lib/db";
import type { RequestHandler } from "@sveltejs/kit";

export const GET: RequestHandler = async ({ request, url }) => {
  const apiKey = extractApiKeyFromHeader(request.headers.get("authorization"));
  if (!apiKey) return json({ error: "API key required" }, { status: 401 });

  const path = url.searchParams.get("path") ?? "";
  const limitParam = url.searchParams.get("limit") ?? "100";
  if (!/^\d+$/.test(limitParam)) return json({ error: "Invalid limit" }, { status: 400 });
  const limit = Math.min(Number(limitParam), 1000);

  const normalizedPath = directoryPrefix(path);
  if (normalizedPath === null) return json({ error: "Invalid directory path" }, { status: 400 });
  const validation = validateApiKeyAccess(apiKey, "list", normalizedPath || "/");
  if (!validation.valid) return json({ error: validation.error }, { status: 403 });

  const files = statements.getFilesInFolder.all(normalizedPath).slice(0, limit);
  const objects = files.map((f) => ({
    key: f.path,
    size: f.size,
    contentType: f.content_type,
    createdAt: f.created_at
  }));
  return json({ success: true, path: normalizedPath, objects, count: objects.length });
};
