import { db, statements } from "$lib/db";
import { deleteStoredFile } from "$lib/stored-file";

export const handleDelete = async (logicalPath: string): Promise<Response> => {
  if (!logicalPath) return new Response("Forbidden", { status: 403 });

  const file = statements.getFileByPath.get(logicalPath);
  const prefix = `${logicalPath}/`;
  const files = file ? [file] : statements.getFilesInFolder.all(prefix);
  const folders = file ? [] : statements.getFoldersByPrefix.all(prefix);
  const exactFolder = file ? undefined : statements.getFolderByPath.get(logicalPath);
  if (exactFolder) folders.push(exactFolder);
  if (files.length === 0 && folders.length === 0) {
    return new Response("Not Found", { status: 404 });
  }

  try {
    for (const entry of files) await deleteStoredFile(entry);
  } catch {
    return new Response("Failed to delete from storage", { status: 502 });
  }

  db.transaction(() => {
    for (const folder of folders) statements.deleteFolder.run(folder.path);
  })();
  return new Response(null, { status: 204 });
};
