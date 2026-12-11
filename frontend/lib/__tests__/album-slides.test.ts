// Run with:  npm run test:album-slides
// (node's built-in runner + native TypeScript stripping - no test dependency)

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  adoptLoadedSize,
  albumsWithPhotos,
  buildAlbumSlides,
  placeholderSize,
  refitPlaceholders,
} from '../album-slides.ts'

const PHONE = { width: 390, height: 844 }

const image = (n: number, extra: object = {}) => ({ storage_url: `https://cdn.test/photo-${n}.jpg`, ...extra })

// A photo that has its smaller copies: stored sizes describe the display copy.
const copied = (n: number, width: number, height: number) =>
  image(n, { display_url: `https://cdn.test/photo-${n}.display.jpg`, width, height })

test('with no stored sizes, every slide starts as a screen-shaped stand-in', () => {
  const slides = buildAlbumSlides([image(1), image(2), image(3)], 'Retreat', PHONE)

  assert.equal(slides.length, 3)
  for (const slide of slides) {
    assert.equal(slide.width, 390)
    assert.equal(slide.height, 844)
    assert.equal(slide.sizeKnown, false)
    assert.equal(slide.alt, 'Retreat')
    assert.equal(slide.msrc, undefined)
  }
  assert.equal(slides[1].src, 'https://cdn.test/photo-2.jpg')
})

test('stored sizes are used as they are and need no loading step', () => {
  const slides = buildAlbumSlides(
    [image(1, { display_url: 'https://cdn.test/photo-1.display.jpg', width: 2048, height: 1365 }), image(2)],
    'Retreat',
    PHONE
  )

  assert.deepEqual(
    { width: slides[0].width, height: slides[0].height, sizeKnown: slides[0].sizeKnown },
    { width: 2048, height: 1365, sizeKnown: true }
  )
  assert.equal(slides[1].sizeKnown, false)
})

test('a stored size that is missing a side, zero or not a number counts as unknown', () => {
  const broken = [
    image(1, { width: 2048 }),
    image(2, { width: 0, height: 0 }),
    image(3, { width: null, height: null }),
    image(4, { width: -5, height: 100 }),
    image(5, { width: Number.NaN, height: 100 }),
  ]

  for (const slide of buildAlbumSlides(broken, 'Retreat', PHONE)) {
    assert.equal(slide.sizeKnown, false)
    assert.equal(slide.width, 390)
    assert.equal(slide.height, 844)
  }
})

test('the tapped cover gives the first slide its real size and an instant picture', () => {
  const cover = { src: 'https://cdn.test/photo-1.jpg', width: 4032, height: 3024 }
  const slides = buildAlbumSlides([image(1), image(2)], 'Retreat', PHONE, cover)

  assert.equal(slides[0].msrc, cover.src)
  assert.deepEqual(
    { width: slides[0].width, height: slides[0].height, sizeKnown: slides[0].sizeKnown },
    { width: 4032, height: 3024, sizeKnown: true }
  )
  // Only the first slide is the cover.
  assert.equal(slides[1].msrc, undefined)
  assert.equal(slides[1].sizeKnown, false)
})

test('a cover that has not finished loading is ignored', () => {
  const cover = { src: 'https://cdn.test/photo-1.jpg', width: 0, height: 0 }
  const slides = buildAlbumSlides([image(1)], 'Retreat', PHONE, cover)

  assert.equal(slides[0].msrc, undefined)
  assert.equal(slides[0].sizeKnown, false)
})

test('a cover that is a smaller copy is shown at once, but its pixel size is not the photo size', () => {
  // Phase 2: the grid shows a thumbnail, the viewer shows the display copy.
  const thumb = { src: 'https://cdn.test/thumb-1.jpg', width: 853, height: 640 }

  const unknown = buildAlbumSlides([image(1)], 'Retreat', PHONE, thumb)
  assert.equal(unknown[0].msrc, thumb.src)
  assert.equal(unknown[0].sizeKnown, false)
  assert.equal(unknown[0].width, 390)

  const stored = buildAlbumSlides([copied(1, 2048, 1536)], 'Retreat', PHONE, thumb)
  assert.equal(stored[0].msrc, thumb.src)
  assert.deepEqual({ width: stored[0].width, height: stored[0].height }, { width: 2048, height: 1536 })
})

