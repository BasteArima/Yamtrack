// Yamtrack exports use ZIP_STORED. Accept that small subset only. Never
// decompress foreign archives or materialize paths on the server.
const maxFiles = 100
const maxBytes = 10 * 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
  return n
})
function crc32(bytes) {
  let n = 0xffffffff
  for (const byte of bytes) n = crcTable[(n ^ byte) & 255] ^ (n >>> 8)
  return (n ^ 0xffffffff) >>> 0
}
function verify(ok) {
  if (!ok) throw Error('Выберите неповреждённый ZIP, созданный в «Экспорт» Yamtrack.')
}
export async function unpack(file) {
  if (file.size > 256 * 1024 * 1024)
    throw Error('Размер ZIP ограничен 256 МБ. Разделите набор на части.')
  const read = async (start, size) => new Uint8Array(await file.slice(start, start + size).arrayBuffer())
  let offset = 0
  const files = new Map()
  while (offset + 30 <= file.size) {
    const header = new DataView((await read(offset, 30)).buffer)
    const int = (n) => header.getUint32(n, true)
    const short = (n) => header.getUint16(n, true)
    if (int(0) === 0x02014b50) break
    verify(int(0) === 0x04034b50 && (short(6) & ~2048) === 0 && short(8) === 0)
    const size = int(18),
      nameSize = short(26)
    verify(size === int(22) && size > 0 && size <= maxBytes && nameSize <= 512 && files.size <= maxFiles)
    const name = decoder.decode(await read(offset + 30, nameSize))
    verify(!files.has(name) && (name === 'cards.json' || /^\d{3}-[^/\\]+\.webp$/.test(name)))
    offset += 30 + nameSize + short(28)
    verify(offset + size <= file.size && crc32(await read(offset, size)) === int(14))
    files.set(name, file.slice(offset, offset + size))
    offset += size
  }
  verify(files.has('cards.json') && files.get('cards.json').size <= 2 * 1024 * 1024)
  const manifest = JSON.parse(await files.get('cards.json').text())
  verify(
    Array.isArray(manifest) &&
      manifest.length > 0 &&
      manifest.length <= maxFiles &&
      manifest.length === files.size - 1,
  )
  files.delete('cards.json')
  return manifest.map((meta) => {
    verify(
      meta &&
        files.has(meta.file) &&
        ['title', 'description', 'type', 'link'].every((k) => typeof meta[k] === 'string'),
    )
    const image = new File([files.get(meta.file)], meta.file, { type: 'image/webp' })
    files.delete(meta.file)
    return { image, meta }
  })
}
