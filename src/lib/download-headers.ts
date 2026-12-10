const INLINE_TYPES = new Set([
  "application/pdf",
  "image/avif",
  "image/bmp",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/vnd.microsoft.icon",
  "image/webp",
  "image/x-icon",
  "text/plain"
]);

// Rendered as active documents, so they are isolated in an opaque origin with scripts disabled.
const SANDBOXED_TYPES = new Set(["image/svg+xml", "text/html"]);

export const INLINE_SANDBOX_POLICY = "sandbox";

export const safeInlineType = (contentType: string): string | null => {
  const type = contentType.split(";", 1)[0].trim().toLowerCase();
  if (INLINE_TYPES.has(type) || SANDBOXED_TYPES.has(type)) return type;
  if (/^(audio|video)\/[\w.+-]+$/.test(type)) return type;
  return null;
};

export const needsSandbox = (inlineType: string): boolean => SANDBOXED_TYPES.has(inlineType);

export const contentDisposition = (mode: "inline" | "attachment", filename: string): string => {
  const name = filename.toWellFormed().replace(/\p{Cc}/gu, "_");
  const fallback = name.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${mode}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
};
