// Removes location data from an original photo before it is uploaded, without
// re-encoding it (gallery Phase 2, release 2).
//
// Why: gallery originals are public, and a phone photo usually records where it
// was taken. The smaller copies lose all metadata when the canvas re-encodes
// them, but the original is kept byte for byte for "Download original", so its
// location has to be cut out here.
//
// What is removed, per format:
//   JPEG  the GPS block inside EXIF is emptied in place (its entries and the
//         coordinates they point to are zeroed), and XMP blocks are dropped
//         because they can repeat the location. Rotation and the date taken
//         live outside the GPS block and stay, so portrait photos stay upright.
//   PNG   eXIf chunks and XMP text chunks are dropped.
//   WebP  EXIF and XMP chunks are dropped, with their VP8X flags cleared.
//   GIF   has no location metadata, returned as is.
// Anything malformed is returned unchanged rather than half-edited.
//
//   npm run test:exif-gps

export interface StripResult {
  bytes: Uint8Array
  /** True when something was removed. */
  removed: boolean
}

export function stripLocation(bytes: Uint8Array, contentType: string): StripResult {
  try {
    if (contentType === 'image/jpeg') return stripJpeg(bytes)
    if (contentType === 'image/png') return stripPng(bytes)
    if (contentType === 'image/webp') return stripWebp(bytes)
  } catch {
    // A file that does not parse the way we expect is left alone.
  }
  return { bytes, removed: false }
}

const XMP_SIGNATURES = ['http://ns.adobe.com/xap/1.0/\0', 'http://ns.adobe.com/xmp/extension/\0']

// --- JPEG -----------------------------------------------------------------------

function stripJpeg(input: Uint8Array): StripResult {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) return { bytes: input, removed: false }
  const out = new Uint8Array(input) // edited in place; XMP segments are skipped when joining
  const keep: Array<[number, number]> = [[0, 2]]
  let removed = false
  let offset = 2

  while (offset + 4 <= out.length) {
    if (out[offset] !== 0xff) throw new Error('not at a marker')
    const marker = out[offset + 1]
    if (marker === 0xda || marker === 0xd9) {
      keep.push([offset, out.length]) // image data: copied as is
      break
    }
    const length = (out[offset + 2] << 8) | out[offset + 3]
    if (length < 2 || offset + 2 + length > out.length) throw new Error('segment runs past the end')
    const segment = offset + 4
    const end = offset + 2 + length

    if (marker === 0xe1 && startsWith(out, segment, XMP_SIGNATURES)) {
      removed = true // dropped: not added to `keep`
    } else {
      if (marker === 0xe1 && startsWith(out, segment, ['Exif\0\0'])) {
        removed = emptyGpsBlock(out, segment + 6, end) || removed
      }
      keep.push([offset, end])
    }
    offset = end
  }

  if (!removed) return { bytes: input, removed: false }
  return { bytes: join(out, keep), removed: true }
}

const TYPE_SIZES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 }

/** emptyGpsBlock finds the GPSInfo pointer (tag 0x8825) in IFD0 of the TIFF
 *  block at `tiff`, zeroes every GPS entry and the out-of-line values they
 *  point to, and sets the GPS entry count to 0. Nothing moves, so every other
 *  offset in the file stays valid. Returns true when a GPS block was emptied. */
