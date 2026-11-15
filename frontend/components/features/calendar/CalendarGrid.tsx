'use client'

import { useMemo } from 'react'
import { deriveRamp } from '@/lib/color'
import { CalendarEvent } from './types'
import EventChip from './EventChip'
import EventBanner from './EventBanner'

interface CalendarGridProps {
  year: number
  month: number
  events: CalendarEvent[]
  onDayClick?: (date: string) => void
  isAdmin?: boolean
  theme: { title: string; header: string; headerText: string }
}

const DAY_HEADERS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']

// Desktop banner geometry. BANNER_TOP clears the absolute day number; each
// multi-day ribbon lane is LANE_HEIGHT tall. Cells reserve `laneCount *
// LANE_HEIGHT` of top padding so single-day chips never sit under a banner.
//
// The lane height is emitted as `var(--calendar-lane-h, LANE_HEIGHT)` rather
// than a plain number in both places that read it - the cell's reserved padding
// and the ribbon's top/height. A ribbon is absolutely positioned, so its height
// and the padding that keeps chips clear of it must always agree; routing both
// through one variable means the PNG export can make lanes taller (to fit a
// wrapped, un-ellipsized title - see [data-exporting] in globals.css) without
// the two formulas drifting apart and ribbons landing on top of chips.
const BANNER_TOP = 24
const LANE_HEIGHT = 22
const LANE_H = `var(--calendar-lane-h, ${LANE_HEIGHT}px)`

// An event renders as a banner ribbon when it has an explicit end_date. The end
// may equal the start (a deliberate one-day banner), so this is >=, not >.
function isSpanEvent(e: CalendarEvent): boolean {
  return !!e.end_date && e.end_date >= e.date
}

// Desktop cell overflow budget. A day cell is a fixed ~115px box, but letting
// every single-day chip render (the old behavior) grew the cell - and because
// this desktop grid IS what the PNG export rasterizes, one busy day made its
// whole week row taller than the other four and threw the printed calendar off
// balance. So we cap what shows and collapse the rest into a "+N more" line -
// the same discipline the mobile grid already uses, and the pattern every major
// calendar (Google, Outlook, FullCalendar) settled on. Live, the cell click
// opens DayEventsModal so the hidden events are one tap away; in the export the
// "+N more" is a static, honest "there's more here" signal and the info strip
// below the grid carries the detail.
//
// Budget is counted in chip-rows: a normal highlighter chip costs 1, a
// birthday's big standalone cake is ~2 rows tall so it costs 2. Three rows is
// about what fits below the date number in a week with no multi-day banners.
const DESKTOP_CELL_BUDGET = 3

// The venue name a chip shows beneath its title, or undefined for no second
// line. One helper so the three chip call sites and the row budget cannot drift
// apart - a chip costed at one row that renders two is what makes a day cell
// outgrow its box.
//
// Bible studies only: they are the ones held in members' homes, and "whose
// house is it this Friday" is the question the grid could not answer. Every
// other type is at the church, where a second line reading "Church" under each
// one would be noise.
//
// Weekday is deliberately not part of this. Nothing in the codebase
// distinguishes a Friday study - a weekly one carries BYDAY=FR inside its RRULE
// string and nothing else - and a study held on a Tuesday benefits identically.
export function chipSubtitle(e: CalendarEvent): string | undefined {
  if (e.event_type !== 'bible_study') return undefined
  const name = e.place?.name?.trim()
  return name ? name : undefined
}

function chipRows(e: CalendarEvent): number {
  if (e.event_type === 'birthday') return 2
  // A chip with a venue line is two lines tall, so it costs what a birthday
  // costs. Without this the budget under-counts and a busy day's cell grows
  // past its ~115px box, which throws that whole week row taller than the other
  // four in the PNG - the exact failure this budget exists to prevent.
  return chipSubtitle(e) ? 2 : 1
}

