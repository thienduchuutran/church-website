# docs/agents/frontend.md - Next.js Frontend Reference

## Framework
Next.js with the App Router (`/app` directory). React Server Components where possible, client components only when interactivity requires it.

## Styling
Tailwind CSS. No inline styles. No separate CSS files unless absolutely necessary.

**Design tokens and voice:** See repo-root **`DESIGN.md`** (human + machine-readable frontmatter) and **`DESIGN.json`** (sidecar: shadows, motion, component snippets). Canonical CSS variables live in **`frontend/app/globals.css`** (`:root` and dark `prefers-color-scheme` overrides). The palette is the VGOMNE logo verbatim (`--primary` deep magenta, `--primary-light` its darker hover, `--secondary` rose, `--accent` mid magenta, `--panel` lavender 35%, `--panel-strong` the logo lavender, `--background` lavender 10%, `--foreground` plum ink, `--muted` mauve); never add a hex literal in a component - reach for a token or `var(--token)` in an inline style, and derive tints with `color-mix()`. **Type roles** are the un-layered utilities in `globals.css` (`.t-display .t-title .t-section .t-card .t-body .t-meta`): compose those instead of hand-typing sizes, and set prose in `.t-body` (deep plum on the field, add `text-muted` on a white card - nothing on the site is black). Fonts: `font-heading` (Baloo 2) for headings, numerals and the calendar masthead, `font-sans` (Nunito) for prose and UI; `font-body`, `font-marker`, `font-serif` and `font-display` are aliases onto those two. Every font must have a Vietnamese subset and soft rounded curves - the owner reads grotesques and crisp geometrics as the AI-default look, and rejected a sharp pairing as well.

**Card elevation:** cards rest on a shadow and rise on hover. Apply the shared **`.card-lift`** (interactive cards) or **`.card-rest`** (static panels) class from `globals.css` - never a hardcoded `shadow-*` utility. Non-card surfaces (alerts, section blocks, empty states) stay flat. Full rules in `docs/components.md` → "Card elevation" and `DESIGN.md` → "Elevation".

**Form inputs and iOS zoom:** iOS Safari force-zooms the page when a focused input/select/textarea/contenteditable computes < 16px font-size. A global guard in `globals.css` ("iOS input-zoom guard") floors all editable controls at 16px on touch/phone screens - new forms are covered automatically, no per-component fix needed. Do NOT remove that rule, move it inside an `@layer`, or "fix" zoom by adding `user-scalable=no` / `maximumScale` to the viewport (accessibility violation). `text-sm` on inputs is fine for desktop; the guard overrides it on mobile.

---

