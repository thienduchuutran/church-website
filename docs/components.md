# Component Reference

All components live under `frontend/components/`.  
Convention: one component per file, filename = component name (PascalCase).  
Add `"use client"` only when the component needs `useState`, `useEffect`, event handlers, or browser APIs.

---

## Card elevation

Two utility classes in `frontend/app/globals.css`. **Never hardcode a `shadow-*` utility or an arbitrary shadow string on a card** - if a surface needs elevation, it needs one of these.

| Class | Behaviour | Use on |
|---|---|---|
| `.card-lift` | Resting shadow, plus `translateY(-3px)` and a larger shadow on `:hover` | Cards you can click or that hold a distinct piece of content: `PostCard`, `EventRow`, `AlbumGrid` tiles, `RecentMoments` frames |
| `.card-rest` | Resting shadow only, no hover response | Static panels: `DiscordLinkCard`, `HeroVideoUpload`, `TranslationReviewRecord` |

Why the split: a panel that rises under the cursor but does nothing when clicked is a lie about its affordance. Hover elevation is reserved for surfaces that respond.

Both classes are declared **outside `@layer`** on purpose. Tailwind utilities live in `@layer utilities`, so an un-layered rule outranks them, and a stray `shadow-sm` left on a card can never fight the token.

**Things that must stay flat:** alerts, `EmptyState` panels, quote panels, and prose sections on the field. There are only two heights in this system - the card layer and the page - and a card never contains another card. See the Elevation section of repo-root `DESIGN.md` for the token values and the dark-mode variants.

**If you wrap cards in a scrolling container,** give it vertical padding. `overflow-x-auto` clips on both axes and will slice the resting shadow off (this is why `PastEventsCarousel` carries `pb-6 pt-3`).

---

## UI primitives (`components/ui/`)

Reusable, stateless building blocks. No business logic or API calls.

### `Navbar`
Site-wide navigation bar. Includes mobile hamburger menu.  
**Props:** none (reads session state internally for login/logout button)  
**Client component:** yes (session state, mobile menu toggle)

**Nav structure:** brand (the home link) → News (desktop disclosure: click to open/close, `aria-expanded` / `aria-controls`, Escape and outside click close) → Calendar → Gallery → Resources → About, centered. Right cluster: language switcher, social icons (`xl`+ only), the solid **Connect** CTA, then a **fixed-width account slot** (`w-[7.5rem]`): "Sign in" when signed out, one "Account" disclosure (Admin dashboard when allowed, Sign out) when signed in, and an invisible same-size placeholder while auth is unknown. The slot never changes width, so the centered links never move. Desktop layout starts at `lg`; the mobile bar is brand + switcher + hamburger, and the panel adds Home, Connect, the account controls and a "Follow us" row with the social icons. Every label is a `Nav` message key, so the bar is entirely in the active language.  
The `navItems` array is type-discriminated (`kind: 'link' | 'dropdown'`). Mobile menu is a single `<ul>` with `id="primary-mobile-nav"`, `hidden` when closed, `aria-expanded` / `aria-controls` on the menu button, and **min 44px** tap targets on primary controls. Desktop and mobile lists live inside one `<nav aria-label="Primary">` landmark. Route changes close open menus (`startTransition` to satisfy lint rules).  
**Chrome:** Sticky 64px header on the lavender panel, **`bg-panel/95`** (no backdrop blur), `max-w-7xl`. Links are fully rounded pills, ink at rest, magenta wash on hover, solid magenta when active; nothing wraps at any width. The Connect CTA is always the solid magenta button.
**No reflow after a language switch:** a switch is a full reload, and the auth provider starts over. Two things keep the bar still: the account slot has a fixed width whatever auth turns out to be, and `AuthProvider` exposes a display-only `hint` (`{ signedIn, isAdmin }`, persisted in `sessionStorage` under `vgomne_auth_hint`, read in a layout effect before first paint) that the bar uses while `loading`. The hint grants nothing - API calls and admin gates still wait for the real `session` / `isAdmin`. The brand mark is the emblem (`/public/logo.jpg`, decorative, empty alt) plus the wordmark in `font-heading`.

---

