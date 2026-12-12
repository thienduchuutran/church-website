// Every limit the gallery uploader checks before it uploads a photo, in one
// place (gallery Phase 2, release 2). The server re-checks the same rules at
// presign; these exist so the admin gets a clear reason before anything is
// sent, and so a phone never opens a photo too large for its memory.
//
//   npm run test:upload-limits

import type { ImageHeader } from './image-header'

/** Per-photo file cap. Stays at 10 MB until the plan's last release step,
 *  which raises it to 100 MB here and in GALLERY_MAX_BYTES on Render. */
export const MAX_ORIGINAL_BYTES = 10 * 1024 * 1024

/** Pixel ceilings. Decoding takes about width x height x 4 bytes of memory:
 *  50 MP is about 200 MB, which a phone can afford (a 48 MP iPhone photo
 *  passes), and 250 MP about 1 GB, which a computer can. */
export const PHONE_MAX_PIXELS = 50_000_000
export const DESKTOP_MAX_PIXELS = 250_000_000

export const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']

export type RejectReason = 'type' | 'heic' | 'size' | 'unreadable' | 'pixels' | 'pixels-phone'

export type CheckResult = { ok: true } | { ok: false; reason: RejectReason; message: string }

/** isPhoneLike is true on touch-first devices (phones, tablets), which get
 *  the lower pixel ceiling and resize one photo at a time. */
export function isPhoneLike(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches
}

/** checkPhoto decides whether one picked file may be uploaded, using only its
 *  name, type, size and header, never its decoded pixels. */
export function checkPhoto(
  file: { name: string; type: string; size: number },
  header: ImageHeader | null,
  device: { phone: boolean }
): CheckResult {
  const isHeic = /^image\/hei[cf]$/.test(file.type) || /\.(heic|heif)$/i.test(file.name)
  if (isHeic) {
    return { ok: false, reason: 'heic', message: 'HEIC photos are not supported here. Convert it to JPEG first.' }
  }
  if (!ACCEPTED_TYPES.includes(file.type)) {
    return { ok: false, reason: 'type', message: 'Not a supported photo type. Use JPEG, PNG, WebP or GIF.' }
  }
  if (file.size > MAX_ORIGINAL_BYTES) {
    return {
      ok: false,
      reason: 'size',
      message: `Larger than ${MAX_ORIGINAL_BYTES / 1024 / 1024} MB. Export it smaller.`,
    }
  }
  if (!header) {
    return { ok: false, reason: 'unreadable', message: 'Could not read this photo. It may be damaged.' }
  }
  const pixels = header.width * header.height
  if (pixels > DESKTOP_MAX_PIXELS) {
    return { ok: false, reason: 'pixels', message: `${Math.round(pixels / 1e6)} MP is too large. Export it smaller.` }
  }
  if (device.phone && pixels > PHONE_MAX_PIXELS) {
    return {
      ok: false,
      reason: 'pixels-phone',
      message: `${Math.round(pixels / 1e6)} MP is too large to process on a phone. Upload it from a computer.`,
    }
  }
  return { ok: true }
}
