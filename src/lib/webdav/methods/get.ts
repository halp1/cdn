import { statements } from "$lib/db";
import { serveObject } from "$lib/object-response";

export const handleGet = async (logicalPath: string, request: Request): Promise<Response> => {
  const file = logicalPath ? statements.getFileByPath.get(logicalPath) : undefined;
  if (!file) return new Response("Not Found", { status: 404 });
  return serveObject(file, request);
};
