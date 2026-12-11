# PLAN 2026-12-11 - Gallery speed, Phase 2 (smaller copies at upload)

**Status:** waiting for the owner's approval. Nothing below is built. The owner chose to skip the
design council and go with his instinct: resize in the admin's browser, keep originals.

**Goal.** Visitors never download an original photo again. Every gallery photo gets a 640 px
thumbnail and a 2,048 px display copy, made in the admin's browser at upload, with its width and
height stored. Uploads go straight to R2 with a real progress bar. Originals are kept, with GPS
removed, behind a "Download original" button. The upload cap rises from 10 MB to 100 MB, last.

**Scope.** Gallery albums only. Editor body images (`/api/v1/uploads/image`) and the hero video
keep their current routes and their 10 MB limit.

**Facts this plan rests on (checked in the code on 2026-12-11).**
- `post_images` has `storage_key` and `display_order` only. `display_order` is `MAX + 1` when each
  upload finishes, so order and the cover follow upload finish order.
- `PostService.Delete` deletes the row and lets `post_images` cascade. Nothing is removed from R2.
  There is no endpoint to remove one photo.
- Gallery URLs are built at read time from `R2_PUBLIC_URL + key` (`attachImages`), so new keys need
  no URL migration.
- Keys never get reused (`images/posts/{post}/{unixnano}{ext}`), so long caching is safe.
- Production: 6 albums, 64 photos, 137 MB. About 1.7 GB of the bucket belongs to no album.

---

### Phase 1 - Database

| File | Change | Why |
|---|---|---|
| `backend/migrations/000024_post_image_copies.up.sql` | `alter table post_images add column if not exists`: `width int`, `height int`, `display_key text`, `thumb_key text`, `placeholder text`. All nullable. New table `pending_uploads (base_key text primary key, post_id uuid, created_at timestamptz default now())` | Nullable keeps the 64 existing rows valid until the backfill fills them. `width`/`height` describe the **display copy after rotation**, which is what the viewer draws. `pending_uploads` records every upload address handed out, so abandoned ones can be found and deleted (Phase 2, cleanup) |
| `000024_post_image_copies.down.sql` | Drops the columns and the table | Required pair |

`storage_key` stays the original's key. Reusing it means no data move, and every row that exists
today already points at its original.

**Placeholder: a dominant colour, not BlurHash.** It is a 7-character hex string taken from the
thumbnail's average colour, painted as the tile's background while the photo loads. BlurHash
looks nicer but needs an encoder at upload and a decoder library in every visitor's browser for a
stand-in visible for a fraction of a second on a cached thumbnail. Easy to swap later, since the
column is plain text.

### Phase 2 - Backend

Tests first for every handler (`gallery_test.go`, mock service), as AGENTS.md requires.

| File | Change | Why |
|---|---|---|
| `internal/model/types.go` | `PostImage` gains `Width, Height *int`, `DisplayKey, ThumbKey, Placeholder *string`, and response-only `DisplayURL, ThumbURL` (`omitempty`). New request types `PresignImageRequest`, `ConfirmImageRequest`, `CopiesRequest` | The read path needs the copies' URLs. `storage_url` keeps meaning "the original", so nothing that reads it today breaks |
| `internal/storage/s3.go` | `PresignPut(key, contentType, cacheControl, expiry)`, `Head(key)` (size + type), `List(prefix)`, `DeleteMany(keys)` | Direct upload, the confirm check, orphan listing and album cleanup. All four are plain S3 calls R2 supports |
| `internal/repository/gallery.go` | `InsertPostImage` writes the new columns. `GetImagesByPostIDs` reads them. New: `SetImageCopies`, `DeleteImage`, `ImageKeysForPost`, `AllReferencedKeys`, `InsertPending` / `DeletePending` / `StalePending` | SQL only, as the layer rules say |
| `internal/service/gallery.go` | `PresignImage`: checks type (jpeg, png, webp, gif), original size (cap from `GALLERY_MAX_BYTES`, default 10 MB), and declared pixel count (250 MP, the desktop ceiling) before issuing three PUT addresses (original, display, thumb), each valid 15 minutes. `ConfirmImage`: `Head` all three, checks each exists and matches the declared type and size, deletes all three and refuses on any mismatch, else inserts the row with the client's `display_order`. A row only exists when both copies exist | The browser is not trusted. A file that fails the check never becomes a row, so no oversized original is ever served on its own |
| same | `RemoveImage(postID, imageID)` and album cleanup inside `PostService.Delete`: read all keys first, delete the row, then `DeleteMany` from R2 (best effort, logged) and `purgeCache(urls)` | Taking a photo down actually takes it down |
| same | `purgeCache`: when `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_PURGE_TOKEN` are set, calls Cloudflare's purge-by-URL API. Otherwise logs that the URLs need a manual purge | Only matters once photos.vgomne.org sits behind Cloudflare's cache (Layer 3). Until then there is no Cloudflare cache to purge |
| same | Pending cleanup: a ticker every 6 hours deletes R2 objects for `pending_uploads` rows older than 24 hours, then the rows. `ConfirmImage` deletes its row on success | Uploads started and never confirmed (tab closed mid-batch) stop costing storage |
| same | `SetImageCopies` for the backfill: presign display + thumb for an existing image, confirm, write `width`, `height`, `display_key`, `thumb_key`, `placeholder`. Optional replacement of the original when the browser found GPS in it: new key, row updated, old key deleted | Lets the backfill reuse the upload code and clean location data out of today's originals |
| `internal/service/storage_audit.go` (new) | `FindOrphans`: lists `images/posts/` and `images/body/`, subtracts every key the database references (`post_images` three key columns, `hero_videos.storage_key`, and every R2 URL found inside `posts.body`, post translations, `pages` content and calendar notes), returns counts and sizes per folder. `DeleteOrphans(listID)` deletes exactly the list a previous `FindOrphans` returned | Decided from the database, never from the public site. Body images are only referenced inside HTML, so missing that scan would delete images in posts. Never touches `videos/` |
| `internal/handler/gallery.go` | `POST /posts/{id}/images/presign`, `POST /posts/{id}/images/confirm`, `DELETE /posts/{id}/images/{image_id}`, `POST /posts/{id}/images/{image_id}/copies/presign`, `PUT /posts/{id}/images/{image_id}/copies` | Parse, validate, call the service, write JSON. Nothing else |
| `internal/handler/storage_audit.go` (new) | `GET /admin/storage/orphans`, `POST /admin/storage/orphans/delete` | Dry run first, delete second, both admin-only |
| `cmd/server/main.go` | All new routes inside `RequireAdmin`. Start the pending-cleanup ticker | Nothing new is public |

Cache-Control on every gallery object: `public, max-age=604800` (one week). Not a year: a removed
photo can sit in a visitor's browser cache for this long, and a week is the trade-off. Cloudflare's
own copy is cleared by the purge above.

### Phase 3 - Frontend form (the uploader)

Tests first in `lib/__tests__/` for every pure helper.

| File | Change | Why |
|---|---|---|
| `lib/image-header.ts` (new) | Reads width, height and EXIF orientation from the first 128 KB of a JPEG, PNG, WebP or GIF via `file.slice()`, without decoding | The pixel check has to happen **before** the photo is opened. A phone that runs out of memory reloads the tab, so a check after decoding can never show its message |
| `lib/exif-gps.ts` (new) | Removes the GPS block (and the XMP block, which can repeat GPS) from a JPEG's bytes without re-encoding. Keeps orientation and date taken. PNG, WebP and GIF originals: drop their EXIF/XMP chunks (orientation lives in the pixels for those) | Originals are public. Dropping the whole EXIF block would turn portrait originals sideways |
| `lib/image-copies.ts` (new) | `makeCopies(file)`: decodes with `createImageBitmap` honouring orientation, makes the 2,048 px long-side display copy and the 640 px short-side thumbnail as JPEG (quality about 0.82), and the dominant colour | Safari cannot encode WebP from a canvas and silently returns a far larger PNG, so JPEG everywhere |
| `lib/upload-limits.ts` (new) | Pixel limit about 50 MP on phones and tablets (`pointer: coarse`), about 250 MP elsewhere. File cap read from one constant, 10 MB until the last release step | One place for every limit, shared by the checks and the messages |
| `lib/posts.ts` | `presignImage`, `putWithProgress` (XMLHttpRequest, real upload progress), `confirmImage`, `removeImage`, `presignCopies`, `saveCopies`. Reads the login token fresh before each request | A long batch never runs on a stale token or an expired address, because each file asks for its addresses just before it starts |
| `components/features/gallery/BulkUploader.tsx` | Every rejected file shows a message with its reason (too big, too many pixels, wrong type, could not read). `display_order` fixed by the admin's selection order before anything uploads. On phones, copies are made one photo at a time, uploads of finished copies still run in parallel. Previews use the thumbnail, never the original. Percent and Retry visible without hover on touch screens. Leave-page warning kept. Accepted types list unchanged (it is what makes iPhone Safari hand over JPEG instead of HEIC). A `.heic` file from a desktop browser gets "convert it to JPEG first" | Covers every uploader gap found in review |
| `components/features/admin/EditPostForm.tsx` | For a gallery album: the photo list with a remove button per photo, and "Add photos", which opens `BulkUploader` on the existing album. This is also how an interrupted upload gets finished | Adding to an album and taking one photo down had no UI at all |

The over-limit message on a phone says the photo is too large for a phone and can be uploaded from
a computer (a 200 MP Samsung photo hits this).

### Phase 4 - Display and export

| File | Change | Why |
|---|---|---|
| `lib/types.ts` | `PostImage` gains `display_url`, `thumb_url`, `placeholder` | Mirrors the API |
| `AlbumGrid.tsx` | Cover uses `thumb_url ?? storage_url`, with `placeholder` as its background colour | Covers stop downloading originals |
| `AlbumViewer.tsx`, `lib/album-slides.ts` | Slides use `display_url` and the stored `width`/`height` (the stand-in path from Phase 1 stays for rows not yet backfilled). A "Download original" button in the viewer's toolbar opens `storage_url` | The viewer stops downloading originals |
| `RecentMoments.tsx`, `PostCard.tsx` | `next/image` source becomes `display_url ?? storage_url` | The display copy is under 8,192 px, so Vercel can always resize it |
| `app/[locale]/admin/gallery/...` | A "Make smaller copies for existing photos" button that runs `makeCopies` on every image without `display_key`, through the copies endpoints. Shows progress, safe to re-run. Meant for a computer | The 64 existing photos get copies with the same code new uploads use. No Go command and no temporary write key |
| `app/[locale]/admin/...` | A storage page: "Find unused files" shows the dry-run counts per folder, "Delete these" only after that | The 1.7 GB of orphans, removed safely |
| `messages/en.json`, `vi.json` | All new uploader, rejection, download and admin strings | Every visible string in both languages |
| `next.config.ts` | Add `photos.vgomne.org` to `images.remotePatterns`, keep `pub-*.r2.dev` | Ready for Layer 3. Old post HTML still points at r2.dev |

---

**End-to-end flow (new upload).** Admin selects files -> each file's header is read (size, type,
pixels checked, rejections listed with reasons) -> order fixed by selection -> per file: copies made
in the browser (one at a time on a phone), GPS stripped from the original -> presign (server checks
type, size, pixels again) -> three PUTs straight to R2 with progress -> confirm (server checks all
three exist and match) -> row inserted -> public grid shows the thumbnail, the viewer the display
copy, "Download original" the stripped original.

**Security.**
- Every new endpoint is inside `RequireAdmin`. Nothing public changes.
- The server re-checks type, size and pixel count at presign and again with `Head` at confirm.
  The browser's checks are for good messages, not for safety.
- Upload addresses pin the key and Content-Type and expire after 15 minutes.
- Bucket CORS (manual step below) only lets the site's own addresses upload.
- Originals lose GPS before they become public. Existing originals get cleaned by the backfill.
- Orphan deletion only deletes a list the admin saw first, and never `videos/`.

**Manual steps for the owner (written up in `docs/agents/deployment.md` in the same commit).**
1. Before release step 2, add this CORS policy to the `church-uploads-prod` bucket (R2 -> bucket ->
   Settings -> CORS policy):
   ```json
   [
     {
       "AllowedOrigins": ["https://vgomne.org", "https://www.vgomne.org", "https://church-website-neon.vercel.app"],
       "AllowedMethods": ["PUT", "GET"],
       "AllowedHeaders": ["Content-Type", "Cache-Control"],
       "ExposeHeaders": ["ETag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```
   For local testing, add `http://localhost:3000` and remove it afterward.
2. Before the backfill, take a fresh database backup.
3. Optional, after Layer 3: set `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_PURGE_TOKEN` in Render so
   removed photos are purged from Cloudflare automatically.

**Release order.** Each step ships backend first, then frontend.
1. Migration + read path (API sends the new fields, display falls back to originals while they
   are null). Nothing visible changes.
2. New upload path + remove photo + add photos + pending cleanup. CORS policy must be in place
   first. The old `POST /posts/{id}/images` route stays, still at 10 MB.
3. Backfill button. Owner takes a backup, runs it from a computer. Covers, viewer, Recent moments
   and post cards switch to copies.
4. Orphan page. Owner reviews the dry run, then deletes.
5. Raise the cap: `GALLERY_MAX_BYTES` to 100 MB in Render and the uploader constant. Then retire
   the old multipart gallery route once the new path has run in production.

**Storage cost.** Today: 137 MB in albums plus about 1.7 GB of orphans, about 1.8 GB, inside the
10 GB free tier. Copies add roughly 0.5 MB (display) + 0.06 MB (thumbnail) per photo, so about
36 MB for the 64 existing photos. With 100 MB originals allowed, a realistic phone photo is
3 to 10 MB, so 1,000 more photos at about 10 MB each is about 10 GB, roughly the free tier.
Every further 10 GB costs 10 x $0.015 = $0.15 a month.

**Leaving R2 later** means recreating the bucket CORS policy and the photos.vgomne.org domain at
the new provider. Recorded in `DECISIONS.md`.

**Docs in the same commits:** `docs/api.md`, `docs/agents/backend.md`, `docs/agents/database.md`,
`docs/agents/frontend.md`, `docs/agents/deployment.md`, `docs/components.md`, `docs/progress.md`
(known-gaps list, each gap closed only when its fix ships), `known-quirks.md`, `DECISIONS.md`.

**Scope estimate.**
| Phase | Time |
|---|---|
| 1. Database | 1 hour |
| 2. Backend | 1.5 to 2 days |
| 3. Uploader | 2 days (header parser, GPS strip, copies, uploader rework, album editing) |
| 4. Display, backfill, orphans | 1 day |

---

﻿## Scratchpad (deprecated for new features - use progress.md)

We are consolidating design/progress tracking into `docs/progress.md`.

`docs/progress.md` now contains feature-level design decisions, architecture notes, metrics, and implementation diary entries.

Plans still stage here while they await approval; once shipped, the write-up moves to `progress.md`.

---

# BUILT 2026-12-11 - Gallery speed, Phase 1 (viewer and grid)

**Status:** built from `docs/gallery-speed-prompt.md`, the owner's own plan for this phase, on
the branch `gallery-speed-phase-1`. Write-up and measurements in `docs/progress.md` 2026-12-11.
Phase 2 (smaller copies at upload) is not started. Its plan stages here for approval first.

**Goal.** An album opens when it is tapped. No database, API or upload change.

Phases 1 and 2 of the usual order (database, backend) have nothing in them.

### Phase 3 - Frontend logic

| File | Change | Why |
|---|---|---|
| `frontend/lib/__tests__/album-slides.test.ts` | New. 12 tests, written first | The sizing rules are the part that is easy to get wrong and cheap to test without a browser |
| `frontend/lib/album-slides.ts` | New. `buildAlbumSlides`, `adoptLoadedSize`, `refitPlaceholders`, `placeholderSize`, `albumsWithPhotos` | One place decides a slide's size: stored size, tapped cover, or a screen-sized stand-in. Phase 2 only has to send `width` / `height` and the stand-in path stops being used |
| `frontend/lib/types.ts` | `PostImage` gains optional `width`, `height` | Lets the viewer use stored sizes the day the API sends them, with no viewer change |
| `frontend/package.json` | `test:album-slides` script | Same Node built-in runner as the other `lib` tests |

### Phase 4 - Display

| File | Change | Why |
|---|---|---|
| `frontend/components/features/gallery/AlbumViewer.tsx` | Removes the load-everything probe. Opens PhotoSwipe on tap, swaps stand-in sizes on `loadComplete` / `slideInit`, follows `viewportSize`, imports `photoswipe/style.css`, passes translated labels | This is the fix: PhotoSwipe's own lazy loading is allowed to work |
| `frontend/components/features/gallery/AlbumGrid.tsx` | Lazy, async covers. Hides empty albums. Hands the tapped cover to the viewer. Preloads the viewer's code | Covers stop competing with the album being opened, and the first slide is instant |
| `frontend/app/globals.css` | `.pswp__img { object-fit: contain }` | A photo loading inside a stand-in keeps its shape |
| `frontend/messages/en.json`, `vi.json` | `viewerClose`, `viewerZoom`, `viewerPrevious`, `viewerNext`, `viewerLoadError` | PhotoSwipe's built-in labels are English only |

**Flow.** Grid loads (covers lazy, viewer code fetched) -> tap -> cover read from the tile ->
slides built with no download -> PhotoSwipe opens, paints the cover, loads the current photo
plus one behind and two ahead -> each photo that loads replaces its stand-in size in place.

**Security.** None. No endpoint, auth gate or stored data changed.

---

# BUILT 2026-12-05 - Calendar: start time, and "1st and 3rd Sunday" repeats

**Status:** approved and built as planned, with the owner accepting both defaults (no time on grid
chips, none in the PNG export). Write-up in `docs/progress.md` 2026-12-05. One deviation: the
admin form is English-only, so no `messages/*.json` keys were needed. Original plan text follows.

**Goal.** Three asks from the owner, groundwork before the calendar import feature:

1. A monthly repeat can land on more than one week of the month ("1st and 3rd Sunday").
2. "Repeat until" as a column - **already exists, no work.** It is `recurrence_until`
   (migration `000015`), shown in the form as *Ends -> On [date]*. The importer will
   later move Google's `UNTIL=` into it; that is importer work, not schema work.
3. An optional start time on calendar events. Blank means all day, which is what every
   event is today.

**Two rules this plan keeps.**

- The repeat rule is still expanded once, on save, in `service/rrule.go`. Nothing on the
  read path learns about rules (DECISIONS.md 2026-09-14).
- No Go code branches on `event_type`. Time is a property of the event, never of its type.

**Why `time` and not a timestamp with a time zone.** `date` is already a plain calendar
date with no zone. A start time is the same kind of fact - "7:00 PM in Saugus" - and the
church is in one place. Storing a zone would invite the exact UTC slip the importer has to
guard against (a 9 PM event filed as 2 AM the next day). The zone is implicit:
America/New_York. The importer and any future phone feed convert at their own edge.

---

## How the "1st and 3rd" control fits without crowding the form

Nothing changes for an admin who never opens **Custom...**. Inside Custom, monthly today is:

```
( ) On day 3 of the month
( ) On the first Thursday
```

The second line becomes a chip row. The weekday is still taken from the event's own date,
exactly as now - no new dropdown.

```
( ) On day 3 of the month
(*) On the  [1st] 2nd [3rd] 4th Last   Thursday
```

- The chip for the event's own week is selected and **locked on**. The event's date must
  be one of the dates the rule produces, or the first row of the series would sit on a
  day the rule does not describe. Locking it removes that whole error class from the UI.
