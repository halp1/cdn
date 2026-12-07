const MAX_FILENAME_BYTES = 255;
const encoder = new TextEncoder();

const utf8Length = (value: string): number => encoder.encode(value).length;

const truncateUtf8 = (value: string, limit: number): string => {
  let length = 0;
  let end = 0;
  for (const character of value) {
    length += utf8Length(character);
    if (length > limit) break;
    end += character.length;
  }
  return value.slice(0, end);
};

const fitFilename = (filename: string, suffix = ""): string => {
  if (!suffix && utf8Length(filename) <= MAX_FILENAME_BYTES) return filename;

  const dot = filename.lastIndexOf(".");
  const name = dot > 0 ? filename.slice(0, dot) : filename;
  const extension = dot > 0 ? filename.slice(dot) : "";
  const budget = MAX_FILENAME_BYTES - suffix.length;
  const firstCharacter = String.fromCodePoint(name.codePointAt(0)!);
  const ending = truncateUtf8(extension, budget - utf8Length(firstCharacter));
  return truncateUtf8(name, budget - utf8Length(ending)) + suffix + ending;
};

export const sanitizeFilename = (filename: string): string => {
  const sanitized = filename
    .toWellFormed()
    .replace(/[/\\:*?"<>|\p{Cc}]/gu, "_")
    .replace(/\.\./g, "_")
    .trim();

  if (!sanitized || sanitized === "_" || sanitized === ".") return "unnamed-file";
  return fitFilename(sanitized);
};

export const makeUniqueFilename = (filename: string, existingFiles: string[]): string => {
  const sanitized = sanitizeFilename(filename);
  if (!existingFiles.includes(sanitized)) return sanitized;

  let counter = 1;
  let unique: string;
  do {
    unique = fitFilename(sanitized, `_${counter}`);
    counter++;
  } while (existingFiles.includes(unique));

  return unique;
};
