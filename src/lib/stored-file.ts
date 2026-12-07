import { db, statements, type FileRecord } from "$lib/db";
import { deleteObject } from "$lib/r2-server";

const removeFileRecord = db.transaction((id: string) => {
  statements.deleteExpireTime.run(id);
  statements.deleteFileById.run(id);
});

export const deleteStoredFile = async ({ id, extension }: FileRecord): Promise<void> => {
  await deleteObject(id, extension);
  removeFileRecord(id);
};
