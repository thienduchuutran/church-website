// Makes the two smaller copies of a gallery photo in the admin's browser
// (gallery Phase 2, release 2): a display copy 2,048 px on the long side for
// the viewer, Recent moments and post cards, and a thumbnail 640 px on the
// short side for square album covers. Visitors then never download originals.
//
// Both copies are JPEG: Safari cannot encode WebP from a canvas and silently
// returns a much larger PNG instead. Re-encoding through a canvas also drops
// all metadata, so the copies carry no location.
//
// The size rules are pure and tested in node:  npm run test:image-copies

export const DISPLAY_LONG_EDGE = 2048
export const THUMB_SHORT_EDGE = 640
const JPEG_QUALITY = 0.82
const NEUTRAL = '#cccccc'

export interface Size {
  width: number
  height: number
}

/** copySizes scales a photo (already rotated upright) to both copy sizes,
 *  keeping its shape and never enlarging it. */
export function copySizes(width: number, height: number): { display: Size; thumb: Size } {
  const displayScale = Math.min(1, DISPLAY_LONG_EDGE / Math.max(width, height))
  const thumbScale = Math.min(1, THUMB_SHORT_EDGE / Math.min(width, height))
  const scaled = (scale: number): Size => ({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  })
  return { display: scaled(displayScale), thumb: scaled(thumbScale) }
}

/** averageColor is the mean colour of the visible pixels in an RGBA buffer,
 *  as "#rrggbb". It fills a tile while its thumbnail loads. */
export function averageColor(rgba: Uint8ClampedArray): string {
  let r = 0, g = 0, b = 0, n = 0
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue
    r += rgba[i]
    g += rgba[i + 1]
    b += rgba[i + 2]
    n++
  }
  if (n === 0) return NEUTRAL
  const hex = (v: number) => Math.round(v / n).toString(16).padStart(2, '0')
  return `#${hex(r)}${hex(g)}${hex(b)}`
}

export interface MadeCopies {
  display: Blob
  thumb: Blob
  /** The display copy's size, after rotation: what the viewer draws. */
  width: number
  height: number
  placeholder: string
}

/** makeCopies decodes the photo once and draws both copies from it. Browsers
 *  apply the EXIF rotation when decoding an <img> (image-orientation:
 *  from-image is the default), so naturalWidth/naturalHeight and drawImage
 *  are already upright. Only call this after checkPhoto has passed, since it
 *  decodes the whole photo into memory. */
export async function makeCopies(file: Blob): Promise<MadeCopies> {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const { display, thumb } = copySizes(img.naturalWidth, img.naturalHeight)

    const displayBlob = await encode(drawScaled(img, display))
    const thumbCanvas = drawScaled(img, thumb)
    const thumbBlob = await encode(thumbCanvas)
    const placeholder = averageColor(sample(thumbCanvas))

    return { display: displayBlob, thumb: thumbBlob, width: display.width, height: display.height, placeholder }
  } finally {
    URL.revokeObjectURL(url)
  }
}

function drawScaled(source: CanvasImageSource, size: Size): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This browser cannot draw images')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  // White under transparent PNG/WebP/GIF pixels, since JPEG has no alpha.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, size.width, size.height)
  ctx.drawImage(source, 0, 0, size.width, size.height)
  return canvas
}

/** sample shrinks the thumbnail to 16 x 16 for averaging: enough for a colour,
 *  and cheap to read back. */
function sample(thumb: HTMLCanvasElement): Uint8ClampedArray {
  const small = drawScaled(thumb, { width: 16, height: 16 })
  return small.getContext('2d')!.getImageData(0, 0, 16, 16).data
}

function encode(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => {
        if (blob && blob.type === 'image/jpeg') resolve(blob)
        else reject(new Error('This browser could not make a JPEG copy'))
      },
      'image/jpeg',
      JPEG_QUALITY
    )
  })
}