## Folder structure
```
frontend/
├── app/
│   ├── globals.css                     ← Tailwind CSS entry point (lives at the root, imported by [locale]/layout.tsx)
│   ├── favicon.ico                     ← Browser-tab icon (16/32/48 px), the church logo. All three icon files are resized copies of public/logo.jpg; Next.js adds the <link> tags for them by file name, so nothing in layout.tsx refers to them. The PNGs inside the .ico must be RGBA or the build fails with "The PNG is not in RGBA format".
│   ├── icon.png                        ← 192 px tab icon for high-density screens
│   ├── apple-icon.png                  ← 180 px iOS home-screen icon (opaque - iOS paints transparency black)
│   └── [locale]/                       ← Every page lives here. Locale is "en" | "vi", resolved by next-intl middleware.
│       ├── layout.tsx                  ← The de-facto root layout: <html>, <body>, fonts (Baloo 2 headings + calendar masthead, Nunito prose + UI - both with the vietnamese subset), NextIntlClientProvider, Navbar, SiteFooter.
│       ├── page.tsx                    ← Homepage
│       ├── events/page.tsx
│       ├── announcements/page.tsx
│       ├── gallery/page.tsx
│       ├── resources/page.tsx
│       ├── about/page.tsx              ← Fetches from GET /api/v1/pages/about; falls back to defaults
│       ├── connect/page.tsx            ← Fetches from GET /api/v1/pages/connect; falls back to defaults
│       ├── calendar/page.tsx           ← Interactive calendar
│       └── admin/
│           ├── page.tsx                ← Admin dashboard (lists all posts, edit/delete, edit pages, link to translation review)
│           ├── [section]/page.tsx      ← Post creation form per section
│           ├── pages/[slug]/page.tsx   ← Auth gate + dispatch: about → PageBlockEditor, connect → SectionsEditor (same file)
│           ├── translations/page.tsx   ← AI translation review panel (Phase 5)
│           └── analytics/page.tsx      ← Admin analytics dashboard: one date range, KPI tiles, en/vi trend, hour heatmap, breakdowns, content + pipeline tables
├── i18n/
│   ├── routing.ts                      ← defineRouting() + createNavigation() - locale list, default, locale-aware Link/useRouter/usePathname
│   └── request.ts                      ← getRequestConfig - resolves locale + lazy-imports messages JSON
├── messages/
│   ├── en.json                         ← English UI strings (source of truth)
│   └── vi.json                         ← Vietnamese UI strings. Namespaces: Common, Language, Nav, Home, Pages, Post, Footer. Every public string goes through one of these - pages never mix languages
├── proxy.ts                       ← next-intl middleware: detects locale, rewrites/redirects, sets NEXT_LOCALE cookie
├── components/
│   ├── ui/                             ← Reusable primitives, no business logic
│   │   ├── Button.tsx
│   │   ├── Input.tsx
│   │   ├── ConfirmDialog.tsx           ← Destructive-action confirmation, on ModalShell. Summoned via useConfirm()
│   │   ├── EmptyState.tsx              ← "Nothing here yet" panel (bg-panel + .t-card line + hint). Never a dashed box
│   │   ├── SectionHeader.tsx           ← Magenta .t-section heading on the lavender .section-ribbon + optional link
│   │   ├── SiteFooter.tsx              ← Magenta closing band (server component; reads the service line via lib/connect-summary)
│   │   ├── Modal.tsx
│   │   ├── ModalShell.tsx              ← Animated sheet: portal, backdrop blur, Escape/click-out, size 'md' | 'sm'
│   │   ├── Navbar.tsx
│   │   ├── PageTransition.tsx          ← Fade-in wrapper; used in layout.tsx
│   │   └── SocialIconBar.tsx           ← Social follow icons; reused in Navbar (desktop) + footer
│   └── features/                       ← Feature-specific, may contain business logic
│       ├── posts/
│       │   ├── PostCard.tsx            ← The "Facebook-style" post card
│       │   ├── PostFeed.tsx            ← List of PostCards (stagger-children) with EmptyState fallback
│       │   ├── EventRow.tsx            ← Compact homepage event row: panel date block + title + one body line, links to /events#post-{id}
│       │   ├── PastEventsCarousel.tsx  ← Swipeable strip of past events (homepage + /events)
│       │   └── ReactionBar.tsx         ← 👍 ❤️ 🙏 😂 row on each card
│       ├── pages/
│       │   └── PageBlocks.tsx          ← Block registry renderer for prose pages; skips unknown block types
│       ├── gallery/
│       │   ├── AlbumGrid.tsx           ← Grid of albums
│       │   ├── AlbumPhotosManager.tsx  ← Inside an album's editor: its photos with Remove, and Add photos (opens BulkUploader on the album)
│       │   ├── BulkUploader.tsx        ← Gallery uploader: header check, copies made in the browser, direct PUT to R2 with real progress, confirm. Every refused file listed with its reason
│       │   ├── AlbumViewer.tsx         ← Full-screen PhotoSwipe viewer for one album. Opens on tap; never preloads the album (see known-quirks)
│       │   └── RecentMoments.tsx       ← Homepage photo strip: arch-topped frames of the newest album images, snap-scroll, links to /gallery
│       ├── admin/
│           ├── AdminControls.tsx        ← Per-post pencil/trash buttons
│           ├── AdminFeedActions.tsx
│           ├── AdminNav.tsx
│           ├── CreatePostForm.tsx       ← Wraps PostFormFields, POSTs new posts
│           ├── DiscordComposerNote.tsx  ← Create-only: "posts to #channel as <you>" + @everyone opt-in
│           ├── DiscordLinkCard.tsx      ← Dashboard card: one-time Discord OAuth link
│           ├── EditPostForm.tsx         ← Wraps PostFormFields, PATCHes existing posts
│           ├── EditPostModal.tsx        ← Modal chrome + portal hosting EditPostForm
│           ├── EventArchiveButton.tsx   ← Admin "Move to Past/Upcoming" toggle on event cards
│           ├── PageBlockEditor.tsx      ← Block builder for prose pages: add/remove/reorder sections + lite rich text
│           └── PostFormFields.tsx       ← Presentational inputs shared by Create/Edit
│       ├── analytics/
│       │   ├── TrackerMount.tsx        ← The one client island that drives page_view/page_leave; mounted once in layout.tsx
│       │   ├── ReadTracker.tsx         ← Invisible sentinel inside PostCard: post_read after 2 s on screen
│       │   ├── DateRangePicker.tsx     ← Preset pills + custom dates; the single filter row above every chart
│       │   ├── StatTile.tsx            ← Label / value / delta vs previous period
│       │   ├── TrendChart.tsx          ← Recharts area chart, <= 2 series, table twin behind a toggle
│       │   ├── HourHeatmap.tsx         ← Day-of-week x hour grid, one-hue ramp (--viz-1), table twin
│       │   ├── BreakdownTable.tsx      ← Top-N rows with share bar
│       │   ├── ContentTable.tsx        ← Per-post reads + reactions
│       │   ├── PipelinePanel.tsx       ← Translation quality + content velocity
│       │   ├── RequestsTable.tsx       ← Backend p50/p95/error rate per route
│       │   ├── AudienceToggle.tsx      ← "Who to count": Visitors / Admins / Everyone pills; scopes every panel
│       │   ├── SectionTitle.tsx        ← Card heading + the "i" InfoTip; every panel uses it
│       │   ├── copy.ts                 ← EVERY dashboard label and plain-language explanation; change wording here, never in a component
│       │   └── format.ts               ← compact/percent/duration/date helpers shared by the above
│       └── assistant/
│           ├── ChatBox.tsx             ← Floating AI assistant widget
│           ├── ChatMessage.tsx         ← Renders user/assistant chat bubbles
│           └── TypingIndicator.tsx     ← Animated thinking indicator for the helper
│   └── editor/                          ← Tiptap rich-text editor, shared by posts and page blocks
│       ├── RichBodyEditor.tsx           ← The editor. `variant="full"` = post composer, `variant="lite"` = page section
│       ├── RichContent.tsx              ← Read-only renderer; re-sanitizes on every render
│       ├── StatusBar.tsx                ← Word/char count (full only)
│       ├── constants.ts                 ← CALLOUT_VARIANTS, isTouchDevice
│       ├── extensions/
│       │   ├── CalloutBlock.tsx         ← Church callout node (full only)
│       │   └── Indent.ts                ← Paragraph/heading indent attribute → margin-left; Mod-] / Mod-[
│       ├── menus/                       ← SlashMenu, EmojiMenu (full only)
│       └── toolbar/                     ← PersistentToolbar (variant-aware), BubbleToolbar (full only)
├── lib/
│   ├── album-slides.ts                 ← Gallery viewer slide sizes without downloading photos: stored size, tapped cover, or a screen-sized stand-in swapped on load. Also albumsWithPhotos. Pure, `npm run test:album-slides`
│   ├── api.ts                          ← Generic fetch wrappers (apiGet/Post/Patch/Delete)
│   ├── exif-gps.ts                     ← stripLocation: removes GPS from an original (JPEG: empties the GPS block in place, keeps rotation and dates; PNG/WebP: drops EXIF/XMP). `npm run test:exif-gps`
│   ├── fresh-token.ts                  ← freshToken(): the login token read at request time, so long upload batches never send a stale one
│   ├── gallery-upload.ts               ← preparePhoto (copies + location stripped) and sendPhoto (presign, 3 PUTs with progress, confirm); network steps injected. `npm run test:gallery-upload`
│   ├── image-copies.ts                 ← makeCopies: 2,048 px display + 640 px thumbnail JPEGs and the placeholder colour, from one decode. `npm run test:image-copies`
│   ├── image-header.ts                 ← readFileHeader: a photo's size and EXIF rotation from its first bytes, never decoding it. `npm run test:image-header`
│   ├── upload-limits.ts                ← checkPhoto: the uploader's type/size/pixel rules (50 MP phone, 250 MP computer) with readable reasons. `npm run test:upload-limits`
│   ├── analytics.ts                    ← Cookie-free tracker: Tracker class (queue, batch, retry+persist, session id, returning flag, visible-time) + browser shell (getTracker/track/flushNow). `npm run test:analytics`
│   ├── analytics-api.ts                ← Typed wrappers for GET /admin/analytics/* + DateRange presets
│   ├── auth.tsx                        ← AuthProvider/useAuth: session, isAdmin, loading, plus a display-only `hint` from sessionStorage so the navbar draws the right account control on the first paint after a language-switch reload
│   ├── auth.tsx                        ← Supabase auth context + useAuth hook
│   ├── calendar.ts                     ← Calendar API service (getMonth takes optional locale; event-type + palette CRUD)
│   ├── month-cache.ts                  ← MonthCache: the calendar's stale-while-revalidate month store, keyed year-month-locale-admin; pure, `npm run test:month-cache`
│   ├── use-month-cache.ts              ← React hook over one shared MonthCache (read/load/prefetch/patch/invalidateAll); CalendarShell derives its month data from it
│   ├── connect-summary.ts              ← getConnectSummary(locale): service line + address from the Connect page sections; "TODO..." placeholders count as unset. Feeds the hero and SiteFooter
│   ├── color.ts                        ← Custom-color math: deriveRamp/contrastRatio/normalizeHexInput. Expands one admin hex into the 4-value ramp the calendar paints with, guaranteeing WCAG AA on BOTH contrast pairs (see below)
│   ├── discord.ts                      ← Discord link API (getDiscordStatus / getDiscordLinkUrl)
│   ├── events.ts                       ← partitionEvents/isUpcoming/canUnarchive (Upcoming vs Past sectioning)
│   ├── confirm.tsx                     ← ConfirmProvider + useConfirm() promise dialog. NEVER use window.confirm/alert/prompt
│   ├── edit-modal.tsx                  ← EditModalProvider + useEditModal hook (in-place edit)
│   ├── pages.ts                        ← Page-content API service. Typed { sections, blocks, machine_translated } response; replacePageBlocks is a FULL replace (absent blocks are deleted server-side)
│   ├── event-time.ts                   ← formatEventTime: a calendar start_time ("19:00") as "7:00 PM" (en) / "19:00" (vi); formats in UTC so no zone shifts it. `npm run test:event-time`
│   ├── places.ts                       ← groupEventsByPlace: the calendar's Locations strip, one row per VENUE not per event. A plain group-by on event.place.id - all address matching lives server-side (see below). `npm run test:places`
│   ├── post-types.ts                   ← Form state types, payload mapper, type-config tables
│   ├── posts.ts                        ← Post API service (list/get takes optional locale)
│   ├── posts.ts                        ← Post API service (list/get/create/update/delete)
│   ├── assistant.ts                    ← AI Assistant API service (chat endpoint)
│   ├── social.ts                       ← SOCIAL_LINKS constant (YouTube/Facebook/Instagram URLs)
│   ├── supabase.ts                     ← Supabase client (auth + direct public reads)
│   ├── translations.ts                 ← Admin translation review API (list/approve/retranslate/retranslate-all/cleanup-orphans)
│   └── uploads.ts                      ← Editor inline-image upload (uploadEditorImage → POST /uploads/image, returns permanent R2 URL)
├── public/
├── .env.local
└── next.config.ts
```