- Tap more chips to add weeks. Same tap-to-toggle pattern as the weekly Sun-Sat chips
  directly above it, so there is nothing new to learn.
- `5th` is left out on purpose: a fifth Thursday exists in only some months, which is
  what `Last` is for. The current form already offers "last" instead of "fifth".
- On a phone the chips wrap to their own line under "On the".

**One weekday in the UI, any in the backend.** The form only builds "1st and 3rd
*Thursday*". The parser accepts `BYDAY=1SU,3WE` too, because Google exports it and the
generator handles it at no extra cost. One weekday is a UI simplification, not a rule.

---

## Phase 1 - Database

| File | Change | Why |
|---|---|---|
| `backend/migrations/000023_calendar_start_time.up.sql` | `alter table calendar_events add column if not exists start_time time;` Nullable, no default, no backfill. Column comment says "local wall-clock time in America/New_York; NULL = all day". | Every existing row stays all day, which is what it is today. `if not exists` because prod has drifted from local before (known-quirks, migration 000001). |
| `backend/migrations/000023_calendar_start_time.down.sql` | `alter table calendar_events drop column if exists start_time;` | Clean rollback; nothing else depends on it. |

No migration for the repeat change: `recurrence_rule` is already free RRULE text, and the
shape CHECK from `000016` already allows `BYDAY=1SU,3SU`.

## Phase 2 - Backend

Tests first, per the TDD rule.

| File | Change | Why |
|---|---|---|
| `backend/internal/service/rrule_test.go` | New cases: `FREQ=MONTHLY;BYDAY=1SU,3SU` expands to two dates a month in order; `BYDAY=4SU,-1SU` gives one date (not two) in a four-Sunday month; `COUNT=6` counts dates, not months; `BYDAY=1SU,3WE` sorts by date across weekdays; a monthly token without an ordinal is still rejected. | Pins the behaviour before touching the generator, which is the one place a mistake turns into wrong dates on the public calendar. |
| `backend/internal/service/recurrence_test.go` | `DescribeRRule("FREQ=MONTHLY;BYDAY=1SU,3SU")` -> `every month on the first and third Sunday`. | The admin dashboard's series list uses this text. |
| `backend/internal/handler/calendar_test.go` | Create with `start_time: "19:00"` -> 201 and echoed back; `"7pm"` / `"25:00"` -> 400; update with `""` clears it; update without the field leaves it alone. | The handler is where a bad time string must stop. |
| `backend/internal/service/rrule.go` | `validateCombination`: monthly allows several `BYDAY` tokens, each still needing an ordinal. `monthlyDate` -> `monthlyDates`, returning every matching date in the month, sorted, duplicates removed. `ExpandRRule` emits each in turn. | Duplicates matter: "4th and last" are the same day in most months, and one event must not be generated twice. Emitting one by one keeps `COUNT` and the hard caps working unchanged. |
| `backend/internal/service/recurrence.go` | `DescribeRRule` joins several ordinals ("first and third Sunday"; with different weekdays, "first Sunday and third Wednesday"). | Readable series names. |
| `backend/internal/model/types.go` | `CalendarEvent.StartTime *string json:"start_time,omitempty"` (`HH:MM`, 24-hour). Same field on the create and update requests. Validation: `^([01]\d|2[0-3]):[0-5]\d$`. On update, `nil` = leave alone, `""` = clear. | 24-hour on the wire so nothing is lost to "PM" parsing. The nil-vs-empty split is the `notes` pattern; it means a partial update can never silently wipe a time. |
| `backend/internal/repository/calendar.go` | Read `to_char(e.start_time, 'HH24:MI')` in both month queries, the third read, `GetEventByID`, and every `RETURNING`. Write it in `InsertEvent`, `InsertSeries`, `UpdateEvent` (guarded by a presence flag), `seriesUpdateSQL` (same guard), and copy it in `AppendOccurrences`. Month order becomes `ORDER BY e.date, e.start_time NULLS FIRST, e.created_at`. | Repeating events copy the time to every date. A series-wide edit can move bible study from 7:00 to 7:30 for "this and following", the same as a title. All-day items (birthdays) list first in a day, then timed events in clock order. |
| `backend/internal/repository/assistant.go` | Include the time in the upcoming-events text when present. | The site assistant can then answer "what time is bible study". |
| `backend/internal/service/calendar.go` | Pass `StartTime` through create, update and the series paths. No new logic. | Keeps the layer as the home for rules if any appear. |

Not touched: translation. A time is not text, so it is never queued, and nothing lands in the review queue.

## Phase 3 - Frontend form

| File | Change | Why |
|---|---|---|
| `frontend/components/features/calendar/types.ts` | `start_time?: string \| null` on `CalendarEvent`. | Type matches the API. |
| `frontend/lib/calendar.ts` | Send `start_time` on create; on update send the value or `""` to clear. | Same shape the backend validates. |
| `frontend/components/features/calendar/EventModal.tsx` | `<input type="time">` beside the date, labelled "Time", empty by default. No helper text. | On a phone this opens the native time wheel. Empty = all day, so birthdays need no extra step. |
| `frontend/components/features/calendar/RecurrenceField.tsx` | Monthly weekday line becomes the chip row above. `readRule`/`buildRule` handle several `BYDAY` tokens; the event's own chip is locked on. | The only UI change for repeats, and only inside Custom. |
| `frontend/messages/en.json`, `vi.json` | Any new labels ("Time", chip labels) in both languages. | No mixed-language UI. |

## Phase 4 - Display

| File | Change | Why |
|---|---|---|
| `frontend/lib/event-time.ts` + `frontend/lib/__tests__/event-time.test.ts` | `formatEventTime("19:00", locale)` via `Intl.DateTimeFormat`: `7:00 PM` in English, `19:00` in Vietnamese. Test written first; npm script `test:event-time`. | One formatter, so every surface agrees. Each language gets its own convention with no translation. |
| `frontend/components/features/calendar/DayEventsModal.tsx` | Time before the title for timed events; nothing for all day. | The day sheet is where people look for "what time". |
| Month grid chips, PNG export | **Not in v1.** | Cells are already at their budget (`DESKTOP_CELL_BUDGET`). Easy to add later once you see times in the day sheet. |

## Phase 5 - Docs (same commit)

`docs/agents/database.md` (new column + fix the stale `000015` snippet to the `000016` shape),
`docs/api.md` (`start_time` on calendar event shapes), `docs/agents/backend.md` (rrule subset now
allows several monthly ordinals), `docs/components.md` (EventModal, RecurrenceField, DayEventsModal),
`docs/progress.md` write-up.

---

## End-to-end flow

```
Admin: Bible study, Thu Dec 3, Time 7:00 PM, Custom -> monthly -> [1st][3rd] Thursday
  -> POST /api/v1/calendar/events  { start_time: "19:00", recurrence: "FREQ=MONTHLY;BYDAY=1TH,3TH" }
  -> handler validates the time format + ParseRRule accepts the rule
  -> rrule.go expands once: Dec 3, Dec 17, Jan 7, Jan 21, ...
  -> rows inserted, each with start_time 19:00; only the anchor is queued for translation
Visitor opens December
  -> GET month -> rows ordered by date, then time
  -> day sheet: "7:00 PM  Bible study" (en) / "19:00  Học Kinh Thánh" (vi)
```

## Security callouts

- `start_time` is validated by regex in Go and by the `time` type in Postgres, so nothing
  but a real time reaches the database or the page.
- No new endpoint, no auth change. Writes stay behind `RequireAdmin`; month reads stay public,
  and a time is no more private than the date beside it.
- The `nil` vs `""` split on update means no partial update can erase a time by omission.

## Scope estimate

| Phase | Time |
|---|---|
| 1 Database | 15 min |
| 2 Backend (tests + generator + start_time through every query) | 2-3 h |
| 3 Form | 1.5 h |
| 4 Display | 45 min |
| 5 Docs | 45 min |

## Open choices for the owner

1. Show the time on desktop grid chips too (`7p Bible study`), or day sheet only for now? Plan says day sheet only.
2. Time in the PNG export? Plan says no.

---

# BUILT 2026-11-15 - Calendar export: one typeface, and a dark mode that is actually bright

**Status:** built as planned. Owner's answers to the two open choices: fonts in the PNG only;
dark-mode ribbons and weekday bar become light tints as planned. Write-up in `docs/progress.md`
2026-11-15. Original plan text follows.

**Goal.** Two things the owner asked for after comparing the exported PNG with the
hand-made August calendar:

1. The exported calendar uses one typeface - the one the event chips use (Nunito).
2. In dark mode, every colour that is currently dark-on-dark moves to the bright end
   of its own hue.

**What is actually wrong today.**

- *Fonts.* The calendar already uses Nunito for everything except two things: the
  month title (and the year beside it) and the theme line in the card ("Priority").
  Those two are Baloo 2, the site's heading face. On the website that is consistent
  with every other page heading; in a stand-alone PNG it reads as a second font.
- *Dark mode.* The month accent is painted raw onto the dark page in four places, and
  most accents are dark. Measured against the dark card (`#221722`), where 4.5:1 is the
  readable minimum: November's title `#5D1841` is **1.38:1**, May 1.61, December 1.74,
  June 2.05. The same raw accent paints the four strip labels (Birthdays, Bible Study,
  Notes, Locations) and the phone grid's weekday letters. Separately, the Locations
  addresses are a fixed dark blue (3.14:1), and a multi-day ribbon is filled with the
  category's *dark* text colour - a black ribbon is 1.04:1 against the cell, so only
  its white words show.
- This is the third time the same root cause has appeared (theme card 2026-09-15,
  birthday names 2026-10-19). `AGENTS.md` already tells the next reader to "use
  `.ink-on-ground`" - a class that was never written. This plan writes it, so the
  fix stops being re-invented per component.

**The dark recipe, and why it needs no new colour maths.** Every colour in the
calendar already has a four-value ramp, and the chips already prove the bright pair
works on a dark page: light `highlight` fill, dark `text` ink. Dark mode simply uses
that same pair everywhere a dark value is used today. For all twelve month accents the
`highlight` measures 7.6-10.0:1 on the dark card, and `text` on `highlight` is
4.58-5.52:1 (guaranteed by `deriveRamp`).

Done in CSS custom properties, not a JS theme check, for the reason recorded in
known-quirks: a JS swap paints the light value first and corrects after hydration, and
next-themes needs the `.dark` class *and* the media fallback paired.

## Phase 1 - Database

None.

## Phase 2 - Backend

None.

## Phase 3 - Frontend foundations

| File | Change | Why |
|---|---|---|
| `frontend/lib/__tests__/color.test.ts` | New test, written first: across a hue sweep plus the twelve month accents, `deriveRamp(hex).highlight` clears 4.5:1 on both dark grounds (`#17101A`, `#221722`) | Dark mode is about to depend on this in six places. It holds today because `highlight` is fixed at 80% lightness; the test is what stops someone retuning that and silently dimming the calendar. A guard, so it passes on arrival |
| `frontend/app/globals.css` | `.ink-on-ground`: `color` from `--ink-light`, swapped to `--ink-dark` under `.dark` and the media fallback | Text painted straight on the page. The class `AGENTS.md` already names |
| `frontend/app/globals.css` | `.fill-on-ground`: `background-color` + `color` from `--fill-light` / `--on-fill-light`, swapped to the `-dark` pair the same way | Solid bars (weekday header, ribbons) need fill and ink to flip together, or white text lands on a pastel fill |
| `frontend/app/globals.css` | `[data-exporting], [data-exporting] * { font-family: var(--font-sans) !important }` | The one-typeface rule. Sits beside the existing export-only rules (wrap, reveal, lane height) and is switched on by the same attribute `exportCalendarToPng` already sets |

## Phase 4 - Display + export

| File | Change | Why |
|---|---|---|
| `components/features/calendar/CalendarShell.tsx` | Month title: `.ink-on-ground` with light = raw accent (unchanged), dark = `highlight`. Year beside it: `dark:text-muted/80` | The 1.38:1 title. Light mode keeps the raw accent on purpose - documented as the hero treatment |
| `components/features/calendar/CalendarShell.tsx` | Four strip labels: same class, same pair | Same dark-on-dark accent, at 9px |
| `components/features/calendar/CalendarShell.tsx` | Locations address: add `dark:text-sky-300` | 3.14:1 to 11.19:1 |
| `components/features/calendar/MonthThemeCard.tsx` | Replace the `useAccentInk` hook (and its `useTheme` import) with `.ink-on-ground` | Same colours as today, but one mechanism instead of two, and no light-ink flash before hydration |
| `components/features/calendar/CalendarGrid.tsx` | Weekday header bar: `.fill-on-ground`, light = accent + its header text (unchanged), dark = `highlight` + `text`. Phone weekday letters: `.ink-on-ground`. Today circle: `.fill-on-ground` | The bar becomes a light tint with dark words, which is what the paper calendar's header already is |
| `components/features/calendar/EventBanner.tsx` | `.fill-on-ground`: light = `text` fill + white (unchanged), dark = `highlight` fill + `text` ink | The invisible black ribbon. Stays a server component - no theme hook |
| `docs/components.md`, `docs/agents/frontend.md`, `docs/agents/known-quirks.md`, `docs/progress.md`, `AGENTS.md` | Replace the `useAccentInk` section with the two classes; extend the "category-coloured text" quirk with this third recurrence; export-font note; progress entry | Docs rule - same commit |

## End-to-end flow

```
admin picks accent / event colour  (unchanged, stored as one hex or key)
        |
resolveColor / deriveRamp          (unchanged: dot, text, bg, highlight)
        |
component sets --ink-light/--ink-dark or --fill-*/--on-fill-* inline
        |
globals.css picks the light or dark pair from .dark (or the media fallback)
        |
live page paints it  ->  exportCalendarToPng sets [data-exporting]
                              -> font rule forces Nunito
                              -> html-to-image copies computed colours into the PNG
```

## Security callouts

None. No endpoint, auth gate, or stored data changes; presentation only.

## Not changing

- Light mode colours - nothing moves.
- Chips, birthday names (already gold), day numbers, notes text - already bright.
- Font sizes and weights. "One font" here means one typeface; the title stays big and
  bold, notes stay regular.
- Admin-only controls that never reach the PNG (accent button, month picker).

## Scope estimate

Phase 3 about 20 minutes, Phase 4 about 40, docs about 20. Verified by exporting
November (deepest accent, a ribbon, birthdays) in light and dark and reading the PNGs.

## Open choices

1. **Fonts: PNG only, or the calendar page too?** Planned: PNG only. The page's Baloo 2
   month title matches every other page heading on the site, so it only looks like a
   stray font once the calendar is cut out as an image. Making the page match is the
   same rule without the `[data-exporting]` prefix.
2. **Dark-mode ribbons and weekday bar become light tints with dark words** (the chip
   recipe). The narrower alternative keeps them solid and only lifts what is unreadable
   - title, labels, addresses, and the black ribbon.

---

# BUILT 2026-11-05 - Analytics audience: verified admin tagging, owner exclusion, two noise fixes

**Status:** built as planned, all four phases; defaults accepted by the owner (Public default, old rows left, signed-out browsing counts as public). Write-up in `docs/progress.md` 2026-11-05. Original plan text follows. Earlier status: plan only. Follows the first production day of the
analytics dashboard (shipped 2026-11-04), where the owner's own browsing showed up
as public traffic and CORS preflights showed up as a backend route.

**Goal.** Three things the owner asked for after reading the first real numbers:

1. Exclude *only* the owner's own account from every count, and do it in a way nobody
   can forge or accidentally trigger.
2. Keep every other admin's activity, but tag it `admin` so the dashboard can show
   Public, Admins, or All. Default view: Public - the numbers shown to church leaders
   are visitors only.
3. Stop two sources of noise found on day one: `(unmatched)` request stats that are
   really CORS `OPTIONS` preflights, and admin page views that slipped through because
   the first batch left before auth had resolved.