function emptyGpsBlock(b: Uint8Array, tiff: number, end: number): boolean {
  const little = b[tiff] === 0x49 && b[tiff + 1] === 0x49
  if (!little && !(b[tiff] === 0x4d && b[tiff + 1] === 0x4d)) return false
  const u16 = (at: number) => (little ? b[at] | (b[at + 1] << 8) : (b[at] << 8) | b[at + 1])
  const u32 = (at: number) =>
    (little
      ? b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)
      : (b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0
  const inside = (at: number, size: number) => at >= tiff && at + size <= end

  const ifd0 = tiff + u32(tiff + 4)
  if (!inside(ifd0, 2)) return false
  let gps = -1
  for (let i = 0; i < u16(ifd0); i++) {
    const entry = ifd0 + 2 + i * 12
    if (!inside(entry, 12)) return false
    if (u16(entry) === 0x8825) gps = tiff + u32(entry + 8)
  }
  if (gps < 0 || !inside(gps, 2)) return false

  const count = u16(gps)
  for (let i = 0; i < count; i++) {
    const entry = gps + 2 + i * 12
    if (!inside(entry, 12)) return false
    const size = (TYPE_SIZES[u16(entry + 2)] ?? 1) * u32(entry + 4)
    if (size > 4) {
      const value = tiff + u32(entry + 8)
      if (inside(value, size)) b.fill(0, value, value + size)
    }
    b.fill(0, entry, entry + 12)
  }
  b[gps] = 0
  b[gps + 1] = 0
  return count > 0
}

// --- PNG ------------------------------------------------------------------------

function stripPng(input: Uint8Array): StripResult {
  const keep: Array<[number, number]> = [[0, 8]]
  let removed = false
  let offset = 8
  while (offset + 12 <= input.length) {
    const length = readU32BE(input, offset)
    const end = offset + 12 + length
    if (end > input.length) throw new Error('chunk runs past the end')
    const type = text(input, offset + 4, 4)
    const isXmp = type === 'iTXt' && text(input, offset + 8, 17) === 'XML:com.adobe.xmp'
    if (type === 'eXIf' || isXmp) removed = true
    else keep.push([offset, end])
    offset = end
  }
  if (!removed) return { bytes: input, removed: false }
  return { bytes: join(input, keep), removed: true }
}

// --- WebP -----------------------------------------------------------------------

function stripWebp(input: Uint8Array): StripResult {
  if (text(input, 0, 4) !== 'RIFF' || text(input, 8, 4) !== 'WEBP') return { bytes: input, removed: false }
  const keep: Array<[number, number]> = [[0, 12]]
  let removed = false
  let vp8xFlags = -1
  let offset = 12
  while (offset + 8 <= input.length) {
    const size = readU32LE(input, offset + 4)
    const end = offset + 8 + size + (size % 2)
    if (end > input.length) throw new Error('chunk runs past the end')
    const type = text(input, offset, 4)
    if (type === 'EXIF' || type === 'XMP ') {
      removed = true
    } else {
      if (type === 'VP8X') vp8xFlags = offset + 8
      keep.push([offset, end])
    }
    offset = end
  }
  if (!removed) return { bytes: input, removed: false }

  const out = join(input, keep)
  if (vp8xFlags >= 0) {
    // Position of the flags byte in `out`: the VP8X chunk sits before any
    // removed chunk in a valid file, so its offset is unchanged.
    out[vp8xFlags] &= ~(0x08 | 0x04)
  }
  const riffSize = out.length - 8
  out[4] = riffSize & 0xff
  out[5] = (riffSize >> 8) & 0xff
  out[6] = (riffSize >> 16) & 0xff
  out[7] = (riffSize >>> 24) & 0xff
  return { bytes: out, removed: true }
}

// --- helpers --------------------------------------------------------------------

function join(source: Uint8Array, ranges: Array<[number, number]>): Uint8Array {
  const total = ranges.reduce((n, [a, b]) => n + (b - a), 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const [a, b] of ranges) {
    out.set(source.subarray(a, b), at)
    at += b - a
  }
  return out
}

function startsWith(b: Uint8Array, at: number, signatures: string[]): boolean {
  return signatures.some(sig => text(b, at, sig.length) === sig)
}

function readU32BE(b: Uint8Array, at: number): number {
  return ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0
}
function readU32LE(b: Uint8Array, at: number): number {
  return (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0
}
function text(b: Uint8Array, at: number, length: number): string {
  if (at < 0 || at + length > b.length) return ''
  return String.fromCharCode(...b.subarray(at, at + length))
}
