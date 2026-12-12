// Run with:  npm run test:exif-gps

import test from 'node:test'
import assert from 'node:assert/strict'

import { stripLocation } from '../exif-gps.ts'
import { readImageHeader } from '../image-header.ts'

const u16be = (n: number) => [(n >> 8) & 0xff, n & 0xff]
const u32be = (n: number) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]
const u32le = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]
const ascii = (s: string) => [...s].map(c => c.charCodeAt(0))

// Latitude 42 deg 15 min 30 sec as three RATIONALs: the bytes a real phone writes.
const LATITUDE = [...u32be(42), ...u32be(1), ...u32be(15), ...u32be(1), ...u32be(30), ...u32be(1)]

/**
 * An Exif APP1 (big-endian TIFF) laid out like a phone's:
 *   IFD0 @8:  Orientation=6, DateTime -> @offset, GPSInfo -> GPS IFD
 *   GPS IFD:  GPSLatitudeRef 'N', GPSLatitude -> 24 bytes of rationals
 */
function exifWithGps(): number[] {
  const ifd0 = 8
  const ifd0Size = 2 + 3 * 12 + 4
  const dateAt = ifd0 + ifd0Size // 20 bytes "2026:12:12 10:00:00\0"
  const gpsAt = dateAt + 20
  const gpsSize = 2 + 2 * 12 + 4
  const latAt = gpsAt + gpsSize
  const tiff = [
    ...ascii('MM'), ...u16be(42), ...u32be(ifd0),
    ...u16be(3),
    ...u16be(0x0112), ...u16be(3), ...u32be(1), ...u16be(6), 0, 0,
    ...u16be(0x0132), ...u16be(2), ...u32be(20), ...u32be(dateAt),
    ...u16be(0x8825), ...u16be(4), ...u32be(1), ...u32be(gpsAt),
    ...u32be(0),
    ...ascii('2026:12:12 10:00:00'), 0,
    ...u16be(2),
    ...u16be(0x0001), ...u16be(2), ...u32be(2), ...ascii('N'), 0, 0, 0,
    ...u16be(0x0002), ...u16be(5), ...u32be(3), ...u32be(latAt),
    ...u32be(0),
    ...LATITUDE,
  ]
  const payload = [...ascii('Exif'), 0, 0, ...tiff]
  return [0xff, 0xe1, ...u16be(payload.length + 2), ...payload]
}

function xmpApp1(): number[] {
  const payload = [...ascii('http://ns.adobe.com/xap/1.0/'), 0, ...ascii('<x:xmpmeta exif:GPSLatitude="42,15.5N"/>')]
  return [0xff, 0xe1, ...u16be(payload.length + 2), ...payload]
}

function jpegWith(...segments: number[][]): Uint8Array {
  const sof = [0xff, 0xc0, ...u16be(17), 8, ...u16be(3024), ...u16be(4032), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]
  return new Uint8Array([0xff, 0xd8, ...segments.flat(), ...sof, 0xff, 0xda, ...u16be(2), 1, 2, 3, 0xff, 0xd9])
}

function contains(haystack: Uint8Array, needle: number[]): boolean {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer
    return true
  }
  return false
}

test('JPEG: the GPS block is emptied, and its coordinates are erased from the file', () => {
  const before = jpegWith(exifWithGps())
  assert.ok(contains(before, LATITUDE), 'fixture should contain the latitude bytes')

  const result = stripLocation(before, 'image/jpeg')

  assert.equal(result.removed, true)
  assert.ok(!contains(result.bytes, LATITUDE), 'latitude bytes are still in the file')
  assert.ok(!contains(result.bytes, [...ascii('N'), 0, 0, 0]), 'latitude reference is still in the file')
})

test('JPEG: rotation and date taken survive, so portrait originals stay upright', () => {
  const result = stripLocation(jpegWith(exifWithGps()), 'image/jpeg')

  assert.equal(readImageHeader(result.bytes)?.orientation, 6)
  assert.ok(contains(result.bytes, ascii('2026:12:12 10:00:00')))
  assert.deepEqual(
    { w: readImageHeader(result.bytes)?.width, h: readImageHeader(result.bytes)?.height },
    { w: 4032, h: 3024 }
  )
})