---

## Component conventions

- **Server Component by default.** Only add `"use client"` at the top when the component needs `useState`, `useEffect`, event handlers, or browser APIs.
- **One component per file.** File name = component name, PascalCase.
- **Props** should be destructured in the function signature.
- **No prop drilling beyond 2 levels.** If a value is needed 3+ levels deep, use React Context or fetch it at the point of use.

---

## i18n routing (next-intl)

Locale is a first-class segment in the URL: `/about` (English, default) or `/vi/about` (Vietnamese). The `localePrefix: 'as-needed'` setting in `i18n/routing.ts` keeps English URLs unprefixed so the canonical URL for SEO stays clean.

**Always import `Link`, `useRouter`, `usePathname` from `@/i18n/routing`** - never from `next/link` or `next/navigation`. The locale-aware versions auto-prefix the current locale onto every URL, so internal navigation stays inside whichever language the user picked without each call site having to remember.

| Source | When |
|---|---|
| `import { Link } from '@/i18n/routing'` | Internal navigation. The Link will prefix `/vi` automatically when the user is on Vietnamese. |
| `import { useRouter } from '@/i18n/routing'` | Programmatic navigation: `router.push('/admin')` keeps locale; `router.push('/admin', { locale: 'vi' })` forces a specific locale. |
| `import { usePathname } from '@/i18n/routing'` | Reading the pathname without the locale prefix. `/vi/events` returns as `/events` - matches what you wrote in `<Link href>`. |
| `import { useLocale } from 'next-intl'` | Client components that need the current locale string (e.g. to pass to a backend API call). |
| `import { getLocale } from 'next-intl/server'` | Server components / data fetchers. |
| `import { useTranslations } from 'next-intl'` | Read a message-bundle string. Works in both server and client components. Server components may also use the async `getTranslations` from `next-intl/server`. |

