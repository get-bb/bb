/** One regular file of a tar archive. */
export type TarFile = { path: string; bytes: Uint8Array }

const decoder = new TextDecoder()
const text = (bytes: Uint8Array) => {
  const end = bytes.indexOf(0)
  return decoder.decode(end === -1 ? bytes : bytes.subarray(0, end))
}

/**
 * The regular files of a tar archive, as `git archive` writes one. Enough of the format for
 * that: ustar names with their prefix, and extended headers skipped over.
 */
export function readTar(archive: Uint8Array): TarFile[] {
  const files: TarFile[] = []
  let offset = 0
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512)
    // Two empty blocks end an archive.
    if (header.every((byte) => byte === 0)) break
    const size = Number.parseInt(text(header.subarray(124, 136)).trim() || "0", 8)
    const type = String.fromCharCode(header[156] ?? 0)
    const prefix = text(header.subarray(345, 500))
    const name = text(header.subarray(0, 100))
    const body = archive.subarray(offset + 512, offset + 512 + size)
    if (type === "0" || type === "\0") {
      files.push({ path: prefix === "" ? name : `${prefix}/${name}`, bytes: body.slice() })
    }
    offset += 512 + Math.ceil(size / 512) * 512
  }
  return files
}
