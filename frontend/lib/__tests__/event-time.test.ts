// Run with:  npm run test:event-time
// (node's built-in runner + native TypeScript stripping - no test dependency)

import test from 'node:test'
import assert from 'node:assert/strict'

import { formatEventTime } from '../event-time.ts'

// Intl may separate "7:00" and "PM" with a narrow no-break space (U+202F)
// depending on the ICU version. Normalise so the test checks the convention,
// not which space character this Node build happens to emit.
const norm = (s: string) => s.replace(/[  ]/g, ' ')

test('English reads as a 12-hour clock', () => {
  assert.equal(norm(formatEventTime('19:00', 'en')), '7:00 PM')
  assert.equal(norm(formatEventTime('09:30', 'en')), '9:30 AM')
  assert.equal(norm(formatEventTime('00:00', 'en')), '12:00 AM')
  assert.equal(norm(formatEventTime('12:15', 'en')), '12:15 PM')
})

test('Vietnamese reads as a 24-hour clock', () => {
  assert.equal(formatEventTime('19:00', 'vi'), '19:00')
  assert.equal(formatEventTime('09:30', 'vi'), '09:30')
})

test('all day and malformed values render nothing', () => {
  assert.equal(formatEventTime(null, 'en'), '')
  assert.equal(formatEventTime(undefined, 'en'), '')
  assert.equal(formatEventTime('', 'vi'), '')
  assert.equal(formatEventTime('7pm', 'en'), '')
})
