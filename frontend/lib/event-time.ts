// Formats a calendar event's start time for display.
//
// The API sends start_time as 24-hour "HH:MM" - a Saugus wall-clock time with no
// zone (migration 000023). This is the one place it becomes text a visitor reads,
// so every surface agrees and each language gets its own convention: English
// readers see "7:00 PM", Vietnamese readers "19:00". Done with Intl rather than a
// message string, which is also why a time never enters the translation queue.

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

// en uses a 12-hour clock; vi follows the 24-hour clock Vietnamese readers
// expect. Pinned explicitly rather than trusting each locale's default, so a
// browser's regional settings cannot flip the convention for one visitor.
const HOUR12: Record<string, boolean> = { en: true, vi: false }

// formatEventTime returns "" for an all-day event (no time) and for anything
// that is not a real HH:MM, so a caller can render the result unconditionally.
export function formatEventTime(startTime: string | null | undefined, locale: string): string {
  if (!startTime) return ''
  const m = HHMM.exec(startTime)
  if (!m) return ''
  // A fixed date in UTC, formatted in UTC: the time is a wall-clock value, so
  // no time zone may shift it. Using the visitor's zone would show a Saugus
  // 7 PM service as 4 PM to someone reading from California.
  const d = new Date(Date.UTC(2000, 0, 1, Number(m[1]), Number(m[2])))
  return new Intl.DateTimeFormat(locale === 'vi' ? 'vi-VN' : 'en-US', {
    hour: hour12For(locale) ? 'numeric' : '2-digit',
    minute: '2-digit',
    hour12: hour12For(locale),
    timeZone: 'UTC',
  }).format(d)
}

function hour12For(locale: string): boolean {
  return HOUR12[locale] ?? true
}
