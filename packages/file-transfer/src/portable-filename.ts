import path from "node:path";

const MAX_PORTABLE_FILENAME_LENGTH = 128;

export function portableFilename(name: string, suffix: string): string {
  const basename = path.posix.basename(name.replaceAll("\\", "/"));
  const sanitized = basename.replace(/[^a-zA-Z0-9._-]+/gu, "-") || "attachment";
  const extension = path.posix.extname(sanitized);
  const stem = sanitized.slice(0, sanitized.length - extension.length);
  const available = MAX_PORTABLE_FILENAME_LENGTH - suffix.length;
  const keptExtension = extension.length < available ? extension : "";
  return `${stem.slice(0, available - keptExtension.length)}${suffix}${keptExtension}`;
}
