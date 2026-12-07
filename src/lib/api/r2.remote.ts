import { query, command, getRequestEvent } from "$app/server";
import { error } from "@sveltejs/kit";
import * as v from "valibot";
import {
  generateUploadUrl,
  generateDownloadUrl,
  deleteObject,
  getStorageStats,
  getObjectMetadata
} from "$lib/r2-server";
import type { R2Object } from "$lib/r2-server";
import { db, statements, isPathPrivate } from "$lib/db";
import { directoryPrefix, isRelativeObjectPath } from "$lib/object-path";
import { deleteStoredFile } from "$lib/stored-file";
import { uploadSizeError } from "$lib/upload-limits";
import { sanitizeFilename } from "$lib/filename-utils";

const extractExtension = (filename: string): string => {
  const base = filename.split("/").pop() ?? filename;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
};

export const listObjectsQuery = query(
  v.object({ prefix: v.optional(v.string(), "") }),
  async ({ prefix }) => {
    const { locals } = getRequestEvent();
    if (!locals.user) error(401, "Unauthorized");

    const files = statements.getFilesInFolder.all(prefix);
    const dbFolders = statements.getFoldersByPrefix.all(prefix);

    const fileObjects: R2Object[] = files
      .filter((f) => {
        const rel = f.path.slice(prefix.length);
        return rel.length > 0 && !rel.includes("/");
      })
      .map((f) => ({
        key: f.path,
        size: f.size,
        lastModified: new Date(f.created_at * 1000),
        isFolder: false as const,
        isPrivate: isPathPrivate(f.path),
        explicitPrivate: f.is_private
      }));

    const r2FilePaths = new Set(files.map((f) => f.path));

    const virtualFolders: R2Object[] = dbFolders
      .filter((f) => {
        if (r2FilePaths.has(f.path)) return false;
        const rel = f.path.slice(prefix.length).replace(/\/$/, "");
        return rel.length > 0 && !rel.includes("/");
      })
      .map((f) => ({
        key: f.path,
        isFolder: true as const,
        isPrivate: isPathPrivate(f.path),
        explicitPrivate: f.is_private
      }));

    const subfolderPrefixes = new Set<string>();
    for (const f of files) {
      const rel = f.path.slice(prefix.length);
      const slash = rel.indexOf("/");
      if (slash > 0) {
        subfolderPrefixes.add(prefix + rel.slice(0, slash + 1));
      }
    }
    const implicitFolders: R2Object[] = [...subfolderPrefixes]
      .filter((p) => !dbFolders.some((f) => f.path === p))
      .map((p) => ({
        key: p,
        isFolder: true as const,
        isPrivate: isPathPrivate(p),
        explicitPrivate: null
      }));

    return {
      objects: [...virtualFolders, ...implicitFolders, ...fileObjects],
      prefix
    };
  }
);

export const listAllObjectsQuery = query(async () => {
  const { locals } = getRequestEvent();
  if (!locals.user) error(401, "Unauthorized");

  const allFiles = statements.getAllFiles.all();
  const allFolders = statements.getAllFolders.all();
  const filePaths = new Set(allFiles.map((f) => f.path));

  const fileObjects: R2Object[] = allFiles.map((f) => ({
    key: f.path,
    size: f.size,
    lastModified: new Date(f.created_at * 1000),
    isFolder: false as const,
    isPrivate: isPathPrivate(f.path),
    explicitPrivate: f.is_private
  }));

  const folderObjects: R2Object[] = allFolders
    .filter((f) => !filePaths.has(f.path))
    .map((f) => ({
      key: f.path,
      isFolder: true as const,
      isPrivate: isPathPrivate(f.path),
      explicitPrivate: f.is_private
    }));

  return { objects: [...folderObjects, ...fileObjects] };
});

export const getUploadUrl = command(
  v.object({
    path: v.string(),
    contentType: v.optional(v.string(), "application/octet-stream"),
    size: v.number()
  }),
  async ({ path, contentType, size }) => {
    const { locals } = getRequestEvent();
    if (!locals.user) error(401, "Unauthorized");

    const sizeError = uploadSizeError(size);
    if (sizeError) error(sizeError, "Invalid upload size");

    if (!isRelativeObjectPath(path)) error(400, "Invalid upload path");

    const sanitized = sanitizeFilename(path.split("/").pop() ?? path);
    const dirPrefix = path.slice(0, path.lastIndexOf("/") + 1);
    const storedPath = dirPrefix + sanitized;
    const existing = statements.getFileByPath.get(storedPath);
    const uploadId = crypto.randomUUID();
    const extension = extractExtension(storedPath);
    const url = await generateUploadUrl(uploadId, extension, contentType, size, {
      createOnly: true
    });
    statements.createBrowserUpload.run(uploadId, storedPath, extension, size, existing?.id ?? null);
    return { url, storedPath, uploadId };
  }
);