test('JPEG: the XMP block, which can repeat the location, is dropped', () => {
  const result = stripLocation(jpegWith(exifWithGps(), xmpApp1()), 'image/jpeg')

  assert.equal(result.removed, true)
  assert.ok(!contains(result.bytes, ascii('GPSLatitude')))
  assert.equal(readImageHeader(result.bytes)?.orientation, 6)
})

test('JPEG: the picture data after the headers is untouched', () => {
  const before = jpegWith(exifWithGps())
  const after = stripLocation(before, 'image/jpeg').bytes
  assert.deepEqual([...after.slice(-7)], [...before.slice(-7)])
})

test('JPEG without any location is returned unchanged', () => {
  const plain = jpegWith()
  const result = stripLocation(plain, 'image/jpeg')
  assert.equal(result.removed, false)
  assert.deepEqual([...result.bytes], [...plain])
})

test('PNG: eXIf and XMP text chunks are dropped, the rest kept', () => {
  const chunk = (type: string, data: number[]) => [...u32be(data.length), ...ascii(type), ...data, 0, 0, 0, 0]
  const ihdr = chunk('IHDR', [...u32be(10), ...u32be(10), 8, 2, 0, 0, 0])
  const exif = chunk('eXIf', [...ascii('MM'), ...LATITUDE])
  const xmp = chunk('iTXt', [...ascii('XML:com.adobe.xmp'), 0, 0, 0, 0, 0, ...ascii('<gps/>')])
  const other = chunk('tEXt', [...ascii('Comment'), 0, ...ascii('hi')])
  const idat = chunk('IDAT', [1, 2, 3])
  const iend = chunk('IEND', [])
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...ihdr, ...exif, ...xmp, ...other, ...idat, ...iend])

  const result = stripLocation(png, 'image/png')

  assert.equal(result.removed, true)
  assert.ok(!contains(result.bytes, LATITUDE))
  assert.ok(!contains(result.bytes, ascii('XML:com.adobe.xmp')))
  assert.ok(contains(result.bytes, ascii('Comment')))
  assert.deepEqual([...result.bytes.slice(0, 8 + ihdr.length)], [...png.slice(0, 8 + ihdr.length)])
})

test('WebP: EXIF and XMP chunks are dropped, their VP8X flags cleared and the RIFF size fixed', () => {
  const chunk = (type: string, data: number[]) => {
    const padded = data.length % 2 ? [...data, 0] : data
    return [...ascii(type), ...u32le(data.length), ...padded]
  }
  const vp8x = chunk('VP8X', [0x08 | 0x04, 0, 0, 0, 9, 0, 0, 9, 0, 0])
  const image = chunk('VP8L', [0x2f, 1, 2, 3, 4])
  const exif = chunk('EXIF', [...ascii('MM'), ...LATITUDE])
  const xmp = chunk('XMP ', ascii('<gps/>'))
  const body = [...ascii('WEBP'), ...vp8x, ...image, ...exif, ...xmp]
  const webp = new Uint8Array([...ascii('RIFF'), ...u32le(body.length), ...body])

  const result = stripLocation(webp, 'image/webp')

  assert.equal(result.removed, true)
  assert.ok(!contains(result.bytes, LATITUDE))
  assert.ok(!contains(result.bytes, ascii('XMP ')))
  const riffSize = result.bytes[4] | (result.bytes[5] << 8) | (result.bytes[6] << 16) | (result.bytes[7] << 24)
  assert.equal(riffSize, result.bytes.length - 8)
  assert.equal(result.bytes[20] & 0x0c, 0, 'EXIF and XMP flags must be cleared in VP8X')
})

test('GIF and unknown types are returned unchanged', () => {
  const gif = new Uint8Array([...ascii('GIF89a'), 1, 0, 1, 0])
  assert.equal(stripLocation(gif, 'image/gif').removed, false)
  assert.deepEqual([...stripLocation(gif, 'image/gif').bytes], [...gif])
})

test('a malformed JPEG is returned unchanged rather than half-edited', () => {
  const broken = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00])
  const result = stripLocation(broken, 'image/jpeg')
  assert.equal(result.removed, false)
  assert.deepEqual([...result.bytes], [...broken])
})
