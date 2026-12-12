// Uploads one gallery photo straight to R2 with its smaller copies (gallery
// Phase 2, release 2). Split in two stages so the uploader can pace them:
//
//   preparePhoto  decode once, make the display copy and thumbnail, strip the
//                 location from the original. Heavy on memory: one at a time
//                 on a phone.
//   sendPhoto     presign, PUT the three files (real progress), confirm.
//                 Light on memory: several can run at once.
//
// Every network step is passed in (UploadDeps), so the order of steps is
// tested in node with fakes:  npm run test:gallery-upload

import type { ImageHeader } from './image-header'
import type { MadeCopies } from './image-copies'
import type { StripResult } from './exif-gps'
import type { PostImage } from './types'

export interface UploadTarget {
  key: string
  url: string
  headers: Record<string, string>
}

export interface PresignRequest {
  content_type: string
  original_bytes: number
  original_width: number
  original_height: number
  display_bytes: number
  thumb_bytes: number
}

export interface PresignResponse {
  base_key: string
  original: UploadTarget
  display: UploadTarget
  thumb: UploadTarget
  expires_in: number
}

export interface ConfirmRequest {
  base_key: string
  content_type: string
  original_bytes: number
  display_bytes: number
  thumb_bytes: number
  width: number
  height: number
  placeholder: string
  display_order: number
}

export interface UploadDeps {
  makeCopies: (file: Blob) => Promise<MadeCopies>
  stripLocation: (bytes: Uint8Array, contentType: string) => StripResult
  /** Reads the login token at the moment of each request, so a long batch
   *  never runs on one that expired while earlier photos were uploading. */
  getToken: () => Promise<string>
  presign: (postId: string, req: PresignRequest, token: string) => Promise<PresignResponse>
  put: (url: string, blob: Blob, headers: Record<string, string>, onProgress: (loaded: number) => void) => Promise<void>
  confirm: (postId: string, req: ConfirmRequest, token: string) => Promise<PostImage>
}

export interface PreparedPhoto {
  /** The original with its location removed, as it will be stored. */
  original: Blob
  contentType: string
  header: ImageHeader
  copies: MadeCopies
}

/** preparePhoto makes everything one photo needs before it can be sent. */
export async function preparePhoto(file: File, header: ImageHeader, deps: UploadDeps): Promise<PreparedPhoto> {
  const copies = await deps.makeCopies(file)
  const stripped = deps.stripLocation(new Uint8Array(await file.arrayBuffer()), file.type)
  const original = stripped.removed ? new Blob([stripped.bytes as BlobPart], { type: file.type }) : file
  return { original, contentType: file.type, header, copies }
}

/** sendPhoto uploads a prepared photo and saves it at `order` in the album.
 *  `onProgress` gets the share of all three files sent so far, 0 to 1. */
export async function sendPhoto(
  postId: string,
  photo: PreparedPhoto,
  order: number,
  deps: UploadDeps,
  onProgress: (fraction: number) => void
): Promise<PostImage> {
  const { original, copies } = photo
  const presigned = await deps.presign(
    postId,
    {
      content_type: photo.contentType,
      original_bytes: original.size,
      original_width: photo.header.width,
      original_height: photo.header.height,
      display_bytes: copies.display.size,
      thumb_bytes: copies.thumb.size,
    },
    await deps.getToken()
  )

  const total = original.size + copies.display.size + copies.thumb.size
  const loaded = [0, 0, 0]
  let reported = 0
  const report = () => {
    // Monotone: a retried chunk inside the browser never moves the bar back.
    reported = Math.max(reported, Math.min(1, (loaded[0] + loaded[1] + loaded[2]) / total))
    onProgress(reported)
  }
  const send = (target: UploadTarget, blob: Blob, slot: number) =>
    deps.put(target.url, blob, target.headers, n => {
      loaded[slot] = n
      report()
    })
  await Promise.all([
    send(presigned.original, original, 0),
    send(presigned.display, copies.display, 1),
    send(presigned.thumb, copies.thumb, 2),
  ])
  loaded[0] = original.size
  loaded[1] = copies.display.size
  loaded[2] = copies.thumb.size
  report()

  return deps.confirm(
    postId,
    {
      base_key: presigned.base_key,
      content_type: photo.contentType,
      original_bytes: original.size,
      display_bytes: copies.display.size,
      thumb_bytes: copies.thumb.size,
      width: copies.width,
      height: copies.height,
      placeholder: copies.placeholder,
      display_order: order,
    },
    await deps.getToken()
  )
}

/** putWithProgress uploads one file to a presigned URL with XMLHttpRequest,
 *  because fetch cannot report upload progress. Every header in `headers` is
 *  part of the URL's signature and must be sent unchanged. */
export function putWithProgress(
  url: string,
  blob: Blob,
  headers: Record<string, string>,
  onProgress: (loaded: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url)
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value)
    xhr.upload.onprogress = event => onProgress(event.loaded)
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else reject(new Error(`Storage refused the upload (${xhr.status})`))
    }
    xhr.onerror = () => reject(new Error('Upload failed. Check the connection, then Retry.'))
    xhr.ontimeout = () => reject(new Error('Upload timed out. Retry.'))
    xhr.send(blob)
  })
}