export const confirmBrowserUpload = command(
  v.object({ uploadId: v.string() }),
  async ({ uploadId }) => {
    const { locals } = getRequestEvent();
    if (!locals.user) error(401, "Unauthorized");

    const upload = statements.getBrowserUpload.get(uploadId);
    if (!upload) {
      if (statements.getFileById.get(uploadId)) return { success: true };
      error(404, "Upload not found");
    }

    const metadata = await getObjectMetadata(upload.id, upload.extension).catch(() => {
      if (statements.getFileById.get(uploadId)) return null;
      error(409, "Upload has not reached storage");
    });
    if (!metadata) return { success: true };
    if (metadata.ContentLength !== upload.size) error(409, "Upload length does not match");

    const replaced = db
      .transaction(() => {
        if (statements.getFileById.get(uploadId)) return;
        if (!statements.getBrowserUpload.get(uploadId)) error(404, "Upload not found");
        const existing = statements.getFileByPath.get(upload.path);
        if ((existing?.id ?? null) !== upload.previous_id) error(409, "File changed during upload");
        const contentType = metadata.ContentType ?? "application/octet-stream";
        if (existing) {
          statements.replaceFileById.run(
            upload.id,
            upload.extension,
            upload.size,
            contentType,
            existing.id
          );
          statements.updateExpireTimeKey.run(upload.id, existing.id);
        } else {
          statements.createFile.run(
            upload.id,
            upload.path,
            upload.extension,
            upload.size,
            contentType
          );
        }
        statements.deleteBrowserUpload.run(uploadId);
        return existing;
      })
      .immediate();

    if (replaced) {
      await deleteObject(replaced.id, replaced.extension).catch((err) => {
        console.error("Failed to remove replaced object", replaced.id, err);
      });
    }
    return { success: true };
  }
);

export const getDownloadUrl = command(v.object({ path: v.string() }), async ({ path }) => {
  const { locals } = getRequestEvent();
  if (!locals.user) error(401, "Unauthorized");

  const file = statements.getFileByPath.get(path);
  if (!file) error(404, "File not found");
  const filename = path.split("/").pop() ?? path;
  const url = await generateDownloadUrl(file.id, file.extension, filename);
  return { url };
});

export const deleteObjectCommand = command(v.object({ path: v.string() }), async ({ path }) => {
  const { locals } = getRequestEvent();
  if (!locals.user) error(401, "Unauthorized");

  const file = statements.getFileByPath.get(path);
  if (!file) error(404, "File not found");
  await deleteStoredFile(file);
  return { success: true };
});

export const moveObjectCommand = command(
  v.object({ sourcePath: v.string(), destPath: v.string() }),
  async ({ sourcePath, destPath }) => {
    const { locals } = getRequestEvent();
    if (!locals.user) error(401, "Unauthorized");

    statements.moveFile.run(destPath, sourcePath);
    return { success: true };
  }
);

export const moveFolderCommand = command(
  v.object({ sourcePrefix: v.string(), destPrefix: v.string() }),
  async ({ sourcePrefix, destPrefix }) => {
    const { locals } = getRequestEvent();
    if (!locals.user) error(401, "Unauthorized");

    const source = directoryPrefix(sourcePrefix);
    const destination = directoryPrefix(destPrefix);
    if (!source || !destination || destination.startsWith(source)) {
      error(400, "Invalid folder move");
    }

    db.transaction(() => {
      const folders = statements.getFoldersByPrefix.all(source);
      if (
        folders.some((folder) =>
          statements.getFolderByPath.get(destination + folder.path.slice(source.length))
        )
      ) {
        error(409, "A destination folder already exists");
      }
      statements.moveFilesInFolder.run(destination, source, source);
      for (const folder of folders) {
        statements.moveFolderPath.run(destination + folder.path.slice(source.length), folder.path);
      }
    }).immediate();
    return { success: true };
  }
);

export const getFolderSizeQuery = query(v.object({ prefix: v.string() }), async ({ prefix }) => {
  const { locals } = getRequestEvent();
  if (!locals.user) error(401, "Unauthorized");

  const row = statements.getFolderSizeByPrefix.get(prefix);
  return { size: row?.size ?? 0 };
});

export const getStorageStatsQuery = query(async () => {
  const { locals } = getRequestEvent();
  if (!locals.user) error(401, "Unauthorized");
  return getStorageStats();
});

export const createFolderCommand = command(v.object({ path: v.string() }), async ({ path }) => {
  const { locals } = getRequestEvent();
  if (!locals.user) error(401, "Unauthorized");
  const normalizedPath = path.endsWith("/") ? path : path + "/";
  statements.createFolder.run(normalizedPath);
  return { success: true, path: normalizedPath };
});

export const deleteFolderCommand = command(v.object({ path: v.string() }), async ({ path }) => {
  const { locals } = getRequestEvent();
  if (!locals.user) error(401, "Unauthorized");
  const normalizedPath = path.endsWith("/") ? path : path + "/";

  const filesInFolder = statements.getFilesInFolder.all(normalizedPath);
  for (const file of filesInFolder) {
    await deleteStoredFile(file);
  }
  const subFolders = statements.getFoldersByPrefix.all(normalizedPath);
  for (const sub of subFolders) {
    statements.deleteFolder.run(sub.path);
  }
  statements.deleteFolder.run(normalizedPath);
  return { success: true };
});

export const getVirtualFolders = query(
  v.object({ prefix: v.optional(v.string(), "") }),
  async ({ prefix }) => {
    const { locals } = getRequestEvent();
    if (!locals.user) error(401, "Unauthorized");
    const folders = statements.getFoldersByPrefix.all(prefix);
    return { folders };
  }
);

export const togglePrivateCommand = command(
  v.object({
    path: v.string(),
    isFolder: v.boolean(),
    isPrivate: v.nullable(v.number())
  }),
  async ({ path, isFolder, isPrivate }) => {
    const { locals } = getRequestEvent();
    if (!locals.user) error(401, "Unauthorized");

    if (isFolder) {
      const normalizedPath = path.endsWith("/") ? path : path + "/";
      statements.createFolder.run(normalizedPath);
      statements.updateFolderPrivate.run(isPrivate, normalizedPath);
    } else {
      statements.updateFilePrivate.run(isPrivate, path);
    }
    return { success: true };
  }
);
