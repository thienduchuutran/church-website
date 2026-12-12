// Reads a photo's pixel size and EXIF orientation from its first bytes,
// without decoding it (gallery Phase 2, release 2).
//
// Why this exists: the uploader must refuse a photo that is too large for the
// device BEFORE opening it. Opening (decoding) a 200 MP photo needs about
// 800 MB of memory, and a phone that runs out of memory reloads the tab, so a
// check after decoding could never show its message. The size is written near
// the start of every JPEG, PNG, GIF and WebP file, so a small slice is enough.
//
// Pure functions on bytes, so the parsing is testable in node:
//   npm run test:image-header

export interface ImageHeader {
  /** Pixel size as stored in the file, before any rotation. */
  width: number
  height: number
  /** EXIF orientation, 1 to 8. 1 (upright) when the file has none. */
  orientation: number
}

/** How many bytes `readFileHeader` reads first. A phone JPEG keeps its size
 *  after the EXIF block, which holds a thumbnail and can reach about 64 KB. */
const FIRST_SLICE = 256 * 1024
/** Retry size when the first slice ended before the size marker. */
const SECOND_SLICE = 2 * 1024 * 1024

/** readFileHeader reads the header of a File from the browser's file picker.
 *  Returns null for anything that is not a readable JPEG, PNG, GIF or WebP. */
export async function readFileHeader(file: Blob): Promise<ImageHeader | null> {
  const first = readImageHeader(new Uint8Array(await file.slice(0, FIRST_SLICE).arrayBuffer()))
  if (first || file.size <= FIRST_SLICE) return first
  return readImageHeader(new Uint8Array(await file.slice(0, SECOND_SLICE).arrayBuffer()))
}

/** readImageHeader detects the format from its signature and reads the size. */
export function readImageHeader(bytes: Uint8Array): ImageHeader | null {
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return readJpeg(bytes)
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return sized(readU32BE(bytes, 16), readU32BE(bytes, 20), 1)
  }
  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return sized(readU16LE(bytes, 6), readU16LE(bytes, 8), 1)
  }
  if (bytes.length >= 25 && text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 4) === 'WEBP') return readWebp(bytes)
  return null
}

/** displayedSize is the size the photo is shown at once its EXIF orientation
 *  is applied: orientations 5 to 8 turn it a quarter, swapping the sides. */
export function displayedSize(header: ImageHeader): { width: number; height: number } {
  return header.orientation >= 5 && header.orientation <= 8
    ? { width: header.height, height: header.width }
    : { width: header.width, height: header.height }
}

function sized(width: number, height: number, orientation: number): ImageHeader | null {
  if (!(width > 0 && height > 0)) return null
  return { width, height, orientation: orientation >= 1 && orientation <= 8 ? orientation : 1 }
}

// --- JPEG -----------------------------------------------------------------------

// SOF markers that carry the frame size: C0-C3, C5-C7, C9-CB, CD-CF. C4 (DHT),
// C8 (reserved) and CC (DAC) sit in the same range but are not frames.
function isSofMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
}

function readJpeg(bytes: Uint8Array): ImageHeader | null {
  let orientation = 1
  let offset = 2
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null
    const marker = bytes[offset + 1]
    if (marker === 0xff) {
      offset += 1 // fill byte
      continue
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      offset += 2 // markers without a length
      continue
    }
    if (marker === 0xda || marker === 0xd9) return null // image data started before any size
    const length = readU16BE(bytes, offset + 2)
    if (length < 2) return null
    const segment = offset + 4

    if (marker === 0xe1 && text(bytes, segment, 4) === 'Exif') {
      orientation = readExifOrientation(bytes, segment + 6, segment + length - 2) ?? orientation
    } else if (isSofMarker(marker)) {
      if (segment + 5 > bytes.length) return null
      return sized(readU16BE(bytes, segment + 3), readU16BE(bytes, segment + 1), orientation)
    }
    offset = segment + length - 2
  }
  return null
}

/** readExifOrientation reads tag 0x0112 from IFD0 of the TIFF block that
 *  starts at `tiff`. Returns null when it is not there or the block is cut. */
function readExifOrientation(bytes: Uint8Array, tiff: number, end: number): number | null {
  if (tiff + 8 > Math.min(end, bytes.length)) return null
  const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49
  if (!little && !(bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d)) return null
  const u16 = (at: number) => (little ? readU16LE(bytes, at) : readU16BE(bytes, at))
  const u32 = (at: number) => (little ? readU32LE(bytes, at) : readU32BE(bytes, at))

  const ifd0 = tiff + u32(tiff + 4)
  if (ifd0 + 2 > bytes.length) return null
  const count = u16(ifd0)
  for (let i = 0; i < count; i++) {
    const entry = ifd0 + 2 + i * 12
    if (entry + 12 > bytes.length) return null
    if (u16(entry) === 0x0112) return u16(entry + 8)
  }
  return null
}

// --- WebP -----------------------------------------------------------------------

function readWebp(bytes: Uint8Array): ImageHeader | null {
  const chunk = text(bytes, 12, 4)
  const data = 20
  if (chunk === 'VP8X') {
    if (bytes.length < data + 10) return null
    const width = 1 + (bytes[data + 4] | (bytes[data + 5] << 8) | (bytes[data + 6] << 16))
    const height = 1 + (bytes[data + 7] | (bytes[data + 8] << 8) | (bytes[data + 9] << 16))
    return sized(width, height, 1)
  }
  if (chunk === 'VP8 ') {
    // Keyframe start code 9D 01 2A, then 14-bit width and height.
    if (bytes.length < data + 10) return null
    if (bytes[data + 3] !== 0x9d || bytes[data + 4] !== 0x01 || bytes[data + 5] !== 0x2a) return null
    return sized(readU16LE(bytes, data + 6) & 0x3fff, readU16LE(bytes, data + 8) & 0x3fff, 1)
  }
  if (chunk === 'VP8L') {
    if (bytes.length < data + 5 || bytes[data] !== 0x2f) return null
    const bits = readU32LE(bytes, data + 1)
    return sized((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1, 1)
  }
  return null
}

// --- byte helpers ---------------------------------------------------------------

function readU16BE(b: Uint8Array, at: number): number {
  return (b[at] << 8) | b[at + 1]
}
function readU16LE(b: Uint8Array, at: number): number {
  return b[at] | (b[at + 1] << 8)
}
function readU32BE(b: Uint8Array, at: number): number {
  return ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0
}
function readU32LE(b: Uint8Array, at: number): number {
  return (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0
}
function text(b: Uint8Array, at: number, length: number): string {
  if (at + length > b.length) return ''
  return String.fromCharCode(...b.subarray(at, at + length))
}
