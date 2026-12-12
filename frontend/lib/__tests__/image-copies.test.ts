// Run with:  npm run test:image-copies

import test from 'node:test'
import assert from 'node:assert/strict'

import { copySizes, averageColor } from '../image-copies.ts'

test('a landscape phone photo: display 2048 on the long side, thumbnail 640 on the short side', () => {
  assert.deepEqual(copySizes(4032, 3024), {
    display: { width: 2048, height: 1536 },
    thumb: { width: 853, height: 640 },
  })
})

test('a portrait photo keeps its shape', () => {
  assert.deepEqual(copySizes(3024, 4032), {
    display: { width: 1536, height: 2048 },
    thumb: { width: 640, height: 853 },
  })
})

test('a photo already smaller than a copy is never enlarged', () => {
  assert.deepEqual(copySizes(800, 600), {
    display: { width: 800, height: 600 },
    thumb: { width: 800, height: 600 },
  })
  assert.deepEqual(copySizes(1200, 500), {
    display: { width: 1200, height: 500 },
    thumb: { width: 1200, height: 500 },
  })
})

test('a very long panorama still has a thumbnail of at least one pixel per side', () => {
  const { thumb } = copySizes(20000, 500)
  assert.ok(thumb.width >= 1 && thumb.height >= 1)
  assert.equal(thumb.height, 500)
})

test('averageColor turns RGBA pixels into a #rrggbb string and ignores transparent ones', () => {
  const pixels = new Uint8ClampedArray([
    255, 0, 0, 255,
    0, 0, 255, 255,
    0, 255, 0, 0, // fully transparent: ignored
  ])
  assert.equal(averageColor(pixels), '#800080')
})

test('averageColor of nothing visible is a neutral grey', () => {
  assert.equal(averageColor(new Uint8ClampedArray([0, 0, 0, 0])), '#cccccc')
  assert.equal(averageColor(new Uint8ClampedArray()), '#cccccc')
})
