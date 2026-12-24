import { Inflate } from 'fflate'

const checksumTable = Uint32Array.from({ length: 256 }, (_, n) => {
  let value = n
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
  return value
})

function check(condition: boolean) {
  if (!condition) throw new Error('Invalid or unsupported ZIP')
}

// Read the directory before inflating. This lets us skip unwanted entries,
// check both path records and reject links/encryption before allocating output.
export function* zipEntries(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  const u16 = (at: number) => view.getUint16(at, true)
  const u32 = (at: number) => view.getUint32(at, true)
  let end = data.length - 22
  const min = Math.max(0, end - 65535)
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== data.length)) end--
  check(end >= min && u32(end + 4) === 0 && u16(end + 8) === u16(end + 10))
  const count = u16(end + 10)
  const directory = u32(end + 16)
  check(directory + u32(end + 12) === end && count !== 65535)
  let pos = directory, packedBudget = directory
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  for (let n = 0; n < count; n++) {
    check(pos + 46 <= end && u32(pos) === 0x02014b50)
    const flags = u16(pos + 8), method = u16(pos + 10), crc = u32(pos + 16)
    const packed = u32(pos + 20), size = u32(pos + 24), length = u16(pos + 28)
    const local = u32(pos + 42), mode = u16(pos + 40) & 0xf000
    const next = pos + 46 + length + u16(pos + 30) + u16(pos + 32)
    check(next <= end && local + 30 <= directory && u32(local) === 0x04034b50)
    check(u16(local + 6) === flags && u16(local + 8) === method && u16(local + 26) === length)
    const start = local + 30 + length + u16(local + 28)
    check(start + packed <= directory)
    if (!(flags & 8)) check(u32(local + 14) === crc && u32(local + 18) === packed && u32(local + 22) === size)
    packedBudget -= packed
    check(packedBudget >= 0)
    const nameBytes = data.subarray(pos + 46, pos + 46 + length)
    check(nameBytes.every((value, i) => value === data[local + 30 + i]))
    const name = decoder.decode(nameBytes)
    const issue = flags & 1 ? 'Encrypted ZIP entry' : mode === 0xa000 ? 'Symbolic link' :
      method !== 0 && method !== 8 ? 'Unsupported ZIP compression' : ''
    yield { name, size, issue, read(remaining: number) {
      check(!issue && size <= remaining)
      // The caller has checked size against both the file and total budgets.
      // Bound real output as well, even if the ZIP metadata is inaccurate.
      const output = new Uint8Array(size)
      let used = 0
      function append(chunk: Uint8Array) {
        check(used + chunk.length <= size)
        output.set(chunk, used)
        used += chunk.length
      }
      const bytes = data.subarray(start, start + packed)
      if (method === 0) append(bytes)
      else {
        const inflate = new Inflate(append)
        for (let i = 0; i < bytes.length; i += 2048) {
          inflate.push(bytes.subarray(i, i + 2048), i + 2048 >= bytes.length)
        }
      }
      check(used === size)
      let sum = 0xffffffff
      for (const byte of output) sum = checksumTable[(sum ^ byte) & 255] ^ (sum >>> 8)
      check((~sum >>> 0) === crc)
      return output
    } }
    pos = next
  }
  check(pos === end)
}
