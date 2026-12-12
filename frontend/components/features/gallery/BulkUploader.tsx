'use client'

// Gallery uploader (gallery Phase 2, release 2). Photos go straight from the
// admin's browser to R2, each with a 2,048 px display copy and a 640 px
// thumbnail made here, so visitors never download an original.
//
// Per photo:  check header -> prepare (copies + location stripped) -> send
// (presign, three PUTs with real progress, confirm). Rules that shape it:
//   - Every refused file is listed with its reason. Nothing is skipped silently.
//   - The pixel check reads only the file header, so a phone never opens a
//     photo too large for its memory (a tab that runs out of memory reloads).
//   - Order is fixed by the order the admin picked the files, before anything
//     uploads, so the cover is the first photo picked, not the fastest upload.
//   - On a phone, one photo is prepared at a time. At most PREPARED_AHEAD
//     prepared photos wait for sending, so memory stays bounded.
//   - Previews are the thumbnails, never the originals.
//   - Status, percent and Retry show without hover (touch screens).
//   - The leave-page warning stays while anything is in flight.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '@/lib/auth'
import { confirmImage, presignImage } from '@/lib/posts'
import { freshToken } from '@/lib/fresh-token'
import { readFileHeader, type ImageHeader } from '@/lib/image-header'
import { makeCopies } from '@/lib/image-copies'
import { stripLocation } from '@/lib/exif-gps'
import { ACCEPTED_TYPES, MAX_ORIGINAL_BYTES, checkPhoto, isPhoneLike } from '@/lib/upload-limits'
import { preparePhoto, putWithProgress, sendPhoto, type PreparedPhoto, type UploadDeps } from '@/lib/gallery-upload'

const SEND_CONCURRENCY = 3
const PREPARED_AHEAD = 3

const deps: UploadDeps = {
  makeCopies,
  stripLocation,
  getToken: freshToken,
  presign: presignImage,
  put: putWithProgress,
  confirm: confirmImage,
}

type Status = 'waiting' | 'preparing' | 'ready' | 'uploading' | 'done' | 'failed'

interface Item {
  id: string
  file: File
  header: ImageHeader
  order: number
  status: Status
  progress: number
  prepared?: PreparedPhoto
  thumbUrl?: string
  storageKey?: string
  error?: string
}

interface Rejected {
  name: string
  message: string
}

export interface BulkUploaderProps {
  postId: string
  albumTitle: string
  tags: Array<{ id: string; name: string }>
  onComplete: (storageKeys: string[]) => void
  /** display_order of the first photo picked. 0 for a new album; for "Add
   *  photos" on an existing one, one past its last photo. */
  startOrder?: number
  /** True inside an existing album's editor: shorter success state. */
  addingToExisting?: boolean
}

