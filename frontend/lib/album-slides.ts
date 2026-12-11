// Slide sizing for the gallery viewer (AlbumViewer + PhotoSwipe).
//
// PhotoSwipe needs a width and height for every slide before it shows it. The
// database does not store them yet, and the old viewer got them by downloading
// every photo in the album before it opened. This module gives each slide a
// size without that download:
//
//   - the display copy's stored size, for photos that have copies (gallery
//     Phase 2, migration 000024)
//   - the size of the cover the visitor just tapped, for the first slide
//   - otherwise a stand-in box, replaced by the real size when the photo loads
//
// Pure functions only, no DOM and no PhotoSwipe, so the rules are testable:
//   npm run test:album-slides

export interface Size {
  width: number
  height: number
}

/** The part of a gallery image the viewer reads. `storage_url` is the original.
 *  Photos that have smaller copies also carry `display_url`, and `width` and
 *  `height` then describe that display copy (after rotation), not the original. */
export interface AlbumImage {
  storage_url: string
  display_url?: string | null
  width?: number | null
  height?: number | null
}

/** The cover image the visitor tapped, as the browser already holds it. */
export interface TappedCover {
  src: string
  width: number
  height: number
}

/** One PhotoSwipe slide. `sizeKnown` is false while width and height are a
 *  stand-in box, and true once they describe the real photo. */
export interface AlbumSlide {
  src: string
  alt: string
  width: number
  height: number
  sizeKnown: boolean
  /** Picture to show at once while `src` loads. Only the first slide has one. */
  msrc?: string
}

// Used only when the screen size cannot be read. Any positive box works; this
// is the landscape shape the old viewer assumed.
const FALLBACK_BOX: Size = { width: 1600, height: 1200 }

/** hasRealSize guards every size that comes from outside (the API, an <img>),
 *  because a zero or NaN side makes PhotoSwipe divide by zero in its zoom math. */
function hasRealSize(size: { width?: number | null; height?: number | null }): size is Size {
  return (
    typeof size.width === 'number' &&
    typeof size.height === 'number' &&
    Number.isFinite(size.width) &&
    Number.isFinite(size.height) &&
    size.width > 0 &&
    size.height > 0
  )
}

/** placeholderSize is the stand-in box for a photo whose size is not known
 *  yet: the screen itself. PhotoSwipe fits a slide inside the screen, so a
 *  screen-sized box is drawn at exactly the screen's size, and with
 *  `object-fit: contain` the loading photo sits where it will end up. That is
 *  what keeps the photo from stretching or jumping when its real size arrives. */
export function placeholderSize(viewport: Size): Size {
  if (!hasRealSize(viewport)) return { ...FALLBACK_BOX }
  return { width: Math.round(viewport.width), height: Math.round(viewport.height) }
}

/** buildAlbumSlides turns an album's images into PhotoSwipe slides without
 *  loading any of them, so the viewer can open the moment an album is tapped. */
export function buildAlbumSlides(
  images: AlbumImage[],
  alt: string,
  viewport: Size,
  cover?: TappedCover | null
): AlbumSlide[] {
  const standIn = placeholderSize(viewport)
  const coverLoaded = cover != null && hasRealSize(cover)

  return images.map((image, index) => {
    // A stored size is only trusted together with the display copy it
    // describes. Without that copy the slide shows the original, whose size
    // is learned when it loads.
    const slide: AlbumSlide =
      image.display_url && hasRealSize(image)
        ? { src: image.display_url, alt, width: image.width, height: image.height, sizeKnown: true }
        : { src: image.storage_url, alt, width: standIn.width, height: standIn.height, sizeKnown: false }

    if (index === 0 && coverLoaded) {
      // The cover is already decoded in the grid, so PhotoSwipe can paint it
      // at once while the slide's own image loads.
      slide.msrc = cover.src
      // Its pixel size is the photo's size only when it is the same file. A
      // thumbnail has the same shape but fewer pixels, and PhotoSwipe never
      // enlarges a slide past its stated size.
      if (!slide.sizeKnown && cover.src === slide.src) {
        slide.width = cover.width
        slide.height = cover.height
        slide.sizeKnown = true
      }
    }

    return slide
  })
}

/** adoptLoadedSize swaps a slide's stand-in box for the size the browser read
 *  from the loaded photo. It returns true only when it changed something, so
 *  the caller knows whether the slide needs laying out again. A size that is
 *  already known (stored, or adopted earlier) is never replaced. */
export function adoptLoadedSize(slide: AlbumSlide, natural: Size): boolean {
  if (slide.sizeKnown || !hasRealSize(natural)) return false
  slide.width = natural.width
  slide.height = natural.height
  slide.sizeKnown = true
  return true
}

/** refitPlaceholders reshapes the slides that are still stand-ins after the
 *  screen changes (a phone turned sideways), so a photo that loads afterwards
 *  still lands in a box the shape of the screen it is on. */
export function refitPlaceholders(slides: AlbumSlide[], viewport: Size): void {
  const standIn = placeholderSize(viewport)
  for (const slide of slides) {
    if (slide.sizeKnown) continue
    slide.width = standIn.width
    slide.height = standIn.height
  }
}

/** albumsWithPhotos drops albums that have no photos. An album can exist
 *  empty (it is created before its upload, and an upload can fail), and on the
 *  public grid that would be a blank tile that opens nothing. */
export function albumsWithPhotos<T extends { images?: unknown[] }>(albums: T[]): T[] {
  return albums.filter(album => (album.images?.length ?? 0) > 0)
}