### Locale-aware fetching

Every resource service in `lib/` accepts an optional `locale` parameter:

- `listPosts({ locale })`, `getPost(id, locale)` → adds `?locale=vi` to `/posts` calls.
- `getMonth(year, month, accessToken?, locale?)` → adds `?locale=vi` to `/calendar` calls.
- `getPageContent(slug, locale)` (in `lib/pages.ts`) → adds `?locale=vi` to `/pages/:slug` calls.

**Rule:** the distinction is **display surface vs. edit surface**, never admin vs. visitor.

- **Display surfaces always pass the locale the viewer picked**, resolved via `getLocale()` (server) or `useLocale()` (client). This includes admins. A language toggle means "show me the site in this language" for everybody - an admin on `/vi/calendar` sees the same Vietnamese chips the congregation sees.
- **Edit surfaces must pre-fill the authored source**, because their Save writes straight back to the source column. Pre-filling a translation means the first save silently overwrites the source with a machine translation, and the worker then re-translates that language into itself.

> "The source" means English for posts and pages, but since migration `000013` a calendar record's source is whatever language the admin wrote it in (`source_locale`). Do not assume English anywhere in the calendar - read `source_locale`.

Two ways to satisfy the second rule, and which one a surface uses depends on whether it's *also* a display surface:

| Surface | Approach |
|---|---|
| Admin dashboard, edit modal, page editor (`listPosts`, `getPost`, `getPageContent`) | Omit the locale entirely. These pages exist to edit; there is no display copy to be localized, so the source can live in the display field itself. |
| `/calendar` (`getMonth`) | Pass the locale **and** send the admin token. The response then carries `title_source` / `notes_source` / `content_source` next to the translated `title` / `notes` / `content`, and `EventModal` pre-fills from the `_source` variants. |

### The calendar declares no language on write

`EventModal` has no language selector and sends no `source_locale` or `ui_locale`. The backend detects the language from the submitted text on every save (majority of words wins - see `docs/agents/backend.md`). Do not add a client-side language field: the UI locale is deliberately not an input, because what the panel is displaying says nothing about what the admin is typing.

An edit re-detects from the patched text, so rewriting an English event in Vietnamese moves it to the Vietnamese side by itself.

The calendar needs the second approach because it's one page doing both jobs - a public month view with admin edit affordances layered on it. The `_source` fields are stripped for non-admins in `handler/calendar.go`, in the same block that strips `private_address`.

**Never gate a request locale on `isAdmin`.** It reads `false` until `/auth/me` answers, so "not an admin" and "don't know yet" are indistinguishable, and a locale switch is a hard navigation that wipes the `authSnapshot` in `lib/auth.tsx` - meaning every switch starts from the wrong answer. A component that does this fetches one language, paints it, then refetches the other. See the flash entry in `known-quirks.md`. Derive the locale from the route, and let the token control which *fields* come back rather than which *language*.

### Recurring events: the scope prompt is never skipped

An event carrying `series_id` repeats. Editing or deleting one **must** ask
which occurrences the change applies to - `EventModal.askScope` puts the
question through `useChoose()`, the multi-answer sibling of `useConfirm()` added
for this, which renders on the same `ConfirmDialog`/`ModalShell` as every other
prompt rather than introducing a second dialog.

Three rules that are easy to break:

- **Dismissing the prompt cancels the write.** It does not fall back to "just
  this one". The admin was mid-decision and choosing for them is the exact
  failure the prompt exists to prevent - the backend agrees and answers a
  missing `?scope=` with a 400.
- **`scope` is a required argument** on `updateEvent` and `deleteEvent` in
  `lib/calendar.ts`, not an option with a default. A one-off event passes
  `'occurrence'` explicitly and shows no dialog.
- **Recurrence is editable, but only series-wide.** `RecurrenceField` renders in
  both create and edit mode (single-day events only). When the rule changes,
  `EventModal` shows a plain danger confirmation instead of the three-way scope
  prompt - the backend accepts a rule change only with `scope=series`, so
  offering "this event" would be offering an answer that cannot work.
- **i18n on the calendar page is partial, on purpose.** `messages/*.json` has a `Calendar` namespace covering `MonthThemeCard`'s chrome only. The rest of `CalendarShell` ("Today", "Birthdays", "Bible Study", "Notes", "Locations", "None this month.") is still hardcoded English on both locales - a pre-existing gap, not introduced here. New calendar strings go through the namespace; finishing the shell is its own task.

- **The month's theme and verse live above the grid; the note stays below it.** `MonthThemeCard` renders between the month navigation and the grid; the info strip's Notes column keeps the freeform `content`. They split by rank, not by table - one `calendar_month_notes` row backs both. A footnote is the right rank for logistics and the wrong rank for the frame the month hangs on.

- **Accent-coloured text goes through `deriveRamp`, never the raw accent.** Three of the twelve `MONTH_THEMES` accents fail WCAG AA as 9px text on `--background` (April `#BEB5FA` at 1.78:1, October `#B25A73` at 4.32:1, plus any light custom accent). `deriveRamp(accent).text` walks the hex darker until it clears 4.5:1. One wrinkle: that value is always *dark*, because `deriveRamp` was written for event chips that supply their own light fill - a component painting onto the page ground must take `ramp.highlight` instead in dark mode, or the text vanishes. Do not write a theme check for this: set `--ink-light` / `--ink-dark` inline and add the `.ink-on-ground` class (or `.fill-on-ground` with `--fill-*` / `--on-fill-*` for a solid bar that carries text) and `globals.css` picks the pair. The month title, strip labels, theme card, weekday bar, today circle and multi-day ribbons all do. The 64px month headline keeps the raw accent in **light** mode only (a hero treatment, not body text); in dark mode it takes `highlight` like everything else - November's `#5D1841` was 1.38:1 on the dark card. Full table in `docs/components.md` -> "Calendar colours in dark mode".
- **The calendar PNG is one typeface, the live page is two.** `[data-exporting] *` forces Nunito for the capture; on the page the month title and theme stay Baloo 2 like every other heading. Owner's choice (2026-11-15) - do not "fix" the live masthead to match.