export default function BulkUploader({
  postId,
  albumTitle,
  tags,
  onComplete,
  startOrder = 0,
  addingToExisting = false,
}: BulkUploaderProps) {
  const { session } = useAuth()
  const inputRef = useRef<HTMLInputElement>(null)
  const [items, setItems] = useState<Item[]>([])
  const [rejected, setRejected] = useState<Rejected[]>([])
  const [checking, setChecking] = useState(false)
  const [started, setStarted] = useState(false)

  // Mirror of `items` for the scheduler, which runs outside React's render.
  const itemsRef = useRef<Item[]>([])
  const nextOrderRef = useRef(startOrder)
  const phoneRef = useRef(false)
  useEffect(() => {
    phoneRef.current = isPhoneLike()
  }, [])

  const update = useCallback((id: string, patch: Partial<Item>) => {
    itemsRef.current = itemsRef.current.map(item => (item.id === id ? { ...item, ...patch } : item))
    setItems(itemsRef.current)
  }, [])

  // Thumbnail previews are object URLs; release them when the uploader goes.
  useEffect(
    () => () => {
      for (const item of itemsRef.current) if (item.thumbUrl) URL.revokeObjectURL(item.thumbUrl)
    },
    []
  )

  useEffect(() => {
    function handleBeforeUnload(e: BeforeUnloadEvent) {
      const inFlight = itemsRef.current.some(i => i.status !== 'done' && i.status !== 'failed') && started
      if (inFlight) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [started])

  // --- scheduling ------------------------------------------------------------

  const pump = useCallback(() => {
    const all = itemsRef.current
    const count = (s: Status) => all.filter(i => i.status === s).length

    // Send prepared photos, a few at a time.
    let sending = count('uploading')
    for (const item of all) {
      if (sending >= SEND_CONCURRENCY) break
      if (item.status !== 'ready' || !item.prepared) continue
      sending++
      void send(item)
    }

    // Prepare the next photos: one at a time on a phone, two on a computer,
    // and never more than PREPARED_AHEAD waiting to be sent.
    const prepareSlots = phoneRef.current ? 1 : 2
    let preparing = count('preparing')
    let ahead = count('ready') + preparing
    for (const item of itemsRef.current) {
      if (preparing >= prepareSlots || ahead >= PREPARED_AHEAD) break
      if (item.status !== 'waiting') continue
      preparing++
      ahead++
      void prepare(item)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function prepare(item: Item) {
    update(item.id, { status: 'preparing', error: undefined })
    try {
      const prepared = await preparePhoto(item.file, item.header, deps)
      const thumbUrl = URL.createObjectURL(prepared.copies.thumb)
      update(item.id, { status: 'ready', prepared, thumbUrl })
    } catch (err) {
      update(item.id, { status: 'failed', error: reason(err, 'Could not make the smaller copies') })
    }
    pump()
  }

  async function send(item: Item) {
    update(item.id, { status: 'uploading', progress: 0, error: undefined })
    try {
      const image = await sendPhoto(postId, item.prepared!, item.order, deps, fraction =>
        update(item.id, { progress: Math.round(fraction * 100) })
      )
      // Uploaded: the prepared blobs are no longer needed in memory.
      update(item.id, { status: 'done', progress: 100, storageKey: image.storage_key, prepared: undefined })
    } catch (err) {
      update(item.id, { status: 'failed', error: reason(err, 'Upload failed') })
    }
    pump()
  }

  // --- picking files ---------------------------------------------------------

  async function handleFiles(list: FileList | null) {
    if (!list || list.length === 0) return
    const files = Array.from(list)
    if (inputRef.current) inputRef.current.value = ''
    setChecking(true)

    const accepted: Item[] = []
    const refused: Rejected[] = []
    // In picking order, so display_order follows what the admin chose.
    for (const file of files) {
      const header = await readFileHeader(file).catch(() => null)
      const verdict = checkPhoto(file, header, { phone: phoneRef.current })
      if (!verdict.ok) {
        refused.push({ name: file.name, message: verdict.message })
        continue
      }
      accepted.push({
        id: `${Date.now()}-${Math.random()}`,
        file,
        header: header!,
        order: nextOrderRef.current++,
        status: 'waiting',
        progress: 0,
      })
    }

    itemsRef.current = [...itemsRef.current, ...accepted]
    setItems(itemsRef.current)
    setRejected(prev => [...prev, ...refused])
    setChecking(false)
    if (started) pump()
  }

  function handleStart() {
    setStarted(true)
    pump()
  }

  function handleRetry(item: Item) {
    // A photo that failed while sending keeps its copies and only re-sends.
    update(item.id, { status: item.prepared ? 'ready' : 'waiting', progress: 0, error: undefined })
    setStarted(true)
    pump()
  }

  function handleRemove(item: Item) {
    if (item.thumbUrl) URL.revokeObjectURL(item.thumbUrl)
    itemsRef.current = itemsRef.current.filter(i => i.id !== item.id)
    setItems(itemsRef.current)
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    e.currentTarget.classList.remove('bg-primary/5', 'border-primary')
    void handleFiles(e.dataTransfer.files)
  }

  function handleReset() {
    for (const item of itemsRef.current) if (item.thumbUrl) URL.revokeObjectURL(item.thumbUrl)
    itemsRef.current = []
    setItems([])
    setRejected([])
    setStarted(false)
  }

  // --- render ----------------------------------------------------------------

  const doneCount = items.filter(i => i.status === 'done').length
  const failedCount = items.filter(i => i.status === 'failed').length
  const notStarted = items.filter(i => i.status === 'waiting').length
  const allSettled = items.length > 0 && items.every(i => i.status === 'done' || i.status === 'failed')
  const doneKeys = items.filter(i => i.status === 'done' && i.storageKey).map(i => i.storageKey!)

  if (!session) return null

  return (
    <div className="space-y-6">
      {!addingToExisting && (
        <div className="rounded-lg border border-primary/20 bg-primary/10 p-4">
          <p className="mb-1 font-display text-sm font-medium text-foreground">
            Album: <span className="font-semibold">{albumTitle}</span>
          </p>
          {tags.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {tags.map(tag => (
                <span key={tag.id} className="inline-block rounded-full bg-primary px-2.5 py-1 font-sans text-xs font-medium text-white">
                  {tag.name}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {items.length > 0 && (
        <div className="text-center">
          <p className="font-display text-lg font-semibold text-foreground">
            {started ? `${doneCount} / ${items.length} uploaded` : `${items.length} ${items.length === 1 ? 'photo' : 'photos'} ready`}
          </p>
          {failedCount > 0 && (
            <p className="font-sans text-sm text-red-600">
              {failedCount} {failedCount === 1 ? 'photo' : 'photos'} failed. Use Retry on each.
            </p>
          )}
        </div>
      )}

      {rejected.length > 0 && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4" role="alert">
          <p className="mb-2 font-display text-sm font-semibold text-red-800">
            {rejected.length} {rejected.length === 1 ? 'file was' : 'files were'} not added
          </p>
          <ul className="space-y-1">
            {rejected.map((r, i) => (
              <li key={`${r.name}-${i}`} className="font-sans text-sm text-red-700">
                <span className="font-medium">{r.name}</span>: {r.message}
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => setRejected([])}
            className="mt-2 font-sans text-xs font-medium text-red-800 underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {!allSettled && (
        <div
          onDragOver={e => {
            e.preventDefault()
            e.currentTarget.classList.add('bg-primary/5', 'border-primary')
          }}
          onDragLeave={e => e.currentTarget.classList.remove('bg-primary/5', 'border-primary')}
          onDrop={handleDrop}
          className="rounded-lg border-2 border-dashed border-border bg-surface/50 p-8 text-center transition-colors sm:p-12"
        >
          <p className="mb-2 font-display text-lg font-medium text-foreground">Drop photos here</p>
          <p className="mb-4 font-sans text-sm text-muted">
            or click to select (JPEG, PNG, WebP, GIF, max {MAX_ORIGINAL_BYTES / 1024 / 1024} MB each)
          </p>
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={checking}
            className="rounded-lg bg-accent px-4 py-2.5 font-display text-sm font-medium text-white transition-colors hover:bg-accent-light disabled:opacity-50"
          >
            {checking ? 'Checking…' : 'Select Photos'}
          </button>
          {/* The type list stays exactly this: listing JPEG first is what makes
              iPhone Safari hand over HEIC photos already converted to JPEG. */}
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={ACCEPTED_TYPES.join(',')}
            onChange={e => void handleFiles(e.target.files)}
            className="hidden"
          />
        </div>
      )}

      {items.length > 0 && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {items.map(item => (
            <div key={item.id} className="relative">
              <div className="relative h-24 w-full overflow-hidden rounded-lg bg-border">
                {item.thumbUrl ? (
                  // A local blob: URL of the thumbnail made in this browser,
                  // which next/image cannot optimize.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={item.thumbUrl} alt={item.file.name} className="h-full w-full object-cover" />
                ) : (
                  <div className="flex h-full items-center justify-center px-2 text-center font-sans text-xs text-muted">
                    {item.order - startOrder + 1}
                  </div>
                )}

                {item.status !== 'done' && item.status !== 'waiting' && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/50">
                    {(item.status === 'preparing' || item.status === 'uploading') && (
                      <>
                        <div className="mb-1 h-6 w-6 animate-spin rounded-full border-2 border-white border-t-transparent" />
                        <p className="font-sans text-xs text-white">
                          {item.status === 'preparing' ? 'Preparing' : `${item.progress}%`}
                        </p>
                      </>
                    )}
                    {item.status === 'ready' && <p className="font-sans text-xs text-white">Ready</p>}
                    {item.status === 'failed' && (
                      <button
                        type="button"
                        onClick={() => handleRetry(item)}
                        className="rounded bg-red-600 px-3 py-1.5 font-sans text-xs font-medium text-white hover:bg-red-700"
                      >
                        Retry
                      </button>
                    )}
                  </div>
                )}

                {item.status === 'done' && (
                  <div className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-green-500">
                    <span className="text-xs font-bold text-white">✓</span>
                  </div>
                )}

                {(item.status === 'waiting' || item.status === 'failed' || item.status === 'ready') && (
                  <button
                    type="button"
                    onClick={() => handleRemove(item)}
                    className="absolute left-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-red-600"
                    aria-label={`Remove ${item.file.name}`}
                  >
                    <span className="text-sm text-white">×</span>
                  </button>
                )}
              </div>

              <p className="mt-1 truncate font-sans text-xs text-muted">{item.file.name}</p>
              {item.error ? (
                <p className="font-sans text-xs text-red-600">{item.error}</p>
              ) : (
                <p className="font-sans text-xs text-muted">{(item.file.size / 1024 / 1024).toFixed(1)} MB</p>
              )}
            </div>
          ))}
        </div>
      )}

      {allSettled && (
        <div className="rounded-lg border border-green-200 bg-green-50 p-6 text-center">
          <p className="mb-2 font-display text-lg font-semibold text-green-900">
            ✓ {addingToExisting ? 'Added' : 'Album published with'} {doneCount} {doneCount === 1 ? 'photo' : 'photos'}
          </p>
          {failedCount > 0 && (
            <p className="mb-4 font-sans text-sm text-red-600">
              {failedCount} {failedCount === 1 ? 'photo' : 'photos'} could not upload. Retry them above, or add them later
              with Add photos.
            </p>
          )}
          <div className="flex justify-center gap-3">
            {addingToExisting ? (
              <button
                type="button"
                onClick={() => onComplete(doneKeys)}
                className="rounded-lg bg-primary px-5 py-2.5 font-display text-sm font-medium text-white transition-colors hover:bg-primary-light"
              >
                Done
              </button>
            ) : (
              <>
                <a
                  href="/gallery"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-lg bg-primary px-5 py-2.5 font-display text-sm font-medium text-white transition-colors hover:bg-primary-light"
                >
                  View Album
                </a>
                <button
                  type="button"
                  onClick={handleReset}
                  className="rounded-lg border border-primary bg-surface px-5 py-2.5 font-display text-sm font-medium text-primary transition-colors hover:bg-primary/5"
                >
                  Upload Another Album
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {!started && notStarted > 0 && (
        <button
          type="button"
          onClick={handleStart}
          className="w-full rounded-lg bg-accent px-5 py-2.5 font-display text-sm font-medium text-white transition-colors hover:bg-accent-light"
        >
          Upload {notStarted} {notStarted === 1 ? 'photo' : 'photos'}
        </button>
      )}

    </div>
  )
}

/** reason turns an error into the sentence shown under a photo. The API's
 *  400/422 bodies already carry a readable reason from the server. */
function reason(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message.trim() : ''
  return message || fallback
}