// Decide which single-day chips a desktop cell shows on screen and which spill
// into the overflow. Non-birthday events are placed first: they're operational
// (service, announcements, bible study) with no second home, whereas birthdays
// are ALSO listed in the info strip's Birthdays column - so when a day is
// crowded, birthdays are the safe thing to defer rather than hiding an
// announcement. Order is otherwise preserved within each group. Greedy fill
// stops at the first item that would exceed the budget (rather than skipping it
// to squeeze in a later smaller one) so the visible stack stays in its natural
// order.
//
// `hidden` are NOT discarded: the live grid keeps them out of view behind a
// "+N more" affordance, but the PNG export reveals them (see the
// [data-export-reveal] handling), because a printed/shared calendar has no
// click target and must show every event. So this returns the full partition,
// not a count.
function planDesktopCell(chips: CalendarEvent[]): { visible: CalendarEvent[]; hidden: CalendarEvent[] } {
  const ordered = [
    ...chips.filter((e) => e.event_type !== 'birthday'),
    ...chips.filter((e) => e.event_type === 'birthday'),
  ]
  const visible: CalendarEvent[] = []
  let used = 0
  let i = 0
  for (; i < ordered.length; i++) {
    const cost = chipRows(ordered[i])
    if (used + cost > DESKTOP_CELL_BUDGET) break
    visible.push(ordered[i])
    used += cost
  }
  return { visible, hidden: ordered.slice(i) }
}

interface BannerSegment {
  event: CalendarEvent
  startCol: number // 0-6 within the week
  span: number     // number of columns covered
  lane: number
  roundStart: boolean
  roundEnd: boolean
}

interface Week {
  cells: (number | null)[]
  banners: BannerSegment[]
  laneCount: number
}

