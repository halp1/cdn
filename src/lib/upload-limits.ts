// R2's single-part limit is 5 GiB minus 5 MiB.
const MAX_UPLOAD_BYTES = 5 * 1024 ** 3 - 5 * 1024 ** 2;

export const uploadSizeError = (size: unknown): 400 | 413 | null => {
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return 400;
  if (size > MAX_UPLOAD_BYTES) return 413;
  return null;
};