- **The "running out" warning lives on the admin dashboard, not the calendar.**
  `RepeatingEventsNotice` renders nothing unless a series is within twelve
  months of its last date, which is why it sits above Edit Pages rather than
  buried: it is the only time-sensitive thing on that page and it is absent the
  rest of the time. The extend button needs no confirmation because extending
  only ever appends future dates - the one write in this feature that cannot
  destroy anything. It uses amber rather than the brand magenta on purpose:
  magenta means "press this" everywhere else on the site, and a magenta warning
  would make "needs attention" and "here is the button" look identical.
- **`RecurrenceField` builds RRULE strings, never dates.** Which dates a rule
  produces is decided once, server-side in `service/rrule.go`. The component may
  submit a rule the server rejects; it can never write one that renders wrong
  dates. Seed it from the SERIES ANCHOR's `recurrence_rule` - a generated
  sibling carries none and would otherwise show "does not repeat" for an event
  that plainly does.
- **Monthly can name several weeks** ("1st and 3rd Thursday") through
  `MonthlyWeekdayRow` in the Custom panel. The event's own week is locked on.
  See `docs/components.md` -> `EventModal` -> "Repeats - several weeks of the month".
- **Times are formatted in one place.** `start_time` arrives as `"HH:MM"`;
  render it only through `formatEventTime(startTime, locale)` in
  `lib/event-time.ts`, never by slicing the string. It formats in UTC on purpose
  so a visitor's own time zone can never shift a Saugus wall-clock time.

The grid, the birthdays strip, `laneOf` and the PNG export needed **no changes**
at all: a generated occurrence is a real row with its own id and date, so
`key={e.id}` stays correct. That was the point of storing rows instead of a rule
(`DECISIONS.md`, 2026-09-14) - a design where occurrences were computed at read
time would have forced a composite key through five separate render surfaces.

---

### Calendar colors: `resolveColor` is the only entry point

A calendar event's `color` is **either** a named palette key (`'rose'`) **or** an admin's custom hex (`'#2E7D9A'`). Every renderer must go through `resolveColor(color)` from `components/features/calendar/types.ts`, which hides that difference and always returns the same `{ dot, text, bg, highlight }` shape.

**Never write `COLOR_MAP[event.color]` again.** That lookup silently falls back to slate for any custom hex, so the color would render correctly in the grid and wrong in, say, the birthdays sidebar strip. The one legitimate remaining `COLOR_MAP` use is `CalendarShell`'s static legend, which lists fixed built-in keys rather than event data.

Named keys return their hand-tuned values. A hex is expanded by `deriveRamp` in `lib/color.ts`, and the derivation is **two-sided on purpose**:

| Renderer | Fill | Text on it | Constraint |
|---|---|---|---|
| `EventChip` (single day) | `highlight` | `text` | `text` vs `highlight` ≥ 4.5:1 |
| `EventBanner` (multi-day) | `text` | white | `text` vs white ≥ 4.5:1 |

`deriveRamp` walks the text lightness darker until **both** hold. A fixed darkening step is not enough - yellow and cyan are far brighter at a given HSL lightness than blue or red, which is exactly the case `lib/__tests__/color.test.ts` sweeps (127 samples around the hue circle plus the known-hard hexes). Run it with `npm run test:color`; it uses Node's built-in runner with native TypeScript stripping, so there is no test dependency to install.

`dot` is never adjusted - it is the admin's exact choice, so the picker swatch matches what they picked.

The PNG export needs no involvement in any of this: `exportCalendarToPng` runs `html-to-image` over the live DOM, so whatever renders on screen is already in the export.

### The Locations strip is a list of places, not events

`CalendarShell`'s Locations strip renders **one row per venue**: `Church - 101 Main St, Saugus, MA 01906`. It used to map 1:1 over every event carrying an address, so eleven events at the church printed the church eleven times - and because the strip is deliberately *not* `data-export-hide`, that repetition landed in the shared PNG. The paper calendar it imitates names each place once.

**Do not add address matching here.** `lib/places.ts` groups on `event.place.id` and nothing else. Places are keyed server-side by the *normalized* address (migration `000014`, `model.NormalizeAddressKey`), so two events typed as `101 Main St, Saugus MA 01906` and `101 main street, saugus, massachusetts` already arrive with the same place id. All the fuzzy matching - abbreviations, ZIPs, diacritics, the `Ct` = Court vs Connecticut ambiguity - lives in one tested Go function. A second implementation in TypeScript would silently drift from it.

Two consequences worth knowing:

- **An event saved before `000014` has an address but no place.** It falls back to grouping on the trimmed lowercase address, so it still prints, but it will **not** merge into a resolved place at the same address - one key is a place id, the other is an address string. Printing both rows is the honest outcome and it fixes itself the moment the old event is saved.
- **The day and event title are gone from the row.** Both are already in the grid directly above. That removed the unambiguous click target, so a row is click-to-edit only when it stands for exactly one event; a row standing for several is edited from the grid instead. No usage count is rendered - `event_count` exists only so the server can order the form's suggestions most-used first.

