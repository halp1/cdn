import { error } from "@sveltejs/kit";
import { statements, isPathPrivate } from "$lib/db";
import { directDownload, serveObject } from "$lib/object-response";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ params, locals, request, setHeaders }) => {
  const { path } = params;
  if (!path) error(400, "No path specified");

  if (!locals.user && isPathPrivate(path)) {
    setHeaders({ "cache-control": "private, no-store" });
    error(404, "File not found");
  }

  const file = statements.getFileByPath.get(path);
  if (!file) error(404, "File not found");
  return (await directDownload(file, request)) ?? serveObject(file, request);
};

export const HEAD = GET;
