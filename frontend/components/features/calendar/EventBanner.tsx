import { resolveColor } from './types'

interface EventBannerProps {
  title: string
  color: string
  // Round only the true ends of the span. A segment that continues into the
  // next week leaves its inner end square so the run reads as continuous.
  roundStart: boolean
  roundEnd: boolean
  tooltip?: string
}

// A multi-day event ribbon: a solid category-colored bar spanning the days it
// covers, like the banner events on the hand-made paper calendars ("Youth Camp
// May 22-25"). One segment is rendered per week row by CalendarGrid. In light
// mode the bar uses the category's dark text color as its fill with white text
// so every category reads as a bold ribbon. In dark mode that dark fill sinks
// into the dark cell - a black ribbon measured 1.04:1 against it, leaving white
// words floating on nothing - so the bar flips to the pair a chip uses: the
// light `highlight` fill with the dark `text` color on it.
export default function EventBanner({ title, color, roundStart, roundEnd, tooltip }: EventBannerProps) {
  // colors.text doubles as the light-mode fill, and it is guaranteed to clear
  // WCAG AA against the white text on it - see deriveRamp in lib/color.ts. The
  // theme picks between the two pairs in CSS (.fill-on-ground in globals.css),
  // which keeps this a server component with no theme hook.
  const colors = resolveColor(color)
  const fill = {
    '--fill-light': colors.text,
    '--on-fill-light': '#ffffff',
    '--fill-dark': colors.highlight,
    '--on-fill-dark': colors.text,
  } as React.CSSProperties
  return (
    <div
      title={tooltip ?? title}
      className={[
        'fill-on-ground flex h-full items-center justify-center px-2 font-display text-[11px] font-bold leading-none truncate',
        roundStart ? 'rounded-l-[5px] ml-[2px]' : '',
        roundEnd ? 'rounded-r-[5px] mr-[2px]' : '',
      ].join(' ')}
      style={fill}
    >
      {/* data-export-wrap: one clipped line on screen, where the tooltip and
          the day modal carry the rest - but the PNG has neither, so the export
          wraps this to full lines inside a taller lane (globals.css). */}
      <span data-export-wrap className="truncate text-center leading-tight">{title}</span>
    </div>
  )
}
