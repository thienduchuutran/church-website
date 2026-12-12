// Run with:  npm run test:image-header
// Synthetic files are built byte by byte, so each test shows exactly which
// bytes the parser reads. Real photos were also checked once by hand against
// Pillow (see docs/progress.md, gallery Phase 2 release 2).

import test from 'node:test'
import assert from 'node:assert/strict'

import { readImageHeader, displayedSize } from '../image-header.ts'

const u16be = (n: number) => [(n >> 8) & 0xff, n & 0xff]
const u16le = (n: number) => [n & 0xff, (n >> 8) & 0xff]
const u32be = (n: number) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]
const u32le = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]
const ascii = (s: string) => [...s].map(c => c.charCodeAt(0))

/** An Exif APP1 segment (big-endian TIFF) whose IFD0 holds only Orientation. */
function exifApp1(orientation: number): number[] {
  const tiff = [
    ...ascii('MM'), ...u16be(42), ...u32be(8), // header, IFD0 at offset 8
    ...u16be(1), // one entry
    ...u16be(0x0112), ...u16be(3), ...u32be(1), ...u16be(orientation), 0, 0, // Orientation, SHORT
    ...u32be(0), // no next IFD
  ]
  const payload = [...ascii('Exif'), 0, 0, ...tiff]
  return [0xff, 0xe1, ...u16be(payload.length + 2), ...payload]
}

/** A minimal baseline JPEG: SOI, optional extra segments, SOF0 with the size. */
function jpeg(width: number, height: number, extra: number[] = []): Uint8Array {
  const sof = [0xff, 0xc0, ...u16be(17), 8, ...u16be(height), ...u16be(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]
  return new Uint8Array([0xff, 0xd8, ...extra, ...sof, 0xff, 0xda, ...u16be(2), 0xff, 0xd9])
}

test('JPEG: width and height come from the SOF segment', () => {
  assert.deepEqual(readImageHeader(jpeg(4032, 3024)), { width: 4032, height: 3024, orientation: 1 })
})

test('JPEG: the EXIF orientation is read, even when it comes before the size', () => {
  assert.deepEqual(readImageHeader(jpeg(4032, 3024, exifApp1(6))), { width: 4032, height: 3024, orientation: 6 })
})

test('JPEG: a progressive file (SOF2) is read the same way', () => {
  const bytes = jpeg(800, 600)
  bytes[3] = 0xc2
  assert.deepEqual(readImageHeader(bytes), { width: 800, height: 600, orientation: 1 })
})

test('JPEG: a DHT segment (0xC4) is not mistaken for a size', () => {
  const dht = [0xff, 0xc4, ...u16be(4), 0, 0]
  assert.deepEqual(readImageHeader(jpeg(640, 480, dht)), { width: 640, height: 480, orientation: 1 })
})

test('PNG: width and height come from IHDR', () => {
  const png = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...u32be(13), ...ascii('IHDR'), ...u32be(1920), ...u32be(1080), 8, 6, 0, 0, 0,
  ])
  assert.deepEqual(readImageHeader(png), { width: 1920, height: 1080, orientation: 1 })
})

test('GIF: width and height are little-endian after the signature', () => {
  const gif = new Uint8Array([...ascii('GIF89a'), ...u16le(320), ...u16le(240), 0, 0, 0])
  assert.deepEqual(readImageHeader(gif), { width: 320, height: 240, orientation: 1 })
})

test('WebP lossy (VP8)', () => {
  const vp8 = [0x9d, 0x01, 0x2a, ...u16le(1024), ...u16le(768)]
  const frame = [0, 0, 0, ...vp8]
  const webp = new Uint8Array([...ascii('RIFF'), ...u32le(4 + 8 + frame.length), ...ascii('WEBP'),
    ...ascii('VP8 '), ...u32le(frame.length), ...frame])
  assert.deepEqual(readImageHeader(webp), { width: 1024, height: 768, orientation: 1 })
})

test('WebP lossless (VP8L)', () => {
  const w = 500, h = 300
  const bits = (w - 1) | ((h - 1) << 14)
  const data = [0x2f, ...u32le(bits)]
  const webp = new Uint8Array([...ascii('RIFF'), ...u32le(4 + 8 + data.length), ...ascii('WEBP'),
    ...ascii('VP8L'), ...u32le(data.length), ...data])
  assert.deepEqual(readImageHeader(webp), { width: 500, height: 300, orientation: 1 })
})

test('WebP extended (VP8X) uses the canvas size', () => {
  const data = [0, 0, 0, 0, ...[1999 & 0xff, (1999 >> 8) & 0xff, 0], ...[999 & 0xff, (999 >> 8) & 0xff, 0]]
  const webp = new Uint8Array([...ascii('RIFF'), ...u32le(4 + 8 + data.length), ...ascii('WEBP'),
    ...ascii('VP8X'), ...u32le(data.length), ...data])
  assert.deepEqual(readImageHeader(webp), { width: 2000, height: 1000, orientation: 1 })
})

test('anything else, or a truncated file, is unreadable rather than a guess', () => {
  assert.equal(readImageHeader(new Uint8Array(ascii('hello world, not a photo'))), null)
  assert.equal(readImageHeader(jpeg(4032, 3024).slice(0, 6)), null)
  assert.equal(readImageHeader(new Uint8Array()), null)
})

test('displayedSize swaps the sides for the rotated orientations 5 to 8', () => {
  assert.deepEqual(displayedSize({ width: 4032, height: 3024, orientation: 6 }), { width: 3024, height: 4032 })
  assert.deepEqual(displayedSize({ width: 4032, height: 3024, orientation: 1 }), { width: 4032, height: 3024 })
  assert.deepEqual(displayedSize({ width: 4032, height: 3024, orientation: 3 }), { width: 4032, height: 3024 })
})