`hiddenFromPublic` on a group is true only when **no** event at that place is public. `address_public` is per event, but one row now stands for several, and if any one of them is public the address does appear on the public site.

Run `npm run test:places` - same Node built-in runner as the color tests.

The middleware in `frontend/proxy.ts` handles all locale detection. It checks (in order): the URL prefix, the `NEXT_LOCALE` cookie, and the `Accept-Language` header. The cookie persistence means once a visitor picks Vietnamese via the language switcher, they stay there on subsequent pageloads.

The switcher itself is `components/ui/LanguageSwitcher.tsx`, mounted in the Navbar's right cluster. See `docs/components.md` → "LanguageSwitcher" for design and responsive behavior.

Adding a new locale:
1. Add the code (e.g. `'es'`) to `locales` in `i18n/routing.ts`.
2. Create `messages/es.json` mirroring the English keys.
3. Add a system prompt row to Supabase `system_prompts` for the new locale (key like `es_translation`).
4. Add the code to the backend's `SUPPORTED_LOCALES` env var on Render.

---

## Data fetching

**Supabase is auth-only from the frontend's perspective.** All application data - posts, images, page content, calendar, reactions - is reached through the Go backend on Render. Internally the Go backend talks to Supabase Postgres (same Supabase project that handles auth, but a different surface), but the frontend must **never** call `supabase.from(...)` for app data; doing so bypasses the backend's validation, rate-limiting, and presigned-URL generation, and historically caused a split-brain outage. See `docs/agents/known-quirks.md` → "Posts created on production don't show up in the UI" for the canonical example.

### Two layers

- **`lib/api.ts`** - generic transport wrappers. Knows about `NEXT_PUBLIC_API_URL`, JSON encoding, Bearer-token headers, and `ApiError`. It does **not** know about any specific resource. Functions: `apiGet`, `apiGetCached`, `apiPost`, `apiPatch`, `apiPut`, `apiDelete`, `apiPostAnon`, `apiDeleteAnon`.
- **Resource services** (e.g. `lib/posts.ts`) - typed, resource-specific functions built on top of `lib/api.ts`. Components import these, **not** the generic wrappers, when working with a known resource. This way `/api/v1/posts` is referenced in exactly one file: when the URL or response shape changes you fix it once.

### `lib/posts.ts`

| Function | HTTP | When to use |
|---|---|---|
| `listPosts({ type?, limit? })` | `GET /posts` | Client components that must be fresh (admin dashboard) |
| `listPostsCached({ type?, limit? }, revalidate)` | `GET /posts` | Server-rendered public pages (homepage, events, announcements) |
| `getPost(id)` | `GET /posts/{id}` | Pre-filling the edit modal |
| `createPost(payload, token)` | `POST /posts` | `CreatePostForm` |
| `updatePost(id, payload, token)` | `PATCH /posts/{id}` | `EditPostForm` |
| `deletePost(id, token)` | `DELETE /posts/{id}` | `AdminControls` |
| `setPostArchived(id, archived, token)` | `PATCH /posts/{id}/archive` | `EventArchiveButton` |

```ts
// Server component - cached for 60s
import { listPostsCached } from '@/lib/posts'
const posts = await listPostsCached({ type: 'announcement' }, 60)

// Client component - always hits the network
import { listPosts } from '@/lib/posts'
const posts = await listPosts({ type: filter ?? undefined, limit: 100 })

// Admin write
import { createPost } from '@/lib/posts'
await createPost(payload, session.access_token)
```

### When to use raw `lib/api.ts`

For resources that don't yet have a service module (reactions, pages, gallery uploads), call the generic wrappers directly:

```ts
import { apiGet, apiPostAnon } from '@/lib/api'
const summary = await apiGet(`/api/v1/reactions/${postId}?fingerprint=${fp}`)
```

When a resource grows beyond two or three call sites, extract a `lib/<resource>.ts` service the same way `lib/posts.ts` works.

---

## Pages overview

