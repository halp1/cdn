export const isRelativeObjectPath = (path: string): boolean =>
  path.isWellFormed() &&
  !/[\\\p{Cc}]/u.test(path) &&
  path.split("/").every((segment) => segment && segment !== "." && segment !== "..");

export const directoryPrefix = (path: string): string | null => {
  if (path === "" || path === "/") return "";
  const relative = path.replace(/^\//, "").replace(/\/$/, "");
  return isRelativeObjectPath(relative) ? relative + "/" : null;
};
