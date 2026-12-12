// Run with:  npm run test:gallery-upload

import test from 'node:test'
import assert from 'node:assert/strict'

import { preparePhoto, sendPhoto, type UploadDeps } from '../gallery-upload.ts'

const header = { width: 4032, height: 3024, orientation: 6 }

function fakeDeps(log: string[]): UploadDeps {
  let tokenN = 0
  return {
    makeCopies: async () => {
      log.push('copies')
      return { display: new Blob([new Uint8Array(600)], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array(60)], { type: 'image/jpeg' }), width: 1536, height: 2048, placeholder: '#a0b1c2' }
    },
    stripLocation: (bytes: Uint8Array) => {
      log.push('strip')
      return { bytes: bytes.slice(0, bytes.length - 10), removed: true }
    },
    getToken: async () => `token-${++tokenN}`,
    presign: async (_postId, req, token) => {
      log.push(`presign:${token}:${req.original_bytes}/${req.display_bytes}/${req.thumb_bytes}:${req.original_width}x${req.original_height}`)
      const t = (k: string) => ({ key: k, url: `https://r2/${k}`, headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=604800' } })
      return { base_key: 'images/posts/p1/9', original: t('o'), display: t('d'), thumb: t('t'), expires_in: 900 }
    },
    put: async (url, blob, headers, onProgress) => {
      log.push(`put:${url}:${blob.size}:${headers['Cache-Control']}`)
      onProgress(blob.size / 2)
      onProgress(blob.size)
    },
    confirm: async (_postId, req, token) => {
      log.push(`confirm:${token}:${req.base_key}:${req.width}x${req.height}:${req.display_order}:${req.original_bytes}`)
      return { id: 'img1', post_id: 'p1', storage_key: 'o', storage_url: 'https://r2/o', display_order: req.display_order }
    },
  }
}

test('preparePhoto makes the copies and strips the location from the original', async () => {
  const log: string[] = []
  const file = new File([new Uint8Array(1000)], 'a.jpg', { type: 'image/jpeg' })

  const prepared = await preparePhoto(file, header, fakeDeps(log))

  assert.deepEqual(log, ['copies', 'strip'])
  assert.equal(prepared.original.size, 990, 'the stripped bytes are what gets uploaded')
  assert.equal(prepared.original.type, 'image/jpeg')
  assert.equal(prepared.copies.width, 1536)
})

test('sendPhoto presigns, uploads all three files, then confirms with the selection order', async () => {
  const log: string[] = []
  const deps = fakeDeps(log)
  const file = new File([new Uint8Array(1000)], 'a.jpg', { type: 'image/jpeg' })
  const prepared = await preparePhoto(file, header, deps)
  log.length = 0

  const image = await sendPhoto('p1', prepared, 4, deps, () => {})

  assert.equal(image.id, 'img1')
  assert.deepEqual(log[0], 'presign:token-1:990/600/60:4032x3024')
  assert.deepEqual(log.slice(1, 4).sort(), [
    'put:https://r2/d:600:public, max-age=604800',
    'put:https://r2/o:990:public, max-age=604800',
    'put:https://r2/t:60:public, max-age=604800',
  ])
  assert.equal(log[4], 'confirm:token-2:images/posts/p1/9:1536x2048:4:990', 'confirm reads a fresh token and sends the display size and order')
})

test('sendPhoto reports progress over all three files, from 0 to 1, never backwards', async () => {
  const deps = fakeDeps([])
  const prepared = await preparePhoto(new File([new Uint8Array(1000)], 'a.jpg', { type: 'image/jpeg' }), header, deps)
  const seen: number[] = []

  await sendPhoto('p1', prepared, 0, deps, fraction => seen.push(fraction))

  assert.ok(seen.length > 0)
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1], `progress went backwards: ${seen}`)
  assert.equal(seen.at(-1), 1)
})

test('a failed upload stops before confirm, so no half photo is saved', async () => {
  const log: string[] = []
  const deps = fakeDeps(log)
  deps.put = async () => { throw new Error('network') }
  const prepared = await preparePhoto(new File([new Uint8Array(1000)], 'a.jpg', { type: 'image/jpeg' }), header, deps)

  await assert.rejects(sendPhoto('p1', prepared, 0, deps, () => {}), /network/)
  assert.ok(!log.some(l => l.startsWith('confirm')))
})