**Why verify with the token instead of trusting the browser.** Today the tracker sends
`is_admin: true` and the server believes it. That is fine for *dropping* (a liar only
hides themselves) but useless for *tagging* (a liar could pollute the admin bucket) and
useless for excluding one specific person (the client would have to send an email, and
anyone could send anyone's). The backend already has `middleware.OptionalAdmin`
(`auth.go:82`, used on `GET /calendar`): with a Bearer token it verifies the JWT
against Supabase's keys, looks the email up in `admins`, and puts the email on the
request context; with no token or a bad one it lets the request through as anonymous.
Mounting it on the ingest route gives the server a verified identity for free. The
email is compared and never stored - the row only ever gets `public` or `admin`.

**Design constraints read from the code (2026-11-05):**

1. `OptionalAdmin` sets `ctxAdminEmail` only when the email is in `admins`; a signed-in
   non-admin looks anonymous. That is the behaviour we want: non-admin Google users are
   public visitors.
2. `analytics_daily` is keyed `(day, metric, dimension)`. Audience has to join the key
   or Public and Admin rows collide. Every read query filters on it.
3. `middleware.RequestStats` records anything the CORS middleware answered (OPTIONS ->
   204) under `(unmatched)` because chi never matched a route. 283 such rows on day
   one, all the owner's own preflights.
4. `TrackerMount` sets `isAdmin` from `useAuth()` *after* auth resolves; the tracker's
   first flush can run before that. `useAuth` also exposes `hint` (sessionStorage) which
   knows the answer on first paint for a returning admin, and `session.access_token`
   which is what the ingest needs.
5. The existing `is_admin` batch flag stays accepted for one release so phones with a
   cached old bundle keep working; the server ignores it once the token is present.

---

## Phase 1 - Database

| File | Change | Why |
|---|---|---|
| `backend/migrations/000021_analytics_audience.up.sql` | `alter table analytics_events add column if not exists audience text not null default 'public' check (audience in ('public','admin'))`. `alter table analytics_daily` : add `audience text not null default 'public'`, drop PK, add PK `(day, metric, dimension, audience)`. Index `analytics_events (audience, occurred_at)`. | Audience is a first-class slice of every number, so it has to live in the raw row and in the rollup key. Default `'public'` makes every existing row (all collected before admins were tagged) public, which is what they were treated as. Written idempotently like 000019/000020. |
| `backend/migrations/000021_analytics_audience.down.sql` | Drop the index, restore the three-column PK (deleting admin rows first, since they would collide), drop both columns. | Reversible. Admin rows have nowhere to go in the old key, so the down says so explicitly rather than failing on a PK violation. |

---

## Phase 2 - Backend

| File | Change | Why |
|---|---|---|
| `backend/internal/handler/analytics_test.go` | **First.** New tests: batch with an admin email on the context -> service receives `audience=admin`; batch with no email -> `public`; batch whose email is in the exclude list -> service receives `excluded=true` and still 202; `is_admin: true` with no token -> still dropped (compat); `?audience=admin\|public\|all` forwarded on every read, bad value -> 400, missing -> `public`. | Pins the trust model: audience comes from the context the middleware set, never from the body. |
| `backend/internal/middleware/logger_test.go` | **First.** An `OPTIONS` request is not recorded. | The preflight fix, as a test before the one-line change. |
| `backend/internal/middleware/logger.go` | Skip `r.Method == http.MethodOptions` alongside the health-path skip. | Preflights are answered by CORS before routing; they are browser plumbing, not traffic. |
| `backend/internal/model/types.go` | `AnalyticsEvent.Audience string`; `AnalyticsBatch.IsAdmin` kept, documented as legacy; const `AudiencePublic/AudienceAdmin`; `Audience` field on `AnalyticsOverview` so the response says which slice it is. | Shapes before logic; the API response carries the slice so the dashboard cannot mislabel it. |
| `backend/internal/service/analytics.go` | `Ingest(ctx, ip, ua, adminEmail string, legacyIsAdmin bool, events)`: if `adminEmail` is in `excludeEmails` (lower-cased set from env) -> return nil (drop). Else `audience = admin` when `adminEmail != ""`, else `public`; legacy `legacyIsAdmin` with no email -> drop (one-release compat). Every read method gains an `audience` argument (`public`, `admin`, `all`). `RollupDay` passes nothing new - the repository groups by audience. | The service stays the privacy boundary: the email is used for one comparison and never reaches the repository. |
| `backend/internal/repository/analytics.go` | Insert `audience`. Every `RollupDay` statement adds `audience` to the SELECT and `GROUP BY`. `SumMetric`/`PeakMetric`/`Series`/`Breakdown`: `audience = $n` or, for `all`, sum across both. `MedianSessionSeconds`, `ContentStats` (reads subquery), `RouteStats` unchanged except the audience filter where a raw table is read. | Raw SQL only; audience is one more column in the key. |
| `backend/internal/handler/analytics.go` | `Ingest` reads `middleware.AdminEmailFromContext(r.Context())` and passes it with the legacy flag. `parseAudience(r)`: `public` default, `admin`, `all`, else 400. Threaded through all six reads. | Three jobs only: parse, validate, call. |
| `backend/cmd/server/main.go` | `r.With(appMiddleware.OptionalAdmin(adminRepo, jwksCache)).Post("/analytics/events", ...)`. Read `ANALYTICS_EXCLUDE_EMAILS` (comma list) into the service. Route comment updated: still public, token optional. | `OptionalAdmin` is the existing, tested way to get a verified identity without requiring one. |
| `backend/.env.example`, Render env | `ANALYTICS_EXCLUDE_EMAILS=thienductranhuu2784@gmail.com` | The owner's self-exclusion, as configuration not code, so a second owner can be added without a deploy. |

---

## Phase 3 - Frontend tracking

| File | Change | Why |
|---|---|---|
| `frontend/lib/__tests__/analytics.test.ts` | **First.** `flush()` is a no-op while `authState === 'unknown'`; becomes active on `setAuth({ token })` or `setAuth({ token: null })`; a 10 s safety timer releases the hold if auth never resolves; the transport receives the token. | The hold is the fix for admin views leaking; the safety timer is the fix for the hold itself failing. |
| `frontend/lib/analytics.ts` | `Tracker.setAuth(state: 'unknown' \| { token: string \| null })`; flush gate; transport signature gains `token`; browser transport sets `Authorization: Bearer` when present. Remove `is_admin` from new batches (server still accepts it). | The token is what lets the server decide; the client no longer asserts anything about itself. |
| `frontend/components/features/analytics/TrackerMount.tsx` | On mount: if `hint` says signed-out -> `setAuth({ token: null })` immediately (public visitors never wait). If `hint` says signed-in or is null -> `setAuth('unknown')` until `loading` is false, then `setAuth({ token: session?.access_token ?? null })`. | A returning public visitor pays no delay; only a signed-in browser waits for its token. |

---

## Phase 4 - Dashboard

| File | Change | Why |
|---|---|---|
| `frontend/lib/analytics-api.ts` | `audience: 'public' \| 'admin' \| 'all'` on every fetcher; `AnalyticsOverview.audience`. | Mirrors the API. |
| `frontend/components/features/analytics/AudienceToggle.tsx` | Three pills next to the date range: Public / Admins / All. | One filter row above everything; same pill style as the range presets. |
| `frontend/app/[locale]/admin/analytics/page.tsx` | `audience` state, default `public`; passed to every fetch; subtitle shows the slice. | Default is the leadership-facing view. |
| `docs/components.md`, `docs/agents/frontend.md` | AudienceToggle entry; tracker rules updated (token, hold, no `is_admin`). | Component doc rule. |

### End-to-end flow (what changes)

```
signed-in admin opens /vi/events
  -> TrackerMount: hint says signed-in -> tracker holds flush
  -> auth resolves -> setAuth({ token }) -> flush with Authorization: Bearer
  -> OptionalAdmin verifies JWT, finds email in admins -> context email set
  -> handler passes email -> service: in ANALYTICS_EXCLUDE_EMAILS? drop : audience=admin
  -> row written with audience='admin' -> rollup groups by audience
  -> dashboard default ?audience=public never shows it; Admins pill does
anonymous visitor: hint says signed-out -> flush immediately, no token -> audience='public'
```

### Security callouts

- **Nothing new is trusted from the client.** Audience and exclusion both derive from a
  JWT verified against Supabase's public keys and the `admins` table. The `is_admin`
  body flag is now ignored whenever a token is present and removed from new bundles.
- **The exclusion email is compared, never stored.** It lives in Render env and in the
  request context for the duration of one request.
- **Ingest stays public.** `OptionalAdmin` never rejects; a missing or invalid token
  means anonymous, exactly as on `GET /calendar`.
- **Token exposure.** The tracker now sends the Supabase access token to the backend on
  every flush, which the dashboard and every admin write already do. Same origin
  allow-list, same HTTPS.

### Scope estimate

| Phase | Rough time |
|---|---|
| 1 Database | 0.5 h |
| 2 Backend (tests first, audience threading, exclude list, OPTIONS skip) | 0.5 day |
| 3 Frontend tracking (hold + token + tests) | 2 h |
| 4 Dashboard (toggle, plumbing) | 2 h |
| Docs (`api.md`, `backend.md`, `database.md`, `frontend.md`, `components.md`, `progress.md`, known-quirks for the preflight and the leak) | 1 h |

### Open questions for the owner

1. **Default slice.** Public is proposed. Say if you would rather land on All.
2. **Old rows.** Everything collected 2026-11-04/05 is labelled public by the default,
   including your own leaked views. Leave them (they are tiny and will be dwarfed in a
   week) or delete rows from those two days? Proposal: leave them.
3. **Exclusion when signed out.** On a device where you are not signed in you count as
   a public visitor. That is the proposed behaviour; an IP-based exclusion could be
   added later if it bothers you.

---

# BUILT 2026-10-28 (awaiting push) - First-party analytics with an admin dashboard

**Status:** all four phases built and verified locally (see `docs/progress.md` 2026-10-28 for the verification list and the deviations: types co-located in `lib/analytics-api.ts`, a sixth `/requests` read, `post_read` via a 2 s on-screen sentinel, Discord deliveries dropped for lack of a log). Original plan text follows unchanged. Earlier status: plan only. Owner approved the metric list 2026-10-28 and dropped the assistant-questions metric. Vendor fork resolved in chat on 2026-10-21: build our own
pipeline, keep Vercel Web Analytics beside it as the independent cross-check.

**Goal.** Know who uses the site and how, in numbers that two audiences can act on. The owner
needs defensible figures for a resume and for pitching church leaders. Admins need a plain
view of "did people read what we posted" inside `/admin`, with no second login.

**Why first-party and not a vendor dashboard** (decided 2026-10-21). A vendor counts page URLs.
The numbers that matter here are product-specific: which language a visitor reads in, whether
an event was opened before Sunday, how often the Gemini translation shipped unedited. Only our
own tables know those. Vercel Web Analytics stays on as a reference so our visitor counts can be
checked against someone else's.

**Design constraints read from the code and docs (2026-10-27):**

1. Render free tier cold-starts in ~50 s after 15 idle minutes (`deployment.md`). A beacon
   fired during a cold start is lost unless the client queues and retries it.
2. The backend already has a per-IP in-memory rate limiter, but it is private to
   `service/assistant.go` (lines 23-37, 144-161). It should be extracted, not copied.
3. `middleware/logger.go` is a passthrough placeholder. Any latency or error-rate metric needs
   it to become real.
4. The public-read contract (`backend.md` "Auth contract") allows anonymous writes when they
   are rate-limited per fingerprint or IP - reactions are the precedent. The ingest endpoint
   follows that precedent; the read endpoints go in the `RequireAdmin` group.
5. `ReactionBar.tsx` already stores a random UUID in `localStorage` (`church_reaction_fp`).
   We will not reuse it for analytics: a stable per-browser id is a tracking cookie in all but
   name. Analytics uses a server-side hash with a daily salt instead (see Phase 2).
6. No chart library is installed (`frontend/package.json`). Recharts is proposed; see open
   questions.
7. Supabase free tier is 500 MB. Expected raw volume is a few thousand rows a month at
   roughly 300 bytes each, so the raw table is a non-issue for years. Retention is still
   designed in so it never becomes one.

---

## Phase 1 - Database

| File | Change | Why |
|---|---|---|
| `backend/migrations/000019_analytics.up.sql` | New table `analytics_events`: `id bigserial PK`, `occurred_at timestamptz NOT NULL`, `visitor_hash text NOT NULL`, `session_id text NOT NULL`, `event_name text NOT NULL`, `path text NOT NULL`, `locale text NOT NULL`, `referrer_host text`, `device text NOT NULL` (`phone`/`tablet`/`desktop`), `duration_ms integer`, `props jsonb NOT NULL DEFAULT '{}'`. Indexes: `(occurred_at)`, `(event_name, occurred_at)`, `(path, occurred_at)`. | Append-only raw log. Every number on the dashboard is derivable from this table, so a wrong rollup can always be recomputed. `visitor_hash` is the salted daily hash, never an IP. `props` holds per-event extras (post id, calendar month, switch-from locale) without a schema change per event type. |
| same file | New table `analytics_daily`: `day date`, `metric text`, `dimension text NOT NULL DEFAULT ''`, `value numeric NOT NULL`, PK `(day, metric, dimension)`. | Pre-aggregated rows the dashboard reads. A year of charts is then a few hundred rows, not a scan over the raw table on every admin page load. `dimension` is `''` for totals and e.g. `vi` / `/events/{id}` for breakdowns. |
| same file | New table `analytics_request_stats`: `hour timestamptz`, `route text`, `status_class text` (`2xx`/`4xx`/`5xx`), `count integer`, `p50_ms integer`, `p95_ms integer`, PK `(hour, route, status_class)`. | Operational metrics from the Go logger middleware, bucketed per hour per chi route pattern (`/posts/{id}`, not the real id). Gives error rate and p95 latency without a paid APM. |
| `backend/migrations/000019_analytics.down.sql` | Drop the three tables. | Reversible, as every migration here is. |

Retention rule (enforced by the rollup worker in Phase 2): raw `analytics_events` older than 400 days
are deleted after the day has been rolled up. `analytics_daily` is kept forever. 400 rather than 365
so a year-over-year comparison always has both ends.

---

## Phase 2 - Backend

Order inside the phase follows AGENTS.md: test, types, repository, service, handler, route.

| File | Change | Why |
|---|---|---|
| `backend/internal/handler/analytics_test.go` | **Written first.** Mock `analyticsService`. Tests: ingest accepts a valid batch (202), rejects more than 20 events (400), rejects unknown `event_name` (400), rejects body over 16 KB (413), returns 429 when the limiter says so, strips query strings from `path`; overview/timeseries/breakdown return the mock's data; invalid `from`/`to` gives 400. | TDD rule. The ingest endpoint is public, so its validation is the security boundary and must be pinned by tests before it exists. |
| `backend/internal/model/types.go` | `AnalyticsEventIn` (client payload), `AnalyticsOverview`, `AnalyticsPoint` (`day`, `value`), `AnalyticsBreakdownRow` (`dimension`, `value`, `share`), `ContentStat` (post id, title, type, reads, median duration, reactions), `PipelineStats` (translation counts and lead time). | Declares the shapes before logic. The dashboard's TypeScript types in Phase 4 mirror these one-to-one. |
| `backend/internal/service/ratelimit.go` | Extract the per-IP sliding-window limiter out of `assistant.go` into `type IPRateLimiter` with `Allow(ip) bool`, configurable `limit` and `window`. `assistant.go` switches to it. Add `ratelimit_test.go`. | Two private copies of a limiter drift. One shared type, two instances (assistant: 10/min, analytics: 60/min per IP). |
| `backend/internal/repository/analytics.go` | `InsertEvents(ctx, []AnalyticsEvent)` via one multi-row `INSERT`. `RollupDay(ctx, day)` runs the aggregate queries and upserts into `analytics_daily`. `PruneBefore(ctx, cutoff)`. Reads: `GetDailySeries(metric, dimension, from, to)`, `GetBreakdown(metric, from, to, limit)`, `GetContentStats(from, to)` (joins `analytics_events` on `props->>'post_id'` to `posts`), `GetPipelineStats(from, to)` (counts from `translations`, `translation_jobs`, `fine_tuning_examples`). | Raw SQL only. One multi-row insert per batch keeps the session-pooler connection count flat under a burst. |
| `backend/internal/service/analytics.go` | `Ingest(ctx, ip, ua, events)`: drop bot user agents (a short list plus `HeadlessChrome`), normalise `path` (strip query, collapse UUID segments to `{id}` and keep the real id in `props.post_id`), compute `visitor_hash = sha256(ANALYTICS_SALT_SECRET + today + ip + ua)`, classify `device` from the UA, clamp `duration_ms` to 0..6 h, drop events tagged `is_admin`. Read methods: `Overview(from, to)` = uniques, sessions, pageviews, median session duration, return rate, vi share, all from `analytics_daily`. `Content`, `Pipeline` delegate to the repository. | This is where privacy is enforced: the IP never reaches the repository. The daily salt means the same browser is one visitor within a day and unlinkable across days, which is what lets us count uniques without a consent banner. Return rate therefore cannot come from the hash; it comes from a `returning` boolean the client sends (see Phase 3), so the server still never holds anything linkable. |
| `backend/internal/analytics/rollup.go` | Background worker modelled on `translation/worker.go`: ticks every 10 min, rolls up today and yesterday (yesterday catches late beacons), prunes raw rows past retention once a day. Also flushes the logger's in-memory request buckets into `analytics_request_stats` every hour. | Same ticker + `sync.Once` + cancel shape the codebase already understands. Re-rolling yesterday makes the job idempotent, so a crash mid-run costs nothing. |
| `backend/internal/middleware/logger.go` | Replace the placeholder: wrap `ResponseWriter` to capture status, time the request, bucket by `chi.RouteContext(r.Context()).RoutePattern()` into a mutex-guarded in-memory map; expose `Snapshot()` for the rollup worker. Skip `/api/v1/health` (the cron-job.org pinger would otherwise dominate). | The only way to get p95 latency and error rate without paying for an APM. Route *pattern* keeps cardinality to about 30 keys. |
| `backend/internal/handler/analytics.go` | `Ingest` (parse, validate, call service, 202 with empty body), `Overview`, `Timeseries` (`?metric&from&to&bucket=day|week`), `Breakdown` (`?dimension=path|locale|device|referrer`), `Content`, `Pipeline`. | Three responsibilities only: parse, validate, call. |
| `backend/cmd/server/main.go` | Public: `POST /api/v1/analytics/events` wrapped in `http.MaxBytesReader(16 KB)`. Admin group: `GET /api/v1/admin/analytics/{overview,timeseries,breakdown,content,pipeline}`. Start the rollup worker next to the translation worker. Read `ANALYTICS_SALT_SECRET` from env. | Ingest is public on purpose - the route comment says so, like the reactions and Discord callback comments do. Reads are admin-only because they are a leadership-facing view. |
| `backend/.env.example`, Render env | `ANALYTICS_SALT_SECRET` (random 32 bytes). | Without a secret in the hash, anyone with the day and an IP list could reproduce visitor hashes. |

Allow-listed `event_name` values (anything else gives 400): `page_view`, `page_leave` (carries
`duration_ms`), `post_read` (`props.post_id`, fired when half the post body has been scrolled),
`locale_switch` (`props.from`, `props.to`), `calendar_month_view` (`props.month`),
`calendar_event_open`, `gallery_album_open`, `reaction_add`, `outbound_click`
(`props.host`). Admin sessions send `props.is_admin = true` and the service drops them, so the
owner editing posts never counts as a visitor.

---

## Phase 3 - Frontend tracking

| File | Change | Why |
|---|---|---|
| `frontend/lib/analytics.ts` | `track(name, props?)`: pushes to an in-memory queue; flushes with `navigator.sendBeacon` (fallback `fetch` with `keepalive`) every 5 s, at 20 events, and on `pagehide`. Failed batches persist to `localStorage` (`vgomne_analytics_queue`, capped at 200 events) and retry on next load. Session id in `sessionStorage`, renewed after 30 min idle. `localStorage` keeps only a last-visit date (`vgomne_last_visit`, no identifier); each `page_view` carries `returning: true` when that date is within the previous 30 days but not today. Page duration measured from `visibilitychange`: only visible time counts. Disabled when `NEXT_PUBLIC_ANALYTICS_DISABLED=1` (local dev). Unit tests in `lib/__tests__/analytics.test.ts`. | The queue-and-retry is what survives Render's cold start (constraint 1). Visible-time-only duration keeps mobile Safari's background tabs from inflating session length. No cookie is ever set. |
| `frontend/components/features/analytics/TrackerMount.tsx` | `"use client"` island. Subscribes to `usePathname()` to fire `page_view` on every route change and `page_leave` for the previous one; reads `useAuth().isAdmin` to tag admin sessions. Renders nothing. | A client island in a server layout is the established pattern here (see `frontend.md`). The tracker needs browser APIs, the layout does not. |
| `frontend/app/[locale]/layout.tsx` | Mount `<TrackerMount />` and `<Analytics />` from `@vercel/analytics/next`. | One place, every page, both locales. Vercel Analytics is the cross-check; it costs one line. |
| Post detail component, `calendar/CalendarShell.tsx`, gallery album view, `posts/ReactionBar.tsx`, the language switcher in `Navbar.tsx` | One `track(...)` call each for the allow-listed events above. | These are the product-specific numbers no vendor can produce. Each call is one line at an existing event handler. |
| `frontend/package.json` | Add `@vercel/analytics`. | Cross-check only; removable later without touching our pipeline. |
| `frontend/messages/en.json`, `vi.json` | One footer sentence under a `privacy` namespace: anonymous, cookie-free usage statistics are collected. | Honest with the congregation; the no-mixed-language rule means both files change together. |

---

## Phase 4 - Dashboard

| File | Change | Why |
|---|---|---|
| `frontend/lib/analytics-api.ts` | Typed `apiGet` wrappers for the five admin endpoints plus a `DateRange` helper (`7d`, `30d`, `90d`, `12m`, custom). | Keeps fetch shapes in one file; components stay dumb. |
| `frontend/lib/types.ts` | TS mirrors of the Phase 2 model types. | Single source of truth for response shapes on the client. |
| `frontend/app/[locale]/admin/analytics/page.tsx` | Admin-gated page (same guard as `admin/[section]/page.tsx`). Layout below. | Admins get the same view the owner does; it is also the screen to show church leaders. |
| `frontend/components/features/analytics/StatTile.tsx` | Big number, label, delta vs the previous period, optional sparkline. | Reused six times on the overview row. |
| `frontend/components/features/analytics/TrendChart.tsx` | Line/area chart (Recharts) of a daily or weekly series, two series max (e.g. en vs vi). | Visitors over time is the one chart everyone asks for first. |
| `frontend/components/features/analytics/BreakdownTable.tsx` | Dimension, count, share bar. | Top pages, locale split, devices, referrers all share this shape. |
| `frontend/components/features/analytics/ContentTable.tsx` | Per-post row: title, type, reads, median read time, reactions, published date. | Answers the admin's real question: did anyone read it. |
| `frontend/components/features/analytics/PipelinePanel.tsx` | Translations produced / approved unedited / edited / median lead time; Discord deliveries. | The AI-pipeline quality numbers. |
| `frontend/components/features/analytics/DateRangePicker.tsx` | Preset pills + custom range, uses existing design tokens (Baloo 2 / Nunito, plum/mauve). | Shared by every panel on the page. |
| `frontend/components/ui/Navbar.tsx` | Add "Analytics" to the admin dropdown next to Translations. | Discoverable without a URL. |
| `frontend/package.json` | Add `recharts`. | Mature, SSR-safe with `"use client"`, themeable via CSS variables so dark mode works. |
| `frontend/messages/en.json`, `vi.json` | `admin.analytics.*` namespace for every label. | No mixed-language UI. |

### What the admin page looks like

```
Analytics                                [ 7d ] [ 30d ] [ 90d ] [ 12m ] [ custom ]

+----------+ +----------+ +----------+ +----------+ +----------+ +----------+
| Visitors | | Sessions | | Median   | | Return   | | Read in  | | Pages /  |
|   312    | |   540    | | session  | | rate     | | Vietnam. | | session  |
|  +18%    | |  +11%    | | 2m 40s   | |   46%    | |   58%    | |   3.1    |
+----------+ +----------+ +----------+ +----------+ +----------+ +----------+

Visitors per day  (en ---  vi ---)                 Day of week x hour heatmap
(weekly Sunday spikes visible)                     (Sunday morning glows)

Top pages              | Devices        | Referrers
/events/{id}  184 ###  | phone    71%   | direct        62%
/calendar     120 ##   | desktop  24%   | facebook.com  21%
/             110 ##   | tablet    5%   | google        12%

Content                                           Translation pipeline
Title            Type   Reads  Med. read  Reacts   Produced 48 . approved unedited 41 (85%)
Thanksgiving ... event   184    1m 50s      23      median publish-to-approved 3h 12m
Oct playlist    playl.    97    0m 40s       9      Discord sends 52
```

### End-to-end flow

```
visitor opens /vi/events/abc
  -> TrackerMount fires page_view {path:/events/{id}, locale:vi, props.post_id:abc}
  -> lib/analytics.ts queues it; on pagehide fires page_leave {duration_ms}
  -> sendBeacon POST /api/v1/analytics/events  (batch, <=20 events, <=16 KB)
      (if Render is cold: beacon fails -> localStorage queue -> retried next visit)
  -> handler validates -> service drops bots/admins, hashes IP+UA+daily salt, normalises path
  -> repository INSERT ... analytics_events
  -> rollup worker (10 min) -> analytics_daily rows for today/yesterday
  -> logger middleware -> hourly flush -> analytics_request_stats
  -> admin opens /admin/analytics -> GET /api/v1/admin/analytics/* (RequireAdmin)
  -> StatTiles, TrendChart, tables
  -> Vercel Analytics counts the same page view independently; owner compares monthly
```

### Security callouts

- **New public write surface.** Mitigations: 60 req/min/IP via the shared limiter, 16 KB body
  cap, 20 events per batch, allow-listed event names, `props` capped at 1 KB with whitelisted
  keys, `path` normalised server-side so a hostile client cannot write arbitrary strings into
  the top-pages table.
- **No PII stored.** No IP, no raw UA, no user id, no cookie. `visitor_hash` is one-way and
  rotates daily. Nothing here requires a consent banner under the usual reading of GDPR/ePrivacy
  (Plausible's published rationale), and the footer sentence says what is collected anyway.
- **Admin reads stay admin.** All five read endpoints sit inside `RequireAdmin`. Nothing moves
  out of the public group.
- **Secret.** `ANALYTICS_SALT_SECRET` in Render, never in code; rotate it and visitor hashes
  simply restart - no data to migrate.
- **Logger cardinality.** Bucketing by route pattern, not URL, bounds the in-memory map; a
  scanner hitting random paths lands in one `404` bucket.

### Scope estimate

| Phase | Rough time |
|---|---|
| 1 Database | 1 h |
| 2 Backend (tests first, limiter extraction, logger, worker, 6 endpoints) | 1.5 days |
| 3 Frontend tracking (queue + retry + tests, island, 8 track calls, Vercel) | 1 day |
| 4 Dashboard (7 components, page, nav, i18n) | 1.5 days |
| Docs (`api.md`, `components.md`, `backend.md`, `frontend.md`, `database.md`, `progress.md`) | 0.5 day |

### Open questions for the owner

1. **Recharts vs hand-rolled SVG.** Recharts is about 100 KB gzipped on the admin route only
   (public pages unaffected). Hand-rolled is lighter and matches the house style more exactly
   but costs about a day more. Proposal: Recharts.
2. **Keep Vercel Analytics on indefinitely**, or switch it off after three months of agreement?
   Proposal: keep it; it is free and the ongoing comparison is itself a claim.
3. **Retention.** 400 days of raw rows proposed. Longer is harmless on volume; shorter weakens
   the year-over-year chart.
4. **Service-time correlation.** If the owner provides service times, the heatmap can mark
   them so "readers spike 2 h before service" becomes a sentence, not an inference.

---

# BUILT 2026-10-21 (awaiting push) - Make the month view feel like Google Calendar's

**Status:** all three phases built and verified against production data with CDP touch; write-ups in `docs/components.md`. Deviations from the plan below: none of substance - the only addition was flattening the track for an admin exporting from a phone, which the plan's "desktop keeps a single page" line did not cover.

**Goal.** On a phone, moving between months should feel like sliding a physical sheet: the next
month is already there, already populated, and nothing ever greys out or ignores a touch.

**Why it does not feel that way today** (all read from the code, 2026-10-21):

1. Every month is fetched when it is viewed and forgotten when it is left
   (`CalendarShell.tsx` `fetchMonth` on `[year, month]`; `api.ts` sends `cache: 'no-store'`; the
   Go handler sets no cache headers). Swiping Oct -> Nov -> Oct is three round-trips. Measured on
   production: 8.7 KB, ~270 ms each.
2. `AnimatePresence mode="wait"` runs *old page out, blank, new page in*. The next month does not
   exist until the current one has left, so a drag can never show it arriving.
3. While `loading`, the whole shell is `opacity-40 pointer-events-none` (`CalendarShell.tsx:372`) -
   headline, arrows and grid alike - although the day numbers are pure date math and were never
   waiting on anything. Input is ignored for the whole window.
4. Hidden by (3): `fetchMonth` does not clear `events` on a month change and `CalendarGrid` keys
   chips by **day number only** (`e.date.split('-')[2]`, no month check), so during the loading
   window the new month's grid renders the *old* month's chips, dimmed. Visible on a slow link.

Google's principle: the screen renders from a local cache that is the source of truth for the
screen; the server's job is to keep that cache fresh. We imitate the principle (in-memory month
cache + neighbour prefetch), not the mechanism (a synced local database - overkill for ~25
events/month).

Phases are in dependency order. Each is one commit and reversible alone. No backend, no schema.

---

## Phase 1 - Month cache + neighbour prefetch (prerequisite for 2 and 3)

| File | Change | Why |
|---|---|---|
| `frontend/lib/use-month-cache.ts` (new) | `useMonthCache(accessToken, locale)` over a module-level `Map<string, CalendarMonthResponse>` keyed `${year}-${month}-${locale}-${admin ? 'admin' : 'public'}`. Returns `{ read(y,m), load(y,m), prefetch(y,m), invalidate(y?,m?) }`. `load` returns the cached entry immediately and revalidates in the background (stale-while-revalidate); `prefetch` fetches only if absent; both reuse the existing `getMonth`. | Locale is a different payload; admin responses carry `private_address`/`_source` fields a public one must never show, so admin-ness is in the key rather than cleared by hand. Module-level so the cache survives the shell remounting; the locale switch is a hard navigation, so it does not leak across languages. |
| `frontend/components/features/calendar/CalendarShell.tsx` | `events`/`monthNote`/`yearContent`/`monthSettings` become *derived* from `read(year, month)` instead of four `useState`s set after a fetch. `fetchMonth` becomes `load`. After the current month resolves, `prefetch(prev)` and `prefetch(next)`. The three write paths that call `fetchMonth` (`:347` after save, `:642` Retry, and the delete path) call `invalidate(year, month)` then `load`. Keep `requestSeq` semantics inside the hook. | Deriving from the cache is what fixes bug (4) for good: the grid can only ever read the entry for the month it is showing. Prefetching neighbours is what makes a swipe land on populated data. Invalidation on writes keeps an admin's own edits visible immediately. |
| `docs/components.md`, `docs/agents/frontend.md` (lib listing), `docs/agents/known-quirks.md` + `AGENTS.md` routing row | Document the key shape, the SWR behaviour, and bug (4) as a solved quirk. | Project rules; the cache key is the one non-obvious decision. |

**End-to-end:** open `/calendar` -> `load(Oct)` (network, ~270 ms) -> render -> `prefetch(Sep)`,
`prefetch(Nov)` -> swipe to Nov -> `read(Nov)` is a cache hit -> chips present at first paint ->
background revalidate -> `prefetch(Dec)`. Back to Oct -> hit, instant.

**Security:** none new. Admin and public payloads cannot cross because they never share a key.

**Estimate:** ~1.5 h.

---

## Phase 2 - Three-page track on touch devices (the "seamless")

| File | Change | Why |
|---|---|---|
| `CalendarShell.tsx` | On coarse pointers, replace the `AnimatePresence mode="wait"` page with a **track**: a `motion.div` 300% wide holding three `CalendarGrid`s (prev, current, next), resting at `x = -W`. The existing `drag="x"` moves the track. On release, `handleSwipeEnd` picks a target: `-2W` (next), `0` (prev) or `-W` (snap back), animates there with a velocity-aware spring, then **on settle** steps the month and jumps the track back to `-W` with no animation. Because the new "current" page is the one already sitting in the middle, the jump is invisible - the classic carousel re-centre. Arrows on mobile drive the same animation. | This is ingredient one of Google's feel: the neighbour is *visibly coming in beside the current page while the finger moves*. One mechanism serves swipe and arrows, so they cannot drift apart. Pages read from the phase 1 cache, so neighbours are populated, never blank. |
| `CalendarShell.tsx` | Container height follows the **current** page: measure the middle page (`ResizeObserver`) and animate the overflow-hidden wrapper's `height` on settle. | Months have 5 or 6 week rows (~92 px apart on mobile). Without this, the wrapper would take the tallest neighbour's height and the info strip below would jump. Google sidesteps it with fixed row heights; we animate instead so the paper-calendar rows keep their size. |
| `CalendarShell.tsx` | Desktop (`@3xl` / fine pointer) keeps today's single page and slide. Neighbour pages render **only** on coarse pointers. | The PNG export captures the calendar root; three months in the DOM would land in the image. Keeping desktop single-page also keeps the export path byte-identical. |
| `CalendarGrid.tsx` | No logic change; confirm it is cheap to mount three times (it is: one `useMemo` over ~25 events). | Three instances must not cost a frame. |
| `docs/components.md` | The track: rest position, re-centre trick, height follow, why desktop differs. | The re-centre is the kind of thing that looks like a bug to the next reader. |

**Decisions made here unless overruled:** spring on release (`type: 'spring'`, stiffness ~300,
damping ~30, velocity from the drag); headline and info strip update on settle, not mid-drag
(a mid-drag crossfade is polish for later); distance/velocity thresholds from the current code
stay.

**Risks:** height animation and re-centre must not flicker - verify with the CDP touch harness
from the swipe work, which already measures mid-drag transforms. Reduced-motion users keep the
crossfade with no track movement on release.

**Estimate:** ~3 h.

---

## Phase 3 - Nothing blocks the grid

| File | Change | Why |
|---|---|---|
| `CalendarShell.tsx:372` | Remove `opacity-40 pointer-events-none` from the shell root. `loading` no longer dims or disables anything. | The day numbers never needed the server; disabling the arrows and the swipe while a 270 ms request runs is the window the owner asked about. With phases 1-2, `loading` is true only for a cold month that is not a neighbour. |
| `CalendarGrid.tsx` | The chip containers (desktop cell chips, mobile `day-chips`) get a mount fade-in (`animate-in`-style opacity transition, ~150 ms). | Chips arriving after the grid should slide into place, not pop. Nothing else changes because the grid is already populated from date math. |
| `CalendarShell.tsx` | Keep the error banner. No spinner on the grid; if any indicator is wanted, a 2 px progress bar under the headline (`data-export-hide`). | Google's pattern - a thin bar, never a greyed grid. Optional; start without it. |
| `docs/components.md` | The loading contract: what waits (chips, strip, accent) and what never does (grid, arrows, swipe). | So the fade is not reintroduced "for safety" later. |

**Depends on phase 1:** removing the fade without the month-keyed cache would *expose* bug (4).

**Estimate:** ~45 min.

---

**Total:** ~5 h across three commits. Phase 1 alone makes revisits instant; phase 2 is where it
becomes Google; phase 3 removes the last blocking moment. After phase 2 lands, a real thumb on a
phone should tune the spring and thresholds - those are judged by feel, not by harness.

---

# SHIPPED 2026-10-14 - Theme and memory verse become yearly, not monthly

**Status:** shipped. Write-up, and the deviations found while building (uuid key, the deferred
translation-engine registration coming due), are in  (2026-10-14).

The theme and memory verse shipped keyed `(year, month)`. The owner's correction: one theme and
one verse cover a **whole year**. The freeform note stays monthly - it is logistics, and logistics
are per-month by nature.

So the grain changes for three columns and nothing else. That is not a tweak: `(year, month)` and
`year` are different keys, so the data cannot stay on `calendar_month_notes`. Writing it to all
twelve rows would mean twelve copies to keep in sync and twelve translation jobs for one sentence.

## What is already in production (this is a migration, not a fresh start)

One row has real content, and it has translations attached:

| | English | Vietnamese |
|---|---|---|
| `theme` | `Priority ` (note the trailing space) | `Ưu tiên` - AI, **not yet approved** |
| `verse_reference` | `Matthew 6:33` | `Ma-thi-ơ 6:33` - AI, not yet approved |
| `verse_text` | the Matthew 6:33 text | unchanged English, correctly never translated |

Stored on `2026-10`. It becomes **2026's** theme. The two Vietnamese rows must travel with it -
deleting them would throw away work the model already did and that a human is partway through
reviewing.

## Phase 1 - Database

| File | Change | Why |
|---|---|---|
| `backend/migrations/000018_year_theme_verse.up.sql` | Create `calendar_year_content`: `year int primary key`, `theme`/`verse_text`/`verse_reference` `text not null default ''`, `source_locale text not null default 'en'`, `admin_id uuid`, timestamps. | `year` as the primary key *is* the rule - one row per year, enforced by the database rather than by convention. Same `not null default ''` as before, so "unset" stays one representable state and a cleared field cannot lose a `COALESCE` to a stale translation. |
| same file | Copy forward: for each year, take the most recently updated `calendar_month_notes` row whose theme/verse/reference is non-empty, and insert it as that year's content, carrying `source_locale`. | Non-destructive, and written generally rather than hard-coding the one known row - if a second month gets filled in before this ships, the migration still does something defensible instead of failing or picking arbitrarily. |
| same file | Re-point translations: `UPDATE translations SET table_name='calendar_year_content', record_id=<new year row id> WHERE table_name='calendar_month_notes' AND field_name IN ('theme','verse_text','verse_reference')`. Same for any `pending` rows in `translation_jobs`. | Preserves `Ưu tiên` and `Ma-thi-ơ 6:33` **with their approval state intact**, instead of deleting them and paying for the model to redo work a human is already reviewing. The UNIQUE on `(record_id, field_name, locale)` cannot collide because the year row is new. |
| same file | Only then drop `theme`, `verse_text`, `verse_reference` from `calendar_month_notes`. | Order matters - the copy reads those columns. |
| `...000018_...down.sql` | Re-add the three columns, copy each year's content back onto that year's January row, re-point translations back. | Reversible, and the rollback loses no text. January is an arbitrary but honest choice: the month grain simply has less information than the year grain, so something has to be picked. |

## Phase 2 - Backend

| File | Change | Why |
|---|---|---|
| `internal/model/types.go` | New `CalendarYearContent` (+ `*Source` twins, `machine_translated`). Drop the three fields and their twins from `CalendarMonthNote`. New `UpsertYearContentRequest` with the same rune-counted caps and single-line checks, reusing the existing `MaxMonthTheme*` constants renamed to `MaxYear*`. | |
| `internal/repository/calendar.go` | `GetYearContent(year, locale)` with one `LEFT JOIN translations` per field; `UpsertYearContent`. Strip the three columns back out of `GetMonthNote`/`UpsertMonthNote`. | Same per-field join shape as before - each field is still approved independently. |
| `internal/repository/translation.go` | Register the new table in **all four** places: the label `CASE` (`'Year theme · ' || year`), the `LEFT JOIN` beneath it, and the orphan-sweep clauses for both `translations` and pending jobs. | This is the registration cost I avoided last time by reusing `calendar_month_notes`. The grain genuinely changed, so it is now owed. Miss the orphan clause and a deleted year leaves suggestions in the review panel forever. |
| `internal/service/calendar.go` | `GetYearContent` / `UpsertYearContent`, detecting `source_locale` across the three fields and enqueuing `theme` + `verse_reference` only. `verse_text` stays excluded. | The scripture rule is unchanged and must survive this refactor - it is the easiest thing to lose while moving code. |
| `internal/handler/calendar.go` | Return `year_content` on `GET /calendar` alongside `month_note`; new `PUT /api/v1/calendar/years/{year}/content`. Add its `*Source` fields to `stripAdminOnlyFields`. | One extra read on the month endpoint keeps the frontend at a single request per month view. |
| `cmd/server/main.go` | Register the new admin route. | |
| Tests | `model`: validation cases moved to the new request type. `service`: the field-collector tests, including the one proving `verse_text` is never queued. `handler`: extend the strip test for the new `*Source` fields. | TDD rule; the scripture-exclusion test is the one that matters most. |

## Phase 3 - Frontend

| File | Change | Why |
|---|---|---|
| `components/features/calendar/types.ts` | `CalendarYearContent`; remove the three fields from `CalendarMonthNote`; `year_content` on the month response. | |
| `lib/calendar.ts` | `upsertYearContent(year, fields, token)`; `MonthNoteInput` shrinks back to `content` only. | |
| `components/features/calendar/EventModal.tsx` | `note` mode keeps all four inputs in one form, but labels carry the scope: **"Theme for 2026"**, **"Memory verse for 2026"**, **"Note for October"**. Saving fires both writes. | Two scopes in one sheet needs to be obvious without a paragraph of explanation - the year in the label does that work. One save still means one admin action. |
| `messages/en.json` / `vi.json` | `Calendar.themeLabel` → "This year's theme" / "Chủ đề năm nay". `verseLabel` unchanged ("Câu gốc"). | |
| `components/features/calendar/MonthThemeCard.tsx` | Takes `yearContent` instead of `note`. | Rendering is otherwise identical - same card, same place, same ink. |
| `CalendarShell.tsx` | Hold `yearContent` in state; pass it down. | |

## Verification

- Backend: `go build ./...`, `go test ./internal/...`
- Frontend: `npm run test:places`, `npm run test:color`, `tsc --noEmit`, `npm run build`
- **Migration rehearsal in Docker** (as with `000017`): apply all 18 migrations to a fresh Postgres, seed the exact production row *and its two Vietnamese translations*, then assert after `up`: the year row holds `Priority `/Matthew 6:33, both translations point at the new record with `approved_by` unchanged, and the month columns are gone. Then run `down` and assert nothing was lost.
- Production after deploy: `/en/calendar` and `/vi/calendar` show the theme on **every** month of 2026, and `Ưu tiên` still appears on `/vi` without the worker re-running.

## Open question for the owner

`theme` is `'Priority '` with a trailing space, which the migration will carry across verbatim. I
would rather not silently trim production text. Trim it as part of the move, or leave it and let
you fix it in the UI?

---

# SHIPPED 2026-09-15 - Month theme and memory verse on the calendar

**Status:** shipped. Write-up and the decisions taken during the build (the verse is never machine
translated; the badge split; partial i18n) are in `docs/progress.md` (2026-09-15). Users asked for a place on the calendar page to carry the
month's theme and its memory verse.

## Why this extends `calendar_month_notes` rather than adding a table

The obvious shape is a new `month_content` table with `theme`, `verse_text`, `verse_reference`.
It was rejected after reading what already exists:

- `calendar_month_notes` is **already keyed `(year, month)`** - the exact same key. A second
  table on the same key means two upserts, two reads and two null-checks for one concept.
- The translation engine is already wired for `calendar_month_notes` in five places: the label
  `CASE` and the `LEFT JOIN` in `repository/translation.go`, the orphan-sweep clause below them,
  the `enqueueOne` call in `service/calendar.go`, and the emerald tint in
  `TranslationReviewRecord.tsx`. A new table repeats all five.
- The note editor's placeholder already reads *"Write a monthly note, address, theme verse…"* -
  admins have been cramming this content into one freeform box. The feedback is that it needs
  structure and rank, not a new capability.

The cost of extending is that one `source_locale` now covers four text fields. That is already
the established shape: `calendar_events` shares one `source_locale` across `title` and `notes`.

## Why the card sits above the grid, and the note stays below it

The existing month note renders at 11px in the info strip *below* the grid, third column after
Birthdays and Bible Study. That is the right rank for logistics ("bring guests", an address).
It is the wrong rank for the month's theme, which is the frame for everything in the grid.

So the two split by kind, not by table: devotional content (theme + verse) goes in a card
between the month nav and the grid; the freeform note stays the footnote it always was. One
row still backs both.

## Phase 1 - Database

| File | Change | Why |
|---|---|---|
| `backend/migrations/000017_month_theme_verse.up.sql` | `ALTER TABLE calendar_month_notes` add `theme`, `verse_text`, `verse_reference`, each `text not null default ''` | Matches `content`'s existing `not null default ''` so "absent" stays exactly one thing (empty string) instead of introducing a null/empty ambiguity the read path would have to branch on. No backfill: every existing row lands on the default and is valid. |
| `backend/migrations/000017_month_theme_verse.down.sql` | three `drop column if exists` | golang-migrate requires the pair, and migrations auto-apply on backend startup so the rollback has to be real. |

## Phase 2 - Backend

| File | Change | Why |
|---|---|---|
| `internal/model/types.go` | `CalendarMonthNote` += `Theme`, `VerseText`, `VerseReference` + their `*Source` twins; `UpsertMonthNoteRequest` += the three fields and a `Validate()` | The `*Source` fields exist so the admin modal edits the authored text while the page displays a translation - without twins for the new fields an admin would edit AI output. `Validate()` caps lengths so one paste cannot push a 50KB "verse" through the translation queue. |
| `internal/model/calendar_types_test.go` | table tests for `UpsertMonthNoteRequest.Validate` | TDD rule: the only new pure logic in the model layer. |
| `internal/repository/calendar.go` | `GetMonthNote`: three more `CASE`/`COALESCE` columns, each with its own `LEFT JOIN translations` on `field_name`. `UpsertMonthNote`: three columns through `INSERT`/`ON CONFLICT`/`RETURNING` | Per-field locale resolution is already this query's shape; each field needs its own join because each is translated and approved independently. |
| `internal/service/calendar.go` | `UpsertMonthNote` detects `source_locale` across all four fields and enqueues one job per non-empty field; new `monthNoteFields` helper | Language detection is more accurate over more text. Skipping empty fields keeps junk rows out of the queue - the same reason the existing code guards `if req.Content != ""`. |
| `internal/service/calendar_test.go` | table tests for `monthNoteFields` | TDD rule. |
| `internal/handler/calendar.go` | strip the three new `*Source` fields for non-admins alongside `ContentSource` | Single audit boundary - the comment there already says every admin-only field is stripped in one place. |

No new route. `PUT /calendar/months/{year}/{month}/note` already exists and its request body grows.

## Phase 3 - Frontend form

| File | Change | Why |
|---|---|---|
| `frontend/components/features/calendar/types.ts` | mirror the six new fields on `CalendarMonthNote` | |
| `frontend/lib/calendar.ts` | `upsertMonthNote` takes an object instead of a positional `content` | Four positional strings in a row is a caller bug waiting to happen. |
| `frontend/components/features/calendar/EventModal.tsx` | `note` mode gains Theme / Verse / Reference inputs above the existing textarea; title becomes "This Month" | Keeps every month-scoped edit in one modal and one save. Calendar admin lives on the calendar page, not the dashboard - see below. |
| `frontend/components/features/admin/TranslationReviewRecord.tsx` | `FIELD_LABELS` += the three new fields | Unlisted fields render as raw `verse_reference` in the review panel. |

## Phase 4 - Display

| File | Change | Why |
|---|---|---|
| `frontend/components/features/calendar/MonthThemeCard.tsx` *(new)* | The card: theme and verse in one 1:2 split, `border-2` square block, accent label, machine-translation badge, admin edit affordance | `CalendarShell` is already 848 lines; a separate component keeps the shell readable and the card reusable. |
| `frontend/components/features/calendar/CalendarShell.tsx` | render it between the masthead and the grid; `data-export-hide` on the admin affordance only | The Discord PNG export should carry the theme and verse - they are the month's headline - but not an Edit button. |

### The accent contrast fix, folded in

All card text takes its colour from `deriveRamp(accent).text` (`lib/color.ts`), not the raw
accent. Three of the twelve month accents fail WCAG AA as 9px text on the page ground -
April `#BEB5FA` at 1.78:1, October `#B25A73` at 4.32:1, and the custom September lavender at
2.17:1. `deriveRamp` already walks a hex darker in 2% steps until it clears 4.5:1 against both
white and its own highlight, so the fix is reuse, not new colour maths.

One wrinkle it does not cover: `deriveRamp().text` is always dark, because it was written for
event chips that supply their own light fill. The card paints straight onto the page ground,
which is `#17101a` in dark mode, where dark ink vanishes. So the card takes `ramp.highlight`
(the light end of the same ramp, same hue) when the page is dark.

**Not touched:** the 64px month title keeps the raw accent. At that size it is a deliberate
hero treatment and darkening it changes the whole page's character - a design call, not an
accessibility fix to make silently. The three existing info-strip labels are likewise left
alone; the same one-line change would fix them, but that is the owner's call.

## Admin control - why nothing goes on the admin dashboard

The brief assumed the dashboard was a flat list of top-level buttons needing grouping. It is
not: `app/[locale]/admin/page.tsx` already has named sections (Edit Pages, Translation Review,
Create New Post, All Posts). More to the point, **no calendar admin lives there at all** - the
FAB, the note link and the accent picker are all in-place on the calendar page. Adding a
dashboard form would scatter calendar editing across two surfaces.

So the form extends the modal that already exists. The admin's choice count on the calendar
page stays at three (event, month details, accent) rather than growing to four.

**No dashboard reorganisation is proposed.** If the dashboard does need the same grouping
treatment applied more broadly, that is a separate piece of work.

## End-to-end flow

```
Admin opens calendar → "Edit month" (info strip link, FAB, or the card's own affordance)
  → EventModal mode='note' → Theme / Verse / Reference / Note
  → PUT /api/v1/calendar/months/2026/9/note
      → service detects source_locale across all four fields
      → repo upserts the one (year, month) row
      → one translation job enqueued per non-empty field
  → worker fills translations → admin approves in the review panel
Visitor loads /vi/calendar → GET /api/v1/calendar?year=2026&month=9&locale=vi
  → repo resolves each field: source_locale = vi ? stored : COALESCE(translation, stored)
  → handler strips *_source for non-admins
  → MonthThemeCard renders above the grid, badge shown per unapproved field
Discord export → card included, Edit affordance excluded via data-export-hide
```

## Security callouts

- **No new route, no new auth surface.** The write reuses the existing admin-only
  `PUT /calendar/months/{year}/{month}/note` inside the `RequireAdmin` group.
- **Gap closed:** the three new `*_source` fields join `content_source` in the non-admin strip.
  Forgetting one would leak untranslated source text to public visitors - not a secret, but it
  doubles payload size and exposes text the admin has not approved for display.
- **Length caps** in `Validate()` bound what reaches the translation queue and the AI prompt.
- Verse text renders as **plain text, not HTML** - it does not go near `sanitizeBody`, so there
  is no new injection surface.

## Scope estimate

| Phase | Estimate |
|---|---|
| 1. Database | ~15 min |
| 2. Backend | ~1 h |
| 3. Frontend form | ~45 min |
| 4. Display | ~1 h |
| Docs | ~30 min |

## Open question left for the owner

`verse_reference` is enqueued for translation like the other fields, because Vietnamese book
names genuinely differ (John → Giăng, Psalms → Thi Thiên). It is also the field most likely to
come back mangled, since a model may reformat `5:18`. It passes through the human review panel
either way - worth watching the first few rather than trusting them.

---

# SHIPPED 2026-09-05 - Homepage revival (rebased onto the logo palette)

**Status:** implemented as Phase 4 of the "Sunday Bloom" redesign, alongside the site-wide
token, typography and surface changes (Phases 1-3, 5, 6). The write-up is in `docs/progress.md`
(2026-09-05). Deviations from the plan below, all because the palette changed from terracotta to
the VGOMNE logo magenta/lavender between staging and build:

- **Section color voices dropped.** One voice: every section heading is magenta with a
  rose-to-magenta rule. The bilingual "echo" headings from the plan were built and then
  removed the same day on owner feedback: pages are one language, never mixed. Variation comes from shape (cards,
  rows, arches), not hue.
- **EventRow date block sits on `bg-panel` (lavender 35%)**, not a primary/10 wash, with the
  numeral in ink. Location line became a one-line body excerpt: events have no location field.
- **The dark hearth bookend became the magenta closing band** (`SiteFooter`), mounted in the
  layout for every page rather than only the homepage.
- **Paper grain dropped.** The lavender field already gives the page material.
- **Service line** is read from the Connect page sections (`lib/connect-summary.ts`) and hidden
  while they are still "TODO" placeholders, so nothing was invented.
- **Fonts changed** (Phase 2): Bricolage Grotesque + Be Vietnam Pro replace Lora + Inter.
- **DESIGN.json** was updated this time (color roles only, no tonal ramps).

Original plan follows as the design record.

---

# (superseded) Homepage revival

## The problem

The homepage fails PRODUCT.md's own anti-generic test: "Would a Vietnamese-American
evangelical community of 100 people who share life together recognize themselves in
this design, or could it belong to any organization on the internet?" Today it could
belong to anyone:

1. Hero says "Welcome to Our Church" - does not name the church, no Vietnamese, no
   service time, no address. Copy is template filler.
2. Three body sections share one identical shape (same heading size, same "View all",
   same card). Heading-to-card-title scale ratio is ~1.1x - visually flat, nothing
   dominates.
3. Zero photos of members despite a full gallery feature. `RecentMoments.tsx` exists
   as an empty file - this plan finally builds it.
4. PRODUCT.md's "date numerals on event cards: 22px Playfair 700" spec was never
   implemented - events show an emoji and small text.
5. Homepage strings are hardcoded English (no `getTranslations`) - the `/vi` homepage
   shows English chrome, undercutting the bilingual identity.
6. One 1.15s page fade is the only motion - no rhythm as you scroll.

## Decisions taken (user-confirmed 2026-08-05)

Structure/UX forks:
- Bilingual headings as visible texture on both locales (e.g. "Latest Announcements - Thong bao")
- Photo strip of recent gallery moments (build `RecentMoments`)
- Hero goes left-aligned asymmetric

UI identity forks (second round, same day):
- Arch as the site's one non-rectangle shape - RecentMoments photo frames only
- Closing dark band before the footer - the hearth bookend (amends "darkness lives
  in the hero band only" and the section-background hard-avoid; see Phase 7 doc edits)
- Paper grain on the cream field (~2.5% opacity; user chose this against my
  recommendation to skip - keep it a whisper, light mode only)

UI moves included without a fork (low-risk deployments of existing tokens):
- Ember rule (terracotta-to-gold gradient line) becomes a repeating motif: short
  version under section headers, full version on the closing band
- Section color voices: announcements = terracotta, events = sage, gallery = gold,
  as non-interactive tick/rule accents only; links stay terracotta everywhere so
  the One Ember Rule survives
- EventRow date block sits on a primary/10 wash - terracotta at structural scale
- Emoji icons (the 📅) removed from homepage surfaces

## What does NOT change

- Palette, fonts, tokens - the system is good; the page just doesn't use its range
- Backend, database, API - zero server changes; photo strip reuses `listPosts({type:'gallery_album'})`
- PostCard itself (just landed the card-lift work; announcements keep it)
- Other pages - homepage only

## Phase 1 - i18n foundation + real words

Everything else flows through this: no copy can be written twice.

| File | Change | Why |
|---|---|---|
| `frontend/messages/en.json` | New `home` namespace: hero eyebrow, display line, description, service line, CTA labels, section headings (en + vi pair per heading), photo-strip heading, empty states | Single source for all homepage copy; kills the hardcoded strings |
| `frontend/messages/vi.json` | Same keys, Southern Vietnamese register | `/vi` homepage finally renders Vietnamese |
| `frontend/app/[locale]/page.tsx` | `getTranslations('home')`, replace every literal string | The `/vi` bug fix; enables every later phase |

**Copy draft (needs owner review, especially Vietnamese):**
- Eyebrow: `VGOMNE - Saugus, MA` (also fixes the missing space in "Ministry· Saugus")
- Display: `Mot gia dinh, one family in Christ.` - the Vietnamese phrase carries the
  one italic terracotta moment (PRODUCT: one italic phrase per page)
- Description: names who we actually are - Vietnamese-American church family,
  two languages, one congregation
- Service line: `Sundays [TIME] - [ADDRESS], Saugus, MA` - **placeholders: real
  service time and street address must come from the owner. Do not invent.**

## Phase 2 - Hero: asymmetric, identified, useful

| File | Change | Why |
|---|---|---|
| `frontend/app/[locale]/page.tsx` | Hero content block: left-aligned in the content column (`text-center` and centered stack go); radial glow stays right so text and glow balance asymmetrically; add service-time line under description in `#f5f0eb/70` with a thin gold rule accent | PRODUCT demands "intentional asymmetry over centering everything"; the service line answers the 3-second "when/where" question |
| same | Display line becomes the bilingual sentence; keep `clamp(2.25rem,5.5vw,4rem)` Playfair 700 | Identity does the work; hero stays type-only per PRODUCT unless admin uploads video |

Video/glow/bottom-rule mechanics untouched - `HeroVideo` unchanged.

## Phase 3 - Section rhythm: one shape per section

| File | Change | Why |
|---|---|---|
| `frontend/components/ui/SectionHeader.tsx` (new) | Shared header: Playfair `text-3xl sm:text-4xl` English + muted Vietnamese echo + optional "View all" link + short (~40px) ember rule beneath, tinted by an `accent` prop (`terracotta \| sage \| gold`) | Reusable-components-first; ~2x scale jump so sections dominate their cards; the hero's signature line becomes a repeating motif; each section gets a color voice without touching link colors |
| `frontend/components/features/posts/EventRow.tsx` (new) | Compact row for homepage Upcoming: left date block (day numeral 22px+ Playfair 700 in terracotta on a `bg-primary/10` rounded block, month label above), title, location line; whole row links to the event; `card-lift`; no emoji | Implements the dead PRODUCT date-numeral spec; terracotta finally appears at structural scale instead of chip scale; Upcoming stops looking identical to Announcements |
| `frontend/app/[locale]/page.tsx` | Use `SectionHeader` x3 (announcements=terracotta, events=sage, gallery=gold); Upcoming renders `EventRow` list instead of `PostFeed` | The rhythm change itself |

Announcements keep full `PostCard` (content to read); events are appointments to
scan - different jobs, now different shapes.

## Phase 4 - RecentMoments photo strip

| File | Change | Why |
|---|---|---|
| `frontend/components/features/gallery/RecentMoments.tsx` (build the empty file) | Server component: takes gallery-album posts, flattens to newest 6-8 images, horizontal snap-scroll strip of **arch-topped frames** (`rounded-t-full` over the 14px base radius; varied widths for rhythm; `card-lift`), links to `/gallery`. Renders nothing when no albums | Real faces are the strongest "stay and browse" pull this site has; the arch is the site's single non-rectangle shape - church + Vietnamese doorway resonance, used only here so it stays special |
| `frontend/app/[locale]/page.tsx` | Fetch `listPosts({type:'gallery_album', limit:3, locale})` in the existing `Promise.allSettled`; render strip between Upcoming and Past with `SectionHeader` | Failure-isolated like the other feeds; future-facing content stays above nostalgia |

## Phase 5 - The hearth bookend + texture

| File | Change | Why |
|---|---|---|
| `frontend/app/[locale]/page.tsx` | Closing full-bleed band after Past Events: `#1C1210`, soft radial glow (mirrored left, so hero and bookend frame the page), bilingual line "Ghe tham chung toi - Come sit with us.", service time + address, one CTA to `/connect`, full-width ember rule at its top edge | The hearth appears twice - you leave the way you arrived. Dark - cream - dark gives the scroll a shape instead of trailing off |
| `frontend/app/globals.css` | Paper grain: inline SVG `feTurbulence` data-URI on a `body::before` fixed overlay, ~2.5% opacity, `pointer-events-none`; **light mode only** (grain on `#141210` reads as dead pixels, so dark mode stays clean); no effect on text contrast at this opacity | "Warm Paper" becomes literal material instead of a hex code |

## Phase 6 - Motion: staggered entrance

| File | Change | Why |
|---|---|---|
| `frontend/app/globals.css` | `.stagger-children` utility: children run the existing `page-fade-in` keyframe with `animation-delay` stepped ~70ms via nth-child (cap ~8); disabled under `prefers-reduced-motion` | Cards arrive as a sequence, not a wall; reuses existing keyframe and ease - no new motion vocabulary |
| `frontend/app/[locale]/page.tsx` | Apply to feed containers | The "alive" feeling on first paint |

## Phase 7 - Docs (same commit)

| File | Change |
|---|---|
| `docs/components.md` | `SectionHeader`, `EventRow`, `RecentMoments` entries; homepage data-flow note |
| `docs/agents/frontend.md` | Folder list + i18n note: homepage copy lives in `messages/*.json` `home` namespace |
| `PRODUCT.md` | Amend two Hard Avoids with user approval: gradients line gains "the ember rule motif may repeat (section headers, closing band)"; section-background line gains an explicit carve-out for the two dark hearth moments (hero + closing band). Add grain as sanctioned texture so a future agent doesn't strip it |
| `DESIGN.md` | "Darkness lives in the hero band only" becomes "hero and closing band - the hearth bookends"; section color voices rule; arch = the one non-rectangle shape, RecentMoments only; section-header scale; date-numeral spec marked implemented |
| `docs/progress.md` | Entry for the redesign |

Note: `DESIGN.json` intentionally NOT hand-edited this time - it goes stale until
the owner decides between deleting it or regenerating via `/impeccable document`
(open question from the sidecar discussion).

## End-to-end flow

```
messages/en.json + vi.json (home namespace)
        v
page.tsx (getTranslations + Promise.allSettled: announcements, events, albums, hero video)
        v
Hero (asymmetric, bilingual display, service line)
        v
SectionHeader [terracotta] -> PostFeed (announcements, PostCards, staggered)
SectionHeader [sage]       -> EventRow list (upcoming, date numerals)
SectionHeader [gold]       -> RecentMoments (arch frames -> /gallery)
SectionHeader [terracotta] -> PastEventsCarousel (unchanged)
        v
Hearth bookend (dark band: come sit with us -> /connect)
```

## Security callouts

None. All reads are public endpoints already in use; no new API surface, no auth
changes. Photo strip shows only images admins already published to the gallery.

## Scope estimate

| Phase | Size |
|---|---|
| 1 - i18n + copy | ~1h (Vietnamese copy review is the long pole) |
| 2 - Hero | ~45min |
| 3 - SectionHeader + EventRow (+ ember rule, color voices) | ~2h |
| 4 - RecentMoments (arch frames) | ~1.25h |
| 5 - Hearth bookend + grain | ~1h |
| 6 - Stagger | ~30min |
| 7 - Docs | ~45min |

## Open items for the owner

1. Real service time + street address (Phase 1 placeholder - will not invent)
2. Vietnamese copy review - drafts will be Southern register per church identity
3. Verify locale behavior in a PROD build (known dev-server locale quirk)

---

# SHIPPED - Calendar places: AI-named, address-keyed, deduped

**Status:** implemented 2026-08-01 across six commits, one per phase. Migration `000014` applied and
verified on the local dev DB (up / down / up with all events intact, `ON DELETE SET NULL` confirmed
against real rows). Backend `go build` / `go vet` / `go test ./...` green; frontend `tsc --noEmit`
clean, `npm run build` succeeds, `test:color` 8/8, `test:places` 12/12.

**The shipped write-up lives in `docs/progress.md` (2026-08-01)** - read that first. The plan below is
kept as the design record.

**Deviations from the plan:**
- The "same place as X" hint on address blur (Phase 5) was **dropped**. Implementing it would have
  required the frontend to decide whether two addresses are the same place, which is exactly the
  Go/TypeScript drift the rest of the design avoids. The suggestion dropdown covers the need.
- Docs were written per-phase rather than saved for a final Phase 6, so Phase 6 reduced to this
  status block plus the `progress.md` entry.
- Two bugs surfaced during phase verification that the plan did not anticipate: the street-type
  fallthrough on a bare address (Phase 2) and zero-valued timestamps on a joined place (Phase 4).
  Both are recorded in `progress.md`.

Supersedes an earlier draft of this plan that stored a hand-typed `place_name` on each event - see
"Why this shape" below.

## The problem

`CalendarShell`'s Locations strip maps 1:1 over every event carrying an address and prints
`{day} {title} - {address}`. It is an event list wearing a "Locations" heading, and since the strip
is not marked `data-export-hide`, that repetition prints into the PNG shared to Discord.

The paper calendar the congregation already knows does it correctly. May's footer reads:

```
Youth Camp Address: 1414 Plank Road, Hooversville, PA 15936
Church Address:     101 Main St, Saugus, MA 01906

Friday Bible Study:
Chris & Sebs - 39 Bridle Ridge Dr, North Grafton, MA 01536
MST House    - 203 Essex Street, Saugus MA 01906
```

Four places for eleven address-bearing events. `Church Clean up/renovation` (May 8, 9),
`Church Service 10am` (May 10, 24), `Saturday BBS Church 7pm` (May 16, 30) and
`Church renovation` (May 24-25) all collapse into one line: **Church**.

## Why this shape

Two facts drive the whole design.

**1. A place name is a function of its address.** Two different places cannot share an address, so
`101 Main St` is "Church" regardless of which event mentions it. That makes the name a property of
the *address*, not of the event - which means it belongs in a table keyed by address, and dedupe
becomes structural rather than a string comparison performed at render time.

**2. That function only has to be computed once per address, ever.** The LLM is asked "what is this
place called?" the first time an address appears. Every later event at that address reuses the
stored answer: no API call, and no chance of the same building being named "Church" one month and
"Church Renovation" the next.

This is why the earlier draft was wrong. It hung a `place_name` on each event, which would have
asked the model the same question repeatedly and let the answers disagree.

## What the model is actually asked to do

Given an event title and an address, return the place label a church bulletin would print:

| Event title | Address | → Place |
|---|---|---|
| `Friday BBS Chris & Sebs` | 39 Bridle Ridge Dr, North Grafton | `Chris & Sebs` |
| `Saturday BBS Church 7pm` | 101 Main St, Saugus | `Church` |
| `Church Clean up/renovation` | 101 Main St, Saugus | `Church` |
| `Friday BBS MST's House` | 203 Essex Street, Saugus | `MST House` |
| `Youth Camp` | 1414 Plank Road, Hooversville | `Youth Camp` |

The judgment being bought: strip the weekday, the time, and the activity (`BBS`, `Bible Study`,
`meeting`, `clean up`, `renovation`, `service`) - keep the venue or host. Sometimes the activity
word *is* the venue (`Church`), sometimes the event name *is* the destination (`Youth Camp`).
That distinction is why this is a model call and not a regex.

---

## Phase 1 - Database

| File | Change | Why |
|---|---|---|
| `backend/migrations/000014_calendar_places.up.sql` | New table `calendar_places (id uuid pk, address_key text not null unique, address text not null, name text not null, name_source text not null default 'ai', created_at, updated_at)` | `address_key` (the normalized address) carries the `unique` constraint, so "same place" is enforced by Postgres instead of re-derived on every render. `address` keeps the human formatting for display; `name_source` distinguishes an AI guess from an admin's correction so a later re-derive can never overwrite a human. |
| same file | `alter table calendar_events add column place_id uuid references calendar_places(id) on delete set null;` + index | Resolved once at write time. `on delete set null` rather than cascade - deleting a place must never delete events. |
| same file | `insert into system_prompts (key, content, version) values ('place_name', ...) on conflict do nothing` | Puts the prompt in the same table as `vi_translation`/`en_translation`, which means it is editable in Supabase and picked up within the 5-minute `PromptCache` TTL - prompt tuning with no redeploy. `on conflict do nothing` matches the 000004/000013 seeds so a re-run never clobbers an edited copy. |
| `backend/migrations/000014_calendar_places.down.sql` | Drop the column, the table, and the prompt row | Migrations auto-apply on boot; the round trip gets tested in a rolled-back transaction before this goes near prod, same as 000012. |
| `docs/agents/database.md` | New table section + `place_id` on the `calendar_events` DDL + migration list | That doc is what the next agent reads instead of the DB. |

No backfill. Existing events keep `place_id = null` and render address-only until they are next
saved, so nothing breaks on deploy.

## Phase 2 - Address normalization (pure, tested first)

| File | Change | Why |
|---|---|---|
| `backend/internal/model/address_test.go` | Written **first**. Cases: exact, case, whitespace/newlines, punctuation, `St`/`Street`, `Ave`/`Avenue`, `Rd`/`Road`, `MA`/`Massachusetts`, diacritics, and the negative cases - two genuinely different addresses must **not** collapse | TDD rule. The abbreviation table is exactly the thing that quietly over-matches; the negative cases are the real value. |
| `backend/internal/model/address.go` | `NormalizeAddressKey(raw string) string` - lowercase, fold diacritics, strip punctuation, collapse whitespace, expand street-type and state abbreviations | Server-side rather than in TypeScript because resolution happens at **write** time. One implementation, no Go/TS pair that can drift. It reuses the diacritic-folding approach already in `model.SlugifyEventType`. |

## Phase 3 - Place resolution + the model call

| File | Change | Why |
|---|---|---|
| `backend/internal/repository/calendar.go` | `GetPlaceByKey`, `UpsertPlace`, `UpdatePlaceName`, `ListPlaces`; add `place_id` to the 4 SELECT/RETURNING column lists and their `rows.Scan` targets, plus `InsertEvent`/`UpdateEvent` | The 4 scan sites are the real risk in this phase - a missed one is a runtime scan error, not a compile error. |
| `backend/internal/service/calendar.go` | `resolvePlace(ctx, address, title)`: normalize → look up by key → **hit: attach `place_id`, no model call** → miss: insert with the event title as a provisional name, attach, then fire the naming goroutine | The cache-hit path is the whole point: one model call per address for the life of the church. The provisional name means the strip is never blank even if the call never lands. |
| `backend/internal/service/place_namer.go` **(new)** | `deriveName` loads the `place_name` prompt via the existing `PromptCache`, calls Gemini through the translator's `callGemini`, validates, and writes the result **only when `name_source = 'ai'`** | Reuses the engine that already exists rather than adding a second AI client. The `name_source` guard is what makes an admin rename permanent. |
| same file | Validation before persisting: trim, collapse to one line, reject empty, cap at 40 chars, fall back to the provisional name on any failure | The model's output goes straight onto a public page and into the exported image. A bad or empty answer must degrade to the event title, never to a blank row or a paragraph. |
| `backend/internal/service/calendar.go` | The naming call is **fire-and-forget** (`go func()` + `context.Background()`), exactly like `captureFinetuningExample` in `service/translation.go` | Saving an event must not wait on Gemini, and a Gemini outage must not fail a save. Known trade-off: a crash between insert and naming leaves the provisional name, which the admin can fix with the Phase 5 rename. A durable queue is deliberately not worth it for one call per new address. |
| `backend/internal/service/calendar_test.go` | Cases: second event at a known address makes **zero** model calls; a failed call leaves the provisional name; `name_source='admin'` is never overwritten | These three are the behaviours that cost money or lose an admin's work if they regress. |

### The `place_name` system prompt (seeded in Phase 1, editable in Supabase after)

```
You name PLACES for a Vietnamese-American church calendar's locations list.
The church building is 101 Main St, Saugus, MA 01906 - always call it "Church".

Given an event title and its street address, reply with ONLY the short name of the place,
the way a church bulletin would label it.

- Drop weekdays, times, and activity words (BBS, Bible Study, meeting, clean up,
  renovation, service, camp registration).
- Keep the venue or the host: "Friday BBS Chris & Sebs" -> "Chris & Sebs"
- When the event happens at the church building, answer "Church".
- When the event name IS the destination, keep it: "Youth Camp" -> "Youth Camp"
- Answer in the same language the title is written in.
- 1 to 4 words. No address, no trailing punctuation, no explanation.
```

The existing place names are passed as context on each call so a new place is named consistently
with the vocabulary already in use.

## Phase 4 - API + display

| File | Change | Why |
|---|---|---|
| `backend/internal/model/types.go` | `CalendarEvent.Place *CalendarPlace \`json:"place,omitempty"\`` carrying `{id, name, address}` | One nested object rather than loose fields - it travels and gets stripped as a unit. |
| `backend/internal/handler/calendar.go` | In the existing non-admin strip block, `resp.Events[i].Place = nil` whenever `!AddressPublic`, alongside `PrivateAddress` | One boundary to audit. "MST House" identifies a family as much as their street number does, so name and address are hidden together. |
| `frontend/components/features/calendar/types.ts` | `CalendarPlace` + `place` on `CalendarEvent` | Mirrors the Go model. |
| `frontend/components/features/calendar/CalendarShell.tsx` | Replace the `eventsWithAddress.map` block with a group-by-`place.id` pass, rendering `dot + Name: address` - no day, no event title | Dedupe is now a group-by on a FK, not string matching. The strip finally lists what its heading claims. |
| `frontend/components/features/calendar/CalendarShell.tsx` | Row is click-to-edit when the place maps to exactly one event; otherwise not clickable, with an admin-only `×3` badge marked `data-export-hide` | Dropping the day removes the unambiguous click target. The count says why the row went quiet and how many events sit behind it, and stays out of the exported image. |

## Phase 5 - Admin control

| File | Change | Why |
|---|---|---|
| `backend/cmd/server/main.go` | `GET /calendar/places` and `PATCH /calendar/places/{id}` **inside** the `RequireAdmin` group | Unlike `/event-types` and `/palette` (deliberately public lists of labels and hex codes), these expose addresses regardless of `address_public`. The route comment will say so. |
| `frontend/components/features/calendar/EventModal.tsx` | Under the address, show the resolved place name in an editable "Shown in Locations as" field, with a "renames this place everywhere" note; saving it sets `name_source='admin'` | The model will occasionally be wrong, and the fix has to be one edit in an obvious place - not eleven event edits. This is also the escape hatch that makes shipping an AI guess safe. |
| `frontend/components/features/calendar/EventModal.tsx` | Typing an address that resolves to a known place shows an inline "Same place as **Church**" hint before saving | The "auto recognize" half made visible: the admin sees the dedupe happen rather than discovering it later in the footer. |

## Phase 6 - Docs (same commit, per AGENTS.md)

`docs/api.md` (places endpoints + the `place` object) · `docs/agents/backend.md` (route table,
admin-only rationale, a "Place naming" section next to "Translation engine") ·
`docs/agents/database.md` (Phase 1) · `docs/agents/frontend.md` · `docs/components.md` ·
`docs/progress.md` (the shipped write-up)

---

## End-to-end flow

```
admin saves "Saturday BBS Church 7pm" with address "101 Main St, Saugus MA"
   │
   ▼  service.resolvePlace
NormalizeAddressKey  ->  "101 main street saugus massachusetts"
   │
   ├── HIT  in calendar_places  ->  place_id attached.  NO model call.      ← the common path
   │
   └── MISS ->  insert { address_key, address, name: "Saturday BBS Church 7pm", name_source:'ai' }
                attach place_id, return to the admin immediately
                   │
                   └── go func():  system_prompts['place_name'] -> Gemini 2.5 Flash
                                   -> "Church" -> validate -> update name (only if still 'ai')
   ▼
GET /calendar  ->  event.place = { name:"Church", address:"101 Main St, Saugus MA" }
                   stripped entirely for non-admins when address_public = false
   ▼
Locations strip groups by place.id  ->  one row:  ● Church: 101 Main St, Saugus MA
   ▼
same row in the PNG export shared to Discord
```

## Security callouts

- `GET /calendar/places` and `PATCH /calendar/places/{id}` are **admin-only** - the one pair of
  calendar reads/writes that touches addresses regardless of `address_public`, which is why they do
  not join the public group.
- `place.name` is stripped with `private_address` in the same non-admin block, gated on the same
  flag. A place name can identify a household as precisely as a street number.
- Model output is never trusted raw: trimmed, single-lined, length-capped, and falls back to the
  event title. It reaches a public page, so an unvalidated answer is a content-injection surface.
- The FK is `on delete set null`; deleting a place cannot delete events.
- Export behaviour unchanged: still prints every address, public or not.

## Cost

One Gemini 2.5 Flash call per address that has never been seen, with a ~100-token prompt and a
~5-token answer. A congregation with a handful of venues will make single-digit calls per year.
Every repeat is a primary-key lookup. If `GEMINI_API_KEY` is unset the naming goroutine no-ops and
places keep their provisional names - same opt-in degradation as the translation worker.

## Out of scope (flagged, not done)

- **Translating place names.** `place.name` is not enqueued for translation, matching how
  `private_address` is already treated. It displays as the model wrote it, in the language of the
  title that created it.
- **The "Friday Bible Study:" grouping header** in the paper calendar's footer. That is a second
  level of structure (a category above places), and the flat deduped list is the prerequisite.
- **Backfilling existing events.** They stay `place_id = null` and render address-only until saved.
- **Merging two places that turn out to be one** (typo'd address saved before the fix). The rename
  covers the name; merging rows needs its own admin action.

## Scope estimate

| Phase | Estimate |
|---|---|
| 1 - Database | ~30 min (table + column + prompt seed; the down/up round trip is the real work) |
| 2 - Normalization | ~45 min (tests first) |
| 3 - Resolution + model call | ~2 h (the cache-hit path and the validation are the careful parts) |
| 4 - API + display | ~1.5 h |
| 5 - Admin control | ~1 h |
| 6 - Docs | ~45 min |

Verification before calling it done: `go build ./... && go vet ./... && go test ./...`,
`npx tsc --noEmit`, `npm run build`, `npm run test:color`, plus a manual pass creating
`Saturday BBS Church 7pm` and `Church Clean up/renovation` at the same address typed two different
ways, confirming one model call, one row in the strip, and one entry in the export.

---

# SHIPPED - Flexible calendar event types, colors, and "no icon"

**Status:** implemented 2026-07-28. Migration `000012` applied and verified on the local dev DB
(20 events before / 20 after, all four distinct type counts identical; down-then-up round trip
tested inside a rolled-back transaction). Backend `go build` / `go vet` / `go test ./...` green,
frontend `tsc --noEmit` clean, `npm run build` succeeds, `npm run test:color` 8/8.

**Deviation from the plan below:** the plan proposed handler-level tests. The calendar handler
depends on the concrete `*service.CalendarService` rather than an interface, so there is no seam to
mock without refactoring the existing handler - out of scope for this change. Coverage instead sits
at the model layer (`internal/model/calendar_types_test.go`: slugify, color/icon/slug validation)
and in `frontend/lib/__tests__/color.test.ts`, which is where the actual logic and the actual
security boundary live. The route wiring was verified by live smoke test instead.

## The problem

The event modal ([`frontend/components/features/calendar/EventModal.tsx`](../frontend/components/features/calendar/EventModal.tsx))
gives admins three pickers, and all three are **closed sets** an admin can never grow:

| Picker | Where the set is frozen | Consequence |
|---|---|---|
| Type | `calendar_event_type` **Postgres enum** + a `switch` in `model/types.go` + `EVENT_TYPE_LABELS` in `types.ts` | "Baptism", "Fellowship Meal", "Church Anniversary" all require a migration + a backend deploy + a frontend deploy |
| Color | `AllowedCalendarColors` map (9 keys) + `COLOR_MAP` (9 keys) | The church's own Christmas red or the printed calendar's exact purple is unreachable |
| Icon | `AllowedCalendarIcons` map (11 keys), no empty option | Every event is forced to wear an icon, even when the title alone reads better |

Adding a fourth category next Easter should be a thing an admin does in ten seconds, not a thing
the developer ships.

---

## Research - how the industry solves this

### Custom colors

| Product | Design | What we steal |
|---|---|---|
| **Google Calendar** (custom event colors, June 2026) | 24 preset swatches in a grid; a full RGB/hex picker reachable from the same popover. The custom color is stored **on the event**, not as a named entity, and syncs to mobile. | Presets and custom live in **one** picker, not two screens. Hex belongs on the event. |
| **GoodNotes 6** | Preset swatch grid + a **`+` that opens a Custom tab** (color wheel, hex field, eyedropper). Tapping `+` / "Add to Presets" **writes the color back into the swatch grid permanently**. An "Edit" affordance removes a saved swatch. Swatches are unnamed. | **This is the chosen model.** The `+` both applies the color *and* grows the shared palette, so the second admin who wants that red just clicks it. No naming ceremony. |
| **GitHub labels** | Preset swatch row + hex text field + randomize, with a **live preview chip**. Solid color only - no alpha, because the text on top must stay readable. | Live preview before commit; no alpha. |
| **Outlook categories** | Fixed 25 colors, each **named** and renamable | Rejected - naming every swatch is ceremony a church admin will not maintain. |

The non-obvious part every one of these solves: a custom hex is **not one value**. A chip needs a
fill tint *and* a readable text color on top of it; a banner needs a dark fill with white text. So a
custom hex has to be expanded into a ramp, with a WCAG 4.5:1 check on the derived text color -
HSL lightness manipulation is the standard technique.

### Adding a type / category

| Product | Design | What we steal |
|---|---|---|
| **Airtable** single-select | `+ Add option` inline; each option is a row with a name + a `⌄` color dropdown; options are **global and reusable**, never per-record | Global reusability. One admin's "Baptism" is every admin's "Baptism". |
| **Linear / Notion / shadcn combobox** | Type a name that doesn't exist → a `+ Create "Baptism"` row appears inline. The option is created as a real reusable entity **without leaving the form**. | The creation flow. No settings screen, no context switch. |
| **Jira issue types** | Separate admin settings screen, name + description + icon | Rejected - too heavy for a 100-member church with a handful of admins. |

The consensus is **create-on-the-fly, stored globally**: the convenience of ad-hoc typing with the
consistency of a managed vocabulary. Per-event free text is what everyone moved *away* from,
because it fragments ("Baptism" / "baptism" / "Baptism Service") and breaks legends and filters.

### No icon

| Product | Design |
|---|---|
| **Notion** | Click the icon → `Remove`. Added for callouts specifically because a forced icon made blocks noisy. |
| **Slack status** | An `X` to clear the emoji |
| **Asana / Figma variants** | A `None` tile inside the grid |

The picker-grid convention is a **first tile with a dashed border and a slash glyph**, labeled
"None" - because inside a radio group "no icon" is a *selectable state*, not an action. A
"Remove" button next to the grid would be a different control with different keyboard semantics.

---

## Decisions locked (2026-07-28)

1. **Types are global and reusable**, created inline from the event modal. Enum → text + lookup table.
2. **Colors follow the GoodNotes model**: built-in swatches + a shared, persisted custom palette that
   the `+` grows. The event stores the resolved value (palette key *or* hex), so rendering never joins.
3. **Add only** for types - no rename/recolor/delete in v1. The palette *does* get a delete, because
   GoodNotes' "Edit → Remove Color" is part of the model being copied and it costs ~15 lines.

---

## Phase 1 - Database

New migration `backend/migrations/000012_calendar_flexible_types_and_palette.{up,down}.sql`.

| File | Change | Why |
|---|---|---|
| `000012_..._.up.sql` | `CREATE TABLE calendar_event_types (slug text PK, label text, default_icon text, default_color text, is_builtin bool, sort_order int, admin_id uuid, created_at, updated_at)`, seeded with the 6 built-ins and the exact icon/color defaults currently hardcoded in `EventModal.handleTypeChange` | The type vocabulary stops being a compile-time constant. `default_icon`/`default_color` move the smart-defaults map out of the component and into data, so a new type carries its own look. `is_builtin` protects the 6 the code branches on. |
| `000012_..._.up.sql` | `ALTER TABLE calendar_events ALTER COLUMN event_type DROP DEFAULT, TYPE text USING event_type::text, SET DEFAULT 'general'` then add FK → `calendar_event_types(slug)` `ON UPDATE CASCADE ON DELETE RESTRICT` | The enum is the actual blocker - Postgres enums can only be extended by migration. Text + FK keeps referential integrity (no orphan type on an event) while letting `INSERT` create new values at runtime. Seed must run **before** the FK is added. |
| `000012_..._.up.sql` | `CREATE TABLE calendar_palette_colors (id uuid PK, hex text UNIQUE CHECK (hex ~ '^#[0-9A-Fa-f]{6}$'), sort_order int, admin_id uuid, created_at)` | The GoodNotes shared swatch grid. `UNIQUE` makes "add to palette" idempotent; the `CHECK` is the DB-level backstop against anything but a 6-digit hex reaching an inline `style`. |
| `000012_..._.down.sql` | Drop FK, drop palette table, map any non-builtin `event_type` back to `'general'`, convert the column back to `calendar_event_type`, drop the types table | The enum type itself is left in place by the up migration precisely so the down migration has something to cast back to. |

## Phase 2 - Backend

| File | Change | Why |
|---|---|---|
| `internal/model/calendar_test.go` | **First.** Tests for: `Slugify` ("Fellowship Meal" → `fellowship_meal`, accents/punctuation stripped, collision suffix), `IsAllowedCalendarColor` (named key ✓, `#7C3A6E` ✓, `red; background:url()` ✗, `#GGG` ✗), icon `"none"` accepted, event-type shape rejects `../admin` | TDD rule. These validators are the entire security surface of the feature - a bad hex reaches an inline `style` attribute, a bad slug reaches a URL and a FK. |
| `internal/model/types.go` | Add `"none": true` to `AllowedCalendarIcons`. Replace the `AllowedCalendarColors` map lookup with `IsAllowedCalendarColor(s string) bool` = named key **or** `hexColorRegexp` (already declared at line 13). Replace the closed `switch` on `EventType` in both validators with a shape check `^[a-z0-9_]{1,40}$`. | Existence of the type is a *database* question now, so the model can only check shape; the service checks existence. Reusing the existing `hexColorRegexp` keeps one definition of "what a hex is". |
| `internal/model/types.go` | New types: `CalendarEventTypeDef`, `PaletteColor`, `CreateEventTypeRequest{Label, DefaultIcon, DefaultColor}`, `CreatePaletteColorRequest{Hex}`, each with `Validate()` | Step 2 of the feature workflow - declare the data shape before any logic. |
| `internal/repository/calendar.go` | Add `ListEventTypes`, `CreateEventType`, `EventTypeExists`, `ListPaletteColors`, `CreatePaletteColor`, `DeletePaletteColor` | Raw SQL only, per the layer contract. |
| `internal/repository/calendar.go:198` | `COALESCE($5::calendar_event_type, event_type)` → `COALESCE($5::text, event_type)` | **Easy to miss and it breaks every event update.** The explicit cast names a type that no longer applies to the column. |
| `internal/service/calendar.go` | Validate `event_type` exists via `EventTypeExists` before create/update; on `CreateEventType`, slugify the label and return the existing row on slug collision instead of erroring | Business rule, so it belongs here per the global rules. Collision-returns-existing makes the inline "create" idempotent - two admins typing "Baptism" the same week get one type, not an error toast. |
| `internal/handler/calendar.go` | `ListEventTypes`, `CreateEventType`, `ListPaletteColors`, `CreatePaletteColor`, `DeletePaletteColor` - parse, validate, call service, write JSON | Three responsibilities only. |
| `cmd/server/main.go` | `GET /calendar/event-types` and `GET /calendar/palette` public; `POST /calendar/event-types`, `POST /calendar/palette`, `DELETE /calendar/palette/{id}` inside the `RequireAdmin` group | Matches the existing calendar posture (public reads intentional, writes gated) documented at `main.go:414-427`. |

## Phase 3 - Frontend form

| File | Change | Why |
|---|---|---|
| `frontend/lib/color.ts` **(new)** | `hexToHsl`, `hslToHex`, `contrastRatio`, `deriveRamp(hex) → {dot,text,bg,highlight}`. `text` starts at L=35% and steps down until it clears 4.5:1 against **both** white and the derived `highlight`, floored at L=12%. | The research finding made concrete. `EventBanner` fills with `ramp.text` and writes **white** on it; `EventChip` fills with `ramp.highlight` and writes `ramp.text` on it. Both contrast pairs must hold or a custom color produces unreadable chips. |
| `frontend/lib/__tests__/color.test.ts` **(new)** | Assert the ramp clears 4.5:1 on both pairs across a sweep of hues, including the hard ones (yellow `#FFD400`, pale `#E8E8E8`) | TDD rule, and yellows are exactly where naive lightness math fails. |
| `frontend/components/features/calendar/types.ts` | `CalendarEventType` union → `string`. Add `CalendarEventTypeDef`, `PaletteColor`. Add `resolveColor(color) → ramp` = `COLOR_MAP[color] ?? (isHex(color) ? deriveRamp(color) : COLOR_MAP.slate)`. `ICON_LABELS` gains `none: 'No icon'`. `EVENT_TYPE_LABELS` kept as the pre-fetch fallback. | One resolver means every consumer keeps its existing `{dot,text,bg,highlight}` contract and gains hex support for free. Keeping `EVENT_TYPE_LABELS` avoids a label flash before the fetch lands. |
| `frontend/lib/calendar.ts` | `getEventTypes`, `createEventType`, `getPaletteColors`, `createPaletteColor`, `deletePaletteColor` | The `apiGet`/`apiPost` layer, per the workflow rule against calling Supabase directly. |
| `frontend/components/features/calendar/CalendarIcon.tsx` | Return `null` when `iconKey === 'none'` | One guard at the source, so no caller has to know about the sentinel. |
| `EventModal.tsx` - Type field | Fetch defs on mount; render a chip per def; append a `+ Add` chip that swaps into an inline text input; Enter creates via the API, selects it, and appends the chip. `handleTypeChange` reads `default_icon`/`default_color` from the def instead of the hardcoded map at lines 101-108. | The Linear/Airtable creatable pattern. Deleting the hardcoded defaults map is the point - the data now carries the look. |
| `EventModal.tsx` - Icon field | Prepend a "None" tile: dashed border, `Prohibit` glyph, same 36px square, participates in the same selection state | The Notion/Asana convention, as a selectable state rather than a separate clear button. |
| `EventModal.tsx` - Color field | Built-in swatches, then saved palette swatches, then a `+` tile opening a small popover: native `<input type="color">`, hex text field, **live preview chip** rendering the derived ramp, and "Add to palette". Long-press / hover-`X` removes a saved swatch. | The GoodNotes flow end to end. The live preview is the GitHub detail that stops an admin from saving a color that turns out unreadable. |

## Phase 4 - Display

| File | Change | Why |
|---|---|---|
| `EventChip.tsx`, `EventBanner.tsx`, `DayEventsModal.tsx`, `CalendarShell.tsx` | Replace all six `COLOR_MAP[x] ?? COLOR_MAP.<fallback>` lookups with `resolveColor(x)` | Custom hex renders identically in the grid, the multi-day ribbon, the day modal, and the birthday/bible-study/address sidebar strips. Miss one and a custom color silently falls back to slate there. |
| `EventChip.tsx` | Skip the `<CalendarIcon>` element and its gap when `icon === 'none'` | `CalendarIcon` returning null would otherwise leave the flex gap, so the text sits off-centre. |
| `DayEventsModal.tsx:119` | Look the label up from the fetched defs, falling back to `EVENT_TYPE_LABELS[t] ?? t` | A custom type must not render as the raw slug `fellowship_meal`. |
| PNG export | **No change needed.** | `exportCalendarToPng` runs `html-to-image` over the live DOM, so anything that renders on screen is already in the export. Verified at `ExportButton.tsx:47`. |
| `docs/api.md`, `docs/components.md`, `docs/agents/backend.md`, `docs/agents/frontend.md`, `docs/agents/database.md` | New endpoints, models, table, and the changed `EventModal` props/data-flow | API + component documentation rules, same commit. |

## End-to-end flow

```
Admin opens New Event
   │
   ├─ GET /calendar/event-types  ──→ chips: Birthday … Graduation, [+ Add]
   └─ GET /calendar/palette      ──→ swatches: 9 built-ins + saved customs, [+]
   │
   ├─ types "Baptism" in the + chip, Enter
   │     └─ POST /calendar/event-types {label:"Baptism"}
   │          └─ service slugifies → 'baptism', inserts (or returns existing)
   │               └─ chip appears selected; icon+color snap to its defaults
   │
   ├─ clicks the color +, dials #2E7D9A, "Add to palette"
   │     └─ POST /calendar/palette {hex:"#2E7D9A"}  → swatch joins the grid for every admin
   │
   ├─ clicks the "None" icon tile → icon = 'none'
   │
   └─ Save → POST /calendar/events {event_type:'baptism', color:'#2E7D9A', icon:'none'}
             │  FK check: 'baptism' exists ✓   CHECK: hex shape ✓
             ▼
        GET /calendar → resolveColor('#2E7D9A') → deriveRamp → {dot,text,bg,highlight}
             │
             ├─ CalendarGrid chip: highlight fill, text on top, no icon
             ├─ DayEventsModal: "Baptism"
             └─ Export PNG: same DOM, same colors, no extra work
```

## Security callouts

- **Added:** `POST /calendar/event-types`, `POST /calendar/palette`, `DELETE /calendar/palette/{id}` all sit inside the existing `RequireAdmin` group. Reads are public, consistent with `GET /calendar`.
- **Injection:** `color` reaches an inline `style={{ backgroundColor }}`. Defence is three-deep - `IsAllowedCalendarColor` regex in the model, `CHECK (hex ~ ...)` on the palette table, and React's own attribute escaping. A value like `red; background-image:url(...)` fails the regex.
- **Slug:** validated `^[a-z0-9_]{1,40}$` server-side after slugification, and constrained by the FK. It never reaches a URL path or a raw query.
- **`ON DELETE RESTRICT`:** an event type in use cannot be deleted, so no event can end up pointing at a missing type. Relevant now that a delete endpoint is foreseeable.
- **No gap closed or opened** in the address-visibility logic - untouched.

## Known gaps (deliberate, flag before shipping)

1. **Custom type labels are not translated.** The translation pipeline covers event `title` and `notes`; a label typed as "Baptism" shows as "Baptism" on `/vi`. Built-in labels have the same limitation today.
2. **`event_type === 'birthday'` still drives layout**, not just styling - the cake marker, the 2-row cell budget (`CalendarGrid.tsx:49`), and the Birthdays sidebar strip. A custom type called "Kids' Birthdays" gets whatever icon and color it is given, but not the cake treatment. Correct for v1; worth a `layout_hint` column if it ever comes up.
3. **No rename/recolor/delete for types**, per the locked decision. Deleting needs a "what happens to events using this" answer that v1 doesn't owe.

## Scope estimate

| Phase | Estimate |
|---|---|
| 1 - Database (migration up + down, local apply, verify existing rows survive the enum→text cast) | ~45 min |
| 2 - Backend (model tests first, then model/repo/service/handler/routes) | ~2 h |
| 3 - Frontend form (`color.ts` + tests, three pickers in `EventModal`) | ~2.5 h |
| 4 - Display + docs (6 call-site swaps, icon-less chip, 5 doc files) | ~1 h |

Riskiest step is the enum→text cast in Phase 1 - it rewrites a production column. It is additive
in effect (every existing value survives as the identical text), but it is the one step to run
against a local DB first and read the row count on both sides.

---

# SHIPPED - Flexible About page (block-based page content)

**Status:** shipped (commits `56404a0`, `faf12de`, `0b9de28`, `968170c`, `a0f774e`).

## The problem

`/about` is *editable* but not *flexible*. Three separate places hardcode the same list of
sections, so adding "Our Pastors" or deleting "Our Story" means a code change in all three:

| Where | What is hardcoded |
|---|---|
| `frontend/app/[locale]/about/page.tsx` | the `defaults` map + one JSX `<section>` per topic |
| `frontend/app/[locale]/admin/pages/[slug]/page.tsx` | `PAGE_SCHEMA.about` - the fixed list of input fields |
| implicitly, the DB | `page_content` rows keyed by `section_key`, with no order and no type |

The admin can change *words*. They cannot change *structure*. And every body field is a bare
`<textarea>` - no bullets, no indent, no emphasis.

---

## Research - how the industry solves this

The general name for this problem is **content modeling**: moving from "a template with named
slots" to "a document made of typed, ordered blocks."

| Pattern | Who does it | The idea | What we steal |
|---|---|---|---|
| **Dynamic Zone / modular content** | Strapi (literally "Dynamic Zone"), Contentful (`Page` → array of section references), Prismic ("Slices") | A page field holds an *ordered array* of blocks chosen from a **whitelist of block types**. Admin adds/removes/reorders instances; they cannot invent a type the designer never styled. | This is exactly the ask. It gives freedom **inside a fence** - the page can never render un-designed markup. |
| **Block model** | Notion (one DB row per block: `type`, `parent`, `position`, `properties` JSON), WordPress Gutenberg (post body = serialized block list, each with `attributes`) | Content is *data*, not markup. Rendering is a **registry lookup**: `type → component`. | Adding a block type later = one registry entry + one renderer. Never a new page template. |
| **Server-driven UI** | Airbnb, Lyft, Meta ("Bloks"), Spotify | Server returns a typed section list; the client maps each to a component and **silently skips types it doesn't know**. | Forward-compat rule: an old cached frontend must never white-screen because the DB grew a new block type. |
| **Stable per-block IDs** | Contentful/Sanity keep a `_key` on every array item; Notion uses block UUIDs | A block's identity survives reordering and editing, so relations pointing at it (translations, anchors, analytics) don't break. | **The single most important constraint for us** - see below. |
| **Fractional indexing / LexoRank** | Figma, Jira, Notion | Order is a sortable value *between* neighbours, so moving one item rewrites one row instead of N. | Noted and deliberately **not** used - a page has ~8 blocks and is saved as a whole. Plain `position int`, reindexed on save, is simpler and correct here. |
| **Constrained rich text** | Sanity Portable Text, Contentful Rich Text (JSON, not HTML) | The body is a restricted document, not arbitrary HTML, so the design system stays in control. | Already solved here by `lib/sanitizeBody.ts` allow-lists. We reuse it and just narrow the *toolbar*. |

### Why the "one JSON document per page" model (Sanity/Contentful style) is wrong *for us*

The tempting version is: one `page_content` row per page, with a `blocks jsonb` column.
Atomic saves, trivial reorder. But this codebase's translation engine is **row-oriented**:

- `translations.record_id` points at a `page_content.id`, with `unique (record_id, field_name, locale)`
- `/admin/translations` labels each record as `page_slug / section_key` (`repository/translation.go:49`)
- the orphan sweep joins `translations.record_id = page_content.id` (`translation.go:268`)

Collapsing to one row per page would force translation keys to become JSON paths
(`blocks[3].body`), thrash the `source_hash` cache on every reorder, and break the review UI.

**Key realisation: `page_content` is already 80% of a block model.** One row per section, each
with its own UUID. What's missing is order, type, a title field, a delete path, and a generic
renderer. So this is an *evolution of the existing table*, not a rewrite - and the translation
engine needs no structural change at all.

### Why Connect is deliberately left alone

Connect's fields are **structured data** (service day, time, street address, email), not prose.
Contentful draws exactly this line: structured fields stay typed fields; only prose becomes
modular content. Blockifying an address field would make it worse, not better. So:

- `about` → block-driven (this plan)
- `connect` → keeps its fixed typed form
- `GET /pages/:slug` returns **both** projections (`sections` *and* `blocks`) from the same rows,
  so Connect keeps working with zero changes.

---

## Block types (v1 - deliberately small)

| `block_type` | Renders as | Fields used | Why it exists |
|---|---|---|---|
| `hero` | Centered page title + subtitle, once at top | `title`, `content` (plain) | Every page needs exactly one; pinned, not deletable, not reorderable |
| `rich_text` | Card (`rounded-xl border bg-surface/50 p-8`) with optional `<h2>` + rich body | `title`, `content` (HTML) | The workhorse - Mission, Beliefs, Story, Values all collapse into this |
| `quote` | Pull-quote with attribution | `content` (HTML), `props.attribution` | Verse or testimony; visual variety without a new page template |
| `image` | Full-width image + caption | `props.url`, `props.alt`, `content` (caption) | Reuses the existing R2 upload path from `lib/uploads.ts` |

Bulleted "Values" is **not** a separate type - it is a `rich_text` block whose body is a `<ul>`,
which is exactly what the new toolbar makes easy to author.

**Rule to hold the line on:** translatable text lives **only** in `title` and `content`.
`props` is for configuration (urls, variants, attribution), never for prose - the translation
worker will not see it.

---

## Phase 1 - Database

Migration `backend/migrations/000011_page_blocks.{up,down}.sql`.

| File | Change | Why |
|---|---|---|
| `000011_page_blocks.up.sql` | `alter table page_content add column block_type text not null default 'rich_text'` | The discriminant. Renderer + editor both switch on it; a default keeps every existing row valid. |
| `000011_page_blocks.up.sql` | `add column position int not null default 0` + `create index on page_content(page_slug, position)` | Order becomes data instead of JSX order. The index makes the ordered read one scan. |
| `000011_page_blocks.up.sql` | `add column title text not null default ''` | A block's heading stops being a *separate row* (`mission_heading`) and becomes a field of the block it belongs to. Halves the row count and makes "delete this section" one delete. |
| `000011_page_blocks.up.sql` | `add column props jsonb not null default '{}'::jsonb` | The escape hatch (Notion's `properties`, Gutenberg's `attributes`). New block types never need another migration. |
| `000011_page_blocks.up.sql` | **Backfill**: fold each `*_heading`/`*_body` pair into one row (`title` = heading text, `content` = body), assign `position`, mark `hero_*` as `block_type='hero'`, delete the now-empty `*_heading` rows | Existing content survives as sensible blocks instead of a pile of orphan fragments the admin has to clean up by hand. |
| `000011_page_blocks.up.sql` | **Re-point translations**: `update translations set record_id = <merged row>, field_name = 'title' where record_id = <old heading row>` before deleting it | Without this, every Vietnamese heading translation is orphaned and has to be re-generated *and* re-reviewed. Stable IDs are the whole point of the block model. |
| `000011_page_blocks.up.sql` | `values_item_1..4` → one `rich_text` block whose `content` is `<ul><li>…</li></ul>`; delete rows 2-4 and their translation rows | **Accepted loss:** the 4 value-item translations cannot be merged into one row, so they get re-translated once (one job, ~5s). Everything else is preserved. Currently these are still `TODO:` placeholders, so in practice the loss is zero. |
| `000011_page_blocks.down.sql` | Drop the four columns (content merge is not reversed) | Honest down-migration; documents that the merge is one-way. |

Written idempotently (`if not exists`, `on conflict do nothing`) so it is safe on a dev DB that
was never seeded and on prod where content may exist.

---

## Phase 2 - Backend

TDD per AGENTS.md: `handler/pages_test.go` cases first (list blocks, replace blocks, empty
payload → 400, unknown block_type → 400, service error → 500), then the layers.

| File | Change | Why |
|---|---|---|
| `internal/handler/pages_test.go` | New mock methods + tests for the block read/replace paths, incl. the delete case | Step 1 of the workflow - the code should not compile yet. |
| `internal/model/types.go` | `PageBlock{ID, BlockType, Position, Title, Content, Props map[string]any}` | Declares the shape once so handler, service and repo agree. |
| `internal/repository/pages.go` | `GetBlocks(ctx, slug, locale)` - ordered by `position`, with **two** COALESCE joins (`field_name='title'` and `field_name='content'`) | Today's join only localizes `content`; block titles are now real translatable text and need the same treatment. |
| `internal/repository/pages.go` | `ReplaceBlocks(ctx, slug, blocks)` in one transaction: upsert rows present in the payload (by `id`), delete `page_content` rows for that slug **not** in the payload, plus their `translations` and `pending` `translation_jobs` | This is the "remove a field" capability. Cleaning translations inline is stricter than waiting for the manual orphan-sweep button, and reuses the exact semantics that button already implements. |
| `internal/repository/pages.go` | Server-side `section_key` generation for new blocks: slugify(title) with a dedupe suffix, **immutable after creation** | `section_key` stops being the identity (the UUID is) and becomes the human label shown in `/admin/translations` ("about / our-story"). Server-side so uniqueness is checked against the DB. |
| `internal/service/pages.go` | `GetPageBlocks`, `ReplacePageBlocks` - same pre-fetch/diff/enqueue flow as today, but enqueues `Fields: {"title": …, "content": …}` | The worker already loops over `job.Fields` generically (`translator.go:157`), so a second field costs nothing. Diffing still means untouched blocks fire no jobs. |
| `internal/handler/pages.go` | `pageResponse` gains `blocks []model.PageBlock`; `Update` accepts `{"blocks": [...]}` (full replace) **or** `{"sections": {...}}` (partial upsert, unchanged) | One endpoint, two projections. Connect and any cached frontend keep working byte-for-byte; About opts into the new shape. |
| `internal/handler/pages.go` | Validate `block_type` against a server-side allow-list | The fence. A client can never persist a type the renderer has no component for. |
| `cmd/server/main.go` | No change | Routes already exist; only the payload grew. |
| `docs/api.md`, `docs/agents/backend.md`, `docs/agents/database.md` | Document the new columns, response field, request shape, model type | AGENTS.md API + component documentation rules, same commit. |

---

## Phase 3 - Frontend: the block builder + lighter editor

| File | Change | Why |
|---|---|---|
| `frontend/lib/pages.ts` | `PageBlock` interface, `getPageBlocks(slug, locale)`, `replacePageBlocks(slug, blocks, token)` | Keeps the transport wrapper thin, matching the existing file's stated role. |
| `frontend/components/editor/toolbar/PersistentToolbar.tsx` | Add a `variant?: 'full' \| 'lite'` prop that hides image/callout/emoji/colour/highlight controls | Per the "extract shared shells first" rule - one toolbar with a variant, **not** a second copy that drifts. |
| `frontend/components/editor/RichBodyEditor.tsx` | Accept `variant`; in `lite` drop the Image/Callout/Color/Highlight extensions and the drag-drop upload wiring | A page section does not need a full post composer. Fewer extensions = smaller surface + faster mount. |
| `frontend/components/editor/extensions/Indent.ts` *(new)* | Small extension adding an `indent` attribute (0-4) to paragraph/heading, rendered as inline `margin-left` | **Bullet nesting** already works for free via Tiptap's `sinkListItem`/`liftListItem` (Tab / Shift+Tab). True *paragraph* indent does not exist in StarterKit and needs this. |
| `frontend/lib/sanitizeBody.ts` | Allow `margin-left` in `allowedStyles` alongside `text-align` | The sanitizer is the single source of truth for paste/save/render - if indent isn't allow-listed there, it is silently stripped on save. |
| `frontend/components/features/admin/PageBlockEditor.tsx` *(new)* | The builder: block list with **+ Add section** (type picker), **Remove** (with confirm), **↑ / ↓** reorder, title input + `RichBodyEditor variant="lite"` per block | This is the actual deliverable - add, remove, reorder, format. |
| `frontend/app/[locale]/admin/pages/[slug]/page.tsx` | `about` renders `PageBlockEditor`; `connect` keeps `PAGE_SCHEMA` | Deliberate split from the research above: prose gets blocks, structured data keeps typed fields. |
| `frontend/lib/unsaved-changes.tsx` | Wire the builder into the existing guard | Reordering + editing 8 blocks then navigating away must not silently lose work. |
| `docs/components.md`, `docs/agents/frontend.md` | Document `PageBlockEditor`, the `variant` prop, the `Indent` extension | Component documentation rule. |

### Lite toolbar contents

Keep: paragraph / H3 / H4 · **B** *I* <u>U</u> · bullet list · numbered list · indent · outdent ·
link · align left/center · clear formatting.
Drop: images, callouts, emoji picker, text colour, highlight, code block, horizontal rule.

Rationale: block titles already render as `<h2>`, so in-body headings start at H3 - that keeps
the public page's heading outline valid for screen readers and SEO.

---

## Phase 4 - Display

| File | Change | Why |
|---|---|---|
| `frontend/components/features/pages/PageBlocks.tsx` *(new)* | Server component holding the registry `{ hero, rich_text, quote, image } → component`, **skipping unknown types** | The server-driven-UI rule. A block type added later renders as nothing on a stale deploy instead of crashing the page. |
| `frontend/app/[locale]/about/page.tsx` | Replace the four hardcoded `<section>`s with `<PageBlocks blocks={blocks} />`; keep `defaults` only as a seed used when the API returns **zero** blocks | The file stops encoding *what the page says* and encodes only *how a block looks*. |
| `frontend/app/[locale]/about/page.tsx` | Body blocks render through `RichContent` (which re-sanitizes) | Same sanitize-on-render guarantee posts already have - stored HTML is never trusted at render time. |
| `frontend/app/[locale]/connect/page.tsx` | No change | Still reads `sections`. |

---

## End-to-end flow

```
Admin opens /admin/pages/about
        │  GET /api/v1/pages/about  → { sections, blocks[] }
        ▼
PageBlockEditor: + Add section / Remove / ↑↓ / lite rich-text editing
        │  PUT /api/v1/pages/about { blocks:[ {id?, block_type, title, content, props}, … ] }
        ▼
PageService.ReplacePageBlocks
        ├─ upsert payload rows, position = array index
        ├─ delete rows absent from payload + their translations + pending jobs
        └─ diff vs pre-fetch → enqueue {title, content} per CHANGED block only
                │
                ▼
        translation worker → translations(record_id = block uuid, field_name='title'|'content', locale='vi')
                │
                ▼
Visitor hits /vi/about → GET /pages/about?locale=vi
        └─ two COALESCE joins → Vietnamese where present, English where not
                │
                ▼
PageBlocks registry → typed component per block (unknown types skipped)
```

## Security callouts

- **No new auth surface.** `PUT /pages/:slug` is already inside the `RequireAdmin` group; the
  delete capability rides the same gate. Reads stay public, per the standing rule.
- **`block_type` is validated server-side** against an allow-list - a crafted payload cannot
  persist an unrenderable type.
- **Destructive-by-design endpoint.** `PUT` with `blocks` now *deletes* rows. Mitigations:
  a payload with `blocks: []` is rejected (400), removal requires an explicit confirm in the UI,
  and the delete is scoped to `page_slug` inside a transaction.
- **HTML is sanitized twice** - on save (`lib/pages.ts`) and on render (`RichContent`), reusing
  `sanitizeBody.ts` so page bodies get the identical treatment post bodies already get.
- `margin-left` joins the allow-listed styles; it is numeric-bounded in the extension and cannot
  carry a URL or expression.

## Scope estimate

| Phase | Est. |
|---|---|
| 1 - Migration + backfill + translation re-point | 1.5-2 h (the SQL merge is the fiddly part) |
| 2 - Backend TDD, repo/service/handler, docs | 2.5-3 h |
| 3 - Block builder + lite editor + indent extension | 3-4 h |
| 4 - Registry renderer + About rewrite | 1-1.5 h |

Roughly a full day. Phases 1-2 are independently shippable (the API grows, nothing breaks);
Phases 3-4 are what the admin actually sees.

## Decisions locked (2026-07-27)

1. **v1 block types: `hero`, `rich_text`, `quote`.** No `image` block yet - it is one registry
   entry + one renderer to add later, which is exactly the property the block model buys us.
   Dropping it keeps Phase 3 free of upload wiring inside the builder.
2. **`values_item_1..4` merge into a single `<ul>` block.** The 3 orphaned Vietnamese rows are
   deleted by the migration and one re-translation job is enqueued. Acceptable because those
   fields still hold `TODO:` placeholders, so no human-reviewed translation is lost.
3. **`/admin/pages` keeps its hardcoded `about` / `connect` list for now.** Making it
   DB-driven is a separate, smaller change once a third page actually exists - building it
   speculatively would add a page-registry table nothing needs yet.

---

## DB-backed page content (About & Connect) - Phase 2

**Goal:** Replace hardcoded `content` constants in `/about` and `/connect` pages with
DB-backed content that admins can edit via `/admin/pages/:slug`.

### Database table: `page_content`
```sql
create table page_content (
  id          uuid primary key default gen_random_uuid(),
  page_slug   text not null,
  section_key text not null,
  content     text not null default '',
  updated_at  timestamptz default now(),
  unique (page_slug, section_key)
);
```
RLS: public SELECT, no public INSERT/UPDATE/DELETE.

### API endpoints
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/v1/pages/:slug` | public | Returns `{ sections: { "key": "value", ... } }` |
| PUT | `/api/v1/pages/:slug` | admin | Upserts sections: `{ sections: { "key": "value", ... } }` |

### Backend files (AGENTS.md order)
1. `backend/internal/handler/pages_test.go` - mock service, test Get + Update
2. `backend/internal/model/types.go` - add PageContent struct + request type
3. `backend/internal/repository/pages.go` - GetSections, UpsertSections
4. `backend/internal/service/pages.go` - GetPageContent, UpdatePageContent
5. `backend/internal/handler/pages.go` - service interface, Get, Update handlers
6. `backend/cmd/server/main.go` - register routes

### Frontend files
7. `frontend/app/about/page.tsx` - fetch from API, fall back to defaults
8. `frontend/app/connect/page.tsx` - fetch from API, fall back to defaults
9. `frontend/app/admin/pages/[slug]/page.tsx` - admin editor form
10. `frontend/app/admin/page.tsx` - add "Edit Pages" links

### Section keys per page

**about:** hero_title, hero_subtitle, mission_heading, mission_body,
beliefs_heading, beliefs_body, story_heading, story_body,
values_heading, values_item_1, values_item_2, values_item_3, values_item_4

**connect:** hero_title, hero_subtitle,
service_times_heading, service_time_1_day, service_time_1_time, service_time_1_label,
service_time_2_day, service_time_2_time, service_time_2_label,
location_heading, location_address, location_city_state_zip, location_directions_note,
contact_heading, contact_email, contact_phone, contact_note,
plan_a_visit_heading, plan_a_visit_body

### Potential side effects
- Frontend pages become async server components fetching from backend
- If backend is down, pages use hardcoded defaults as fallback
- No Discord webhook needed for page content updates

---

## Facebook-style emoji reaction picker (hover popup)

**Goal:** Replace the flat emoji row in `ReactionBar.tsx` with a Facebook-style UX: a single "Like" button that reveals a smooth hover popup with 👍 ❤️ 🙏 😂 options. Clicking a reaction saves it anonymously via fingerprint.

### Files to change (in order)

1. `backend/internal/handler/reactions_test.go` ← TDD: write tests first
2. `backend/internal/service/reactions.go` ← wire ReactionRepository into service
3. `backend/internal/handler/reactions.go` ← HTTP handlers (Upsert, Delete, GetCounts)
4. `backend/cmd/server/main.go` ← add reaction routes to chi router
5. `frontend/lib/api.ts` ← add `apiPostAnon` / `apiDeleteAnon` (no auth token)
6. `frontend/components/features/posts/ReactionBar.tsx` ← full redesign

### Design decisions

- **Fingerprint**: random UUID stored in `localStorage` under key `church_reaction_fp`. Generated once per browser, persisted forever. No login required.
- **Hover trigger**: `onMouseEnter`/`onMouseLeave` on a container `div` wrapping both the picker and the Like button - so moving the mouse from button to picker does not close it.
- **Picker animation**: Tailwind `transition-all duration-200` + `translate-y-2 opacity-0` → `translate-y-0 opacity-100`. Uses `pointer-events-none` when hidden.
- **Toggle off**: Clicking your own active reaction removes it (DELETE). Clicking a different emoji changes it (POST upsert).
- **Optimistic update**: Update `counts` and `myReaction` immediately; no loading state beyond a `pending` lock to prevent double-submit.
- **Reads**: Still go directly to Supabase anon client (no need to go through Go for reads).
- **Writes**: Go through Go backend (`POST /api/v1/reactions`, `DELETE /api/v1/reactions/:post_id`).

### Potential side effects

- `ReactionBar` no longer shows all four emojis by default - it shows a Like button + counts for emojis that have reactions. This is a UX change visible site-wide on PostCard.
- The `apiPostAnon` / `apiDeleteAnon` helpers bypass the auth header - only valid for public endpoints.
- Backend reaction routes must be registered **before** the admin-only group in `main.go` so they don't inherit the `RequireAdmin` middleware.

---

## Backend setup scratchpad

Goal: make `backend/` fully bootstrapped so it compiles, runs, and has dependency management in place.

### Files to add/update

1. `backend/internal/handler/health_test.go`
   - Add tests first (TDD) for health endpoint response contract.
2. `backend/internal/handler/health.go`
   - Implement health handler used by the API router.
3. `backend/internal/middleware/cors.go`
   - Add explicit CORS middleware with env-configured frontend origin.
4. `backend/internal/middleware/cors_test.go`
   - Add unit test for CORS headers.
5. `backend/cmd/server/main.go`
   - Wire env loading, optional DB pool init, chi router, middleware, and routes.

### Command steps

1. Run `go mod tidy` in `backend/` to verify setup.
2. Run `go test ./...` to verify setup.

### Side effects / risks

- Server startup now validates environment at runtime and may skip DB wiring when `DATABASE_URL` is missing in local dev.
- CORS behavior is strict to configured origin unless wildcard is set.

---

## Environment bootstrap scratchpad

Goal: provide ready-to-edit local env files for frontend, backend, and database connection placeholders.

### Files to add/update

1. `.gitignore`
   - Add environment ignore patterns to prevent local secrets from being committed.
2. `backend/.env`
   - Add placeholder backend runtime variables, including database URL and Discord webhooks.
3. `frontend/.env.local`
   - Add placeholder frontend public runtime variables.

### Order of changes

1. Update ignore rules first.
2. Add backend env template values with empty placeholders.
3. Add frontend env template values with empty placeholders.

### Side effects / risks

- New local env files are intentionally not committed after ignore rules are in place.
- Backend may still run in degraded mode if required values are left empty.

---

## Frontend cornerstone scratchpad

Goal: shared site shell with viewer-default PostCard/PostFeed, then admin chrome, then write path.

### Milestone 1 - shell-postcard (public reads)

Files to create/modify:
1. `frontend/lib/types.ts` - TS types matching database schema
2. `frontend/lib/supabase.ts` - Supabase anon client for public reads
3. `frontend/lib/api.ts` - Fetch wrapper for Go backend writes (stubbed, fleshed out in milestone 3)
4. `frontend/app/globals.css` - Church design tokens (Tailwind v4 CSS-first)
5. `frontend/next.config.ts` - Image remote patterns for Supabase Storage
6. `frontend/components/ui/Navbar.tsx` - Responsive nav with mobile menu
7. `frontend/components/features/posts/PostCard.tsx` - Facebook-style post card (server component)
8. `frontend/components/features/posts/PostFeed.tsx` - List of PostCards + empty state
9. `frontend/components/features/posts/ReactionBar.tsx` - Emoji display (client component)
10. `frontend/app/layout.tsx` - Root layout with Navbar + footer
11. `frontend/app/page.tsx` - Homepage: hero + latest announcements + upcoming events
12. `frontend/app/announcements/page.tsx` - Full announcement feed
13. `frontend/app/events/page.tsx` - Full events feed

### Milestone 2 - admin-layer (auth + admin chrome)

1. `frontend/lib/auth.ts` - Auth context/provider, session helpers, admin check
2. `frontend/components/features/admin/AdminControls.tsx` - Edit/delete overlays on PostCard
3. `frontend/app/admin/page.tsx` - Admin dashboard (login prompt + all posts)
4. Update Navbar with login/logout button
5. Update PostCard/PostFeed to accept `isAdmin` and show controls

### Milestone 3 - writes-api (create/edit/delete wiring)

1. Flesh out `frontend/lib/api.ts` with POST/PATCH/DELETE
2. `frontend/components/features/admin/AdminPostForm.tsx` - Create/edit form
3. `frontend/app/admin/[section]/page.tsx` - Section-specific create/edit page
4. Backend: implement PostService, PostHandler CRUD methods
5. Backend: wire routes + services + repos in main.go
6. Backend: unit tests for handler and service layers
