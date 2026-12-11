'use client'

import { useEffect, useRef } from 'react'
import { useTranslations } from 'next-intl'
import type PhotoSwipe from 'photoswipe'
// PhotoSwipe's own stylesheet, from the installed package. It used to be
// injected from a CDN at open time, which meant one more network round trip
// (and one more outside dependency) before the viewer could draw.
import 'photoswipe/style.css'
import type { Post } from '@/lib/types'
import {
  adoptLoadedSize,
  buildAlbumSlides,
  refitPlaceholders,
  type AlbumSlide,
  type TappedCover,
} from '@/lib/album-slides'

export interface AlbumViewerProps {
  album: Post
  /** The cover the visitor tapped. It is already in the browser, so the first
   *  slide can show it at once. Omit it and the viewer still opens. */
  cover?: TappedCover | null
  onClose: () => void
}

type ViewerSlide = NonNullable<PhotoSwipe['currSlide']>

/** preloadPhotoSwipe fetches the viewer's code ahead of the first tap, so
 *  opening an album never waits on a script download. The gallery grid calls
 *  it once the albums are on screen. */
export function preloadPhotoSwipe(): void {
  void import('photoswipe').catch(() => {
    // Offline or blocked: opening an album will try again and report it.
  })
}

/** takeLoadedSize copies a loaded photo's real size onto its slide. It returns
 *  true when the slide was still a stand-in, meaning it must be laid out again.
 *  The slide's data object is the same object held in our slides array, so the
 *  size is remembered when PhotoSwipe rebuilds the slide later. */
function takeLoadedSize(slide: ViewerSlide): boolean {
  const image = slide.content.element
  if (!(image instanceof HTMLImageElement) || !image.complete) return false

  const data = slide.data as AlbumSlide
  if (!adoptLoadedSize(data, { width: image.naturalWidth, height: image.naturalHeight })) return false

  copySizeOntoSlide(slide, data)
  return true
}

/** copySizeOntoSlide exists because PhotoSwipe reads a slide's size once, when
 *  it builds the slide, and keeps its own copies on the slide and its content. */
function copySizeOntoSlide(slide: ViewerSlide, data: AlbumSlide): void {
  slide.content.width = data.width
  slide.content.height = data.height
  slide.width = data.width
  slide.height = data.height
}

/** layOutAgain re-fits a slide after its size changed. These are the same
 *  steps PhotoSwipe's own Slide.resize() runs for a slide that is not zoomed
 *  in. Doing it in place keeps the <img> that is already on screen, where
 *  refreshSlideContent() would throw the slide away and load the photo again. */
function layOutAgain(slide: ViewerSlide): void {
  slide.calculateSize()
  slide.currentResolution = 0
  slide.zoomAndPanToInitial()
  slide.applyCurrentZoomPan()
  slide.updateContentSize(true)
}

export default function AlbumViewer({ album, cover = null, onClose }: AlbumViewerProps) {
  const t = useTranslations('Pages')

  // The open effect below must run once per album, not every time the parent
  // re-renders. It reads these through a ref so it always has the latest
  // values without listing them as reasons to close and reopen the viewer.
  const latest = useRef({ cover, onClose, t })
  useEffect(() => {
    latest.current = { cover, onClose, t }
  })

  useEffect(() => {
    const images = album.images ?? []
    if (images.length === 0) {
      latest.current.onClose()
      return
    }

    let cancelled = false
    let viewer: PhotoSwipe | null = null

    // No photo is loaded here. Each slide gets a stored size, the tapped
    // cover's size, or a screen-shaped stand-in (see lib/album-slides.ts), so
    // the viewer opens on tap and PhotoSwipe loads only the photos near the
    // one on screen.
    const slides = buildAlbumSlides(
      images,
      album.title,
      { width: window.innerWidth, height: window.innerHeight },
      latest.current.cover
    )

    import('photoswipe')
      .then(({ default: PhotoSwipeCore }) => {
        if (cancelled) return
        const { t: label } = latest.current

        const pswp = new PhotoSwipeCore({
          dataSource: slides,
          index: 0,
          loop: true,
          // One photo behind and two ahead of the current one. This is
          // PhotoSwipe's default, written out because the whole point of this
          // component is that nothing else gets downloaded.
          preload: [1, 2],
          pinchToClose: true,
          closeOnVerticalDrag: true,
          wheelToZoom: true,
          showHideAnimationType: 'fade',
          bgOpacity: 0.95,
          initialZoomLevel: 'fit',
          secondaryZoomLevel: 'fill',
          maxZoomLevel: 4,
          imageClickAction: 'zoom',
          // PhotoSwipe's built-in labels are English only.
          closeTitle: label('viewerClose'),
          zoomTitle: label('viewerZoom'),
          arrowPrevTitle: label('viewerPrevious'),
          arrowNextTitle: label('viewerNext'),
          errorMsg: label('viewerLoadError'),
        })
        viewer = pswp

        // A stand-in slide is a screen-sized box. PhotoSwipe would paint a
        // grey placeholder that size behind the photo, which shows as grey
        // bars around it, so stand-ins go without one.
        pswp.addFilter('useContentPlaceholder', (usePlaceholder, content) => {
          return usePlaceholder && (content.data as AlbumSlide).sizeKnown
        })

        // A photo that loaded while it was on (or next to) the screen.
        pswp.on('loadComplete', ({ slide, isError }) => {
          if (!isError && takeLoadedSize(slide)) layOutAgain(slide)
        })

        // A photo that PhotoSwipe preloaded before its slide existed. No
        // loadComplete fires for those, so the size is picked up when the
        // slide is built, before its first layout.
        pswp.on('slideInit', ({ slide }) => {
          takeLoadedSize(slide)
        })

        // The screen changed shape (a phone turned sideways). Stand-ins follow
        // it. This also fires once while opening, before any slide is built,
        // which lines the boxes up with PhotoSwipe's own measurement.
        pswp.on('viewportSize', () => {
          refitPlaceholders(slides, { width: pswp.viewportSize.x, height: pswp.viewportSize.y })
          for (const holder of pswp.mainScroll.itemHolders) {
            const slide = holder.slide
            if (slide && !(slide.data as AlbumSlide).sizeKnown) {
              copySizeOntoSlide(slide, slide.data as AlbumSlide)
            }
          }
        })

        pswp.on('destroy', () => {
          viewer = null
          // When this component is the one tearing the viewer down, the
          // parent is already closing it.
          if (!cancelled) latest.current.onClose()
        })

        pswp.init()
      })
      .catch(err => {
        if (cancelled) return
        console.error('Failed to open the photo viewer:', err)
        latest.current.onClose()
      })

    return () => {
      cancelled = true
      viewer?.destroy()
    }
  }, [album])

  return null
}
