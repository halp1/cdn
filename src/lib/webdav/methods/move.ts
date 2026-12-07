import { db, statements } from "$lib/db";
import { deleteObject } from "$lib/r2-server";
import { parseDestinationHeader } from "../path";

export const handleMove = async (logicalPath: string, request: Request): Promise<Response> => {
  if (!logicalPath) return new Response("Forbidden", { status: 403 });

  const destinationHeader = request.headers.get("destination");
  const destPath = destinationHeader
    ? parseDestinationHeader(destinationHeader, new URL(request.url).origin)
    : null;
  if (!destPath) return new Response("Bad Request", { status: 400 });
  if (destPath === logicalPath) return new Response("Forbidden", { status: 403 });

  const overwrite = request.headers.get("overwrite") !== "F";
  const sourceFile = statements.getFileByPath.get(logicalPath);
  const destFile = statements.getFileByPath.get(destPath);
  const destinationFolder =
    statements.getFolderByPath.get(destPath) ||
    statements.getFoldersByPrefix.get(destPath + "/") ||
    statements.getFilesInFolder.get(destPath + "/");

  if ((destFile || destinationFolder) && !overwrite) {
    return new Response("Precondition Failed", { status: 412 });
  }
  if (destinationFolder) return new Response("Destination folder already exists", { status: 409 });

  if (sourceFile) {
    db.transaction(() => {
      if (destFile) {
        statements.deleteExpireTime.run(destFile.id);
        statements.deleteFileById.run(destFile.id);
      }
      statements.moveFile.run(destPath, logicalPath);
    }).immediate();
    if (destFile) {
      await deleteObject(destFile.id, destFile.extension).catch((err) => {
        console.error("Failed to remove object replaced by WebDAV MOVE", destFile.id, err);
      });
    }
    return new Response(null, { status: destFile ? 204 : 201 });
  }

  const source = logicalPath + "/";
  const destination = destPath + "/";
  if (destination.startsWith(source)) return new Response("Forbidden", { status: 403 });
  if (destFile) return new Response("Destination is a file", { status: 409 });

  const legacyRoot = statements.getFolderByPath.get(logicalPath);
  const folders = statements.getFoldersByPrefix.all(source);
  if (!legacyRoot && folders.length === 0 && !statements.getFilesInFolder.get(source)) {
    return new Response("Not Found", { status: 404 });
  }

  db.transaction(() => {
    statements.moveFilesInFolder.run(destination, source, source);
    if (legacyRoot) statements.moveFolderPath.run(destPath, legacyRoot.path);
    for (const folder of folders) {
      statements.moveFolderPath.run(destination + folder.path.slice(source.length), folder.path);
    }
  }).immediate();
  return new Response(null, { status: 201 });
};
