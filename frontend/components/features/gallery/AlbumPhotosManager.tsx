'use client'

// The photos of an existing album, inside its editor (gallery Phase 2,
// release 2): each photo with a Remove button, and "Add photos", which opens
// the uploader on this album. "Add photos" is also how an interrupted upload
// gets finished: pick the photos that did not make it.

import { useState } from 'react'
import { useRouter } from '@/i18n/routing'
import { removeImage } from '@/lib/posts'
import { useConfirm } from '@/lib/confirm'
import { freshToken } from '@/lib/fresh-token'
import type { Post, PostImage } from '@/lib/types'
import BulkUploader from './BulkUploader'

export default function AlbumPhotosManager({ album }: { album: Post }) {
  const router = useRouter()
  const confirm = useConfirm()
  const [photos, setPhotos] = useState<PostImage[]>(() =>
    [...(album.images ?? [])].sort((a, b) => a.display_order - b.display_order)
  )
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // New photos go after the last one, so the existing order and cover stay.
  const nextOrder = photos.reduce((max, p) => Math.max(max, p.display_order), -1) + 1

  async function handleRemove(photo: PostImage, position: number) {
    const ok = await confirm({
      title: `Remove photo ${position}?`,
      message: 'It is deleted from this album and from storage for good.',
      confirmLabel: 'Remove',
      tone: 'danger',
    })
    if (!ok) return
    setRemoving(photo.id)
    setError(null)
    try {
      await removeImage(album.id, photo.id, await freshToken())
      setPhotos(prev => prev.filter(p => p.id !== photo.id))
      router.refresh()
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not remove the photo')
    } finally {
      setRemoving(null)
    }
  }

  return (
    <section className="space-y-4 border-t border-border pt-6" aria-label="Album photos">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-display text-base font-semibold text-foreground">
          Photos <span className="font-sans text-sm font-normal text-muted">({photos.length})</span>
        </h3>
        {!adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="rounded-lg bg-accent px-4 py-2 font-display text-sm font-medium text-white transition-colors hover:bg-accent-light"
          >
            Add photos
          </button>
        )}
      </div>

      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 font-sans text-sm text-red-700">{error}</p>
      )}

      {adding && (
        <BulkUploader
          postId={album.id}
          albumTitle={album.title}
          tags={[]}
          startOrder={nextOrder}
          addingToExisting
          onComplete={() => {
            setAdding(false)
            router.refresh()
          }}
        />
      )}

      {photos.length === 0 ? (
        <p className="font-sans text-sm text-muted">No photos yet. Empty albums are hidden from the public gallery.</p>
      ) : (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
          {photos.map((photo, i) => (
            <li key={photo.id} className="relative">
              {/* The thumbnail when the photo has one, else the original. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={photo.thumb_url || photo.storage_url}
                alt={`Photo ${i + 1}`}
                loading="lazy"
                decoding="async"
                style={photo.placeholder ? { backgroundColor: photo.placeholder } : undefined}
                className="aspect-square w-full rounded-lg bg-border object-cover"
              />
              {i === 0 && (
                <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1.5 py-0.5 font-sans text-[10px] font-medium text-white">
                  Cover
                </span>
              )}
              <button
                type="button"
                onClick={() => void handleRemove(photo, i + 1)}
                disabled={removing !== null}
                aria-label={`Remove photo ${i + 1}`}
                className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center rounded-full bg-red-600 text-white disabled:opacity-50"
              >
                {removing === photo.id ? '…' : '×'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
