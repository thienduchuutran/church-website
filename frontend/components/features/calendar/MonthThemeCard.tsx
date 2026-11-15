'use client'

import { useTranslations } from 'next-intl'
import { deriveRamp } from '@/lib/color'
import MachineTranslatedBadge from '@/components/ui/MachineTranslatedBadge'
import { CalendarYearContent } from './types'

interface MonthThemeCardProps {
  content: CalendarYearContent | null
  /** The month's active accent - the same value the headline and grid header use. */
  accent: string
  isAdmin: boolean
  /** Opens the month modal in `note` mode; the shell owns that state. */
  onEdit: () => void
}

/**
 * The YEAR's theme and memory verse, rendered between the month navigation and
 * the calendar grid - the same card on every month of that year.
 *
 * It began life month-scoped and that was wrong: the congregation picks one
 * theme and one verse for the year. Migration 000018 moved the data; this
 * component only had to change which object it reads.
 *
 * Why it sits here and not in the info strip below the grid, where the note
 * already lives: the strip is a footnote, and a footnote is the right rank for
 * logistics ("bring guests", an address) but the wrong rank for the frame the
 * rest of the month hangs on. The two split by kind rather than by table - one
 * `calendar_month_notes` row still backs both.
 *
 * Why one card rather than two: theme and verse are the same kind of content at
 * different lengths. Two separate blocks would read as two things each asking
 * for attention; one block with two zones reads as "this month's focus", which
 * is what it is.
 */
export default function MonthThemeCard({ content, accent, isAdmin, onEdit }: MonthThemeCardProps) {
  // The card's own chrome is translated; the theme and verse themselves arrive
  // already in the right language from the API. The rest of CalendarShell is
  // still hardcoded English - a pre-existing gap, tracked separately.
  const t = useTranslations('Calendar')
  const ink = accentInkOnGround(accent)

  const theme = content?.theme?.trim() ?? ''
  const verse = content?.verse_text?.trim() ?? ''
  const reference = content?.verse_reference?.trim() ?? ''
  const hasContent = theme !== '' || verse !== ''

  // A visitor sees nothing at all when the month has no theme - no empty shell,
  // matching how the info strip below hides itself rather than printing "None
  // this month" for a section that was never filled in.
  if (!hasContent) {
    if (!isAdmin) return null
    return (
      <button
        type="button"
        onClick={onEdit}
        data-export-hide
        // border-current: the dashed border and both labels take the one ink
        // colour .ink-on-ground resolves for the theme.
        className="ink-on-ground w-full mb-3 px-4 py-3 flex items-center gap-2 border-2 border-dashed border-current transition-colors hover:bg-panel/40"
        style={{ ...ink, backgroundColor: `${accent}12` }}
      >
        <span className="font-display text-base leading-none">+</span>
        <span className="font-display text-xs font-bold">
          {t('addThemeVerse')}
        </span>
      </button>
    )
  }

  return (
    <div
      className="relative mb-3 border-2 border-foreground grid grid-cols-1 @xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"
      style={{ backgroundColor: 'var(--background)' }}
    >
      {/* Theme and verse each own a cell, so the 1:2 split only exists when both
          are filled. With one of them empty the single cell spans the card and
          the divider never prints against dead space. */}
      {theme !== '' && (
        <div className={`px-4 py-3 min-w-0 ${verse !== '' ? '@xl:border-r-2 @xl:border-foreground' : ''}`}>
          <p className="ink-on-ground font-display text-[9px] font-bold tracking-widest uppercase mb-1" style={ink}>
            {t('themeLabel')}
          </p>
          <p className="font-serif text-lg @xl:text-xl font-bold leading-tight text-foreground text-balance m-0">
            {theme}
          </p>
        </div>
      )}

      {verse !== '' && (
        <div
          className={`px-4 py-3 min-w-0 ${theme !== '' ? 'border-t-2 border-foreground @xl:border-t-0' : ''}`}
        >
          <p className="ink-on-ground font-display text-[9px] font-bold tracking-widest uppercase mb-1" style={ink}>
            {t('verseLabel')}
          </p>
          {/* Plain text, not HTML - the verse never passes through sanitizeBody
              because it never contains markup. */}
          <p className="font-sans text-[13px] leading-relaxed text-muted m-0">{verse}</p>
          {reference !== '' && (
            <p className="ink-on-ground font-display text-[11.5px] font-bold tracking-wide mt-1 m-0" style={ink}>
              {reference}
            </p>
          )}
        </div>
      )}

      {/* The year row carries its own flag, so this badge answers only for the
          text beside it. The month note below the grid has a separate one. */}
      {content?.machine_translated && (
        <div className="@xl:col-span-2 px-4 pb-2 -mt-1">
          <MachineTranslatedBadge />
        </div>
      )}

      {isAdmin && (
        <button
          type="button"
          onClick={onEdit}
          data-export-hide
          aria-label={t('editThemeVerse')}
          className="absolute top-1 right-2 font-display text-[9px] text-muted/80 hover:text-foreground underline underline-offset-2 transition-colors"
        >
          {t('edit')}
        </button>
      )}
    </div>
  )
}

/**
 * The accent as small text on the page ground: both ends of its ramp, handed to
 * `.ink-on-ground` (globals.css) as custom properties so the theme picks one.
 *
 * Light end of the job: three of the twelve month accents fail WCAG AA as 9px
 * text on `--background` - April's `#BEB5FA` at 1.78:1, October's `#B25A73` at
 * 4.32:1, and any custom lavender an admin picks. `deriveRamp` already solves
 * exactly this - it walks a hex darker in 2% steps until it clears 4.5:1 - so
 * `--ink-light` is its `text` value rather than the raw accent.
 *
 * Dark end: that `text` value is always dark, because it was written for event
 * chips that supply their own light `highlight` fill to sit on. This card paints
 * straight onto the page ground, which is `#17101a` in dark mode, where dark ink
 * disappears. So `--ink-dark` is the light end of the same ramp - same hue,
 * opposite end.
 *
 * This used to be a hook reading next-themes' resolvedTheme. CSS does the same
 * job without painting the light ink first and correcting it after hydration,
 * and it is the mechanism the rest of the calendar now shares.
 */
function accentInkOnGround(accent: string): React.CSSProperties {
  const ramp = deriveRamp(accent)
  return { '--ink-light': ramp.text, '--ink-dark': ramp.highlight } as React.CSSProperties
}