| Page | Route | Data source |
|------|-------|-------------|
| Homepage | `/` | Go backend - `apiGetCached('/api/v1/posts?type=announcement&limit=3', 60)` + `apiGetCached('/api/v1/posts?type=event&limit=20', 60)`; events filtered/sorted client-side to the next 2 upcoming. **PRODUCT** hero (`bg-hero-bg`, radial rose glow, rose-to-magenta bottom rule, dual CTAs); Playfair + rose (`text-secondary`) eyebrow/italic phrase; section `h2` Playfair 600. |
| Events | `/events` | Go backend - `apiGetCached('/api/v1/posts?type=event', 60)` |
| Announcements | `/announcements` | Go backend - `apiGetCached('/api/v1/posts?type=announcement', 60)` |
| Gallery | `/gallery` | Go backend - `GET /api/v1/posts?type=gallery_album` (response includes presigned `images[*].storage_url`) |
| Resources | `/resources` | Go backend - `GET /api/v1/posts?type=bible_study` and `?type=playlist` |
| About | `/about` | Go backend - `GET /api/v1/pages/about` (falls back to hardcoded defaults) |
| Connect | `/connect` | Go backend - `GET /api/v1/pages/connect` (falls back to hardcoded defaults) |
| Admin dashboard | `/admin` | Go backend - `apiGet('/api/v1/posts?limit=100')` (client component, requires Google login) |
| Admin editor | `/admin/[section]` | Go backend (POST/PATCH) |
| Page editor | `/admin/pages/[slug]` | Go backend - `GET` + `PUT /api/v1/pages/:slug` (admin only) |

---

## PostCard component
The "Facebook-style" card used everywhere. Props:
- `post` - full Post object (title, body, event_date, external_link, images, reactions)
- `showReactions` - boolean, defaults true (pass false in admin view)

Anatomy: date badge → title → body text → optional image(s) → optional link button → ReactionBar.

---

## Environment variables

For local development, `frontend/.env.local` (gitignored):
```
NEXT_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=...                              # safe to expose, RLS enforces permissions
NEXT_PUBLIC_API_URL=http://localhost:8080                      # local Go backend
NEXT_PUBLIC_ANALYTICS_DISABLED=1                               # optional: silence the first-party tracker while developing
```

For production, the same three vars live in **Vercel dashboard → Settings → Environment Variables** with the production values:
```
NEXT_PUBLIC_API_URL=https://church-website-ff5w.onrender.com   # Render-hosted Go backend
```

Never put the Supabase service role key in the frontend. Never.

---

## Analytics tracking (first-party, cookie-free)

`lib/analytics.ts` + `components/features/analytics/TrackerMount.tsx`. Backend side and the privacy model: `docs/agents/backend.md` -> "Analytics". Rules that matter when touching the frontend:

- **Never set a cookie or store an identifier for analytics.** The only things in storage are a session id in `sessionStorage` (renewed after 30 idle minutes), a last-visit date in `localStorage` (what the `returning` flag is computed from), and a retry queue of failed batches. The reactions fingerprint in `localStorage` is deliberately NOT reused - a stable per-browser id is a tracking cookie in all but name.
- **Adding an event** = one `track('<name>', props)` call at an existing handler, with the name and prop keys already in the server allow-lists (`backend/internal/model/types.go` `AnalyticsEventNames` / `AnalyticsPropKeys`). Anything else is a silent 400 and the batch is dropped. Current calls: `ReadTracker` (post_read), `CalendarShell` (calendar_month_view on arrows/swipe/Today, calendar_event_open when a day with events is tapped), `AlbumGrid` (gallery_album_open), `ReactionBar` (reaction_add), `LanguageSwitcher` (locale_switch, followed by `flushNow()` because the switch is a hard navigation).
- **Duration is visible time only** (`visibilitychange`), so a backgrounded phone tab does not inflate session length.
- **Failed batches persist and retry** with backoff (5 s doubling to 60 s), which is what survives Render's cold start. The `pagehide` flush is best-effort and NOT persisted - re-sending it next visit would double count.
- **Who sent a batch is decided by the server, from the token.** `TrackerMount` calls `tracker.setAuth({ token })` once `useAuth` resolves; the tracker sends the Supabase access token in the `Authorization` header and nothing about identity in the body (the old `is_admin` flag is gone). Until auth is known the tracker **holds** every flush (`TrackerAuth = 'unknown'`, released by `setAuth`, or by a 10 s safety timer that sends as anonymous). A returning signed-out visitor is released on first paint from the `hint` in session storage, so public visitors never wait. This hold exists because the first production day leaked the owner's own page views as public: the first batch left before auth had resolved.
- **Dashboard audience.** Every fetcher in `lib/analytics-api.ts` takes `audience: 'public' | 'admin' | 'all'` (default public); `AudienceToggle` on the page sets it for all panels at once.
- `NEXT_PUBLIC_ANALYTICS_DISABLED=1` turns the tracker into a no-op (local dev).
- Chart colors are the `--viz-1` / `--viz-2` tokens in `globals.css`, validated with the dataviz palette checker in both modes (light: plum `#8e1d5f` + violet `#6250d6`; dark: `#d55181` + `#9085e9`). Do not paint chart marks with `--primary`/`--accent` directly - the dark steps of those were never checked as a pair.

---

## Admin page protection
The `/admin` route must check for a valid Supabase session AND verify the user's email exists in the `admins` table. If either check fails, redirect to homepage.
Check this in the page component using `supabase.auth.getSession()`, not middleware, to keep it simple.