export default function CalendarGrid({
  year,
  month,
  events,
  onDayClick,
  isAdmin = false,
  theme,
}: CalendarGridProps) {
  const { singleByDay, mobileByDay, weeks } = useMemo(() => {
    const firstDay = new Date(year, month - 1, 1)
    const firstDayOfWeek = firstDay.getDay()
    const daysInMonth = new Date(year, month, 0).getDate()

    // Clamp a span's start/end to this month's visible [1, daysInMonth]. The
    // overlap query can return an event that begins in a previous month or ends
    // in a later one; in the grid it should run from the month edge.
    const clampStart = (dateStr: string) => {
      const [y, m, d] = dateStr.split('-').map(Number)
      if (y < year || (y === year && m < month)) return 1
      return d
    }
    const clampEnd = (dateStr: string) => {
      const [y, m, d] = dateStr.split('-').map(Number)
      if (y > year || (y === year && m > month)) return daysInMonth
      return d
    }

    const single: CalendarEvent[] = []
    const multi: CalendarEvent[] = []
    for (const e of events) {
      if (isSpanEvent(e)) multi.push(e)
      else single.push(e)
    }

    // Single-day events keyed by day - the desktop chips and the base of the
    // mobile list.
    const singleByDay: Record<number, CalendarEvent[]> = {}
    const mobileByDay: Record<number, CalendarEvent[]> = {}
    for (const e of single) {
      const day = parseInt(e.date.split('-')[2], 10)
      ;(singleByDay[day] ??= []).push(e)
      ;(mobileByDay[day] ??= []).push(e)
    }
    // Mobile shows a multi-day event as a chip on each day it covers (no banner
    // layer on the dense mobile grid).
    for (const e of multi) {
      const s = clampStart(e.date)
      const en = clampEnd(e.end_date!)
      for (let d = s; d <= en; d++) (mobileByDay[d] ??= []).push(e)
    }

    // Greedy lane assignment so two overlapping spans never share a lane, and a
    // span keeps the same lane across the weeks it crosses (reads continuous).
    const spans = multi
      .map((e) => ({ e, start: clampStart(e.date), end: clampEnd(e.end_date!) }))
      .sort((a, b) => a.start - b.start || a.end - b.end)
    const laneEnds: number[] = []
    const laneOf = new Map<string, number>()
    for (const s of spans) {
      let lane = 0
      while (lane < laneEnds.length && laneEnds[lane] >= s.start) lane++
      laneEnds[lane] = s.end
      laneOf.set(s.e.id, lane)
    }

    // Leading blanks before day 1; trailing is left unpadded (the last week
    // just renders fewer cells, matching the previous layout).
    const cells: (number | null)[] = [
      ...Array(firstDayOfWeek).fill(null),
      ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
    ]

    const numWeeks = Math.ceil(cells.length / 7)
    const weeks: Week[] = []
    for (let w = 0; w < numWeeks; w++) {
      const weekStartCell = w * 7
      const weekEndCell = w * 7 + 6
      const banners: BannerSegment[] = []
      for (const s of spans) {
        const sCell = firstDayOfWeek + s.start - 1
        const eCell = firstDayOfWeek + s.end - 1
        if (eCell < weekStartCell || sCell > weekEndCell) continue
        const segStart = Math.max(sCell, weekStartCell)
        const segEnd = Math.min(eCell, weekEndCell)
        banners.push({
          event: s.e,
          startCol: segStart - weekStartCell,
          span: segEnd - segStart + 1,
          lane: laneOf.get(s.e.id) ?? 0,
          roundStart: segStart === sCell,
          roundEnd: segEnd === eCell,
        })
      }
      const laneCount = banners.reduce((m, b) => Math.max(m, b.lane + 1), 0)
      weeks.push({ cells: cells.slice(weekStartCell, weekStartCell + 7), banners, laneCount })
    }

    return { singleByDay, mobileByDay, weeks }
  }, [events, year, month])

  // The month accent in both themes, for .ink-on-ground / .fill-on-ground
  // (globals.css). Light mode is exactly what it always was: the accent as the
  // bar's fill with the theme's header text on it. Dark mode takes the light
  // end of the same hue - a pale bar with dark words, the pair an event chip
  // uses - because a dark accent on the dark page is a bar nobody can see the
  // edges of. deriveRamp guarantees `text` reads on `highlight`.
  const accentRamp = deriveRamp(theme.header)
  const accentFill = {
    '--fill-light': theme.header,
    '--on-fill-light': theme.headerText,
    '--fill-dark': accentRamp.highlight,
    '--on-fill-dark': accentRamp.text,
  } as React.CSSProperties
  // The today circle always carried white, whatever the month's header text.
  const todayFill = { ...accentFill, '--on-fill-light': '#ffffff' } as React.CSSProperties
  const accentInk = {
    '--ink-light': theme.header,
    '--ink-dark': accentRamp.highlight,
  } as React.CSSProperties

  const today = new Date()
  const isCurrentMonth = today.getFullYear() === year && today.getMonth() + 1 === month
  const todayDay = isCurrentMonth ? today.getDate() : -1

  function formatDate(day: number) {
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  }

  return (
    <div className="w-full">
      {/* Desktop: full 7-col grid. Gated by container width (not viewport) so
          the export PNG - which forces the wrapper to 1100px regardless of
          device - always renders this editorial layout. Each week is its own
          relative row so multi-day banners can be absolutely positioned across
          its columns. */}
      <div className="hidden @3xl:block border-2 border-foreground overflow-hidden">
        {/* Day-of-week headers */}
        <div className="grid grid-cols-7">
          {DAY_HEADERS.map((d, i) => (
            <div
              key={d}
              className={[
                'fill-on-ground py-2.5 text-center font-display text-sm font-bold',
                i < 6 ? 'border-r border-foreground' : '',
              ].join(' ')}
              style={accentFill}
            >
              {d}
            </div>
          ))}
        </div>

        {/* Week rows */}
        {weeks.map((week, wi) => (
          <div key={wi} className="relative grid grid-cols-7">
            {week.cells.map((day, di) => {
              if (day === null) {
                return (
                  <div
                    key={`empty-${wi}-${di}`}
                    className={[
                      'border-t border-foreground min-h-[115px] bg-surface',
                      di < 6 ? 'border-r border-foreground' : '',
                    ].join(' ')}
                  />
                )
              }

              const chips = singleByDay[day] ?? []
              const { visible: visibleChips, hidden: hiddenChips } = planDesktopCell(chips)
              const isToday = day === todayDay
              const dateStr = formatDate(day)
              const isClickable = isAdmin || (mobileByDay[day]?.length ?? 0) > 0

              return (
                <div
                  key={day}
                  onClick={() => isClickable && onDayClick?.(dateStr)}
                  style={{ paddingTop: `calc(${BANNER_TOP}px + ${week.laneCount} * ${LANE_H})` }}
                  className={[
                    'group relative border-t border-foreground bg-surface min-h-[115px] px-1.5 pb-1.5 flex flex-col gap-1',
                    di < 6 ? 'border-r border-foreground' : '',
                    isClickable ? 'cursor-pointer hover:bg-panel transition-colors' : '',
                  ].join(' ')}
                >
                  {/* Date number - absolute top-right so it sits clear of the
                      banner lanes reserved by paddingTop. */}
                  <span
                    data-today-circle={isToday ? 'true' : undefined}
                    className={[
                      'absolute top-1.5 right-1.5 z-10 font-sans text-xs font-semibold leading-none',
                      isToday
                        ? 'fill-on-ground rounded-full w-5 h-5 flex items-center justify-center text-[10px] font-bold'
                        : 'text-muted',
                    ].join(' ')}
                    style={isToday ? todayFill : {}}
                  >
                    {day}
                  </span>

                  {/* Single-day events - highlighter-swipe chips, shared with
                      the mobile grid and the PNG export. Capped to the cell's
                      row budget; the remainder collapses into the "+N more" line
                      below so the cell height stays uniform in the export. */}
                  {/* Wrapped and conditional so the container mounts when the
                      month's data lands and animate-chips-in runs exactly then -
                      the grid itself was already painted from date math. */}
                  {visibleChips.length > 0 && (
                    <div className="flex flex-col gap-1 animate-chips-in">
                      {visibleChips.map((e) => (
                        <EventChip
                          key={e.id}
                          title={e.title}
                          subtitle={chipSubtitle(e)}
                          icon={e.icon}
                          color={e.color}
                          tooltip={e.notes ?? e.title}
                        />
                      ))}
                    </div>
                  )}

                  {/* Overflow indicator - LIVE ONLY. data-export-hide drops it
                      from the PNG (the filter in exportCalendarToPng), because a
                      static image has no click target to reveal the rest. Live,
                      the whole cell is clickable and opens DayEventsModal, so
                      every hidden event is one tap away; the group-hover
                      darkening is the faint affordance for that. */}
                  {hiddenChips.length > 0 && (
                    <span
                      data-export-hide
                      className="mt-0.5 font-sans text-[10px] font-semibold leading-none text-muted group-hover:text-foreground transition-colors"
                    >
                      +{hiddenChips.length} more
                    </span>
                  )}

                  {/* The overflow events themselves - hidden on screen, REVEALED
                      into the export so the printed/shared calendar is complete
                      (a static image can't reveal them any other way). display is
                      toggled by the [data-export-reveal] rules in globals.css when
                      exportCalendarToPng flags the calendar root with
                      data-exporting for the duration of the capture. */}
                  {hiddenChips.length > 0 && (
                    <div data-export-reveal>
                      {hiddenChips.map((e) => (
                        <EventChip
                          key={e.id}
                          title={e.title}
                          subtitle={chipSubtitle(e)}
                          icon={e.icon}
                          color={e.color}
                          tooltip={e.notes ?? e.title}
                        />
                      ))}
                    </div>
                  )}

                  {isAdmin && chips.length === 0 && (
                    <span data-export-hide className="font-sans text-[9px] text-muted/50 mt-auto opacity-0 group-hover:opacity-100 transition-opacity">+</span>
                  )}
                </div>
              )
            })}

            {/* Multi-day banner ribbons for this week. pointer-events-none so a
                click falls through to the day cell underneath (which opens the
                day-events list including the span). */}
            {week.banners.map((b) => (
              <div
                key={`${b.event.id}-${wi}`}
                className="absolute pointer-events-none"
                style={{
                  left: `${(b.startCol / 7) * 100}%`,
                  width: `${(b.span / 7) * 100}%`,
                  top: `calc(${BANNER_TOP}px + ${b.lane} * ${LANE_H})`,
                  height: `calc(${LANE_H} - 3px)`,
                }}
              >
                <EventBanner
                  title={b.event.title}
                  color={b.event.color}
                  roundStart={b.roundStart}
                  roundEnd={b.roundEnd}
                  tooltip={b.event.notes ?? b.event.title}
                />
              </div>
            ))}
          </div>
        ))}
      </div>

      {/* Mobile: compact 7-column month grid - Google Calendar pattern. Every
          day is visible; chips show truncated titles for the church's low-
          volume context (most days have 0-1 events). A multi-day event shows as
          a chip on each day it covers. Tap any day to open the day-events sheet
          for full title + notes. Container-gated so the export PNG never falls
          back to this view.

          Structure carries the meaning here: one week is one bordered grid row,
          and a day's number and its own chips live inside the SAME cell element,
          stacked from the top. That is what makes a chip unambiguously belong to
          the date above it. The earlier flat 7-col grid pushed chips to the
          bottom of their cell (mt-auto), which left them nearer the NEXT week's
          numbers than their own - proximity read backwards. Fixing that with
          spacing alone would be a one-off tune; nesting + the week rule keeps
          the relationship true no matter how the spacing is edited later.

          Edge-to-edge: the bleed lives on the slide wrapper in CalendarShell,
          which is the element that clips (overflow-hidden); a negative margin
          here sat inside that clip and got cut off instead of widening
          anything. So this just fills whatever width it is handed. */}
      <div className="block @3xl:hidden border-b border-border">
        <div className="grid grid-cols-7">
          {DAY_LETTERS.map((letter, i) => (
            <div
              key={i}
              className="ink-on-ground text-center font-display text-[10px] font-bold uppercase tracking-[0.15em] py-2"
              style={accentInk}
            >
              {letter}
            </div>
          ))}
        </div>

        {weeks.map((week, wi) => (
          <div key={wi} className="grid grid-cols-7 border-t border-border">
            {week.cells.map((day, di) => {
              if (day === null) {
                return <div key={`empty-${wi}-${di}`} className="min-h-[92px] bg-surface" />
              }

              const dayEvents = mobileByDay[day] ?? []
              const isToday = day === todayDay
              const dateStr = formatDate(day)
              const isClickable = isAdmin || dayEvents.length > 0
              const visibleEvents = dayEvents.slice(0, 3)
              const overflow = dayEvents.length - visibleEvents.length

              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => isClickable && onDayClick?.(dateStr)}
                  disabled={!isClickable}
                  aria-label={`${day} - ${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'}`}
                  className={[
                    'min-h-[92px] pt-1.5 pb-2 flex flex-col items-stretch gap-1 bg-surface text-left',
                    // disabled:pointer-events-none - browsers do not reliably
                    // deliver pointer events through a disabled button, and
                    // most days are one. Letting the touch fall through to the
                    // week row means the month swipe (CalendarShell) starts no
                    // matter which day the finger lands on.
                    isClickable ? 'active:bg-panel transition-colors' : 'cursor-default disabled:pointer-events-none',
                  ].join(' ')}
                >
                  {/* Fixed-height number band so the today circle does not push
                      one cell's chips lower than its neighbours' in the row. */}
                  <div className="h-7 flex items-center justify-center">
                    {isToday ? (
                      <span
                        className="fill-on-ground rounded-full w-7 h-7 flex items-center justify-center text-[13px] font-bold leading-none"
                        style={todayFill}
                      >
                        {day}
                      </span>
                    ) : (
                      <span className="font-sans text-[13px] font-medium text-foreground leading-none">
                        {day}
                      </span>
                    )}
                  </div>

                  {/* Compact EventChip variant: same highlighter tint as desktop
                      but smaller and icon-less so it fits the ~50px columns.
                      Sits directly under its own date number - no mt-auto - so
                      the tighter gap is always the one to the owning day. */}
                  {visibleEvents.length > 0 && (
                    <div className="flex flex-col gap-[3px] min-w-0 animate-chips-in">
                      {visibleEvents.map((e) => (
                        <EventChip key={e.id} title={e.title} subtitle={chipSubtitle(e)} icon={e.icon} color={e.color} compact />
                      ))}
                      {overflow > 0 && (
                        <span className="font-sans text-[9px] text-muted leading-none mx-0.5 mt-0.5">
                          +{overflow} more
                        </span>
                      )}
                    </div>
                  )}
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