### `SectionHeader`
The one dominant element every section gets: a magenta `.t-section` heading on the `.section-ribbon` lavender band (bleeds to the container's left edge, rounds on the right), plus an optional "View all →" pill link. `level: 'page'` renders a plain `h1` in `.t-title` with no ribbon. The heading is in the active language only - pages never mix languages.
**Props:** `id` (heading id for `aria-labelledby`), `title`, `href?` + `linkLabel?`, `level?: 'section' | 'page'` (page renders an `h1` in `.t-title`), `className?`
**Client component:** no
Used on the homepage and the list pages. Prose pages (About, Connect) inline the same shape.

---

### `EmptyState`
The shared "nothing here yet" surface: a `bg-panel` block with a `.t-card` line and an optional muted hint. Deliberately not a dashed box (reads as broken) and not a card (reads as content).
**Props:** `title`, `hint?`, `className?`
**Client component:** no

---

### `SiteFooter`
The magenta closing band mounted once in `layout.tsx`: `bg-primary`, rose-to-lavender rule at its top edge, the invitation from `messages/*.json` → `Footer`, the service line, a white "Plan a visit" button to `/connect`, and `SocialIconBar` forced white via descendant selectors.
**Server component:** yes. Reads the service line through `lib/connect-summary.ts` so it can never disagree with the hero or the Connect page; a dead backend simply omits the line.

---

### `PageTransition`
Wraps page content and replays a CSS fade-in animation on every route change.  
**Props:** `children: React.ReactNode`  
**Client component:** yes (`usePathname` to detect navigation)  
**How it works:** passes `key={pathname}` to a wrapping `div` - when the key changes React unmounts and remounts the element, which restarts the `.animate-page-fade-in` CSS animation defined in `globals.css`. Used once in `layout.tsx`; all pages get the effect automatically.

---

### `SocialIconBar`
Renders the church's social media follow icons (YouTube, Facebook, Instagram) in strategic priority order. Single source of truth lives in `lib/social.ts`; placement consistency is guaranteed by reusing this component in both the navbar and the footer.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `variant` | `'header' \| 'footer'` | `'footer'` | `header` uses 20px icons with tight spacing for the navbar; `footer` uses 24px icons with more breathing room |
| `className` | `string` | `''` | Optional extra classes applied to the outer `<nav>` for layout control |

**Behavior:**
- Each link opens in a new tab with `rel="noopener noreferrer"` (prevents `window.opener` tab-hijack).
- 44x44 outer hit area on every link to satisfy WCAG 2.1 touch target.
- Default color is `text-muted` (monochrome at rest, matches body chrome); hover/focus transitions to the platform's brand color via a per-link `--brand-color` CSS variable.
- Wrapped in `<nav aria-label="Social media">` so assistive tech treats it as a distinct landmark.

**Placement:**
- Navbar (desktop + mobile) - sits just before the hamburger on mobile and just before the Connect CTA on desktop, separated by a right border. The mobile placement is a deliberate trade: a small amount of thumb-zone friction in exchange for constant legitimacy signaling, which a pre-launch church benefits from more than a conversion funnel would.
- Layout footer (desktop + mobile) - centered above the copyright line; the primary "follow us" surface.

**Editing URLs:** Update `frontend/lib/social.ts` only. To remove a platform, delete its entry from `SOCIAL_LINKS`. Do not include an icon for an inactive account - a link to a dormant profile damages credibility.

**Client component:** no (pure server component, no state or browser APIs)

---

### `LanguageSwitcher`
Switches between English and Vietnamese without page reload. Lives in the Navbar's right cluster, just left of `SocialIconBar`.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `className` | `string` | `''` | Extra classes appended to the outer pill group |

**Behavior:**
- Reads the active locale via `useLocale()` from `next-intl`.
- On click, calls `router.replace(pathname, { locale: target })` from `@/i18n/routing` - the locale-aware router automatically strips/adds the prefix so the user stays on the equivalent path in the new language (e.g. `/vi/events` ↔ `/events`).
- next-intl middleware writes the new value into the `NEXT_LOCALE` cookie on the response, so the choice persists across visits.
- Wraps the navigation in `useTransition`; the inactive button dims (`opacity-60`) while the route is committing.

**Responsive form:**
- **Labels:** each language is named in itself - `English` / `Tiếng Việt` - from a `NATIVE_NAME` constant in the component, never translated and never a flag. A flag names a country, not a language, and for a Southern Vietnamese diaspora congregation either Vietnamese flag is a political statement; endonyms are also the W3C recommendation, since a reader who cannot read the page must still recognise their own language. Each button carries `lang={code}` so screen readers pronounce the name correctly.
- **Desktop (`md+`):** a soft pill track (`bg-surface/80`, rounded-full) with a decorative globe glyph, then both names. The active one is a solid magenta pill with white text; the inactive is ink with a magenta wash on hover.
- **Mobile (below `md`):** only the **inactive** pill is visible - it acts as a single "switch to X" button. Reasoning: the navbar right cluster already carries logo, social icons, and hamburger (~240px). Adding two 44px pills would overflow on iPhone-SE-class widths (343px content). Hiding the active pill keeps the WCAG-compliant 44x44 tap target while saving 46px.

**Accessibility:**
- Each button has `aria-pressed` set to the active state.
- `aria-label="Switch to <full language name>"` from the `Language.switchTo` message key.
- `lang` attribute on each button so the endonym is read in its own language.
- The outer `<div role="group" aria-label="Language">` (`Language.label` message key) groups the toggle for screen readers.

**Message keys (in `messages/{en,vi}.json`):**
```json
"Language": {
  "label": "Language",
  "en": "English",
  "vi": "Vietnamese",
  "switchTo": "Switch to {language}"
}
```

**Client component:** yes (uses `useTransition`, `useLocale`, locale-aware `useRouter`/`usePathname`).

---

### `ConfirmDialog` + `useConfirm`

**Files:** `components/ui/ConfirmDialog.tsx` (presentation), `lib/confirm.tsx` (provider + hook)

**Never use `window.confirm` / `window.alert` / `window.prompt` in product flows.** Browser dialogs are unstyleable, block the JS thread, animate not at all next to sheets that do, and can be suppressed by the browser's "prevent this page from creating additional dialogs" checkbox. Use this instead:

```tsx
const confirm = useConfirm()
const ok = await confirm({
  title: 'Remove this section?',
  message: <><strong>Our Story</strong> will be removed from the page.</>,
  confirmLabel: 'Remove',
  tone: 'danger',
})
if (!ok) return
```

**`ConfirmOptions`**
| Field | Type | Default | Description |
|---|---|---|---|
| `title` | `string` | required | The question. Rendered as the dialog heading |
| `message` | `ReactNode` | required | The consequence. A node, not a string, so the thing being deleted can be bolded |
| `confirmLabel` | `string` | `'Confirm'` | Name the action (`Remove`, `Discard`, `Re-queue all`) rather than saying OK |
| `cancelLabel` | `string` | `'Cancel'` | |
| `tone` | `'default' \| 'danger'` | `'default'` | `danger` colours the confirm button red |

**Client components:** both. `ConfirmProvider` is mounted in `app/[locale]/layout.tsx`, wrapping `UnsavedChangesProvider` because `confirmDiscard` prompts through it.

**Design notes**
- Built on `ModalShell` with `size="sm"`, so confirmations inherit the same backdrop blur and spring in/out animation as every other sheet. The answer is parked in a ref and read in `onClose`, which fires *after* the exit animation - so confirming animates out too instead of vanishing on click.
- Every dismissal route (Escape, backdrop click, the X, Cancel) funnels through the same close path and resolves `false`.
- Focus moves to **Cancel** on open, not Confirm - for a destructive prompt the safe option should be the one that is one Enter away. The previously focused element gets focus back on close.
- Asking while a dialog is already open resolves the older question `false` rather than leaving a promise that never settles.
- **The one permitted native dialog** is the `beforeunload` handler in `lib/unsaved-changes.tsx`. Browsers refuse to let a custom dialog block a real unload (tab close, hard refresh), so that one stays native by necessity.

---

### `MachineTranslatedBadge`
Small italic "Bản dịch tự động" notice that flags content served from an unapproved AI translation. Lives at the bottom of post cards, beside calendar event titles inside `DayEventsModal`, under the month note on the calendar shell, and below the page hero on About/Connect.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `className` | `string` | `''` | Extra classes appended to the `<span>` for layout (e.g. `mt-2` when stacking under other content) |

**Design tokens (from Phase 4 spec):**
- Color: `var(--primary)` via inline style (brand magenta; a CSS variable rather than a Tailwind class because Tailwind 4 purges classes it cannot see).
- Font size: `10px` (`text-[10px]`) - deliberately quiet.
- `italic` - softens the visual weight further.
- Text: read from `Common.machineTranslated` in the active locale's messages JSON.

**Render guard.** Callers must wrap the badge in `{record.machine_translated && <MachineTranslatedBadge />}`. The Go backend omits the field on English responses and on human-approved translations, so the badge correctly disappears for both - but never render unconditionally.

**Where it appears:**
- `PostCard` - bottom-right of the action row, below `ReactionBar`.
- `DayEventsModal` - per-event, beneath each event's notes (when present).
- `CalendarShell` - under the month note text in the info strip.
- `MonthThemeCard` - under the theme/verse card, once for the whole note.
- `app/[locale]/about/page.tsx`, `app/[locale]/connect/page.tsx` - centered under the hero subtitle, since the page itself is the unit (no per-section cards).

**Client component:** no - reads translations via `useTranslations('Common')` from `next-intl`, which works in server components when the page tree includes `NextIntlClientProvider`. The badge is a pure presentational server component.

---

## Feature components (`components/features/`)

May contain business logic, API calls, and local state.

---

### Posts (`components/features/posts/`)

#### `PostCard`
Facebook-style card rendered for every post.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `post` | `Post` | required | Full post object including images and reaction counts |
| `showReactions` | `boolean` | `true` | Pass `false` in admin views to hide the reaction bar |

**Image source:** the hero image loads `display_url` when it has one (gallery photos with copies), else `storage_url`, for the same 8,192 px reason as `RecentMoments`.

**Anatomy** (top to bottom): lavender header strip (`bg-panel`) with the type badge + dates (`.t-meta`) → title (`.t-card text-primary`, magenta) → body (`.t-body text-muted`, Gentium Plus in mauve - a card body is never dark-on-white) → optional image(s) → optional external link button → `ReactionBar`. Badge labels, "Date TBD" and "Open link" are `Post` message keys; dates format in the active locale.  
Event cards show the event date in mid magenta in the meta row; with no `event_date` they show "Date TBD". No emoji. Admins also see an `EventArchiveButton` in the header to move the event between the Upcoming and Past sections. The `<article>` carries `id="post-{id}"` so `EventRow` on the homepage can deep-link to it. A zero-height `ReadTracker` sentinel sits before the header strip and reports a `post_read` analytics event after two seconds on screen.  
**Visual system (PRODUCT):** **`rounded-[14px]`** and **`border-border/60`**; elevation comes from the shared **`.card-lift`** class (see [Card elevation](#card-elevation) below) - never a hardcoded `shadow-*` utility. **Announcement** badge is solid magenta, **event** badge solid mid magenta, both white uppercase; every other type sits on `bg-panel` in ink. Card titles use the `.t-card` role.  
**Client component:** no (server component; `ReactionBar` inside is client)

---

#### `PostFeed`
Renders a vertical list of `PostCard` components (in a `.stagger-children` grid, so they enter in sequence) with an `EmptyState` fallback.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `posts` | `Post[]` | required | Array of posts to render |
| `emptyMessage` | `string` | `'No posts yet.'` | `EmptyState` title |
| `emptyHint` | `string` | - | Optional muted hint under it |

**Client component:** no

---

#### `PastEventsCarousel`
Horizontally swipeable strip of past events, rendered below the Upcoming feed on the homepage and `/events`. Each slide is a **full-width `PostCard`** - identical to the cards in the vertical feeds - so the section reads like the normal feed except you swipe sideways between past events instead of scrolling down. Uses native CSS scroll-snap (no JS carousel), one card snapping into view at a time. The parent hides the whole section when the list is empty, so this component renders no empty state.

**Do not shrink the `pb-6 pt-3` on the scroll container.** `overflow-x-auto` clips on **both** axes, so that vertical padding is what keeps each card's resting shadow, and the extra travel it gains on hover, from being sliced off at the scroll edge.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `posts` | `Post[]` | required | Past events to render as slides (already sorted by the parent via `partitionEvents`) |

**Client component:** no

---

#### `EventRow`
The compact shape for "what's next" on the homepage: a 4rem `bg-panel` date block (day numeral in `font-heading` 800, month in `.t-meta`, or the `tbdLabel` for dateless events), the title in `.t-card`, and one muted line stripped from the body HTML. The whole row is one `.card-lift` link to `/events#post-{id}`, which lands on the full `PostCard` there. Events are appointments to scan, so they stop looking identical to announcement cards.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `post` | `Post` | required | An event post (dated or not) |
| `locale` | `string` | required | For the day / month formatting |
| `tbdLabel` | `string` | required | Text for the block when there is no date (from `Home.dateTbd`) |

**Client component:** no

---

#### `ReactionBar`
Anonymous emoji reaction picker shown at the bottom of each `PostCard`.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `postId` | `string` | required | UUID of the post |
| `showReactions` | `boolean` | `true` | When `false`, renders nothing |

**How it works**
1. On mount, calls `GET /api/v1/reactions/{postId}?fingerprint={fp}` via `apiGet` - one round-trip returns both the per-emoji counts and this browser's existing reaction.
2. Fingerprint is a random UUID stored in `localStorage` under `church_reaction_fp`. Generated once per browser, never sent to the backend on reads unless the user has interacted.
3. Writes go through `apiPostAnon` (upsert) and `apiDeleteAnon` (remove), both hitting the Go backend - never Supabase directly.
4. State updates are optimistic: counts and `myReaction` update immediately, with a `pending` lock to prevent double-submit.

**Picker gesture (Facebook-style)**
The picker bar is opened by two paths, unified through Pointer Events so we don't fork mouse vs touch code:
- **Desktop (mouse):** hover over the trigger opens the picker. Gated on `pointerType === 'mouse'` so touch-emitted synthetic hovers don't trigger it.
- **Mobile (touch / pen):** a 350ms long-press on the trigger opens the picker with a light haptic (`navigator.vibrate(12)`). If the finger moves > 10px before the timer fires it counts as a scroll and the long-press is cancelled. Once open, `setPointerCapture` keeps move/up events flowing while the finger drags up onto the picker bar, and `document.elementFromPoint` is used in `onPointerMove` to find which emoji is under the finger - that one scales up and lifts via `-translate-y-2 scale-150` for a live preview. Releasing over an emoji selects it; releasing off the bar leaves it open for tap-pick. The post-long-press synthetic click is swallowed via a `longPressFiredRef` flag so the default Like doesn't double-fire.
- **Short tap:** falls through to `handleTriggerClick`, which toggles the current reaction (default 👍).
- **Dismissal:** `pointerdown` outside the container or any window `scroll` closes the picker. iOS callout suppression (`-webkit-touch-callout`, `user-select: none`, `WebkitTapHighlightColor: transparent`, `touch-action: manipulation` on trigger, `touch-action: none` on the picker bar) prevents the long-press from triggering the iOS "copy/look up" menu or accidental page panning during drag. Emoji buttons are 44px on mobile (`h-11 w-11`) and 36px on desktop (`sm:h-9 sm:w-9`).

**Allowed emojis:** `👍` `❤️` `🙏` `😂`  
**Client component:** yes

**Data flow**
```
mount → apiGet /api/v1/reactions/{postId}?fingerprint={fp}
                    ↓
          { counts, my_reaction }
                    ↓
          setCounts / setMyReaction

click emoji → apiPostAnon /api/v1/reactions  (upsert)
           or apiDeleteAnon /api/v1/reactions/{postId}  (remove)
```

> **Architecture rule:** `ReactionBar` must never import or call `supabase` directly.  
> All reads and writes go through `lib/api.ts` → Go backend → Postgres.

---

### Gallery (`components/features/gallery/`)

#### `AlbumGrid`
Grid of gallery album tiles. Tapping a tile opens `AlbumViewer` on top of the page.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `albums` | `Post[]` | required | Posts of type `gallery_album` |
| `isLoading` | `boolean` | `false` | Shows eight pulsing squares in place of the tiles |

**Client component:** yes (which album is open, tap handler)

**Data flow**
- Albums with no photos are left out (`albumsWithPhotos` in `lib/album-slides.ts`). An album
  exists before its upload, and an upload can fail, so an empty one would be a blank tile that
  opens nothing. If none are left, the grid shows the `EmptyState`.
- The cover is `images[0]` in a plain `<img>` with `loading="lazy"` and `decoding="async"`, so
  covers further down the page wait until they are scrolled near. It loads `thumb_url` (640 px on
  the short side) when the photo has copies, else the original `storage_url`, and paints the
  photo's `placeholder` colour behind itself while it loads (gallery Phase 2, migration 000024).
- On a tap, `readCover()` reads that tile's `<img>` (its address and natural size, and only if
  it has finished loading) and hands it to the viewer, which shows it as the first slide at once.
- As soon as there is an album to show, the grid calls `preloadPhotoSwipe()`, so the first tap
  does not wait for the viewer's code to download.

**Visual system:** each tile is a **`.card-lift`** (see [Card elevation](#card-elevation)), so it rests on a shadow and rises on hover like every other card. The tile itself no longer scales - scaling a photo resamples it soft - but the **inner `<img>` still runs `group-hover:scale-110`**, which gives the zoom-inside-a-frame effect without blurring the tile edge. Keep the transform on the image, not the button: both setting `transform` would collide, and the un-layered `.card-lift` rule would win.

---

#### `AlbumViewer`
The full-screen photo viewer for one album, built on PhotoSwipe 5. It renders nothing of its
own. PhotoSwipe attaches its element to `<body>`, which also keeps it clear of the
`PageTransition` transform that traps `position: fixed` children.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `album` | `Post` | required | The album to show. Its `images` become the slides, in order |
| `cover` | `TappedCover \| null` | `null` | The cover the visitor tapped: `{ src, width, height }`, read from the grid's `<img>` |
| `onClose` | `() => void` | required | Called when the visitor closes the viewer |

**Client component:** yes (PhotoSwipe is browser-only and is imported on demand)

**It opens on the tap and loads only what is near.** PhotoSwipe needs a width and height for
every slide before it shows it, and the database does not store them yet. The viewer never
downloads a photo to find out. `buildAlbumSlides()` in `lib/album-slides.ts` gives each slide a
size from the first of these that applies:

| Source | Used for | Notes |
|---|---|---|
| Stored `width` / `height` together with `display_url` | Any slide whose photo has copies | Phase 2. The slide shows the display copy at that size, no measuring step. A stored size without `display_url` is ignored, because it describes the copy, not the original |
| The tapped cover's natural size | The first slide | Only when the cover is the same file and has loaded. The cover is also the slide's `msrc`, the picture PhotoSwipe paints at once |
| A stand-in box the size of the screen | Everything else | Replaced by the real size when that photo loads |

PhotoSwipe then loads the current photo, one behind and two ahead (`preload: [1, 2]`).

**Replacing a stand-in.** Three PhotoSwipe events do it:
- `loadComplete` - a photo finished while its slide existed. `takeLoadedSize()` copies the real
  size onto the slide and `layOutAgain()` re-fits it in place.
- `slideInit` - a slide was just built for a photo PhotoSwipe had already preloaded. No
  `loadComplete` fires for those, so the size is picked up here, before the first layout.
- `viewportSize` - the screen changed shape (a phone turned sideways). Slides that are still
  stand-ins take the new screen size.

While a photo loads inside a stand-in, `.pswp__img { object-fit: contain }` (in `globals.css`)
keeps it its own shape. A screen-sized box that is fitted to the screen is drawn at the screen's
size, so the photo appears where it will stay and does not jump when the real size arrives.

**Labels.** PhotoSwipe's close, zoom, previous, next and load-error texts are English unless
passed in. They come from `viewerClose`, `viewerZoom`, `viewerPrevious`, `viewerNext` and
`viewerLoadError` in the `Pages` namespace.

**Styles.** `import 'photoswipe/style.css'` from the installed package. It used to be a
`<link>` to a CDN added at open time.

**Tests.** The sizing rules are pure functions: `npm run test:album-slides`. The history and
the rules that are easy to break are in `docs/agents/known-quirks.md` ("Tapping a gallery album
downloaded every photo in it before the viewer opened").

---

#### `BulkUploader`
The gallery uploader (gallery Phase 2, release 2). Photos go straight from the admin's browser to R2,
each with a 2,048 px display copy and a 640 px thumbnail made in the browser.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `postId` | `string` | required | The album the photos join |
| `albumTitle` | `string` | required | Shown in the banner on a new album |
| `tags` | `{ id, name }[]` | required | Shown in the banner on a new album |
| `onComplete` | `(storageKeys: string[]) => void` | required | Called with the saved originals' keys |
| `startOrder` | `number` | `0` | `display_order` of the first photo picked. One past the last photo when adding to an album |
| `addingToExisting` | `boolean` | `false` | Hides the banner, shortens the success state to "Added N photos" + Done |

**Client component:** yes

**Data flow (per photo).** `readFileHeader` -> `checkPhoto` (refusals listed with their reason, never
skipped silently) -> `preparePhoto` (copies + location stripped) -> `sendPhoto` (presign, three PUTs
with progress, confirm). Order is fixed by the picking order before anything uploads. On a phone
(`pointer: coarse`) one photo is prepared at a time, and at most three prepared photos wait to be
sent, so memory stays bounded. Previews are the thumbnails, never originals. Status, percent and
Retry are visible without hover. A photo that fails while sending keeps its copies, so Retry only
re-sends. The leave-page warning stays while anything is in flight. The file picker's type list
starts with JPEG on purpose: that is what makes iPhone Safari convert HEIC to JPEG.

#### `AlbumPhotosManager`
Inside an existing album's editor (`EditPostForm`, rendered outside its `<form>` so its buttons never
submit the post). Lists the photos in order (the first marked Cover) with a Remove button each,
confirmed through `useConfirm`, and an **Add photos** button that opens `BulkUploader` with
`startOrder` one past the last photo. Adding photos is also how an interrupted upload is finished.

| Prop | Type | Description |
|------|------|-------------|
| `album` | `Post` | A `gallery_album` post with its `images` |

**Client component:** yes

#### `RecentMoments`
The homepage photo strip: the newest images across the given gallery albums (newest album first, each album's images in display order, capped at `max`) in **arch-topped frames** (`rounded-t-full rounded-b-[14px]`, 3:4, three cycling widths for rhythm) that snap-scroll sideways and all link to `/gallery`. The arch is the site's single non-rectangle shape; it appears nowhere else. Renders `null` with no images, so the parent owns the heading and the `EmptyState`.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `albums` | `Post[]` | required | `gallery_album` posts with their `images` |
| `max` | `number` | `8` | Maximum frames |

**Image source:** each frame's `next/image` loads `display_url` when the photo has copies, else the original `storage_url`. The display copy is always under Vercel's 8,192 px source limit, which an original may not be.

**Client component:** no

---

### `TranslationReviewRecord`
Card for the `/admin/translations` review panel, one per (`table_name`, `record_id`, `locale`) group so a record's `title` and `body` fields are reviewed together instead of as unrelated rows (grouping done client-side by `groupAdminTranslations` in `lib/translations.ts`). Each field renders a two-column diff: English source on the left (read-only), Vietnamese translation on the right (editable - textarea for plain fields, `RichBodyEditor` for `body`).

**Props**
| Prop | Type | Description |
|------|------|-------------|
| `group` | `TranslationRecordGroup` | The grouped record - `record_title`, `table_name`, `locale`, and its `fields: AdminTranslation[]` (title-first, then body, per `FIELD_ORDER`) |
| `onChange` | `() => void` | Called after a successful approve / retranslate / dismiss so the parent list refetches |
| `onApprove` | `(id, translatedText \| null) => Promise<void>` | Approve handler. Pass null for "approve as-is", a string for "save edits". Record-level "Approve all" button loops every field. |
| `onRetranslate` | `(id) => Promise<void>` | Per-field retranslate handler - deletes the row and re-enqueues a fresh translation. Confirmed via `useConfirm()` (destructive: loses any human edits on that field). |
| `onDismiss` | `(id) => Promise<void>` | Per-field dismiss handler - deletes the row WITHOUT re-enqueueing. Only shown while the field is unapproved; confirmed via `useConfirm()`. Use when the source no longer needs this suggestion (e.g. a cleared calendar month note - see `docs/agents/known-quirks.md`). |

**Design tokens:**
- Approve all: `bg-primary` (deep magenta) normally, `var(--accent)` (mid magenta) when any field has unsaved edits ("Save edits & approve all")
- Re-translate: ghost (transparent, `text-muted`, hover bg) - per-field secondary action
- Dismiss: ghost, hover shifts to red (`hover:bg-red-50 hover:text-red-600`) to read as the more destructive of the two per-field actions

**State:**
- `edits` - reviewer's per-field working text, persisted via `useSessionDraft` keyed on the group so in-progress edits survive a locale switch or refresh
- `editingBody` - which body fields have the Tiptap `RichBodyEditor` open (mounted on demand, one instance is heavy)
- `busy` - `null | 'approve' | 'retranslate:<fieldId>' | 'dismiss:<fieldId>'` so only the in-flight button shows its "…ing" label

**Table label badges** (color-coded per `table_name`):
- `posts` → "Post" (primary tint)
- `page_content` → "Page" (amber tint)
- `calendar_events` → "Event" (accent tint)
- `calendar_month_notes` → "Month note" (emerald tint). Its fields label as Note / Theme / Verse / Reference; a field missing from `FIELD_LABELS` renders as its raw `snake_case` name.
- unknown → raw `table_name` (muted)

**Client component:** yes (textarea state, async submit, window.confirm).

---

### Admin (`components/features/admin/`)

The post create/edit experience is split across four components plus a context provider, so each piece has a single responsibility:

- `PostFormFields` - presentational. Renders the inputs.
- `CreatePostForm` - owns state, calls `createPost`, redirects to the section route on success.
- `EditPostForm` - owns state initialized from a `Post`, calls `updatePost`, hands control back to its parent via `onSuccess` / `onCancel`.
- `EditPostModal` - modal chrome (backdrop, X button, Escape/click-out close) hosting `EditPostForm`. Rendered through a portal.
- `EditModalProvider` (in `lib/edit-modal.tsx`) - owns `editingId` state at the root layout; exposes `useEditModal()`.

#### `PostFormFields`
Pure presentational. Renders Title plus the conditional Body / Event Date / External Link inputs that apply to the given post type.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `section` | `string` (PostType) | required | Drives which inputs render - looked up via `POST_TYPE_FIELDS` in `lib/post-types.ts` |
| `state` | `PostFormState` | required | Controlled values for all inputs |
| `onChange` | `(next: PostFormState) => void` | required | Called with the next state on every keystroke |
| `postId` | `string \| undefined` | required | Edit mode when set, create mode when undefined. Gates the gallery `TagSelector` and the create-only `DiscordComposerNote` |

**Client component:** yes (controlled inputs)
**No state or API calls of its own.** In create mode it renders `DiscordComposerNote` (which fetches Discord link status); otherwise still safe to reuse from any caller.

---

#### `RichBodyEditor` - inline images
The body editor (`components/editor/RichBodyEditor.tsx`, rendered inside `PostFormFields` for body-having types) supports **inline images** positioned anywhere in the text:
- Insert via the toolbar **🖼 Image** button, **drag & drop**, or **paste** - each lands at the cursor / drop point.
- On insert, an instant blob-URL placeholder appears, the file uploads via `uploadEditorImage` (`lib/uploads.ts` → `POST /api/v1/uploads/image`), then the placeholder's `src` swaps to the permanent R2 URL (removed on failure). An "uploading… wait to save" note shows while any upload is in flight; dragging an image file over the editor highlights it as a drop zone.
- Stored as `<img>` in the body HTML; `sanitizeBody.ts` allows `<img>` with `src`/`alt`, scheme locked to **https**.

**Rendering:** `RichContent` (`components/editor/RichContent.tsx`) runs all body HTML through `sanitizeBody`, so inline images render on the public site (`PostCard`) automatically, styled via `.rich-content img` in `globals.css`. On post **create**, a post's inline images are also delivered to Discord as attachments (text, then images; see `docs/agents/discord.md`).

---

#### `RichBodyEditor` - `variant` prop
One editor component serves two surfaces. The difference is not cosmetic: `lite` drops extensions from the schema, so the toolbar cannot offer a command the document has no node for, and a page body can never contain markup the public page has no styles for.

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `variant` | `'full' \| 'lite'` | `'full'` | `full` = post composer, `lite` = page-section editor |
| `ariaLabel` | `string` | `'Post body'` | Screen-reader name for the editable region - page blocks pass their own so several editors on one screen are distinguishable |

| | `full` | `lite` |
|---|---|---|
| Headings | H1-H3 | H3-H4 (a block title already renders as `<h2>`; H1/H2 in a body would break the outline) |
| Extensions | + Image, CalloutBlock, Color, Highlight | dropped entirely |
| Menus | BubbleToolbar, SlashMenu, EmojiMenu, StatusBar | none (all read commands the lite schema lacks) |
| Images | drag/drop/paste upload to R2 | ignored |
| Toolbar extras | callout pills, highlight dots, image, emoji | link button, clear formatting |
| Both | bold, italic, underline, strike, bullet + numbered list, **indent/outdent**, align | |

`PersistentToolbar` takes the same `variant` prop and gates its own controls - a single toolbar rather than a second copy that drifts.

---

#### `Indent` extension
**File:** `components/editor/extensions/Indent.ts`

Adds an `indent` attribute (levels 0-4) to paragraphs and headings, rendered as inline `margin-left` at 1.5rem per step. StarterKit gives list nesting for free (`ListItem` binds Tab / Shift-Tab to `sinkListItem` / `liftListItem`) but has no way to indent a plain paragraph.

- **Attribute, not nested blockquotes** - round-trips through sanitize-html as one allow-listed style and cannot change document semantics. A nested blockquote would tell a screen reader "this is a quotation" when the author meant "move this over a bit".
- **Bound to `Mod-]` / `Mod-[`, deliberately not Tab.** Tab is the only way a keyboard user leaves a contenteditable region; hijacking it globally would trap focus. Toolbar buttons carry discoverability, and inside a list Tab still nests.
- **`margin-left` must stay allow-listed** in `lib/sanitizeBody.ts` (enumerated: `1.5rem`, `3rem`, `4.5rem`, `6rem`). If the two lists diverge, indents are silently stripped on save.
- The toolbar's indent buttons dispatch `sinkListItem`/`liftListItem` inside a list and `indent`/`outdent` on a plain paragraph.

---

#### `DiscordComposerNote`
Shown under the form **only when creating** (`!postId`). Tells the admin which Discord channel the post will go to and under whose identity, and exposes the "Notify @everyone" opt-in. Self-contained: fetches the admin's link status so `PostFormFields` stays presentational.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `section` | `string` (PostType) | required | Looked up in `POST_TYPE_DISCORD_CHANNELS`; renders nothing for an unmapped type |
| `notifyEveryone` | `boolean` | required | Controlled checkbox value (bound to `PostFormState.notifyEveryone`) |
| `onNotifyChange` | `(next: boolean) => void` | required | Toggles the @everyone opt-in |

**Client component:** yes
**Data flow:** `getDiscordStatus(token)` (from `lib/discord.ts`) → "post to #channel as &lt;name&gt;" or a "Link your Discord" nudge linking to `/admin`.

---

#### `DiscordLinkCard`
Dashboard card (mounted on `/admin`) for the one-time Discord account link. Shows the linked identity (avatar + name) once connected, or a "Link my Discord" button that fetches the OAuth URL and redirects the browser. Reads `?discord=linked|error` (set by the callback redirect) to show a success/error banner; surfaces a friendly message when the server returns `503` (Discord linking not configured).

**Props:** none.
**Client component:** yes (uses `useSearchParams` - mounted inside a `<Suspense>` boundary on the admin page).
**Data flow:** `getDiscordStatus(token)` on mount; `getDiscordLinkUrl(token)` → `window.location` on click.

---

#### `CreatePostForm`
Wraps `PostFormFields` with a `<form>`, error display, and submit/cancel buttons. Submits to `createPost` (in `lib/posts.ts`) and redirects to the section's public route on success.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `section` | `string` (PostType) | required | Determines payload `type`, button label, and post-success redirect |

**Client component:** yes
**Data flow:** form state → `toPostPayload(section, state)` → `createPost(payload, token)` → `router.push(POST_TYPE_ROUTES[section])`.

---

#### `EditPostForm`
Same shell as `CreatePostForm` but initializes state from an existing `Post` and submits via `updatePost`. It does **not** redirect - the parent decides via callbacks.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `post` | `Post` | required | Pre-fills all fields; `post.id` and `post.type` drive the PATCH path |
| `onSuccess` | `() => void` | required | Called after a successful save (modal closes, dashboard refetches) |
| `onCancel` | `() => void` | required | Called by the Cancel button |

**Client component:** yes
**Data flow:** `postToFormState(post)` → form state → `toPostPayload(post.type, state)` → `updatePost(post.id, payload, token)` → `router.refresh()` → `onSuccess()`.

---

#### `EditPostModal`
Renders the modal chrome around `EditPostForm`. Fetches the post by id, then hands the result to the form. Uses `createPortal(..., document.body)` because `PageTransition` applies a CSS transform that creates a containing block and would otherwise clip `position: fixed`.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `id` | `string` | required | Post id - fetched via `getPost(id)` |
| `onClose` | `() => void` | required | Called by backdrop click, X button, Escape key, and the form's Cancel/Success callbacks - fired *after* the exit animation completes |

**Client component:** yes
**Visual system:** Apple-style sheet - blurred + saturated backdrop (`backdrop-blur-xl backdrop-saturate-150`), `rounded-3xl`, layered soft shadow with a hairline `ring-1 ring-black/5`. Entry animates `scale(0.94) translateY(20px) → 1` over 480ms with `cubic-bezier(0.32, 0.72, 0, 1)` (iOS "snappy" decel curve); exit is faster (240ms) with an accel curve, per Apple HIG. Animation classes (`apple-backdrop-in/out`, `apple-sheet-in/out`) live in `globals.css` and collapse to no-op under `prefers-reduced-motion`. Internal `closing` state delays the parent's `onClose` by `EXIT_MS` so the exit animation has time to play.
**Note:** This component is not used directly. `EditModalProvider` mounts it when `editingId` is set.

---

#### `AdminControls`
Per-post pencil + trash buttons rendered inside `PostCard`. Visible only to admins (`useAuth().isAdmin`).

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `postId` | `string` | required | Forwarded to `openEdit` and `deletePost` |

**Client component:** yes
**Data flow:**
- Edit click → `useEditModal().openEdit(postId)` → provider mounts `EditPostModal` with the id.
- Delete click → `confirm(...)` → `deletePost(postId, token)` → `router.refresh()`.

---

#### `EventArchiveButton`
Admin-only button rendered in the `PostCard` header for `event` posts. Moves the event between the Upcoming and Past sections via `setPostArchived`. Shows "Move to Past" when the event is Upcoming, "Move to Upcoming" when it can be returned (`canUnarchive` in `lib/events.ts`), and renders nothing when neither applies (e.g. an event already past by date - clearing the flag wouldn't move it).

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `post` | `Post` | required | Needs the full post to read `archived_at` + `event_date` for the direction decision |

**Client component:** yes  
**Data flow:** click → `setPostArchived(post.id, toPast, token)` → `router.refresh()` + `useEditModal().notifyChanged()`.

---

#### `AdminNav`
Navigation sidebar shown inside the admin layout.

**Props:** none  
**Client component:** yes (active-link highlighting)

---

### Pages (`components/features/pages/`)

#### `PageBlocks`
The render half of the block registry. Turns an ordered `PageBlock[]` into the public page.

**File:** `components/features/pages/PageBlocks.tsx`

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `blocks` | `PageBlock[]` | required | Ordered blocks from `GET /api/v1/pages/:slug` |
| `machineTranslated` | `boolean` | `false` | Page-level flag; renders `MachineTranslatedBadge` inside the hero |

**Server component:** yes (no state, no effects). Bodies render through `RichContent`, which is a client component and re-sanitizes on every render.

| `block_type` | Renders as |
|---|---|
| `hero` | `<header>` with `<h1>` title, subtitle paragraph, and the translation badge underneath |
| `rich_text` | Flat section on the field: optional magenta `.t-section` `<h2>` with the `.brand-rule` beneath, then the sanitized body in `.t-body`. No card wrapper. Both fields optional - a heading with no body, or a body with no heading, are both valid |
| `quote` | `<figure>` on a `bg-panel` block (no side stripe), body in `font-heading` at 1.4rem, optional `props.attribution` as a `.t-meta` `<figcaption>` |

**Three halves of one registry.** Adding a block type means one entry in each, and nothing else:

| Half | File | Holds |
|---|---|---|
| Storage | `backend/internal/model/types.go` | `AllowedBlockTypes` - what the API will persist |
| Authoring | `components/features/admin/PageBlockEditor.tsx` | `BLOCK_META` - label, hint, whether it is addable |
| Rendering | `components/features/pages/PageBlocks.tsx` | `BLOCK_RENDERERS` - how it looks |

**`BLOCK_RENDERERS` is keyed by `string`, not `PageBlockType`, on purpose.** The database can hold a type this build has never heard of - an older deploy still serving traffic after new content lands, or a rollback. A lookup miss renders nothing; it must never throw. This is the server-driven-UI forward-compat rule (Airbnb, Lyft, Meta Bloks all do the same).

---

### Page editor (`app/admin/pages/[slug]/page.tsx`)

**Route:** `/admin/pages/[slug]` where `slug` is `about` or `connect`

`AdminPageEditor` is a thin router: it owns the auth gate, then dispatches to one of two editors depending on the page's content shape. All its hooks run before any conditional return.

| Slug | Editor | Why |
|---|---|---|
| `about` | `PageBlockEditor` | Content is prose - the admin needs to add, remove and reorder sections without a code change |
| `connect` | `SectionsEditor` (same file) | Content is structured data (service day, street address, email) - a fixed typed field is the right shape |

`SectionsEditor` is the original fixed-field form, unchanged, now scoped to Connect and driven by the `PAGE_SCHEMA` constant. It fetches `GET /api/v1/pages/:slug`, renders grouped inputs, and `PUT`s `{sections}` back.

**Client component:** yes (form state, auth)

---

#### `PageBlockEditor`
The block builder for prose pages. Lets an admin add, remove and reorder page sections, each with a lightweight rich-text body.

**File:** `components/features/admin/PageBlockEditor.tsx`

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `slug` | `string` | required | Page slug to load and save (`about` today) |

**Client component:** yes (form state, auth, editor instances)

**Block types** - `BLOCK_META` is the editor-side half of the block registry; the renderer holds the other half and Go's `model.AllowedBlockTypes` is the third. Adding a type means one entry in each, never a new page template.

| `block_type` | Editor UI | Addable |
|---|---|---|
| `hero` | Page title + plain-text tagline. Pinned to index 0, cannot be moved or removed | no - seeded automatically when missing |
| `rich_text` | Heading input + `RichBodyEditor variant="lite"` | yes |
| `quote` | Lite editor body + optional `props.attribution` input, no heading | yes |

**How it works**
1. On mount, `getPageContent(slug)` loads the English source (no `locale` - admins edit the source; the worker fans translations out afterwards). If no `hero` block exists, one is seeded client-side.
2. Each block carries a client-only `key` for React separate from its server `id`, so a brand-new block can be edited and reordered before it has ever been saved.
3. On submit, `replacePageBlocks` sends the **complete** list. This is a full replace: blocks absent from the array are deleted server-side along with their translations. Removal therefore prompts for confirmation.
4. After a successful save the component **refetches**. New blocks only receive their row UUID server-side; without the refetch a second save would send them with an empty `id` and insert duplicates.
5. Dirty state is computed by comparing serialized blocks against the last server-confirmed snapshot (so an edit-then-undo correctly reports clean) and registered with `useRegisterUnsaved`.

---

## `CalendarShell` - where the month's data comes from
The shell no longer holds `events` / `month_note` / `year_content` / `month_settings` in state. It reads them from a shared month cache, and the grid can only ever show the entry for the month it is on.

**Files:** `lib/month-cache.ts` (pure store, `npm run test:month-cache`), `lib/use-month-cache.ts` (the hook), `CalendarShell.tsx` (consumer)

| Rule | Why |
|---|---|
| One module-level `MonthCache` for the tab; the shell calls `read(year, month)` during render | Revisiting a month is instant, and the shell remounting (slide, modal) does not throw the data away. The locale switch is a hard navigation, so nothing leaks across languages. |
| Key = `year-month-locale-admin` | Vietnamese is a different payload. An admin's payload carries `private_address` and the `_source` fields a public viewer must never see; keeping admin-ness in the key means the two cannot cross. An admin may read the **public** entry as a stand-in while the admin copy loads (a strict subset, so nothing leaks); the reverse never happens. |
| `load` is stale-while-revalidate; `invalidateAll` marks stale, never deletes | Nothing on screen ever goes blank while a fresher copy is on its way. After any write, every month is marked stale (a repeating series or multi-day span changes months the admin is not looking at) and the current one reloads; the rest refetch on their next prefetch. |
| After the current month resolves, `prefetch(prev)` and `prefetch(next)` | A swipe lands on a populated page. Prefetch skips anything fresh or in flight and swallows failures - a neighbour that fails to warm is nobody's problem until they go there. |
| `loading` is true only when `read()` is `null` at load time | A cold month - one nothing cached can stand in for. After the first visit that is almost never. |
| The accent picker `patch`es `month_settings` into the entry | Saved colour on screen without a round-trip and without a loading window; patching a month that was never loaded is a no-op, not a phantom empty month. |
| Subscription is via `useSyncExternalStore` on a version number | Every `read` in a render is consistent with the snapshot React took for that render; the store only changes from promise resolutions and event handlers, never mid-render. |

Verified against production data with every API answer held for 3s: November (prefetched), October (revisited) and December (prefetched as November's neighbour) each mounted with their chips on the same tick, with the revalidation request still pending.

**The loading contract.** Nothing dims and nothing is disabled while a month loads. The grid (day numbers, rows, today marker) is date math and paints at once; the arrows and the swipe keep working through a fetch. What waits is the chip layer, the info strip and the accent - and on a cold month a 2px bar (`animate-nav-progress`, `data-export-hide`) runs along the grid's top edge until the data lands, then the chips settle in with `animate-chips-in` (mounted-on-arrival, suppressed under `[data-exporting]` and `prefers-reduced-motion`). The old shell-wide `opacity-40 pointer-events-none` fade is gone on purpose: it turned a 270ms request into a dead grid and was hiding the stale-chip bug above. Do not reintroduce it "for safety".

---

## `CalendarShell` - the three-page month track (phones)
On touch devices the grid is not one page that leaves and another that arrives; it is a track three pages wide - previous, current, next - resting with the current month in view. Dragging moves the track, so the neighbour is physically arriving beside the current month while the finger is down, which is the thing a page transition cannot do and the reason Google Calendar's month view feels like sliding a sheet.

| Rule | Why |
|---|---|
| `motion.div` track, `w-[300%]`, pages `w-1/3`, `x` is a `MotionValue` resting at `-W` | `W` is the slide wrapper's width, measured in a layout effect with a `ResizeObserver` (rotation re-centres). `drag="x"` moves the track, started from the wrapper's pointerdown through `useDragControls` with an 8px dead zone (see the swipe section); `dragConstraints` stop a drag running past the neighbour; `dragMomentum` is off because the release is ours. |
| Release: spring to `-2W` (next), `0` (previous) or `-W` (snap back), inheriting the drag's velocity; the arrows call the same `slideTrack` | One mechanism for swipe and arrows, so they cannot drift apart. Commit thresholds are the swipe's (25% of width or 500px/s). |
| On settle: `flushSync` the month step, then `trackX.jump(-W)` | The page that was the neighbour is now the current one, sitting exactly where the jump puts it, so the re-centre is invisible. `flushSync` makes React commit the re-ordered pages in the same frame as the jump; without it one frame shows the wrong page. The step is skipped if a finger interrupted the spring before it arrived. |
| Pages read from the month cache and wear their own month's colours | Neighbours are populated because phase 1 prefetched them; each page's header tint is its month's saved accent or static theme, so the month arriving beside you already looks like itself. Only the middle page takes taps. |
| The wrapper's height follows the **current** page (callback ref + `ResizeObserver`, CSS height transition) | Months have 5 or 6 week rows; without this the wrapper would take the tallest neighbour's height and the info strip below would jump. |
| Desktop keeps the single page and its 48px slide; neighbours carry `data-export-hide` and `[data-exporting]` rules flatten the track | The PNG captures the calendar root. An admin exporting from a phone still has the track mounted: the filter drops the neighbours and the CSS removes the translate and restores full width and natural height, so the PNG is the same single month as from a desktop. |

Verified with genuine CDP touch against production data: mid-drag the next page's left edge was inside the viewport (`238px` of 390) while the finger was still down; swipe, snap-back, flick and arrow all settled at `-W` with the right month in the middle; the wrapper height followed the current page (`497 <-> 501`); the export flattening produced `transform: none` and a single full-width page; no console errors.

---

## `CalendarShell` - swipe to change month
On touch devices the month grid is draggable: pull it sideways and it follows the finger, let go and it either turns the page or springs back. Same gesture as Google Calendar's month view. The arrows are unchanged and remain the only way on desktop.

**File:** `components/features/calendar/CalendarShell.tsx` (the slide wrapper around `CalendarGrid`)

| Rule | Why |
|---|---|
| `drag="x"` + `dragSnapToOrigin` on the existing `motion.div` | The grid already lives in a direction-aware enter/exit animation; the swipe is that animation with a finger on it, not a second system. motion sets `touch-action: pan-y` for a horizontal drag, which is what keeps vertical page scrolling alive. |
| Commit when the drag passes **25% of the grid's width** or lets go faster than **500px/s**; otherwise snap back | The two signals Google reads: a hesitant half-drag is not a decision, a quick flick is. Both constants sit at the top of the file. |
| Swipe left = next month | Dragging left pulls the next page in from the right - turning a page. Routed through the same `prevMonth`/`nextMonth` the arrows use, so URL mirroring, fetching and direction detection are untouched. |
| Variants take `{ dir, distance }`; a swipe sets `distance` to the grid's width, the arrows keep 48px | The page a visitor threw should keep going off-screen. With the arrow's 48px, the exiting page would slide *back* toward centre while fading. `lastSlideRef` holds the value across the `loading` re-renders mid-transition, because `direction` itself drops to 0 on those and the entering page (which under `mode="wait"` mounts only after the exit) would otherwise read a stale value. |
| Enabled only when `(hover: none)` matches (`useCoarsePointer`) | A mouse drag across the desktop grid would fight text selection and the cells' own clicks. Starts `false` so server and first client paint agree. Local to the shell until a second consumer wants it in `lib/`. |
| Tap-vs-swipe arbitration: a click is swallowed if the track's drag started, the pointer travelled more than `TAP_SLOP_PX` (8) on either axis, or the track is still settling - all reset at every pointerdown | A firm finger that lands and rolls a few pixels still produces a browser click (the browser's own tap slop is ~10px), so position alone cannot tell a tap from the start of a swipe: the page moved under the finger and the day sheet opened anyway. "The calendar moved" is the signal that matches the visitor's own sense of what they did. Resetting at pointerdown is what keeps a `pointercancel` (no `onDragEnd`) from leaving a stale flag that eats the next tap. |
| The drag has an 8px dead zone: `dragListener={false}` and the wrapper starts it with `trackDrag.start(e, { distanceThreshold: TAP_SLOP_PX })` | Motion's own listener starts a drag at 3px, which made any roll over 3px a swipe - too strict against intended taps. With the threshold at the platform's tap slop, nothing moves for the first 8px, so below it a lift is a clean tap and at it the page is unmistakably moving. **Starting the drag by hand means motion no longer sets `touch-action`; the track declares `pan-y` itself** - without it the browser claims a horizontal touch as a pan and fires `pointercancel` on the first move. |
| Empty day cells are `disabled:pointer-events-none` (in `CalendarGrid`) | Browsers do not reliably deliver pointer events through a disabled button, and most days are one. The touch falls through to the week row, so the swipe starts wherever the finger lands. |

**Known limit, inherited:** while a month is loading the shell root is `pointer-events-none` (the existing fade), so a swipe during that window is ignored - exactly as an arrow tap is. On production the window is ~200ms.

Verified with genuine CDP touch streams against the dev server: long swipes commit in both directions and follow the finger mid-drag, a sub-threshold drag snaps back, a 75px flick commits on velocity, a vertical touch scrolls the page without changing the month, and a plain tap after drags still clicks through.

---

## `CalendarShell` - the Locations strip
The full-width row under the calendar's three info columns, listing where the month's events happen.

**File:** `components/features/calendar/CalendarShell.tsx` (helper: `lib/places.ts`)

It renders **one row per venue**, not per event:

```
LOCATIONS
● Church - 101 Main St, Saugus, MA 01906              ×4
● Youth Camp - 1414 Plank Road, Hooversville, PA 15936
```

This mirrors the paper calendar's footer, which names each place once regardless of how many events are held there. Before migration `000014` the strip mapped 1:1 over events with an address, so the church printed once per event - and since the strip is deliberately **not** `data-export-hide`, that repetition went into the PNG shared to Discord.

| Rendering rule | Why |
|---|---|
| Grouped by `event.place.id` via `groupEventsByPlace` | Places are keyed server-side by the *normalized* address, so two spellings already share an id. **No address matching belongs in the frontend** - it lives in one tested Go function. |
| No day, no event title | Both are in the grid directly above; repeating them is what caused the duplication. |
| Name omitted when the place has none | An event saved before `000014` has an address but no venue; the address stands alone rather than printing an empty label. |
| Click-to-edit only when the row means exactly one event | Dropping the day removed the unambiguous click target. Three events behind one row have no single event to open; those are edited from the grid, where the admin is already looking. |
| No usage count shown | A count of how many events share an address is noise in a list of places. The server still orders suggestions by it; nothing renders it. |
| Admin-only `hidden` cue when **no** event there is public | `address_public` is per event, but one row stands for several; if any one is public the address does appear publicly. |

Public visitors never see a private venue: the handler strips `place` and `place_id` under the same condition as `private_address`, since `"MST House"` identifies a household as precisely as its street number.

---

## `MonthThemeCard`
The month's theme and memory verse, rendered between the month navigation and the calendar grid.

**File:** `components/features/calendar/MonthThemeCard.tsx`

**Props**
| Prop | Type | Description |
|------|------|-------------|
| `content` | `CalendarYearContent \| null` | The **year's** row. Reads `theme`, `verse_text`, `verse_reference` and `machine_translated`. The month's freeform note is a different object entirely, owned by the info strip below the grid |
| `accent` | `string` | The month's active accent hex - the same value the headline and grid header use |
| `isAdmin` | `boolean` | Gates the Edit affordance and the empty-state prompt |
| `onEdit` | `() => void` | Opens `EventModal` in `note` mode; `CalendarShell` owns that state |

**Client component:** yes (`useTranslations`, and `matchMedia` for the dark-mode ink; see below)

Its labels come from the `Calendar` namespace in `messages/*.json` (`themeLabel` → "Câu gốc" is the term Vietnamese congregations actually use for a memory verse, not a literal rendering). The theme and verse themselves arrive already in the right language from the API.

### It is the year's theme, not the month's
One theme and one verse cover a whole year, so the same card renders on all twelve months. It shipped month-scoped and that was wrong; migration `000018` moved the data and this component only had to change which object it reads.

### Why it sits above the grid
The freeform note already renders in the info strip *below* the grid. That is the right rank for logistics ("bring guests", an address) and the wrong rank for the frame the rest of the month hangs on. The two split by **kind**, not by table - one `calendar_month_notes` row backs both.

### Why one card, not two blocks
Theme and verse are the same kind of content at different lengths. Two separate blocks read as two things each asking for attention; one block with two zones reads as "this month's focus", which is what it is. The split is 1:2 on `@xl` and up, matching their natural lengths, and stacks on mobile.

### Layout rules worth knowing
- **The divider only exists when both cells do.** Each field owns a cell and renders conditionally, so a theme with no verse spans the card rather than printing an empty half with a rule against it.
- **Empty means absent, for visitors.** With `theme` and `verse_text` both empty the component returns `null` - no empty shell - mirroring how the info strip hides itself. Admins instead get a dashed prompt, reusing the page's existing dashed `+ Add` chip idiom.
- **The badge reads `card_machine_translated`, not `machine_translated`.** The latter describes the freeform note in the strip below the grid, which this card does not display. One row-wide flag made each badge answer for the other's text - the note's badge lighting up because the theme was unapproved, and vice versa. A badge must describe the text beside it.
- **`data-export-hide` on the admin affordances only.** The Discord PNG export should carry the theme and verse - they are the month's headline - but not an Edit button.

### `.ink-on-ground` - the contrast rule
All card text takes its colour from `deriveRamp(accent)` (`lib/color.ts`), never the raw accent. Three of the twelve `MONTH_THEMES` accents fail WCAG AA as 9px text on `--background`: April's `#BEB5FA` at 1.78:1, October's `#B25A73` at 4.32:1, and any light custom accent an admin picks.

The wrinkle `deriveRamp` does not cover on its own: its `text` value is always **dark**, because it was written for event chips that supply their own light `highlight` fill. This card paints straight onto the page ground, which is `#17101a` in dark mode, where dark ink disappears. So dark mode takes `ramp.highlight` - the light end of the same ramp, same hue.

The card hands both ends to CSS: `accentInkOnGround(accent)` returns `{ '--ink-light': ramp.text, '--ink-dark': ramp.highlight }` and each label carries the `.ink-on-ground` class, which picks one from the theme. Until 2026-11-15 this was a `useAccentInk` hook reading next-themes' `resolvedTheme`; the class does the same job with no light-ink flash before hydration and no theme hook, so the card no longer imports `next-themes`. See "Calendar colours in dark mode" below for the two classes and everything else that uses them.

**Client component:** yes

---

## Calendar colours in dark mode - `.ink-on-ground` and `.fill-on-ground`
A calendar colour (the month accent, an event's category colour) is one stored value, and most of them are dark. Anything that paints one **without a light fill of its own behind it** is fine on the near-white light page and close to invisible on the dark one. Two classes in `app/globals.css` make the theme choose between two values the component supplies inline:

| Class | For | Custom properties |
|---|---|---|
| `.ink-on-ground` | Text painted straight on the page | `--ink-light`, `--ink-dark` |
| `.fill-on-ground` | A solid bar with text on it; fill and ink flip together | `--fill-light` + `--on-fill-light`, `--fill-dark` + `--on-fill-dark` |

The dark pair is always the ramp's `highlight` (as ink on the page, or as the bar's fill) and `text` (as ink on that fill) - the pair an `EventChip` already uses, which is why chips never needed this. `lib/__tests__/color.test.ts` pins `highlight` at 4.5:1 or better against both dark grounds.

| Where | Class | Light (unchanged) | Dark |
|---|---|---|---|
| Month title (`CalendarShell`) | ink | raw accent - the hero treatment | `highlight` |
| Strip labels: Birthdays, Bible Study, Notes, Locations (`CalendarShell`) | ink | raw accent | `highlight` |
| Theme card labels and verse reference (`MonthThemeCard`) | ink | `text` | `highlight` |
| Phone grid weekday letters (`CalendarGrid`) | ink | raw accent | `highlight` |
| Weekday header bar (`CalendarGrid`) | fill | accent fill, `headerText` on it | `highlight` fill, `text` on it |
| Today circle (`CalendarGrid`) | fill | accent fill, white on it | `highlight` fill, `text` on it |
| Multi-day ribbon (`EventBanner`) | fill | `text` fill, white on it | `highlight` fill, `text` on it |

Measured before the change, against the dark card `#221722`: November's `#5D1841` title 1.38:1, a black ribbon's fill 1.04:1. After: every month accent's `highlight` is 7.6-10.0:1.

Two smaller dark-mode lifts ride along as plain Tailwind `dark:` variants, because they are fixed colours rather than ramp colours: the Locations address (`text-sky-700 dark:text-sky-300`, 3.14:1 to 11.19:1) and the year beside the month title (`text-muted/50 dark:text-muted/80`).

Not covered, deliberately: birthday names keep their own fixed gold (`.birthday-name`), and the admin-only accent button and month picker still use the raw accent - they never reach the PNG.

**Why CSS and not a theme hook:** a JS check paints the light value first and corrects after hydration, cannot be used in a server component (`EventBanner`, `EventChip`), and next-themes needs the `.dark` class and the media fallback paired - see known-quirks. The PNG export copies the computed colour either way.

---

## The exported PNG is set in one typeface
On the website the month title and the year's theme are Baloo 2, the face every page heading uses, so they match their surroundings. Cut out as an image the calendar has no surroundings and two faces read as a mistake - the hand-made paper calendar it imitates is set in one. So for the capture only:

```css
[data-exporting],
[data-exporting] * {
  font-family: var(--font-sans, system-ui, sans-serif) !important;
}
```

Everything takes Nunito, the face the event chips use. Sizes and weights are untouched. `!important` is needed because the masthead sets `font-family` inline. The rule is switched on by the same `data-exporting` attribute `exportCalendarToPng` already sets for the wrap, reveal and lane-height rules, so the **live page is unchanged** - the owner chose PNG only.

---

## `EventModal`
The admin create/edit sheet for a calendar event, and the "This Month" editor (same component, three modes: `create`, `edit`, `note`).

In `note` mode it edits **two different scopes** in one form and one Save: the year's **Theme** and **Memory verse** + **Reference**, and the month's freeform **Note**. The labels carry the scope - `Theme for 2026`, `Note for Oct` - rather than a sentence explaining it.

Saving fires two writes, year first: if that fails the note is untouched and the admin can retry without half their edit already committed.

**The verse is the one field never sent to the AI** - a model asked to translate scripture returns a paraphrase, not the published wording a congregation memorises. It currently shows in the language it was written in on both locales.

**The form carries no explanatory prose.** Labels and placeholders only - the placeholders (`Walking in Gratitude`, `Give thanks in all circumstances…`, `1 Thessalonians 5:18`) show the shape of each field better than a sentence under it would. Anything that needs a paragraph to explain belongs in these docs, not in the sheet an admin uses every month. They travel together because they share a `(year, month)` row and are filled in at the start of a month; splitting them would mean two round trips and a fourth top-level admin choice on a page that already has three. Each input seeds from its `*_source` twin, so the modal edits the authored text even when the page behind it is displaying a Vietnamese translation.

**Calendar admin deliberately does not live on the admin dashboard.** The FAB, the info-strip note link, the accent picker and this modal are all in-place on the calendar page; `app/[locale]/admin/page.tsx` has no calendar section at all. A dashboard form for the theme would scatter calendar editing across two surfaces.

**File:** `components/features/calendar/EventModal.tsx`

**Props**
| Prop | Type | Description |
|------|------|-------------|
| `mode` | `'create' \| 'edit' \| 'note'` | Which form to render |
| `date` | `string \| null` | `YYYY-MM-DD` for `create` |
| `event` | `CalendarEvent \| null` | The event being edited, for `edit` |
| `monthNote` | `CalendarMonthNote \| null` | Existing note, theme and verse, for `note`. Each field seeds from its `*_source` twin where present |
| `year` / `month` | `number` | Target month for `note` mode |
| `accessToken` | `string \| null` | Bearer token for every write |
| `onSaved` | `() => void` | Tells `CalendarShell` to refetch the month |
| `onClose` | `() => void` | Unmount after the exit animation |

### Time (since 2026-12-05)

An optional **Time** field (`<input type="time">`) sits above *Multi-day event*. Empty means all day, so a birthday needs no extra step. On a phone it opens the native picker. A small × appears once a value is set, because desktop browsers give no obvious way to empty a time input. The state holds exactly what the input produces (`"HH:MM"` or `''`), so it goes to the API unparsed: `start_time: startTime || null` on create, and `start_time: startTime` on edit, where `''` tells the backend to clear it. The admin form is English-only like the rest of it; only the public display is localised.

### Repeats - several weeks of the month (since 2026-12-05)

`RecurrenceField`'s Custom panel, monthly mode: the old single line "On the first Thursday" became `MonthlyWeekdayRow`, a chip row: `On the [1st] 2nd [3rd] 4th Last Thursday`. The weekday is still taken from the event's date, so this adds tap targets but no dropdown. The chip for the event's own week is **selected and locked**, because the first row of a series is the event's date and a rule that skipped it would describe a series that starts somewhere else. There is no `5th` chip, since `Last` covers it. Chips are ordered by `MONTH_WEEKS`, so the rule text is stable (`BYDAY=1TH,3TH`) whatever order they were tapped in. Nothing changes for an admin who never opens Custom.

### The three growable pickers

All three sets used to be closed and could only grow via a deploy. Since migration `000012` an admin grows them at runtime.

**Type** - chips come from `GET /calendar/event-types`, with `EVENT_TYPE_LABELS` as the pre-fetch fallback so the row never flashes empty. A trailing dashed `+ Add` chip swaps into an inline text input; Enter calls `POST /calendar/event-types` (the Linear/Airtable creatable-combobox pattern). The new type **inherits the icon and color currently selected**, so it is born looking like the event being built. The slug is derived server-side, making creation get-or-create.

**Icon** - `ICON_LABELS` leads with `ICON_NONE`, so a dashed **"None"** tile is naturally the first cell in the grid. It is a selectable state in the radio group, not a separate clear button - the Notion/Asana convention.

**Color** - built-in swatches, then the shared custom palette from `GET /calendar/palette`, then a dashed `+` that opens `CustomColorPopover`. An **Edit** toggle (shown only when saved swatches exist) reveals per-swatch remove badges; it is a toggle rather than hover so it works on touch, mirroring GoodNotes' "Edit → Remove Color".

### The Location section

Behind the "Location" toggle sit three controls that together keep the calendar's venue list clean.

**Address box + suggestions.** Typing filters the venues from `GET /calendar/places` (admin-only, unlike the two vocabulary reads above - it returns street addresses regardless of `address_public`). Tapping one fills the address *and* pins which place this event belongs to.

> **Do not add address matching to the filter.** It is a plain case-insensitive substring test over the name and address, purely for presentation. Whether two addresses *are* the same place is decided server-side by `model.NormalizeAddressKey`, and a second implementation here would drift from it.

Picking a suggestion is what actually **prevents** a duplicate rather than hiding one. Normalization folds `101 Main Street` into `101 Main St`, but it cannot fold a genuine typo like `10 Main St` - that becomes a second venue with its own model call and its own row in the Locations strip.

**"Shown in Locations as"** appears once the event has a venue, and is the only way to fix a wrong AI-proposed name. It has to exist: the name renders on the public calendar and inside the exported PNG, and re-typing the address resolves back to the *same* place by design, so there is no editing around a bad label. It calls `PATCH /calendar/places/:id`, which sets `name_source='admin'` and permanently locks the naming worker out of that row. The helper line ("Renaming updates every event at this address") is always shown, because a rename here is not a local edit.

**It commits with the modal's Save, not a button of its own.** It used to have a separate `Rename` button, and an admin who typed a new name and pressed Save lost it silently - the field sits inside the event form, so Save is what anyone expects to persist it. `commitPlaceRename` runs at the top of `handleSubmit`, *before* the event write: a rename failure then leaves nothing changed and the admin can correct it and save again, where doing it afterwards would strand a saved event behind an error the closing modal swallows. It no-ops unless the name actually changed, and an emptied box means "leave it alone" rather than "erase the venue's name" - the public calendar would otherwise print a bare address.

The input is capped at 40 characters to match `model.MaxPlaceNameLen`, so an admin hits a stop rather than a 400.

**"Show on website"** is unchanged and still per event. Note it now governs the *venue* too: the handler strips `place` alongside `private_address`, since `"MST House"` identifies a household as precisely as its street number.

Not implemented, deliberately: a "this looks like an existing place" hint on blur. It would need the frontend to decide address identity, which is exactly the drift the filter comment warns against.

### Details worth knowing

- **Fetches fail soft.** All three requests are `.catch(() => {})`. A flaky network degrades the *flexibility* (built-in chips and swatches still work, the address box stays a plain textarea) rather than blocking event creation.
- **Suggestion blur is delayed 150ms.** `mousedown` fires before `blur`, but the `click` that picks a suggestion would be lost if the list unmounted on blur.
- **Escape is layered.** The inline type input and `CustomColorPopover` each call `stopPropagation()` on Escape, so the first press cancels the inner control instead of discarding the whole form.
- **Unknown values are never dropped.** If the event's type is missing from the fetched list, or its hex is no longer in the shared palette, the chip/swatch is appended anyway - so editing an old event never silently reassigns its category or looks like nothing is selected.

**Client component:** yes (portal, state, keyboard effects)

---

## `CustomColorPopover`
The "Custom" half of the calendar color picker - a small popover for dialing an arbitrary color and either using it once or saving it to the shared palette.

**File:** `components/features/calendar/CustomColorPopover.tsx`

**Props**
| Prop | Type | Description |
|------|------|-------------|
| `initial` | `string` | Where the picker starts - the event's current color when that is already a hex, otherwise a neutral seed |
| `onApply` | `(hex: string) => void` | Use this color on the event **without** saving it to the shared palette |
| `onSaveToPalette` | `(hex: string) => Promise<void>` | Use it **and** save it as a swatch every admin will see; rejection surfaces inline |
| `onClose` | `() => void` | Asks `EventModal` to unmount the popover |

**Design provenance:** this is the GoodNotes color model. The preset swatch grid handles the common case; the `+` opens this popover for "I want our exact Christmas red", and saving writes the color back into the grid permanently. Swatches are unnamed on purpose - naming each one is ceremony a church admin would not maintain.

**Two commit paths, deliberately.** "Use this color" and "Save to palette" are different intents: using a color once should not silently grow a palette every other admin has to look at.

**Live preview renders BOTH renderers.** A single-day chip paints `text` on the `highlight` tint, while a multi-day banner paints white on the `text` color. A color can look fine in one and poor in the other, so the popover shows both samples - the GitHub-label live-preview idea applied to this codebase's two paint directions.

**Escape handling:** the keydown listener is registered in the **capture** phase and calls `stopPropagation()`, so the first Escape closes this popover rather than the `EventModal` behind it.

**Client component:** yes (state, keyboard + outside-click effects)

---

## `AccentColorPicker`
Inline contextual popover that lets an admin pick the accent color for the currently-viewed calendar month.

**File:** `components/features/calendar/AccentColorPicker.tsx`

**Props**
| Prop | Type | Description |
|------|------|-------------|
| `monthLabel` | `string` | "May 2026" - shown in the popover heading |
| `currentAccent` | `string` | Saved (or default) hex used to revert the live preview when the user cancels |
| `onPreview` | `(hex: string) => void` | Pushes a hex up to `CalendarShell` for instant preview as the user clicks swatches or moves the native color input |
| `onSave` | `(hex: string) => Promise<void>` | Persists the choice; rejection surfaces the inline "Couldn't save, try again" message |
| `onClose` | `() => void` | Asks the parent to unmount the popover |
| `saving` | `boolean` | Disables buttons + shows the "Saving…" label on the save button |

**Data flow**
1. Mounted by `CalendarShell` only when `isAdmin` is true and the user clicked the "Accent color" trigger.
2. Internal `picked` state mirrors what the user has selected. Every swatch click and color-input change calls `onPreview(picked)`, which the shell uses to render an ephemeral preview without touching `monthSettings`.
3. Save calls `onSave(picked)`, which the shell wires to `PUT /api/v1/calendar/months/:year/:month/settings`.
4. Cancel / outside click / Escape revert the preview to `currentAccent` and close the popover.

**Client component:** yes (state, keyboard + outside-click effects)

---

## `DayEventsModal`
The sheet that opens when a day is tapped: every event on that day, with an edit pencil and "Add another" for admins.

**File:** `components/features/calendar/DayEventsModal.tsx` - client component (portal, keyboard, animation state).

| Prop | Type | Description |
|------|------|-------------|
| `date` | `string` | `YYYY-MM-DD` of the day shown |
| `events` | `CalendarEvent[]` | That day's events, already in server order: all day first, then by `start_time` |
| `isAdmin` | `boolean` | Shows the edit pencil and "Add another" |
| `onEdit` | `(event) => void` | Opens `EventModal` in edit mode |
| `onAddNew` | `() => void` | Opens `EventModal` in create mode for this day |
| `onClose` | `() => void` | Unmount after the exit animation |

**Start time (since 2026-12-05).** A timed event shows its time before the title, formatted by `formatEventTime` (`lib/event-time.ts`) for the page's locale from `useLocale()`: `7:00 PM` in English, `19:00` in Vietnamese. It is in the title's own colour because it sits on the category's light fill, which `colors.text` assumes. All-day events show nothing extra. The month grid chips and the PNG export do **not** show times yet - cells are already at `DESKTOP_CELL_BUDGET`. This sheet is where "what time?" gets answered.

## `EventChip`
The "highlighter swipe" chip used to render a single calendar event inside a day cell - bold category-colored text on a saturated marker tint, echoing the hand-made paper calendars.

**File:** `components/features/calendar/EventChip.tsx`

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `title` | `string` | required | Event title shown in the chip (truncates inside narrow cells) |
| `icon` | `string` | required | Icon key resolved by `CalendarIcon`; rendered only in the full (non-compact) variant |
| `color` | `string` | required | A named palette key **or** a 6-digit hex, passed through `resolveColor()`; supplies the `highlight` tint and `text` color |
| `tooltip` | `string` | `title` | Native hover tooltip - the desktop grid passes the event's notes so full text is reachable when truncated |
| `compact` | `boolean` | `false` | Mobile variant: smaller text, tighter padding, no icon for the ~50px columns |
| `subtitle` | `string` | - | A second line under the title: the venue's name, so a Bible study chip can say whose house it is at |

### The `subtitle` line (venue name)

Supplied by `chipSubtitle(e)` in `CalendarGrid`, which returns a name only for a `bible_study` event that has a place. Other types are at the church, where a second line reading "Church" under every chip would be noise. **Weekday is deliberately not part of the condition** - nothing in the codebase distinguishes a Friday study (a weekly one carries `BYDAY=FR` inside its RRULE string and nothing else), and a Tuesday study at a home benefits identically.

**Why a second line rather than appending to the title.** A chip is about 24 characters wide in the 1100px PNG export, which `Friday BBS - Hoang House` exactly fills, so appending would clip the moment a surname ran long - and a PNG has no tooltip to recover it. Composing at render time also means a place rename updates every chip at once, where text baked into `title` would go stale and would re-queue the title for translation (changing a title resets `approved_by` to `NULL` and revokes any human-approved Vietnamese).

**It costs 2 rows in the cell budget.** `chipRows` charges a subtitled chip the same as a birthday, because it really is two lines tall. Miss this and `DESKTOP_CELL_BUDGET` under-counts, a busy day's cell grows past its ~115px box, and that week's row ends up taller than the other four in the exported PNG - the exact failure the budget was introduced to prevent. `chipSubtitle` is exported and used by both `chipRows` and the three chip call sites so the cost and the rendering cannot drift apart.

**It renders on mobile too.** A ~53px column clips it to roughly `Hoang Hous`, which still answers "whose house" better than nothing; `DayEventsModal` carries the full name for the tap-through. The compact variant has no tooltip and the export has none either, which is why the truncated line is shown rather than hidden behind hover.

**The compact chip cuts, it does not ellipsize.** Both its lines use `overflow-hidden whitespace-nowrap` rather than `truncate`: inside a ~42px content box the `…` costs a character or two of the actual title, and at that size a hard cut already reads as "there is more". Overflowing text stays anchored to the start edge despite the inherited `text-center`, so only the tail is lost. The full (desktop/export) chip still uses `truncate` - it is wider, it has a tooltip, and the PNG is a printed artifact where the ellipsis is the honest signal.

**The PNG export shows titles in full.** The full chip's title and subtitle lines carry `data-export-wrap`. On screen they stay one truncated line - the cell is a fixed ~115px box and the hover tooltip plus `DayEventsModal` recover the rest - but `exportCalendarToPng` sets `data-exporting` on the calendar root, and the unlayered rule in `globals.css` flips those lines to `white-space: normal` so they wrap to as many rows as the title needs. Cells grow taller; that is the same trade the `[data-export-reveal]` rule makes, because the image is the only copy a Discord reader gets. (Unlayered on purpose: Tailwind's `truncate` sits in `@layer utilities`, and unlayered rules outrank layered ones regardless of specificity.)

**Data flow:** pure presentational. `CalendarGrid` maps each **single-day** event to an `<EventChip>` in both its desktop (full) and mobile (`compact`) grids, so the look stays identical and the PNG export (which renders the desktop grid) matches the live page. Multi-day events are rendered as `<EventBanner>` ribbons instead (see below).

**Birthday special case:** when `icon === 'cake'` the full (non-compact) variant renders a standalone layout - a large `<CakeMarker>` (the local Apple cake image) with the name beneath it and **no** highlighter pill - mirroring how the cake simply sits in the day box on the paper calendars.

Because it has no pill, the name is the one chip text painted straight onto the page ground, so it carries `.birthday-name` and passes `--ink-light` instead of a flat `color`. Light mode keeps the event's colour; **dark mode uses one warm gold** (`--birthday-ink`) for every birthday, because `colors.text` is 1.04:1 on the dark page for a black-coloured birthday and a per-event tint made birthdays harder to spot than one consistent colour. Same treatment on the info strip's Birthdays column. See `docs/agents/known-quirks.md`.

**No-icon case:** when `icon === 'none'` the chip drops both the icon **and** the flex gap. `CalendarIcon` already renders nothing for `'none'`, but a leftover `gap-1` would push the title off-centre inside the pill.

**Client component:** no (no `"use client"`; renders inside the client `CalendarGrid`)

---

## `EventBanner`
The multi-day ribbon used to render an event that spans more than one day across the calendar grid - a solid category-colored bar like "Youth Camp May 22-25" on the hand-made paper calendars.

**Dark mode flips the pair.** In light mode the bar fills with the dark `text` value and writes white on it. On the dark page that fill sinks into the cell (a black ribbon measured 1.04:1 against it, leaving white words floating on nothing), so in dark mode the bar takes the pair a chip uses: light `highlight` fill, dark `text` ink. Done with `.fill-on-ground` and four inline custom properties, so this stays a server component - see "Calendar colours in dark mode".

**File:** `components/features/calendar/EventBanner.tsx`

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `title` | `string` | required | Event title, centered and truncated within the bar - except in the PNG export, where it wraps to full lines (see below) |
| `color` | `string` | required | A named palette key **or** a 6-digit hex, passed through `resolveColor()`. In light mode the bar fills with the dark `text` value and writes **white** on it (dark mode: `highlight` fill, `text` ink) - which is why `deriveRamp` guarantees `text` clears WCAG AA against white, not just against the chip tint |
| `roundStart` | `boolean` | required | Round + inset the left end (true only on the segment that begins the span) |
| `roundEnd` | `boolean` | required | Round + inset the right end (true only on the segment that ends the span) |
| `tooltip` | `string` | `title` | Native hover tooltip (the event's notes) |

**Data flow:** pure presentational. `CalendarGrid` splits events into single-day (`EventChip`) vs multi-day (`end_date > date`). For each week row it computes per-week banner **segments** (column start/span, lane, and whether each end is a true span end) with a greedy lane assignment, then absolutely positions one `<EventBanner>` per segment over the week's columns. `roundStart`/`roundEnd` keep a run that crosses a week boundary reading as continuous. The banner layer is `pointer-events-none` so a click falls through to the day cell (which opens the day-events list, matched by range).

**The export widens the lane rather than clipping the title.** A ribbon cannot just grow the way a chip can: it is absolutely positioned in a fixed-height lane, and every day cell reserves exactly `laneCount * lane height` of top padding to keep its chips clear of the stack. So `CalendarGrid` emits that height as `var(--calendar-lane-h, 22px)` in **both** places that read it - the cell's `paddingTop` and the ribbon's `top`/`height` - and `globals.css` raises the variable to `42px` under `[data-exporting]`. Both formulas move together, so a taller ribbon never lands on a chip. 42px holds three wrapped 11px lines; a longer title clips instead of colliding. The title span carries `data-export-wrap` like the chip's.

**Client component:** no (renders inside the client `CalendarGrid`)

---

## `InfoTip`
A small "i" circle that opens a tasteful info popover on hover (desktop) or tap (touch) - a reusable explainer for any setting or metric that needs a note. Fades and scales in over 150 ms and fades out before unmounting.

**File:** `components/ui/InfoTip.tsx`

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `children` | `ReactNode` | required | The explanation rendered inside the popover |
| `label` | `string` | `'More info'` | Accessible label for the trigger button |
| `hover` | `boolean` | `true` | Open on mouse-enter (120 ms delay) and close on mouse-leave (160 ms delay) as well as on click. Click still toggles so phones work |

**Behavior:** the popover is rendered through a **portal** and positioned with `fixed` coordinates from the trigger's rect, so it never gets clipped by an ancestor's `overflow` (e.g. inside the scrolling `EventModal` body). Closes on outside click, Escape, scroll, or when the pointer leaves both trigger and popover. Since 2026-11-05 it is also the "i" beside every metric on the analytics dashboard. First used for the calendar's "Show on website" address toggle to explain that the flag only affects the public site - the export always includes the address.

**Client component:** yes (state, portal, outside-click/scroll listeners)

---

### Analytics (`components/features/analytics/`)

The admin dashboard at `app/[locale]/admin/analytics/page.tsx` and the two tracking islands. Data comes from `lib/analytics-api.ts` (six admin GETs) against one shared `DateRange` and one shared `Audience`; the page fetches everything in parallel on a change and holds the previous render at reduced opacity while a refetch is in flight. Admin UI is English-only like the other admin pages. Colors: `--viz-1` (plum) and `--viz-2` (violet), validated for both modes - see `frontend.md` -> "Analytics tracking".

**Every label and explanation lives in `copy.ts`.** The page is read by church leaders, not engineers, so labels are everyday phrases ("Visits", "Came back", "Typical visit length", "Website health") and every metric carries an `InfoTip` "i" whose text says how it is counted in two or three plain sentences. Technical words (session, median, p95) appear only inside a tip, after the plain phrase. `copy.ts` exports `TILES`, `SECTIONS`, `PIPELINE_ROWS`, `POST_COLUMNS`, `HEALTH_COLUMNS`, `AUDIENCE`, plus the `EVENT_LABELS` / `DEVICE_LABELS` / `TYPE_LABELS` maps; each entry is a `Copy = { label, tip }`. Change wording there, not in the components. This is the one admin screen where the owner asked for explanations inside the UI (2026-11-05); it does not loosen the no-helper-text rule on forms.

#### `SectionTitle`
Card heading (`.t-card`) with the "i" beside it and an optional right-hand control (a table toggle). Every panel uses it so the explanation sits in the same place everywhere.
| Prop | Type | Description |
|------|------|-------------|
| `copy` | `Copy` | Label + tip from `copy.ts` |
| `right` | `ReactNode` | Optional control rendered on the right |
**Client component:** no.

#### `TrackerMount`
Renders nothing. Mounted once in `app/[locale]/layout.tsx`. Sets tracker context (`locale` from next-intl), resolves tracker auth from `useAuth` (`setAuth({ token })` once `loading` is false; a signed-out `hint` releases the hold on first paint), fires `page_view` on every `usePathname()` change (closing the previous page with `page_leave` + visible duration), wires `visibilitychange` / `pagehide` / `pageshow(persisted)`, and flushes any queue persisted from a previous visit. The token travels in the `Authorization` header; the server decides audience from it.  
**Props:** none. **Client component:** yes.

#### `ReadTracker`
Invisible 1px sentinel placed inside `PostCard` before the header strip. An `IntersectionObserver` fires `post_read` once the sentinel has been on screen for two continuous seconds, once per post per tab (module-level `Set`).
| Prop | Type | Description |
|------|------|-------------|
| `postId` | `string` | The post the read is attributed to (`props.post_id`) |
**Client component:** yes.

#### `AudienceToggle`
Three pills - Visitors / Admins / Everyone (`AUDIENCE_OPTIONS` in `copy.ts`) - in the filter row beside the date range. No label or tip beside them: the owner removed "Who to count" and its explanation on 2026-11-06, the pill names stand on their own. Scopes every panel on the page at once. Default Visitors (`public`), the leadership-facing view.
| Prop | Type | Description |
|------|------|-------------|
| `value` | `Audience` | `'public' \| 'admin' \| 'all'` |
| `onChange` | `(a: Audience) => void` | Called with the new slice |
**Client component:** yes.

#### `DateRangePicker`
The single filter row above every chart (never a filter per card). Preset pills (7 days / 30 days / 90 days / 12 months) plus a Custom mode that reveals two native date inputs.
| Prop | Type | Description |
|------|------|-------------|
| `preset` | `RangePreset \| 'custom'` | Which pill is active |
| `range` | `DateRange` | Current `{from, to}` (YYYY-MM-DD, inclusive) |
| `onChange` | `(preset, range) => void` | Called with the new preset and resolved range |
**Client component:** yes.

#### `StatTile`
Plain-language label with its "i" explanation, value in the body sans (proportional figures), and either a signed delta vs the previous period or a caption. Deltas are ink-colored on purpose - up is not always good.
| Prop | Type | Description |
|------|------|-------------|
| `copy` | `Copy` | Label + tip from `copy.ts` (`TILES.*`) |
| `value` | `string` | Pre-formatted (see `format.ts`) |
| `delta` | `number \| null` | Ratio; omitted/null hides the line |
| `caption` | `string` | Shown when there is no delta |
**Client component:** no.

#### `TrendChart`
Recharts `AreaChart`: 2px lines, 10% wash, horizontal hairline grid only, legend whenever there are two series, tooltip in surface tokens, no animation. A "Show table" toggle renders the same rows as a table so every value is reachable without a pointer. Empty state when all values are zero. Heading and tip come from `SECTIONS.trend` ("Visitors per day" / "per week" by bucket).
| Prop | Type | Description |
|------|------|-------------|
| `series` | `TrendSeries[]` | `{ key, label, points, colorVar }` - at most two; `colorVar` is `'--viz-1'` or `'--viz-2'` |
| `bucket` | `'day' \| 'week'` | Labels the table's first column |
**Client component:** yes.

#### `HourHeatmap`
7 x 24 grid (Sunday first) of page views from the `hour` breakdown (`<dow>-<hour>` dimensions). One hue mixed into the surface (`color-mix(in oklab, var(--viz-1) N%, var(--surface))`, 8% to 100%) - a sequential ramp. Every cell has a `title` and `aria-label`; a table twin sits behind a toggle; a five-step legend underneath.
| Prop | Type | Description |
|------|------|-------------|
| `rows` | `AnalyticsBreakdownRow[]` | Output of `getBreakdown(..., 'hour', 50)` |
**Client component:** yes.

#### `BreakdownTable`
Ordered top-N list: label, count + share, and a 6px bar in `--viz-1` (one hue for every row - nominal categories get no ramp).
| Prop | Type | Description |
|------|------|-------------|
| `copy` | `Copy` | Heading + tip (`SECTIONS.topPages` / `actions` / `devices` / `sources`) |
| `rows` | `AnalyticsBreakdownRow[]` | Sorted desc by the server |
| `labelFor` | `(dimension) => string` | Optional display mapping (event names, device names, `direct`) |
| `emptyText` | `string` | Optional empty state |
**Client component:** no.

#### `ContentTable`
Per-post rows: post, kind, published date, times read in range, reactions all-time. Sorted by reads server-side (max 50). Column headers for the two numbers carry their own "i" (`POST_COLUMNS`).
| Prop | Type | Description |
|------|------|-------------|
| `items` | `ContentStat[]` | From `getContent` |
**Client component:** no.

#### `PipelinePanel`
Definition list of translation-quality and velocity numbers in plain words (`PIPELINE_ROWS`), each row with its own "i"; "Approved without changes" also prints its share of all approvals.
| Prop | Type | Description |
|------|------|-------------|
| `stats` | `PipelineStats` | From `getPipeline` |
**Client component:** no.

#### `RequestsTable`
Titled "Website health". Per-route request count, failures, failure rate, usual speed (p50) and slow moments (p95), every column header with its own "i" (`HEALTH_COLUMNS`). Route patterns are shown with plain names ("Posts list", "Calendar", "This dashboard") from a map in the component; unknown patterns fall back to the raw pattern. `(unmatched)` never appears: the backend excludes it and migration `000022` deleted the historical rows.
| Prop | Type | Description |
|------|------|-------------|
| `routes` | `RouteStat[]` | From `getRequests` |
**Client component:** no.

#### `format.ts`
`compact`, `percent`, `duration`, `shortDate`, `longDate`, `delta`, `DOW`, `hourLabel` - so a tile and a table print the same value the same way.

---

### Assistant (`components/features/assistant/`)

#### `ChatBox`
Floating AI assistant widget for the church website, appearing as a FAB in the bottom-right corner.

**Props:** none  
**Client component:** yes (state, conversation history, FAB toggling, scrolling effects)  
**How it works**
1. When clicked, opens a floating 380x520px dialog with an intro card.
2. Offers four quick-question chips when empty. Clicking one sends that question immediately.
3. Submits queries via `chatWithAssistant` from `lib/assistant.ts`.
4. Saves full message entries with their citation sources to render inline.
5. Employs typing indicators and handles network/rate-limit errors gracefully.

---

#### `ChatMessage`
A single message bubble in the AI assistant conversation list.

**Props**
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `role` | `'user' \| 'assistant'` | required | Message sender role |
| `content` | `string` | required | Text content from the user or assistant |
| `sources` | `AssistantSource[]` | optional | Citation source references returned by the RAG backend |

**Visuals:** User bubbles are primary (terracotta) aligned right. Assistant bubbles are surface-toned with a border, aligned left. Renders markdown-lite bold formatting (`**text**`) and safely escapes HTML to prevent XSS. Sources are rendered as labeled chips with icons.  
**Client component:** yes

---

#### `TypingIndicator`
Three-dot staggered bouncing typing indicator for the assistant thinking state.

**Props:** none  
**Client component:** yes

---

## Adding a new component - checklist

1. Place it in `components/ui/` (no business logic) or `components/features/<domain>/` (with logic).
2. Add `"use client"` only if the component uses hooks or browser APIs.
3. If the component calls the backend, use `lib/api.ts` helpers - never call `supabase` directly for reaction or fingerprint-scoped data.
4. **Update this file** (`docs/components.md`) with the component name, props table, and a brief description of its data flow.
5. Update `docs/agents/frontend.md` folder structure if the file is new.
