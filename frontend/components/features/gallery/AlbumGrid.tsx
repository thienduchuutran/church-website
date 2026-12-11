'use client'

import { useEffect, useState } from 'react'
import { track } from '@/lib/analytics'
import { useLocale, useTranslations } from 'next-intl'
import type { Post } from '@/lib/types'
import { albumsWithPhotos, type TappedCover } from '@/lib/album-slides'
import AlbumViewer, { preloadPhotoSwipe } from './AlbumViewer'
import EmptyState from '@/components/ui/EmptyState'

export interface AlbumGridProps {
  albums: Post[]
  isLoading?: boolean
}

interface OpenAlbum {
  album: Post
  cover: TappedCover | null
}

function formatDate(dateString: string, locale: string): string {
  const date = new Date(dateString)
  return date.toLocaleDateString(locale, { year: 'numeric', month: 'short' })
}

/** readCover reports the cover image inside a tapped tile, but only once the
 *  browser has finished loading it. The viewer shows it as the first slide's
 *  instant picture, and a half-loaded cover has no size to offer yet. */
function readCover(tile: HTMLElement): TappedCover | null {
  const image = tile.querySelector('img')
  if (!image || !image.complete || image.naturalWidth === 0) return null
  return { src: image.currentSrc || image.src, width: image.naturalWidth, height: image.naturalHeight }
}

export default function AlbumGrid({ albums, isLoading }: AlbumGridProps) {
  const [open, setOpen] = useState<OpenAlbum | null>(null)
  const t = useTranslations('Pages')
  const locale = useLocale()

  // An album with no photos would be a blank tile that opens nothing.
  const visibleAlbums = albumsWithPhotos(albums)
  const hasAlbums = visibleAlbums.length > 0

  // Fetch the viewer's code as soon as there is an album to open, so the
  // first tap does not wait for it.
  useEffect(() => {
    if (hasAlbums) preloadPhotoSwipe()
  }, [hasAlbums])

  if (isLoading) {
    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="aspect-square bg-panel rounded-lg animate-pulse" />
        ))}
      </div>
    )
  }

  if (!hasAlbums) {
    return <EmptyState title={t('galleryEmpty')} hint={t('galleryEmptyHint')} />
  }

  return (
    <>
      {/* Album grid */}
      <div className="stagger-children grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-4">
        {visibleAlbums.map(album => {
          const coverImage = album.images?.[0]
          const photoCount = album.images?.length || 0

          return (
            <button
              key={album.id}
              type="button"
              onClick={event => {
                setOpen({ album, cover: readCover(event.currentTarget) })
                track('gallery_album_open', { album_id: album.id })
              }}
              className="card-lift group relative aspect-square overflow-hidden rounded-lg bg-panel focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2"
            >
              {/* Cover image: the 640 px thumbnail when the photo has one,
                  else the original (photos from before the backfill). Its
                  placeholder colour fills the tile while it loads. lazy: covers
                  below the fold wait until they are scrolled near, so they do
                  not compete with an album being opened. async: decoding a
                  large cover does not block a tap. */}
              {coverImage?.storage_url && (
                <img
                  src={coverImage.thumb_url || coverImage.storage_url}
                  style={coverImage.placeholder ? { backgroundColor: coverImage.placeholder } : undefined}
                  alt={album.title}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover transition-transform group-hover:scale-110"
                />
              )}

              {/* Overlay with title and photo count. Plum scrim, so the
                  darkening belongs to the palette rather than neutral black. */}
              <div className="absolute inset-0 bg-gradient-to-t from-hero-bg/70 to-transparent flex flex-col justify-end p-3 sm:p-4">
                <h3 className="font-heading text-sm sm:text-base font-semibold text-white mb-1 line-clamp-2">
                  {album.title}
                </h3>
                <div className="flex items-center justify-between">
                  <span className="font-sans text-xs sm:text-sm text-white/80">
                    {t('photoCount', { count: photoCount })}
                  </span>
                  {album.created_at && (
                    <span className="font-sans text-xs text-white/60">
                      {formatDate(album.created_at, locale)}
                    </span>
                  )}
                </div>
              </div>

              {/* Hover effect indicator */}
              <div className="absolute inset-0 bg-primary/0 group-hover:bg-primary/10 transition-colors" />
            </button>
          )
        })}
      </div>

      {/* Album viewer */}
      {open && <AlbumViewer album={open.album} cover={open.cover} onClose={() => setOpen(null)} />}
    </>
  )
}
