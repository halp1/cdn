import { command } from "$app/server";
import { error } from "@sveltejs/kit";
import * as v from "valibot";
import { db, statements } from "$lib/db";
import { generateUploadUrl } from "$lib/r2-server";
import { directoryPrefix } from "$lib/object-path";
import { uploadSizeError } from "$lib/upload-limits";
import { sanitizeFilename } from "$lib/filename-utils";

const extractExtension = (filename: string): string => {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
};

export const getPresignedUploadUrl = command(
  v.object({
    token: v.string(),
    filename: v.string(),
    fileType: v.optional(v.string(), "application/octet-stream"),
    size: v.number()
  }),
  async ({ token, filename, fileType, size }) => {
    const link = statements.getOneTimeLink.get(token);
    if (!link) error(404, "Invalid or expired upload link");
    if (link.used_count >= link.max_uploads) error(403, "Upload limit reached");

    const targetPath = directoryPrefix(link.upload_path);
    if (targetPath === null) error(400, "Invalid upload directory");
    const sizeError = uploadSizeError(size);
    if (sizeError) error(sizeError, "Invalid upload size");

    const sanitizedFilename = sanitizeFilename(filename);
    const storedPath = targetPath + sanitizedFilename;
    const id = crypto.randomUUID();
    const extension = extractExtension(sanitizedFilename);
    const expiresIn = Math.min(3600, link.expires_at - Math.floor(Date.now() / 1000));
    if (expiresIn <= 0) error(404, "Invalid or expired upload link");
    const uploadUrl = await generateUploadUrl(id, extension, fileType, size, {
      expiresIn,
      createOnly: true
    });
    const remainingUploads = db
      .transaction(() => {
        const current = statements.getOneTimeLink.get(token);
        if (!current) error(404, "Invalid or expired upload link");
        if (current.used_count >= current.max_uploads) error(403, "Upload limit reached");
        if (statements.getFileByPath.get(storedPath)) error(409, "File already exists");
        statements.createFile.run(id, storedPath, extension, size, fileType);
        statements.incrementUploadCount.run(token);
        return current.max_uploads - current.used_count - 1;
      })
      .immediate();

    return {
      success: true,
      uploadUrl,
      storedPath,
      sanitizedName: sanitizedFilename,
      remainingUploads
    };
  }
);
