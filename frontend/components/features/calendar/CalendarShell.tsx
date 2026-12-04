'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { track } from '@/lib/analytics'
import { createPortal, flushSync } from 'react-dom'
import { AnimatePresence, animate, motion, useDragControls, useMotionValue, useReducedMotion } from 'motion/react'
import { useLocale } from 'next-intl'
import { CaretLeft, CaretRight, Plus, Palette, DownloadSimple } from '@phosphor-icons/react'
import { upsertMonthSettings } from '@/lib/calendar'
import { groupEventsByPlace } from '@/lib/places'
import { useMonthCache } from '@/lib/use-month-cache'
import { shiftMonth } from '@/lib/month-cache'
import { deriveRamp } from '@/lib/color'
import { CalendarEvent, CalendarMonthSettings, MONTH_THEMES, COLOR_MAP, resolveColor } from './types'
import MachineTranslatedBadge from '@/components/ui/MachineTranslatedBadge'
import CalendarGrid from './CalendarGrid'
import CakeMarker from './CakeMarker'
import EventModal from './EventModal'
import DayEventsModal from './DayEventsModal'
import MonthPicker from './MonthPicker'
import MonthThemeCard from './MonthThemeCard'
import AccentColorPicker from './AccentColorPicker'

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

// Per-letter "nhay nhot" bounce for the month headline. The hand-made paper
// calendars get their playfulness from letters sitting at slightly different
// heights with a small tilt - not from the font itself. We cycle this fixed
// (not random) pattern across the letters so each render is identical and the
// PNG export matches the live page. Offsets are in em so they scale with the
// responsive font size. Negative y = floats up.
const LETTER_BOUNCE: { y: string; r: number }[] = [
  { y: '-0.04em', r: -2.5 },
  { y: '0.025em', r: 2 },
  { y: '-0.025em', r: -1 },
  { y: '0.035em', r: 2.5 },
  { y: '-0.035em', r: -2 },
  { y: '0.015em', r: 1 },
  { y: '-0.02em', r: -1.5 },
]

// Direction-aware slide variants for the desktop arrows. `dir` is +1 (forward
// in time) or -1 (back). New month enters from the side it's traveling toward;
// old month exits the opposite side. Subtle distance (48px) keeps the motion
// as a hint, not a flourish. Phones do not use these: they get the three-page
// track below, where the neighbour is physically beside the current month.
const SLIDE_DISTANCE = 48
const slideVariants = {
  enter: (dir: number) => ({ x: dir * SLIDE_DISTANCE, opacity: 0 }),
  center: { x: 0, opacity: 1 },
  exit: (dir: number) => ({ x: -dir * SLIDE_DISTANCE, opacity: 0 }),
}

// Swipe-to-change-month, phones only. A drag commits when the finger has
// travelled this fraction of the grid's width OR let go faster than this
// (px/s) - the two signals Google Calendar reads, so a hesitant half-drag
// springs back while a quick flick still turns the page.
const SWIPE_COMMIT_FRACTION = 0.25
const SWIPE_COMMIT_VELOCITY = 500
// Release physics for the track: a spring that inherits the drag's velocity,
// so a flick settles quickly and a gentle release settles gently.
const TRACK_SPRING = { type: 'spring' as const, stiffness: 300, damping: 32 }

// True on devices with no hover (phones, tablets). The grid is draggable only
// there: on a desktop a mouse drag across the month would fight text selection
// and the cells' own clicks, and the arrows already do the job. Starts false so
// the server render and the first client paint agree, then flips after mount.
// Local to the shell until a second consumer wants it in lib/.
function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(hover: none)')
    const update = () => setCoarse(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])
  return coarse
}
// Reduced-motion users get a pure crossfade - no translation.
const reducedMotionVariants = {
  enter: { opacity: 0 },
  center: { opacity: 1 },
  exit: { opacity: 0 },
}

// A day "has" an event when the date falls anywhere in the event's span.
// end_date is always >= date when set; events without one collapse to a single
// day. YYYY-MM-DD compares lexically.
function eventCoversDate(e: CalendarEvent, date: string): boolean {
  const end = e.end_date ?? e.date
  return e.date <= date && date <= end
}

interface CalendarShellProps {
  year: number
  month: number
  setYear: (y: number) => void
  setMonth: (m: number) => void
  isAdmin: boolean
  accessToken: string | null
  onExport: () => void | Promise<void>
  exporting: boolean
}

