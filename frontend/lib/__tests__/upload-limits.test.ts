// Run with:  npm run test:upload-limits

import test from 'node:test'
import assert from 'node:assert/strict'

import { checkPhoto, MAX_ORIGINAL_BYTES, PHONE_MAX_PIXELS, DESKTOP_MAX_PIXELS } from '../upload-limits.ts'

const jpeg = (overrides: object = {}) => ({ name: 'a.jpg', type: 'image/jpeg', size: 4_000_000, ...overrides })
const header = (width: number, height: number) => ({ width, height, orientation: 1 })

test('a normal phone photo passes on a phone and a computer', () => {
  assert.deepEqual(checkPhoto(jpeg(), header(4032, 3024), { phone: true }), { ok: true })
  assert.deepEqual(checkPhoto(jpeg(), header(4032, 3024), { phone: false }), { ok: true })
})

test('a 48 MP iPhone photo passes on a phone', () => {
  assert.deepEqual(checkPhoto(jpeg(), header(8064, 6048), { phone: true }), { ok: true })
})

test('a 200 MP photo is refused on a phone, with a pointer to a computer, and accepted on a computer', () => {
  const onPhone = checkPhoto(jpeg(), header(16320, 12240), { phone: true })
  assert.equal(onPhone.ok, false)
  assert.equal(onPhone.ok === false && onPhone.reason, 'pixels-phone')
  assert.match(onPhone.ok === false ? onPhone.message : '', /computer/)

  assert.deepEqual(checkPhoto(jpeg(), header(16320, 12240), { phone: false }), { ok: true })
})

test('over the computer limit is refused everywhere', () => {
  const result = checkPhoto(jpeg(), header(20000, 15000), { phone: false })
  assert.equal(result.ok === false && result.reason, 'pixels')
})

test('a file over the size cap is refused with the cap in the message', () => {
  const result = checkPhoto(jpeg({ size: MAX_ORIGINAL_BYTES + 1 }), header(4032, 3024), { phone: false })
  assert.equal(result.ok === false && result.reason, 'size')
  assert.match(result.ok === false ? result.message : '', /10 MB/)
})

test('HEIC from a computer gets "convert to JPEG", other types a plain refusal', () => {
  const heic = checkPhoto({ name: 'IMG_1.HEIC', type: 'image/heic', size: 3_000_000 }, null, { phone: false })
  assert.equal(heic.ok === false && heic.reason, 'heic')
  assert.match(heic.ok === false ? heic.message : '', /JPEG/)

  const noType = checkPhoto({ name: 'IMG_2.heic', type: '', size: 3_000_000 }, null, { phone: false })
  assert.equal(noType.ok === false && noType.reason, 'heic', 'some browsers send HEIC with no type, so the name decides')

  const pdf = checkPhoto({ name: 'flyer.pdf', type: 'application/pdf', size: 3_000_000 }, null, { phone: false })
  assert.equal(pdf.ok === false && pdf.reason, 'type')
})

test('a photo whose header cannot be read is refused rather than opened blind', () => {
  const result = checkPhoto(jpeg(), null, { phone: true })
  assert.equal(result.ok === false && result.reason, 'unreadable')
})

test('the limits are the ones the plan names', () => {
  assert.equal(MAX_ORIGINAL_BYTES, 10 * 1024 * 1024)
  assert.equal(PHONE_MAX_PIXELS, 50_000_000)
  assert.equal(DESKTOP_MAX_PIXELS, 250_000_000)
})
