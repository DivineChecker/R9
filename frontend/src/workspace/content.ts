// Preserve the string-based workspace and checkpoint format. Text imports
// reject NUL, so binary records cannot collide with ordinary text files.
const tag = '\0rev9-binary-v1:'
export const binaryOverhead = tag.length
export function binary(content: string) { return content.startsWith(tag) }

export function unpack(content: string): string | Uint8Array {
  if (!binary(content)) return content
  return Uint8Array.from(atob(content.slice(tag.length)), ch => ch.charCodeAt(0))
}

export function pack(bytes: Uint8Array) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    if (!text.includes('\0')) return text
  } catch { /* Preserve non-UTF-8 byte sequences. */ }
  let data = ''
  for (let offset = 0; offset < bytes.length; offset += 16384)
    data += String.fromCharCode(...bytes.subarray(offset, offset + 16384))
  return tag + btoa(data)
}