export default function CalendarShell({
  year,
  month,
  setYear,
  setMonth,
  isAdmin,
  accessToken,
  onExport,
  exporting,
}: CalendarShellProps) {
  // Month data is read from the shared cache rather than held in state: the
  // grid can then only ever show the entry for the month it is on, revisited
  // months render instantly, and the neighbours are warmed for the swipe.
  // `loading` is true only for a cold month - one nothing cached can stand in
  // for - which after the first visit means almost never.
  const locale = useLocale()
  const monthCache = useMonthCache(accessToken, locale)
  const current = monthCache.read(year, month)
  const events = current?.events ?? []
  const monthNote = current?.month_note ?? null
  const yearContent = current?.year_content ?? null
  const monthSettings = current?.month_settings ?? null
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Accent picker - only used by admins. liveAccent is an ephemeral preview
  // that overrides the saved color until the picker closes; accentSaved drives
  // the brief "Saved" confirmation pill next to the title.
  const [accentPickerOpen, setAccentPickerOpen] = useState(false)
  const [liveAccent, setLiveAccent] = useState<string | null>(null)
  const [savingAccent, setSavingAccent] = useState(false)
  const [accentSaved, setAccentSaved] = useState(false)

  const [modalOpen, setModalOpen] = useState(false)
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [editingEvent, setEditingEvent] = useState<CalendarEvent | null>(null)
  const [editingNote, setEditingNote] = useState(false)

  // Day-events list popup (shown when a day with events is clicked)
  const [dayListDate, setDayListDate] = useState<string | null>(null)
  // When EventModal was opened from the list, remember the date so Cancel can return there
  const [returnToListDate, setReturnToListDate] = useState<string | null>(null)

  // Month picker popover (anchored to the title)
  const [pickerOpen, setPickerOpen] = useState(false)

  // FAB action sheet (admin only). Tap the floating "+" → bottom sheet
  // appears with admin actions. Source-tracked so the accent picker can
  // render as a centered modal when triggered from the sheet, vs. as an
  // anchored popover when triggered from the inline desktop button.
  const [fabOpen, setFabOpen] = useState(false)
  const [accentPickerSource, setAccentPickerSource] = useState<'inline' | 'fab' | null>(null)

  // Direction-aware slide: compare current position (year*12 + month) against
  // the previous one. +1 = forward in time, -1 = backward, 0 = first render.
  // Computed during render so AnimatePresence's `custom` prop sees the latest
  // value before the exit animation captures it.
  const reduceMotion = useReducedMotion()
  const monthPosition = year * 12 + month
  const prevPositionRef = useRef(monthPosition)
  const direction =
    monthPosition === prevPositionRef.current ? 0 : monthPosition > prevPositionRef.current ? 1 : -1

  // The last real navigation direction, held across the re-renders that
  // happen mid-transition (fetchMonth toggles `loading` almost immediately).
  // `direction` itself drops back to 0 on those renders, so the entering month
  // - which under mode="wait" only mounts after the exit finishes - needs this
  // stable copy rather than the live value.
  const lastDirRef = useRef(1)
  if (direction !== 0) lastDirRef.current = direction
  const slideDir = lastDirRef.current
  useEffect(() => {
    prevPositionRef.current = monthPosition
  }, [monthPosition])

  const coarsePointer = useCoarsePointer()
  const slideWrapRef = useRef<HTMLDivElement>(null)

  // ---- Phone month track ---------------------------------------------------
  // Three pages (previous, current, next) side by side in a track three times
  // the grid's width, resting with the current month in view. Dragging moves
  // the track, so the neighbour is physically arriving beside the current
  // month while the finger moves - the one thing a page transition cannot do.
  // On release the track springs to the nearest page; once it lands on a
  // neighbour, the month steps and the track jumps back to rest in the same
  // frame. The page that was the neighbour is now the current one, sitting
  // exactly where the jump puts it, so nothing visibly moves. Pages read from
  // the month cache, which has already warmed both neighbours.
  const trackX = useMotionValue(0)
  const [pageWidth, setPageWidth] = useState(0)
  const pageWidthRef = useRef(0)
  const settlingRef = useRef(false)
  useLayoutEffect(() => {
    if (!coarsePointer) return
    const el = slideWrapRef.current
    if (!el) return
    const measure = () => {
      const w = el.clientWidth
      pageWidthRef.current = w
      setPageWidth(w)
      // Re-centre on resize (rotation), but never yank the track out from
      // under an in-flight settle.
      if (!settlingRef.current) trackX.jump(-w)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [coarsePointer, trackX])

  // The wrapper follows the CURRENT page's height, not the tallest neighbour's
  // (months have 5 or 6 week rows), so the info strip below never jumps for a
  // month the visitor is not on. Callback ref because the current page is a
  // different element after every step.
  const [pageHeight, setPageHeight] = useState<number | undefined>(undefined)
  const currentPageObserver = useRef<ResizeObserver | null>(null)
  const currentPageRef = useCallback((node: HTMLDivElement | null) => {
    currentPageObserver.current?.disconnect()
    currentPageObserver.current = null
    if (!node) return
    const ro = new ResizeObserver(() => setPageHeight(node.offsetHeight))
    ro.observe(node)
    setPageHeight(node.offsetHeight)
    currentPageObserver.current = ro
  }, [])
  // Tap-vs-swipe arbitration for the day cells. A firm finger that lands and
  // rolls a few pixels still produces a browser click - the browser's own tap
  // slop is ~10px - so comparing positions alone cannot tell a tap from the
  // start of a swipe: the page would visibly move under the finger and the
  // day sheet would open anyway. Two stronger signals, both reset at every
  // pointerdown so nothing can stick across a pointercancel:
  //   - the track moved under the finger (motion's drag started), or
  //   - the pointer travelled more than TAP_SLOP_PX on either axis.
  // Either one means "that was a swipe", and the click a finger-up can
  // synthesize is swallowed before it reaches a day cell. A click while the
  // track is still settling from the last swipe is swallowed too.
  const gestureRef = useRef({ x: 0, y: 0, moved: 0, dragged: false })
  const TAP_SLOP_PX = 8
  // The track's drag is started by hand from the wrapper's pointerdown with
  // TAP_SLOP_PX as the distance threshold, instead of motion's own listener
  // and its 3px default. That gives the gesture a dead zone: for the first 8px
  // nothing moves, so a firm finger that rolls a little lifts as a clean tap;
  // from 8px on the page is moving under the finger and the lift is a swipe.
  // The same slop iOS and Android use to tell the two apart.
  const trackDrag = useDragControls()

  // Slide the track one page in `dir` (+1 next, -1 previous), then step the
  // month and re-centre. Both the swipe release and the arrows come through
  // here on phones, so the two cannot drift apart.
  function slideTrack(dir: 1 | -1, velocity = 0) {
    const w = pageWidthRef.current
    if (!w || settlingRef.current) return
    settlingRef.current = true
    const target = dir === 1 ? -2 * w : 0
    const transition = reduceMotion ? { duration: 0 } : { ...TRACK_SPRING, velocity }
    animate(trackX, target, transition).then(() => {
      // A finger grabbing the track mid-flight stops this animation; the step
      // must only happen if the page actually arrived.
      if (Math.abs(trackX.get() - target) > 1) { settlingRef.current = false; return }
      // flushSync so React commits the re-ordered pages in the same frame as
      // the jump below - otherwise one frame would show the wrong page.
      flushSync(() => { if (dir === 1) nextMonth(); else prevMonth() })
      trackX.jump(-w)
      settlingRef.current = false
    })
  }

  // Finger-up after a horizontal drag. Commit on distance or speed, in the
  // direction of travel (dragging left pulls the next month in from the right,
  // like turning a page); anything less springs back to the current page.
  function handleTrackDragEnd(offsetX: number, velocityX: number) {
    const w = pageWidthRef.current
    const far = w > 0 && Math.abs(offsetX) > w * SWIPE_COMMIT_FRACTION
    const fast = Math.abs(velocityX) > SWIPE_COMMIT_VELOCITY
    if (far || fast) {
      const dir: 1 | -1 = far ? (offsetX < 0 ? 1 : -1) : (velocityX < 0 ? 1 : -1)
      slideTrack(dir, velocityX)
    } else {
      animate(trackX, -w, reduceMotion ? { duration: 0 } : { ...TRACK_SPRING, velocity: velocityX })
    }
  }

  const theme = MONTH_THEMES[month]
  const monthName = MONTH_NAMES[month - 1]
  const prevMonthName = MONTH_NAMES[month === 1 ? 11 : month - 2]
  const nextMonthName = MONTH_NAMES[month === 12 ? 0 : month]

  // Live preview wins, then the saved per-month override, then the static
  // MONTH_THEMES fallback. We feed this into a derived theme so CalendarGrid's
  // header bar and today marker tint update without it needing to know about
  // the picker at all.
  const activeAccent = liveAccent ?? monthSettings?.accent_color ?? theme.header
  const activeTheme = { ...theme, header: activeAccent, title: activeAccent }

  // The accent as text on the page, for .ink-on-ground (globals.css). Light
  // mode keeps the raw accent; dark mode takes the light end of the same hue,
  // because most accents are dark and the dark page swallows them - November's
  // #5D1841 title measured 1.38:1 there. Used by the month title and the info
  // strip's four labels.
  const accentInk = {
    '--ink-light': activeAccent,
    '--ink-dark': deriveRamp(activeAccent).highlight,
  } as React.CSSProperties

  // Everyone - admins included - reads the calendar in the locale they picked.
  // A language toggle means "show me the site in this language", and an admin
  // viewing /vi should see exactly what the congregation sees.
  //
  // The edit modal still writes English: an admin token makes the response carry
  // title_source/notes_source alongside the translated title/notes, and
  // EventModal pre-fills from those. Without that pair, saving an event while
  // viewing Vietnamese would overwrite the canonical English source with a
  // machine translation. (`locale` itself is declared up with the month cache,
  // which reads it first.)

  // Stamps every in-flight request so a slow earlier response can't overwrite a
  // newer one. Overlapping calls are normal here - fast arrow clicks fire one
  // per month, and the accessToken landing mid-flight refires the current month -
  // and without this the last one to *resolve* won rather than the last one sent.
  const requestSeq = useRef(0)

  const fetchMonth = useCallback(async (y: number, m: number) => {
    const seq = ++requestSeq.current
    // Only a cold month waits. Anything already cached (even stale, even the
    // public copy standing in for an admin) stays on screen while this
    // revalidates behind it.
    if (!monthCache.read(y, m)) setLoading(true)
    setError(null)
    try {
      await monthCache.load(y, m)
      if (seq !== requestSeq.current) return
      setLiveAccent(null)
      // Warm both neighbours so the next swipe lands on a populated page.
      const prev = shiftMonth(y, m, -1)
      const next = shiftMonth(y, m, 1)
      void monthCache.prefetch(prev.year, prev.month)
      void monthCache.prefetch(next.year, next.month)
    } catch {
      if (seq !== requestSeq.current) return
      setError("Couldn't load calendar. Please try again.")
    } finally {
      // Only the newest request owns the spinner - a superseded one clearing it
      // would un-dim the grid while the real fetch is still running.
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [monthCache])

  // Persist the accent for the currently-viewed month. The picker awaits the
  // returned promise so it can show its own inline error if the PUT fails.
  async function handleSaveAccent(hex: string) {
    if (!accessToken) throw new Error('not signed in')
    setSavingAccent(true)
    try {
      const saved: CalendarMonthSettings = await upsertMonthSettings(year, month, hex, accessToken)
      monthCache.patch(year, month, { month_settings: saved })
      setLiveAccent(null)
      setAccentSaved(true)
      window.setTimeout(() => setAccentSaved(false), 2500)
    } finally {
      setSavingAccent(false)
    }
  }

  // Fires immediately - the locale no longer depends on the auth check, so there
  // is nothing to wait for. When the token lands it refires the same month, but
  // both responses carry the same language, so the only difference is the
  // admin-only fields (private_address, title_source) appearing.
  useEffect(() => { fetchMonth(year, month) }, [year, month, fetchMonth])

  // Analytics: one calendar_month_view per deliberate month change (arrows,
  // swipe, Today). The initial month is covered by the page_view.
  function trackMonth(y: number, m: number) {
    track('calendar_month_view', { month: `${y}-${String(m).padStart(2, '0')}` })
  }

  function prevMonth() {
    if (month === 1) { setYear(year - 1); setMonth(12); trackMonth(year - 1, 12) }
    else { setMonth(month - 1); trackMonth(year, month - 1) }
  }

  function nextMonth() {
    if (month === 12) { setYear(year + 1); setMonth(1); trackMonth(year + 1, 1) }
    else { setMonth(month + 1); trackMonth(year, month + 1) }
  }

  const today = new Date()
  const isOnCurrentMonth = year === today.getFullYear() && month === today.getMonth() + 1
  function goToToday() {
    if (isOnCurrentMonth) return
    setYear(today.getFullYear())
    setMonth(today.getMonth() + 1)
    trackMonth(today.getFullYear(), today.getMonth() + 1)
  }

  function handleDayClick(date: string) {
    const eventsOnDay = events.filter(e => eventCoversDate(e, date))
    if (eventsOnDay.length > 0) {
      // Day has events → show the list popup (works for everyone)
      setDayListDate(date)
      track('calendar_event_open', { event_id: eventsOnDay[0].id })
    } else if (isAdmin) {
      // Empty day + admin → straight to create modal
      setSelectedDate(date)
      setEditingEvent(null)
      setEditingNote(false)
      setModalOpen(true)
    }
  }

  function handleEditFromList(ev: CalendarEvent) {
    setReturnToListDate(ev.date)
    setDayListDate(null)
    setSelectedDate(ev.date)
    setEditingEvent(ev)
    setEditingNote(false)
    setModalOpen(true)
  }

  function handleAddFromList() {
    if (!dayListDate) return
    setReturnToListDate(dayListDate)
    setSelectedDate(dayListDate)
    setDayListDate(null)
    setEditingEvent(null)
    setEditingNote(false)
    setModalOpen(true)
  }

  function handleEditFromStrip(ev: CalendarEvent) {
    setSelectedDate(ev.date)
    setEditingEvent(ev)
    setEditingNote(false)
    setModalOpen(true)
  }

  function handleEventModalClose() {
    setModalOpen(false)
    if (returnToListDate) {
      // Reopen the day-events list we came from
      setDayListDate(returnToListDate)
      setReturnToListDate(null)
    }
  }

  function handleEventSaved() {
    // Modal plays its own exit animation, so we don't unmount it here -
    // just clear return-to-list state and refresh the month data. Every
    // cached month is marked stale, not just this one: a repeating series or
    // a multi-day span changes months the admin is not looking at.
    setReturnToListDate(null)
    monthCache.invalidateAll()
    fetchMonth(year, month)
  }

  // FAB action sheet handlers. The sheet itself is the entry point - tap
  // the "+" to expand it; tap an action to fire it and dismiss.
  function handleFABAccent() {
    setFabOpen(false)
    setAccentPickerSource('fab')
    setAccentPickerOpen(true)
  }

  async function handleFABExport() {
    setFabOpen(false)
    await onExport()
  }

  const birthdays = events.filter(e => e.event_type === 'birthday')
  const bibleStudyDays = events.filter(e => e.event_type === 'bible_study')
  // One row per venue, not per event - see lib/places.ts. The backend already
  // resolved each address to a place, so this is a group-by rather than any
  // kind of address matching.
  const placeGroups = groupEventsByPlace(events)

  return (
    <>
      {/* Nothing here dims or disables while a month loads. The day numbers
          are date math and never waited on the server; the arrows and the
          swipe must keep working through a fetch (the old pointer-events-none
          turned a 270ms request into a dead grid, and masked a stale-chip bug
          besides - see known-quirks). Loading shows as the thin bar inside the
          slide wrapper, never as a greyed-out calendar. */}
      <div>

        {/* Editorial masthead. Mobile stacks: row 1 = headline (full width),
            row 2 = Today (left) and nav arrows (right). Desktop is one row:
            Today | headline | nav. Grid-template-areas keeps the markup
            order stable while letting the layout reflow. */}
        <div
          className={[
            'grid items-center gap-y-2 mb-3',
            // Mobile: 2 rows, headline spans full width
            "[grid-template-areas:'headline_headline''today_nav']",
            '[grid-template-columns:1fr_auto]',
            // Desktop: 1 row, today | headline | nav
            "@xl:[grid-template-areas:'today_headline_nav']",
            '@xl:[grid-template-columns:auto_1fr_auto]',
            '@xl:gap-x-6',
          ].join(' ')}
        >

          {/* Today - bold pill. min-h hits the iOS 44px tap-target floor since
              py-2 alone leaves it shy of that. */}
          <button
            onClick={goToToday}
            disabled={isOnCurrentMonth}
            aria-label="Jump to current month"
            data-export-hide
            className="[grid-area:today] justify-self-start shrink-0 inline-flex items-center min-h-[44px] px-4 @xl:px-5 py-2 rounded-full border-2 border-foreground font-display text-[10px] @xl:text-[11px] font-bold uppercase tracking-[0.18em] text-foreground bg-surface hover:bg-foreground hover:text-background transition-all duration-200 disabled:opacity-25 disabled:hover:bg-surface disabled:hover:text-foreground disabled:cursor-default"
          >
            Today
          </button>

          {/* Headline - month is the hero, year is a quiet companion. Sizes
              ramp from mobile (text-4xl/text-lg) to desktop (4.5rem/2rem). */}
          <div className="[grid-area:headline] relative flex justify-center min-w-0">
            <h1 className="m-0 font-serif">
              <button
                type="button"
                onClick={() => setPickerOpen((o) => !o)}
                onMouseDown={(e) => e.stopPropagation()}
                aria-haspopup="dialog"
                aria-expanded={pickerOpen}
                aria-label={`${monthName} ${year} - change month`}
                className="group flex items-baseline gap-1.5 @xl:gap-3 cursor-pointer transition-opacity hover:opacity-70 leading-[0.9] max-w-full"
                style={{
                  fontFamily: 'var(--font-serif)',
                  letterSpacing: '-0.025em',
                }}
              >
                <span
                  aria-label={monthName}
                  className="ink-on-ground font-bold whitespace-nowrap text-[2.75rem] @xl:text-6xl @3xl:text-[5rem] leading-[1.05] pb-2 pt-1"
                  style={{ ...accentInk, fontFamily: 'var(--font-marker)', letterSpacing: '0.015em' }}
                >
                  {monthName.split('').map((ch, i) => {
                    const b = LETTER_BOUNCE[i % LETTER_BOUNCE.length]
                    return (
                      <span
                        key={i}
                        aria-hidden="true"
                        className="inline-block"
                        style={{ transform: `translateY(${b.y}) rotate(${b.r}deg)` }}
                      >
                        {ch}
                      </span>
                    )
                  })}
                </span>
                <span
                  className="font-light text-muted/50 dark:text-muted/80 group-hover:text-muted/80 transition-colors text-lg @xl:text-2xl @3xl:text-[2rem]"
                  style={{ letterSpacing: '0.01em' }}
                >
                  {year}
                </span>
              </button>
            </h1>
            {pickerOpen && (
              <MonthPicker
                year={year}
                month={month}
                themeColor={activeAccent}
                onSelect={(y, m) => {
                  setYear(y)
                  setMonth(m)
                  setPickerOpen(false)
                }}
                onClose={() => setPickerOpen(false)}
              />
            )}

            {/* Admin-only accent picker trigger - sits to the right of the title.
                Hidden on mobile (admin power-user feature; the absolute
                positioning conflicts with the stacked masthead layout). */}
            {isAdmin && (
              <div data-export-hide className="hidden @xl:flex absolute top-0 right-0 items-center gap-2">
                <div style={{ position: 'relative' }}>
                  <button
                    type="button"
                    onClick={() => {
                      if (accentPickerOpen && accentPickerSource === 'inline') {
                        setAccentPickerOpen(false)
                        setAccentPickerSource(null)
                      } else {
                        setAccentPickerSource('inline')
                        setAccentPickerOpen(true)
                      }
                    }}
                    onMouseDown={(e) => e.stopPropagation()}
                    aria-haspopup="dialog"
                    aria-expanded={accentPickerOpen && accentPickerSource === 'inline'}
                    aria-label="Change month accent color"
                    className="flex items-center gap-1 font-display text-[10px] font-medium border border-dashed rounded px-2 py-0.5 transition-colors"
                    style={{
                      borderColor: activeAccent,
                      color: activeAccent,
                      backgroundColor: `${activeAccent}12`,
                    }}
                  >
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: activeAccent }}
                    />
                    Accent color
                  </button>
                  {accentPickerOpen && accentPickerSource === 'inline' && (
                    <AccentColorPicker
                      monthLabel={`${monthName} ${year}`}
                      currentAccent={monthSettings?.accent_color ?? theme.header}
                      onPreview={setLiveAccent}
                      onSave={handleSaveAccent}
                      onClose={() => {
                        setAccentPickerOpen(false)
                        setAccentPickerSource(null)
                      }}
                      saving={savingAccent}
                    />
                  )}
                </div>
                {accentSaved && (
                  <span
                    className="font-display text-[10px] transition-opacity"
                    style={{ color: 'var(--accent)' }}
                  >
                    Saved
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Nav cluster - circular icon buttons, same border family as Today.
              48x48 hits the Material Design touch-target floor. The admin
              FAB sits at the right edge, accent-filled instead of outlined,
              so the row reads as a hierarchy beat: outline → outline → solid.
              In-flow placement keeps it from obstructing the last week's
              Saturday cells the way a fixed bottom-right FAB would. */}
          <div data-export-hide className="[grid-area:nav] justify-self-end flex items-center gap-1.5 @xl:gap-2 shrink-0">
            <button
              onClick={() => (coarsePointer ? slideTrack(-1) : prevMonth())}
              aria-label={`Previous month - ${prevMonthName}`}
              title={prevMonthName}
              className="w-12 h-12 flex items-center justify-center rounded-full border-2 border-foreground bg-surface text-foreground hover:bg-foreground hover:text-background active:scale-95 transition-all duration-200"
            >
              <CaretLeft size={20} weight="bold" />
            </button>
            <button
              onClick={() => (coarsePointer ? slideTrack(1) : nextMonth())}
              aria-label={`Next month - ${nextMonthName}`}
              title={nextMonthName}
              className="w-12 h-12 flex items-center justify-center rounded-full border-2 border-foreground bg-surface text-foreground hover:bg-foreground hover:text-background active:scale-95 transition-all duration-200"
            >
              <CaretRight size={20} weight="bold" />
            </button>
            {isAdmin && (
              <div className="relative z-50 ml-0.5 flex @3xl:hidden">
                {/* FAB itself - floats up (y: -3) when the menu opens, so the
                    motion reads as "lifting" while the items drop below it. */}
                <motion.button
                  type="button"
                  onClick={() => setFabOpen((o) => !o)}
                  aria-label={fabOpen ? 'Close menu' : 'Open menu'}
                  aria-expanded={fabOpen}
                  animate={{ y: fabOpen ? -4 : 0 }}
                  transition={{ type: 'spring', stiffness: 340, damping: 20 }}
                  className="w-12 h-12 flex items-center justify-center rounded-full text-white shadow-[0_4px_12px_-2px_rgba(0,0,0,0.25)] hover:shadow-[0_8px_20px_-3px_rgba(0,0,0,0.35)] active:scale-95 transition-shadow"
                  style={{ backgroundColor: activeAccent }}
                >
                  <motion.span
                    animate={{ rotate: fabOpen ? 45 : 0 }}
                    transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
                    className="flex items-center justify-center"
                  >
                    <Plus size={22} weight="bold" />
                  </motion.span>
                </motion.button>

                {/* Speed-dial items - drop down from the FAB position with
                    stagger. Each item is a round white circle (icon tinted
                    with the month accent) plus a dark label pill on the left,
                    matching Google Calendar's mobile speed-dial pattern. */}
                <AnimatePresence>
                  {fabOpen && (
                    <motion.div
                      key="fab-menu"
                      variants={{
                        open: { transition: { staggerChildren: 0.06, delayChildren: 0.05 } },
                        closed: { transition: { staggerChildren: 0.04, staggerDirection: -1 } },
                      }}
                      initial="closed"
                      animate="open"
                      exit="closed"
                      className="absolute top-full right-0 mt-3 flex flex-col items-end gap-2.5"
                    >
                      <motion.div
                        variants={{
                          open: { y: 0, opacity: 1, scale: 1, transition: { type: 'spring', stiffness: 380, damping: 24 } },
                          closed: { y: -16, opacity: 0, scale: 0.5, transition: { duration: 0.15 } },
                        }}
                        className="flex items-center gap-2 justify-end"
                      >
                        <span className="bg-foreground text-background font-display text-[11px] font-medium px-3 py-1.5 rounded-full whitespace-nowrap shadow-md">
                          Accent color
                        </span>
                        <button
                          type="button"
                          onClick={handleFABAccent}
                          aria-label="Change accent color"
                          className="w-12 h-12 rounded-full bg-surface shadow-[0_4px_12px_-2px_rgba(0,0,0,0.25)] flex items-center justify-center hover:scale-105 active:scale-95 transition-transform"
                          style={{ color: activeAccent }}
                        >
                          <Palette size={22} weight="bold" />
                        </button>
                      </motion.div>
                      <motion.div
                        variants={{
                          open: { y: 0, opacity: 1, scale: 1, transition: { type: 'spring', stiffness: 380, damping: 24 } },
                          closed: { y: -16, opacity: 0, scale: 0.5, transition: { duration: 0.15 } },
                        }}
                        className="flex items-center gap-2 justify-end"
                      >
                        <span className="bg-foreground text-background font-display text-[11px] font-medium px-3 py-1.5 rounded-full whitespace-nowrap shadow-md">
                          {exporting ? 'Exporting…' : 'Export to Discord'}
                        </span>
                        <button
                          type="button"
                          onClick={handleFABExport}
                          disabled={exporting}
                          aria-label="Export calendar to Discord"
                          className="w-12 h-12 rounded-full bg-surface shadow-[0_4px_12px_-2px_rgba(0,0,0,0.25)] flex items-center justify-center hover:scale-105 active:scale-95 transition-transform disabled:opacity-50"
                          style={{ color: activeAccent }}
                        >
                          <DownloadSimple size={22} weight="bold" />
                        </button>
                      </motion.div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            )}
          </div>
        </div>

        {/* Error banner */}
        {error && (
          <div
            role="alert"
            className="mb-2 px-3 py-2 border-2 border-foreground flex items-center justify-between gap-3"
            style={{ backgroundColor: 'var(--background)' }}
          >
            <p className="font-sans text-xs text-foreground">{error}</p>
            <button
              onClick={() => fetchMonth(year, month)}
              className="font-display text-xs font-semibold underline underline-offset-2 hover:opacity-70 transition-opacity"
              style={{ color: 'var(--primary)' }}
            >
              Retry
            </button>
          </div>
        )}

        {/* The month's theme and memory verse.
            Placed between the nav row and the grid rather than under the month
            title: the headline is already the one thing competing for attention
            up here, and this is context for the grid rather than a second
            headline. It renders nothing for a visitor when the month has no
            theme, so a month nobody has filled in looks exactly as it did
            before this existed. */}
        <MonthThemeCard
          content={yearContent}
          accent={activeAccent}
          isAdmin={isAdmin}
          onEdit={() => { setEditingNote(true); setModalOpen(true) }}
        />

        {/* Calendar grid - direction-aware slide on month change.

            Full-bleed on phones (-mx-4 cancels the calendar box's px-4) so the
            month grid runs edge to edge like Google Calendar's app and every
            column gets the widest possible chip. The bleed has to be on THIS
            element, not on the grid inside it: overflow-hidden clips at this
            box, so a negative margin further in was simply cut off. Reset at
            @3xl - the desktop grid is a framed editorial block, and the PNG
            export forces 1100px (switching this container to @3xl) and expects
            the padding to be there. */}
        <div
          ref={slideWrapRef}
          data-month-track-wrap
          className={[
            'relative overflow-hidden -mx-4 @3xl:mx-0',
            coarsePointer ? 'transition-[height] duration-200 ease-out' : '',
          ].join(' ')}
          style={coarsePointer && pageHeight ? { height: pageHeight } : undefined}
          onPointerDownCapture={(e) => {
            gestureRef.current = { x: e.clientX, y: e.clientY, moved: 0, dragged: false }
            if (coarsePointer) trackDrag.start(e, { distanceThreshold: TAP_SLOP_PX })
          }}
          onPointerMoveCapture={(e) => {
            const g = gestureRef.current
            g.moved = Math.max(g.moved, Math.abs(e.clientX - g.x), Math.abs(e.clientY - g.y))
          }}
          onClickCapture={(e) => {
            const g = gestureRef.current
            if (g.dragged || g.moved > TAP_SLOP_PX || settlingRef.current) {
              e.stopPropagation()
              e.preventDefault()
            }
          }}
        >
          {/* Cold-month indicator - a 2px bar, the way Google shows loading.
              With the month cache this appears for a first-ever visit to a
              month and almost never after; the chips arrive, the bar goes. */}
          {loading && (
            <div data-export-hide aria-hidden="true" className="absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden">
              <div className="animate-nav-progress h-full w-full origin-left" style={{ backgroundColor: activeAccent }} />
            </div>
          )}
          {coarsePointer ? (
            /* Phones: the three-page track (see the comment at trackX). drag="x"
               moves the whole track with the finger - motion sets
               touch-action: pan-y, so vertical scrolling is untouched - and
               the constraints stop a drag running past the neighbour. Only the
               middle page takes taps; the neighbours are visible mid-drag and
               nothing else. Neighbours carry data-export-hide and the
               [data-exporting] rules in globals.css flatten the track, so an
               admin exporting from a phone still gets a single-month PNG. */
            <motion.div
              data-month-track
              className="flex items-start w-[300%]"
              // touch-action is ours to declare now that the drag is started by
              // hand (dragListener={false} means motion no longer sets it).
              // Without pan-y the browser treats a horizontal touch as a pan it
              // owns and fires pointercancel on the first move - the drag
              // starts, then dies. pan-y keeps vertical page scrolling native
              // and leaves horizontal movement to the track.
              style={{ x: trackX, touchAction: 'pan-y' }}
              drag="x"
              dragListener={false}
              dragControls={trackDrag}
              dragConstraints={{ left: -2 * pageWidth, right: 0 }}
              dragElastic={0.15}
              dragMomentum={false}
              onDragStart={() => { settlingRef.current = false; gestureRef.current.dragged = true }}
              onDragEnd={(_, info) => handleTrackDragEnd(info.offset.x, info.velocity.x)}
            >
              {([-1, 0, 1] as const).map((delta) => {
                const page = shiftMonth(year, month, delta)
                const data = monthCache.read(page.year, page.month)
                const base = MONTH_THEMES[page.month]
                // Each page wears its own month's colours - the current one
                // including the live accent preview, a neighbour its saved
                // accent or the static theme - so the month arriving beside
                // you already looks like itself.
                const accent = data?.month_settings?.accent_color ?? base.header
                const pageTheme = delta === 0 ? activeTheme : { ...base, header: accent, title: accent }
                return (
                  <div
                    key={`${page.year}-${page.month}`}
                    ref={delta === 0 ? currentPageRef : undefined}
                    data-month-page
                    data-export-hide={delta !== 0 ? '' : undefined}
                    className="w-1/3 shrink-0"
                  >
                    <CalendarGrid
                      year={page.year}
                      month={page.month}
                      events={data?.events ?? []}
                      onDayClick={delta === 0 ? handleDayClick : undefined}
                      isAdmin={isAdmin}
                      theme={pageTheme}
                    />
                  </div>
                )
              })}
            </motion.div>
          ) : (
            /* Desktop: one page, direction-aware slide on month change. */
            <AnimatePresence mode="wait" initial={false} custom={slideDir}>
              <motion.div
                key={`${year}-${month}`}
                custom={slideDir}
                variants={reduceMotion ? reducedMotionVariants : slideVariants}
                initial="enter"
                animate="center"
                exit="exit"
                transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
              >
                <CalendarGrid
                  year={year}
                  month={month}
                  events={events}
                  onDayClick={handleDayClick}
                  isAdmin={isAdmin}
                  theme={activeTheme}
                />
              </motion.div>
            </AnimatePresence>
          )}
        </div>

        {/* Info strip below grid - compact 3 columns */}
        {(birthdays.length > 0 || bibleStudyDays.length > 0 || monthNote?.content || isAdmin || placeGroups.length > 0) && (
          <div
            className="grid grid-cols-1 @xl:grid-cols-3 gap-x-4 gap-y-2 px-3 py-2 border-2 border-foreground mt-4 @3xl:mt-0 @3xl:border-t-0"
            style={{ backgroundColor: 'var(--background)' }}
          >
            {/* Birthdays */}
            <div className="min-w-0">
              <p className="ink-on-ground font-display text-[9px] font-bold tracking-widest uppercase mb-1" style={accentInk}>
                Birthdays
              </p>
              {birthdays.length > 0 ? (
                <div className="flex flex-col gap-y-0.5">
                  {birthdays.map(e => {
                    const day = parseInt(e.date.split('-')[2], 10)
                    const colors = resolveColor(e.color)
                    return (
                      <div
                        key={e.id}
                        onClick={isAdmin ? () => handleEditFromStrip(e) : undefined}
                        className={`flex items-center gap-1 text-[11px] leading-tight rounded px-1 -mx-1 ${isAdmin ? 'cursor-pointer hover:bg-panel' : ''}`}
                      >
                        <CakeMarker size={14} />
                        {/* Same no-fill case as the birthday chip above the
                            strip - see .birthday-name in globals.css. */}
                        <span
                          className="birthday-name font-display font-semibold"
                          style={{ '--ink-light': colors.text } as React.CSSProperties}
                        >
                          {e.title}
                        </span>
                        <span className="font-sans text-muted/80">{day}</span>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p className="font-sans text-[11px] text-muted/80 italic">None this month.</p>
              )}
            </div>

            {/* Bible Study */}
            <div className="min-w-0">
              <p className="ink-on-ground font-display text-[9px] font-bold tracking-widest uppercase mb-1" style={accentInk}>
                Bible Study
              </p>
              {bibleStudyDays.length > 0 ? (
                <div className="flex flex-col gap-y-0.5">
                  {bibleStudyDays.map(e => {
                    const day = parseInt(e.date.split('-')[2], 10)
                    const colors = resolveColor(e.color)
                    return (
                      <div
                        key={e.id}
                        onClick={isAdmin ? () => handleEditFromStrip(e) : undefined}
                        className={`flex items-center gap-1 text-[11px] leading-tight rounded px-1 -mx-1 ${isAdmin ? 'cursor-pointer hover:bg-panel' : ''}`}
                      >
                        <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: colors.dot }} />
                        <span className="font-display font-semibold text-foreground">{e.title}</span>
                        <span className="font-sans text-muted/80">{day}</span>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p className="font-sans text-[11px] text-muted/80 italic">None this month.</p>
              )}
            </div>

            {/* Month note */}
            <div className="min-w-0">
              <div className="flex items-center justify-between mb-1">
                <p className="ink-on-ground font-display text-[9px] font-bold tracking-widest uppercase" style={accentInk}>
                  Notes
                </p>
                {isAdmin && (
                  <button
                    data-export-hide
                    onClick={() => { setEditingNote(true); setModalOpen(true) }}
                    className="font-display text-[9px] text-muted/80 hover:text-foreground underline underline-offset-2 transition-colors"
                  >
                    {monthNote?.content ? 'Edit' : 'Add note'}
                  </button>
                )}
              </div>
              {monthNote?.content ? (
                <>
                  <p className="font-sans text-[11px] text-muted leading-snug whitespace-pre-wrap">{monthNote.content}</p>
                  {monthNote.machine_translated && (
                    <div className="mt-1">
                      <MachineTranslatedBadge />
                    </div>
                  )}
                </>
              ) : (
                <p className="font-sans text-[11px] text-muted/80 italic">No note this month.</p>
              )}
            </div>

            {/* Locations - one row per VENUE, full-width after the 3 columns.
                This mirrors the paper calendar's footer ("Church Address: 101
                Main St..."), which names each place once no matter how many
                events are held there. The day and the event title are gone on
                purpose: both are already in the grid above, and repeating them
                is what made the church appear eleven times. */}
            {placeGroups.length > 0 && (
              <div className="@xl:col-span-3 min-w-0 border-t border-border pt-2">
                <p className="ink-on-ground font-display text-[9px] font-bold tracking-widest uppercase mb-1" style={accentInk}>
                  Locations
                </p>
                <div className="flex flex-wrap gap-x-5 gap-y-0.5">
                  {placeGroups.map(g => {
                    const colors = resolveColor(g.color)
                    // Dropping the day removed the unambiguous click target: a
                    // row standing for three events has no single event to
                    // open. So it stays clickable only when it means exactly
                    // one - the rest are edited from the grid, which is where
                    // an admin is already looking.
                    const singleEvent = g.events.length === 1 ? g.events[0] : null
                    const clickable = isAdmin && singleEvent !== null
                    return (
                      <div
                        key={g.key}
                        onClick={clickable ? () => handleEditFromStrip(singleEvent) : undefined}
                        className={`flex items-center gap-1 text-[11px] leading-tight rounded px-1 -mx-1 ${clickable ? 'cursor-pointer hover:bg-panel' : ''}`}
                      >
                        <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: colors.dot }} />
                        {/* A place saved before migration 000014 has no name
                            yet, so the address stands alone rather than
                            printing an empty label. */}
                        {g.name && (
                          <>
                            <span className="font-display font-semibold text-foreground">{g.name}</span>
                            <span className="font-sans text-muted/80">-</span>
                          </>
                        )}
                        {/* sky-700 is 3.14:1 on the dark strip; sky-300 is
                            the same blue at the bright end (11.19:1). */}
                        <span className="font-sans text-sky-700 dark:text-sky-300">{g.address}</span>
                        {/* Admin-only cue, kept out of the exported image: this
                            address is hidden from the public site (it still
                            prints in the export). */}
                        {isAdmin && g.hiddenFromPublic && (
                          <span className="font-sans text-[9px] uppercase tracking-wide text-muted/80 italic" data-export-hide>hidden</span>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Legend - inline, compact. Shown on the live site as a color key, but
            hidden from the PNG export so the shared image reads like the paper
            calendar (which has no legend) rather than the admin tool. */}
        <div data-export-hide className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {[
            { color: 'rose', label: 'Birthday' },
            { color: 'sky', label: 'Bible Study' },
            { color: 'violet', label: 'Prayer' },
            { color: 'amber', label: 'Announcement' },
            { color: 'slate', label: 'General' },
            { color: 'emerald', label: 'Service' },
            { color: 'stone', label: 'Other' },
          ].map(({ color, label }) => {
            const c = COLOR_MAP[color]
            return (
              <div key={color} className="flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: c.dot }} />
                <span className="font-display text-[9px] text-muted uppercase tracking-wide font-medium">{label}</span>
              </div>
            )
          })}
        </div>

      </div>

      {/* FAB backdrop - dims the page so the dropped speed-dial items pop.
          Tap anywhere on the dim to close. The items themselves live inside
          the FAB wrapper in the masthead and are stacked above this backdrop
          via the wrapper's z-50. */}
      {isAdmin && (
        <AnimatePresence>
          {fabOpen && (
            <motion.div
              key="fab-backdrop"
              data-export-hide
              className="fixed inset-0 z-40 bg-black/30"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={() => setFabOpen(false)}
            />
          )}
        </AnimatePresence>
      )}

      {/* Accent picker rendered as a centered modal when opened via the FAB.
          The inline (desktop) version still renders inside the masthead as
          a popover - see the conditional in the masthead block.
          Portaled to <body> because `position: fixed` is only relative to the
          screen when no ancestor has a transform. PageTransition's fade wraps
          every page and its fill-mode `both` leaves `transform: translateY(0)`
          on that wrapper forever, so without the portal "top: 50%" meant half
          of the whole page and on a phone the picker opened far below the
          screen. EventModal and DayEventsModal portal for the same reason.
          See known-quirks ("The mobile accent picker opened below the screen"). */}
      {accentPickerOpen && accentPickerSource === 'fab' && createPortal(
        <div
          className="fixed inset-0 z-50 bg-black/30"
          data-export-hide
          onClick={() => {
            setAccentPickerOpen(false)
            setAccentPickerSource(null)
          }}
        >
          <div onClick={(e) => e.stopPropagation()}>
            <AccentColorPicker
              monthLabel={`${monthName} ${year}`}
              currentAccent={monthSettings?.accent_color ?? theme.header}
              onPreview={setLiveAccent}
              onSave={handleSaveAccent}
              onClose={() => {
                setAccentPickerOpen(false)
                setAccentPickerSource(null)
              }}
              saving={savingAccent}
              centered
            />
          </div>
        </div>,
        document.body,
      )}

      {modalOpen && (
        <EventModal
          mode={editingNote ? 'note' : editingEvent ? 'edit' : 'create'}
          date={selectedDate}
          event={editingEvent}
          monthNote={monthNote}
          yearContent={yearContent}
          year={year}
          month={month}
          accessToken={accessToken}
          onSaved={handleEventSaved}
          onClose={handleEventModalClose}
        />
      )}

      {dayListDate && (
        <DayEventsModal
          date={dayListDate}
          events={events.filter(e => eventCoversDate(e, dayListDate))}
          isAdmin={isAdmin}
          onEdit={handleEditFromList}
          onAddNew={handleAddFromList}
          onClose={() => setDayListDate(null)}
        />
      )}
    </>
  )
}