test('a loaded photo replaces the stand-in size exactly once', () => {
  const [slide] = buildAlbumSlides([image(1)], 'Retreat', PHONE)

  assert.equal(adoptLoadedSize(slide, { width: 3024, height: 4032 }), true)
  assert.deepEqual(
    { width: slide.width, height: slide.height, sizeKnown: slide.sizeKnown },
    { width: 3024, height: 4032, sizeKnown: true }
  )

  // A second load event (PhotoSwipe rebuilds slides as you swipe) changes nothing.
  assert.equal(adoptLoadedSize(slide, { width: 10, height: 10 }), false)
  assert.equal(slide.width, 3024)
})

test('a broken image keeps its stand-in size', () => {
  const [slide] = buildAlbumSlides([image(1)], 'Retreat', PHONE)

  assert.equal(adoptLoadedSize(slide, { width: 0, height: 0 }), false)
  assert.equal(slide.sizeKnown, false)
  assert.equal(slide.width, 390)
})

test('a stored size is never overwritten by what the browser measured', () => {
  const [slide] = buildAlbumSlides([copied(1, 2048, 1365)], 'Retreat', PHONE)

  assert.equal(adoptLoadedSize(slide, { width: 640, height: 427 }), false)
  assert.equal(slide.width, 2048)
})

test('turning the phone reshapes only the slides that are still stand-ins', () => {
  const slides = buildAlbumSlides([image(1), copied(2, 2048, 1365), image(3)], 'Retreat', PHONE)
  adoptLoadedSize(slides[0], { width: 3024, height: 4032 })

  refitPlaceholders(slides, { width: 844, height: 390 })

  assert.deepEqual({ width: slides[0].width, height: slides[0].height }, { width: 3024, height: 4032 })
  assert.deepEqual({ width: slides[1].width, height: slides[1].height }, { width: 2048, height: 1365 })
  assert.deepEqual({ width: slides[2].width, height: slides[2].height }, { width: 844, height: 390 })
})

test('a screen size that cannot be read falls back to a landscape box', () => {
  assert.deepEqual(placeholderSize({ width: 0, height: 0 }), { width: 1600, height: 1200 })
  assert.deepEqual(placeholderSize({ width: Number.NaN, height: 800 }), { width: 1600, height: 1200 })
  assert.deepEqual(placeholderSize({ width: 390.4, height: 843.6 }), { width: 390, height: 844 })
})

test('albums with no photos are left out of the public grid', () => {
  const albums = [
    { id: 'a', images: [image(1)] },
    { id: 'b', images: [] },
    { id: 'c' },
    { id: 'd', images: [image(2), image(3)] },
  ]

  assert.deepEqual(
    albumsWithPhotos(albums).map(album => album.id),
    ['a', 'd']
  )
})

test('a photo with copies is shown from its display copy at its stored size', () => {
  const slides = buildAlbumSlides(
    [image(1, { display_url: 'https://cdn.test/photo-1.display.jpg', width: 2048, height: 1536 })],
    'Retreat',
    PHONE
  )

  assert.equal(slides[0].src, 'https://cdn.test/photo-1.display.jpg')
  assert.equal(slides[0].width, 2048)
  assert.equal(slides[0].height, 1536)
  assert.equal(slides[0].sizeKnown, true)
})

test('a stored size without a display copy is ignored, because it describes the copy, not the original', () => {
  const slides = buildAlbumSlides([image(1, { width: 2048, height: 1536 })], 'Retreat', PHONE)

  assert.equal(slides[0].src, 'https://cdn.test/photo-1.jpg')
  assert.equal(slides[0].sizeKnown, false)
})

test('the tapped thumbnail is shown at once but never lends its smaller size to the slide', () => {
  const slides = buildAlbumSlides(
    [image(1, { display_url: 'https://cdn.test/photo-1.display.jpg', width: 2048, height: 1536 })],
    'Retreat',
    PHONE,
    { src: 'https://cdn.test/photo-1.thumb.jpg', width: 853, height: 640 }
  )

  assert.equal(slides[0].msrc, 'https://cdn.test/photo-1.thumb.jpg')
  assert.equal(slides[0].width, 2048)
  assert.equal(slides[0].height, 1536)
})
