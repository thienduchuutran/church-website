# docs/agents/backend.md - Go Backend Reference

## Entry point
`backend/cmd/server/main.go` - wires together the router, middleware, database connection, and starts the HTTP server.

## Router
Using `github.com/go-chi/chi/v5`. Lightweight, idiomatic Go, close to Express in feel.

---

## Architecture: handler → service → repository

Every feature follows this strict 3-layer pattern. Never skip a layer.

```
HTTP Request
     ↓
  handler/       ← parse request, validate input, call service, write response
     ↓
  service/       ← business logic, orchestration, calls repository + discord
     ↓
  repository/    ← raw pgx SQL queries, no logic, just data in/out
     ↓
  Supabase Postgres (via session pooler)
```

**Rule:** A handler must never import `repository`. A repository must never import `service`. Dependencies only flow downward.

---

## Folder structure
```
backend/
├── cmd/server/main.go          ← entry point
├── internal/
│   ├── handler/
│   │   ├── posts.go            ← GET /posts, POST /posts, PATCH /posts/:id, PATCH /posts/:id/archive, DELETE /posts/:id (locale-aware reads; depends on a postService interface for testability)
│   │   ├── tag.go              ← GET /tags, POST /tags, POST/DELETE /posts/{id}/tags
│   │   ├── reactions.go        ← POST /reactions, DELETE /reactions
│   │   ├── gallery.go          ← POST /gallery (album + images)
│   │   ├── calendar.go         ← GET /calendar (locale-aware), POST/PATCH/DELETE /calendar/events, GET/POST /calendar/event-types, GET/POST/DELETE /calendar/palette, GET/PATCH /calendar/places (admin-only), PUT month note + settings
│   │   ├── pages.go            ← GET /pages/:slug (locale-aware, returns sections + blocks), PUT /pages/:slug (sections OR blocks)
│   │   └── admin_translations.go  ← GET list, PATCH approve, POST retranslate (admin review panel)
│   │   ├── pages.go            ← GET /pages/:slug, PUT /pages/:slug
│   │   ├── assistant.go        ← POST /assistant/chat
│   │   └── analytics.go        ← POST /analytics/events (public ingest, strict allow-lists) + 6 admin reads under /admin/analytics
│   ├── service/
│   │   ├── posts.go            ← CreatePost (DB + Discord + translation enqueue), List/Get with locale, Update with diff-based enqueue, SetArchived (no Discord side effect)
│   │   ├── tag.go              ← CreateTag, GetAll, Replace/RemoveTag
│   │   ├── reactions.go        ← UpsertReaction, DeleteReaction
│   │   ├── gallery.go          ← CreateAlbum, attaches images
│   │   ├── calendar.go         ← GetMonth/CreateEvent/UpdateEvent (with diff-based enqueue), UpsertMonthNote (validates, detects source_locale across all four text fields via monthNoteFields, enqueues one job per non-empty field), List/CreateEventType (slugify + get-or-create), List/Create/DeletePaletteColor
│   │   ├── pages.go            ← GetPageContent (locale-aware), UpdatePageContent (with diff-based enqueue), GetPageBlocks, ReplacePageBlocks (with diff-based enqueue of title+content)
│   │   └── translation.go      ← List/Approve/Retranslate/CleanupOrphans for the admin review panel; Approve also fire-and-forgets a fine-tuning pair capture
│   │   ├── pages.go            ← GetPageContent, UpdatePageContent
│   │   ├── assistant.go        ← Chat orchestration (RAG pipeline)
│   │   ├── groq.go             ← Thin client for Groq LLM API
│   │   ├── ratelimit.go        ← IPRateLimiter: the one per-IP sliding-window limiter (assistant 10/min, analytics 60/min)
│   │   └── analytics.go        ← Privacy boundary: daily-salted visitor hash, bot/admin drop, path normalisation; read-side aggregation; rollup/prune
│   ├── repository/
│   │   ├── posts.go            ← InsertPost, GetPosts + GetPostByID (both take locale), UpdatePost, SetArchived, DeletePost
│   │   ├── tag.go              ← CreateTag, GetAllTags, GetTagsByPostID, ReplacePostTags, RemovePostTag, GetPostIDsWithTags
│   │   ├── reactions.go        ← UpsertReaction, GetReactionCounts, DeleteReaction
│   │   ├── gallery.go          ← InsertPostImage, GetImagesByPostID
│   │   ├── calendar.go         ← GetEventsByMonth + GetMonthNote (both locale-aware; GetMonthNote LEFT JOINs translations once PER FIELD, since each is approved independently), GetEventByID (for diff), InsertEvent/UpdateEvent/DeleteEvent, UpsertMonthNote/Settings, event-type + palette queries
│   │   ├── pages.go            ← GetSections (locale-aware), GetSectionsDetail (for diff), UpsertSections, GetBlocks (locale-aware, ordered by position, two COALESCE joins), ReplaceBlocks (transactional upsert + delete with translation cleanup)
│   │   ├── translation.go      ← List with multi-table record_title JOIN, GetByID, Approve, Delete, orphan sweeps (DeleteOrphanedTranslations/PendingJobs)
│   │   ├── finetuning.go       ← CaptureFinetuningExample: idempotent INSERT of gold (en, vi) pairs into fine_tuning_examples
│   │   └── analytics.go        ← Multi-row event INSERT, RollupDay (13 aggregate statements in one tx), reads over analytics_daily, request-stat upserts
│   ├── analytics/              ← Rollup worker: rebuilds analytics_daily for today+yesterday every 10 min, flushes request stats hourly, prunes raw rows past 400 days
│   │   └── rollup.go
│   ├── translation/            ← Async EN→VI translation engine. See "Translation engine" section below.
│   │   ├── models.go           ← TranslationJob, Translation, ContentType
│   │   ├── prompt.go           ← PromptCache (5min TTL, falls back to stale on DB hiccup)
│   │   ├── translator.go       ← TranslateField/TranslateRecord, Gemini HTTP call, sha256 cache lookup
│   │   ├── queue.go            ← EnqueueTranslation helper + EnqueueFn function type
│   │   └── worker.go           ← Background poller (FOR UPDATE SKIP LOCKED, 3-retry policy)
│   ├── middleware/
│   │   ├── auth.go             ← Verify Supabase JWT → check admins table → attach to ctx
│   │   ├── context.go          ← UserIDFromContext / AdminEmailFromContext / WithUserID (for tests)
│   │   ├── cors.go             ← Allow frontend origin
│   │   └── logger.go           ← RequestStats: per-(hour, route pattern, status class) latency buckets for the analytics dashboard (health pings skipped)
│   ├── model/
│   │   └── types.go            ← Post, Admin, Reaction, PostImage, CalendarEvent, etc. (many include MachineTranslated)
│   ├── discord/
│   │   └── webhook.go          ← SendToDiscord(channelType, message)
│   └── storage/
│       └── s3.go               ← S3Client: UploadFile, DeleteFile, PresignedURL (talks to Cloudflare R2 via custom BaseEndpoint; same code can target AWS S3 when S3_ENDPOINT is empty)
├── pkg/database/
│   └── postgres.go             ← pgx connection pool, returns *pgxpool.Pool
├── .env
├── go.mod
└── Dockerfile
```

---

## API routes

All routes are prefixed `/api/v1/`.

### Auth contract (read this before touching `cmd/server/main.go`)

Every endpoint below is split into a **public** group (no middleware) and an **admin** group (`RequireAdmin`). The split is **deliberate, not historical** - the church website's whole purpose is letting anonymous, signed-out visitors browse posts, react with emojis, view static pages, and read the calendar. **Never** move a `GET` route on `/posts`, `/posts/{id}`, `/pages/{slug}`, `/calendar`, or any `/reactions/...` path into the `RequireAdmin` group. Doing so blanks the entire site for everyone except the small admin whitelist and breaks the product. The route comments in `cmd/server/main.go` repeat this - keep them in sync if you reorganise the file.

If you find yourself wanting to add auth to a public read path, it's almost certainly the wrong fix. The only thing that should ever require a token is a *write* (POST/PATCH/PUT/DELETE) - and even then, public reactions write without one because they're rate-limited per fingerprint, not per user.

**Field-level stripping on `GET /calendar`.** The calendar read is public, so what an admin may see and what the world may see is decided *inside* the response rather than at the route. That decision lives in exactly one pure function - `handler.stripAdminOnlyFields` - with its own tests in `internal/handler/calendar_test.go`. Anything admin-only must be listed there; a new `*_source` field that is not stripped leaks unapproved source text.

It is field-level, not all-or-nothing. On an event whose `address_public` is false, a public viewer gets `private_address: null` **and** `place.address: ""` (the same street address by another route), but keeps `place.name` and `place.id`. The name is public on purpose - it used to be stripped with the address, on the reasoning that a place name identifies a household as precisely as its street number; the owner's call for this congregation is that a family name is already common knowledge where a street address is not, and the calendar needs the name so a Bible study chip can say whose house it is at. See `docs/api.md` → CalendarEvent.

### Public (no auth - intentional, do not protect)
| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/health` | Liveness check |
| GET | `/api/v1/posts` | List posts. Query params: `?type=event`, `?tags=uuid1,uuid2` (filter gallery_albums by tag), `?limit=20` (cap 100), `?offset=0`, `?locale=vi` (serve translations). Each item includes presigned `images[*].storage_url`. Gallery posts include `tags` array. Non-en responses may include `machine_translated: true`. |
| GET | `/api/v1/posts/:id` | Single post with images, reaction counts, and tags (if gallery_album). `?locale=vi` for translated title/body. |
| GET | `/api/v1/tags` | List all tags ordered by name |
| GET | `/api/v1/reactions/:post_id` | Returns `ReactionSummary` - per-emoji counts + caller's reaction. Optional `?fingerprint=<fp>` query param; when omitted `my_reaction` is null. |
| POST | `/api/v1/reactions` | Add or change a reaction (upsert by fingerprint) |
| DELETE | `/api/v1/reactions/:post_id` | Remove a reaction by fingerprint |
| GET | `/api/v1/pages/:slug` | Returns `{ sections: { key: value }, machine_translated? }` for a static page. `?locale=vi` for translated sections. |
| GET | `/api/v1/calendar` | Returns events + month note + per-month settings for a given month. `?locale=vi` for translated event titles/notes and month note content. Events are selected by **range overlap** (`date < first-of-next-month AND COALESCE(end_date, date) >= first-of-month`), so a multi-day event whose span crosses a month boundary is returned for **both** months. |
| GET | `/api/v1/pages/:slug` | Returns `{ sections: { key: value } }` for a static page |
| GET | `/api/v1/calendar` | Returns events + month note + per-month settings for a given month |
| GET | `/api/v1/calendar/event-types` | The admin-growable event-type vocabulary (labels + per-type default icon/color) |
| GET | `/api/v1/calendar/palette` | The shared custom color swatches saved by admins |
| POST | `/api/v1/assistant/chat` | AI assistant chatbox with RAG context (rate-limited per IP) |
| POST | `/api/v1/analytics/events` | Anonymous usage-event ingest from the in-page tracker. Batched (<=20), 16 KB cap, 60/min/IP, allow-listed event names and prop keys. Runs behind `OptionalAdmin`: a verified admin token tags the batch `admin` or drops it (`ANALYTICS_EXCLUDE_EMAILS`); otherwise `public`. Bot batches are accepted and discarded. **Public on purpose.** |
| GET | `/api/v1/admin/discord/callback` | Discord OAuth redirect target. **Public on purpose** - a browser redirect carries no Bearer token, so trust comes from the HMAC-signed `state`. Links the admin's Discord, then 303-redirects to `{FRONTEND_ORIGIN}/admin?discord=linked\|error`. Do NOT move into the admin group. See `docs/agents/discord.md`. |

> Full request/response shapes and model definitions live in `docs/api.md`.

### Admin only (JWT required)
| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/auth/me` | Returns the authenticated admin's identity (sub + email) |
| POST | `/api/v1/posts` | Create a new post |
| PATCH | `/api/v1/posts/:id` | Edit a post |
| PATCH | `/api/v1/posts/:id/archive` | Move an event to/from the Past section. Body `{ "archived": bool }`; sets/clears `archived_at`. No Discord side effect. |
| DELETE | `/api/v1/posts/:id` | Delete a post |
| PUT | `/api/v1/pages/:slug` | Upsert sections for a static page |
| POST | `/api/v1/posts/:id/images` | Upload an image to Cloudflare R2 and attach it to a post. Returns `{ key }`. Old gallery path, 10 MB, retired after the direct path is proven. |
| POST | `/api/v1/posts/:id/images/presign` | Gallery direct upload: three presigned PUT addresses (original, display, thumb). Checks type, size, pixels. Records `pending_uploads`. |
| POST | `/api/v1/posts/:id/images/confirm` | HEAD-checks the three objects in R2, then saves the photo with its copies. 422 deletes all three on any mismatch. |
| DELETE | `/api/v1/posts/:id/images/:image_id` | Remove one photo: row, R2 files, Cloudflare cache. |
| POST | `/api/v1/uploads/image` | Upload an inline **body** image; returns `{ url }` (permanent public URL) to embed as `<img>`. Not tied to a post, not in `post_images`. Requires `R2_PUBLIC_URL`. |
| POST | `/api/v1/tags` | Create a new tag (label) for gallery albums |
| POST | `/api/v1/posts/:id/tags` | Replace all tags on a gallery album |
| DELETE | `/api/v1/posts/:id/tags/:tag_id` | Remove a single tag from a gallery album |
| POST | `/api/v1/calendar/events` | Create a calendar event. `recurrence` (`weekly`/`yearly`) + optional `recurrence_until` turn it into a series - the server generates the occurrences, the client never sends dates |
| PATCH | `/api/v1/calendar/events/:id` | Edit a calendar event. **`?scope=` is required** - `occurrence` / `following` / `series`. A missing scope is a 400, never a guess |
| DELETE | `/api/v1/calendar/events/:id` | Delete a calendar event. **`?scope=` is required**, same three values |
| POST | `/api/v1/calendar/event-types` | Create a reusable event type from a label (get-or-create; slug derived server-side) |
| POST | `/api/v1/calendar/palette` | Save a custom hex as a shared swatch (idempotent) |
| DELETE | `/api/v1/calendar/palette/:id` | Remove a saved swatch (does not affect events already using that hex) |
| GET | `/api/v1/calendar/places` | The venue registry with usage counts, for the event form's address suggestions. **Admin-only unlike the two vocabulary reads above** - it returns street addresses regardless of `address_public` |
| PATCH | `/api/v1/calendar/places/:id` | Rename a venue. Sets `name_source='admin'`, which permanently locks the naming worker out of that row. One rename relabels every event at the address |
| PUT | `/api/v1/calendar/months/:year/:month/note` | Upsert the month's freeform `content` - logistics, an address, a reminder. Enqueued for translation like any other authored text. |
| PUT | `/api/v1/calendar/years/:year/content` | Upsert the **year's** `theme`, `verse_text` and `verse_reference`. All optional; sending them all empty is how an admin removes the card. Validated by `model.UpsertYearContentRequest.Validate` (rune-counted caps; `theme` and `verse_reference` single-line). One translation job per non-empty field **except `verse_text`**, which is never machine translated - its other-language wording arrives as `verse_text_alt` and is filed as a pre-approved human translation. A sibling of the month route rather than nested under one: the theme belongs to the year regardless of which month the admin was looking at. |
| PUT | `/api/v1/calendar/months/:year/:month/settings` | Upsert the month's per-month styling (accent color) |
| GET | `/api/v1/admin/translations` | List translations for the review panel. Query params: `?locale=vi`, `?approved=false\|true`, `?limit=20`, `?offset=0`. Response includes `record_title` synthesized from a JOIN to each possible parent table. |
| PATCH | `/api/v1/admin/translations/:id` | Approve a translation. Body `{translated_text?}` - omit to approve as-is, include to approve human-edited text. Sets `approved_by` to caller's JWT sub. |
| DELETE | `/api/v1/admin/translations/:id` | Dismiss: delete a pending translation WITHOUT re-enqueueing. Returns 200 with the deleted row. For "I don't want this suggestion" - e.g. a month note was cleared after the translation was queued. See `docs/agents/known-quirks.md`. |
| POST | `/api/v1/admin/translations/retranslate/:id` | Delete the current translation + re-enqueue. Returns 202. Used after system-prompt edits to refresh translations. |
| POST | `/api/v1/admin/translations/retranslate-all` | Bulk: delete every unapproved row and re-enqueue. Returns `{"requeued": N}`. Approved (human-reviewed) translations are skipped. Pair with `scripts/sync-prompt.sh` for prompt iterations. |
| POST | `/api/v1/admin/translations/cleanup-orphans` | Delete translations (and pending jobs) whose parent record was deleted. Returns `{"deleted_translations": N, "deleted_jobs": N}`. Only known table_names are swept; `fine_tuning_examples` is never touched. |
| GET | `/api/v1/admin/discord/link` | Returns `{ url }` - the Discord OAuth consent URL. Frontend fetches this *with* the Bearer token, then redirects the browser to `url`. `503` when the OAuth env vars are unset. See `docs/agents/discord.md`. |
| GET | `/api/v1/admin/discord/status` | `{ linked, discord_username?, discord_avatar_url? }` for the current admin - drives the composer's "posts as ..." note / link nudge. |

---

### Admin analytics reads (JWT required)
| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/admin/analytics/overview` | Headline totals for `?from&to` plus the previous equal period |
| GET | `/api/v1/admin/analytics/timeseries` | `?metric&dimension&bucket=day\|week` daily/weekly points, gaps zero-filled |
| GET | `/api/v1/admin/analytics/breakdown` | `?dimension=path\|locale\|device\|referrer\|event\|hour\|post&limit` top rows with share |
| GET | `/api/v1/admin/analytics/content` | Per-post reads in range + all-time reactions |
| GET | `/api/v1/admin/analytics/pipeline` | Translation quality (approved unedited vs edited, lead time) + posts/reactions velocity |
| GET | `/api/v1/admin/analytics/requests` | Per-route request counts, error rate, p50/p95 from the logger buckets |

Full shapes in `docs/api.md` -> "Admin analytics".

---

## Model types (`internal/model/types.go`)

```go
type PostType string

const (
    PostTypeEvent        PostType = "event"
    PostTypeAnnouncement PostType = "announcement"
    PostTypeBibleStudy   PostType = "bible_study"
    PostTypePlaylist     PostType = "playlist"
    PostTypeGalleryAlbum PostType = "gallery_album"
)

type Post struct {
    ID           string     `json:"id"`
    Type         PostType   `json:"type"`
    Title        string     `json:"title"`
    Body         *string    `json:"body"`
    EventDate    *time.Time `json:"event_date"`
    ExternalLink *string    `json:"external_link"`
    AdminID      *string    `json:"admin_id"`
    CreatedAt    time.Time  `json:"created_at"`
    UpdatedAt    time.Time  `json:"updated_at"`
    Images       []PostImage `json:"images,omitempty"`
    Reactions    []ReactionCount `json:"reactions,omitempty"`
}

type PostImage struct {
    ID           string `json:"id"`
    PostID       string `json:"post_id"`
    StorageKey   string `json:"storage_key"`             // canonical S3 object key
    DisplayOrder int    `json:"display_order"`
    StorageURL   string `json:"storage_url,omitempty"`   // the ORIGINAL: public for gallery, presigned (~1h) otherwise
    // 000024, gallery Phase 2. Nil on rows from before the backfill.
    Width, Height                     *int    // display copy's size after rotation
    DisplayKey, ThumbKey, Placeholder *string
    DisplayURL   string `json:"display_url,omitempty"`   // built from DisplayKey on each read
    ThumbURL     string `json:"thumb_url,omitempty"`     // built from ThumbKey on each read
}

type Reaction struct {
    ID          string `json:"id"`
    PostID      string `json:"post_id"`
    Emoji       string `json:"emoji"`
    Fingerprint string `json:"fingerprint"`
}

type ReactionCount struct {
    Emoji string `json:"emoji"`
    Count int    `json:"count"`
}

type ReactionSummary struct {
    Counts     []ReactionCount `json:"counts"`
    MyReaction *string         `json:"my_reaction"` // nil when fingerprint absent or no reaction
}

type PageContent struct {
    ID         string    `json:"id"`
    PageSlug   string    `json:"page_slug"`
    SectionKey string    `json:"section_key"`
    Content    string    `json:"content"`
    UpdatedAt  time.Time `json:"updated_at"`
}

// PageBlock represents a single typed, ordered block on a page.
type PageBlock struct {
    ID        string         `json:"id,omitempty"`
    BlockType string         `json:"block_type"`       // "hero", "rich_text", "quote"
    Position  int            `json:"position"`
    Title     string         `json:"title"`
    Content   string         `json:"content"`
    Props     map[string]any `json:"props"`
    MachineTranslated bool  `json:"machine_translated,omitempty"`
}

var AllowedBlockTypes = map[string]bool{
    "hero": true, "rich_text": true, "quote": true,
}
```

---

## Error handling convention
Return JSON errors in this shape:
```json
{ "error": "human-readable message" }
```
Use standard HTTP status codes: 400 bad input, 401 unauthenticated, 403 not admin, 404 not found, 500 server error.
Never leak internal error messages or stack traces to the client. Log them server-side only.

---

## Recurring calendar events

Occurrences are **stored as rows, not expanded from a rule** (`DECISIONS.md`,
2026-09-14). A save writes the anchor and all its occurrences in one
transaction (`CalendarRepository.InsertSeries`), which is why `GetEventsByMonth`,
the PNG export, every React key and `repository/assistant.go` needed no changes:
a generated birthday is indistinguishable from a hand-typed one.

Three things to know before touching this:

1. **Only the anchor is enqueued for translation.** `CreateEvent` enqueues once,
   against the anchor's id, and the month query resolves a sibling's text
   through its anchor. Enqueueing per occurrence would put ~200 cards in the
   review queue for what is really forty names. The cache does **not** save you
   here: `Translator.TranslateField` writes a `translations` row on a cache hit
   too, with `approved_by = NULL`.
2. **Scope is never defaulted.** `handler.requireScope` rejects a PATCH or
   DELETE with no `?scope=`, including on a non-recurring event. The server
   cannot know which kind of event it holds until it has looked, and by then a
   guess has been made.
3. **A series-wide text edit clears diverged occurrences' translations**
   (`CalendarRepository.DeleteOccurrenceTranslations`). The read path prefers a
   row's own translation over its anchor's, which is correct for a
   single-occurrence edit and exactly wrong after the series text changed - the
   occurrence would show stale Vietnamese under new English.

Rules are **RFC 5545 RRULE text** (migration `000016`). `service/rrule.go` owns
the vocabulary: `ParseRRule` is the single authority on which rules exist, and
it rejects anything `ExpandRRule` cannot produce dates for - the storable set
and the expandable set are the same set by construction. The frontend BUILDS
rule strings but never expands them, so a stale client can only ever be told no.
Supported: `FREQ` DAILY/WEEKLY/MONTHLY/YEARLY, `INTERVAL`, `BYDAY` (plain for
weekly, ordinal like `1SU`/`-1SU` for monthly), `BYMONTHDAY`, `COUNT`. `UNTIL`
is rejected in the rule - the "ends on" date is the `recurrence_until` column.

**A monthly rule may name several weeks** (since 2026-12-05): `BYDAY=1SU,3SU`
is "1st and 3rd Sunday". Every monthly token still needs an ordinal. `monthlyDates`
returns each month's dates **sorted and de-duplicated** - "4th and last" are the
same day in a four-Sunday month and must not be generated twice - and `ExpandRRule`
emits them one at a time, so `COUNT` counts dates, not months. The form only
builds one weekday (the event's own); the parser also accepts mixed weekdays
(`1SU,3WE`) because an imported Google rule can carry them, and the generator
costs nothing extra for it. `DescribeRRule` says the weekday once when they all
match ("first and third Sunday").

**Start time** (`start_time`, migration `000023`) is a plain `time`, read as
`to_char(start_time, 'HH24:MI')` everywhere. It is copied to every occurrence by
`InsertSeries` and `AppendOccurrences`, and `seriesUpdateSQL` includes it -
unlike the date, a time IS descriptive, so "this and following" can move bible
study from 7:00 to 7:30. Updates are presence-guarded (`nil` = untouched, `""` =
clear) so a partial update cannot wipe it. Month reads order
`date, start_time NULLS FIRST, created_at`. The assistant's calendar context
appends "at HH:MM (America/New_York)" when a time is set.

**`recurrence_rule` on a read describes the SERIES, not the row.** The column is
stored on the anchor only, but `GetEventsByMonth` self-joins
`calendar_events a ON a.id = e.series_id` so every occurrence reports its
series' rule. Reading `e.recurrence_rule` there instead would tell a generated
occurrence it does not repeat - true of the row, false of the event. `series_id`
still identifies the anchor (`series_id = id`), and `GetEventByID` deliberately
keeps returning the row's OWN state, because that is what the PATCH diff needs.

**Turning recurrence off requires `recurrence_cleanup`** (`keep` | `future`) -
a missing value is a 400, not a guess. "Stop repeating" can mean keep the dates
already created or also drop the ones still to come, and only the admin knows
which. Past occurrences are never deleted by either mode. Removing everything is
Delete with `scope=series`, deliberately not a third cleanup mode.

**Editing a rule applies to the whole series only** (`scope=series`); anything
narrower would mean splitting the series, which is deferred. The anchor keeps
its date and id, generated occurrences are rebuilt, and dates are generated
BEFORE anything is deleted so a bad rule leaves the calendar untouched. Clearing
the rule stops future generation and deliberately does **not** delete dates
already on the calendar.

Date arithmetic lives in `service/recurrence.go`, deliberately away from the
repository, because "what does a February 29 birthday do in an ordinary year"
is a decision (answer: February 28) rather than a calculation. Monthly
day-of-month clamps to a short month's last day for the same reason; an
nth-weekday rule skips months that genuinely lack one. Occurrences are
derived from the original start date rather than stepped from the previous one,
so one adjusted year never contaminates the next - there is a test for exactly
that.

---

## Translation engine (`internal/translation/`)

Async translation for posts, page sections, calendar events, and month notes. The Go backend never blocks an HTTP write on a model call - it saves the authored text instantly, enqueues a job, and a background worker drains the queue.

### Direction is per record (migration `000013`)

**The calendar is bidirectional; posts and pages are not yet.** An admin composes a calendar event in whichever language they are thinking in, and the backend files it under that language and translates the other way. Everything else still assumes an English source.

**The rule is proportional: whichever language most of the words are in wins.** A mostly-English announcement that borrows a few Vietnamese church terms is English and gets translated to Vietnamese; a mostly-Vietnamese one is Vietnamese and gets translated to English. `DetectLocale` in `detect.go` counts words carrying Vietnamese diacritics and compares the share against `vietnameseWordRatio` (0.4) - that constant is the only tunable number in the feature.

**The admin's UI locale is not an input, anywhere.** Which language the panel is displaying says nothing about which language the admin is typing in. There is also no client-supplied `source_locale`: the request bodies carry no language field at all, so a client cannot declare or get it wrong. `resolveSourceLocale` (`service/calendar.go`) is just detection, plus one fallback for an edit that changes no text (a date-only PATCH keeps the stored value rather than re-detecting on nothing).

Because the rule is proportional, accented vowels that also appear in French and Spanish loanwords (à, á, é…) count as Vietnamese marks. A presence-based check could not afford that - one "café" would flip a whole English note - but one accented word in twelve is 8%, nowhere near the threshold. Counting them is what lets ordinary Vietnamese like `Thánh Kinh Hè` register at all, since sắc and huyền are its two commonest tones.

Known limitation: Vietnamese typed without diacritics (`Trung Thu`) is indistinguishable from English and reads as English. That falls out of the rule rather than being a special case; the fix is to type the diacritics.

**Two system prompts, and `PromptCache` must stay keyed.** `PromptKeyFor(targetLocale)` picks `vi_translation` or `en_translation` by *target*, since each row encodes a one-way glossary. `PromptCache` was a single `content` field that still accepted a `key` argument - harmless with one prompt, but with two it would have served whichever direction ran first to the other for the rest of the TTL, producing Vietnamese output for an English target with no error anywhere. It is now a map.

**`"en"` is never in `t.supported`.** `SUPPORTED_LOCALES` lists only non-English targets, so any gate written as `if !t.supported[locale]` silently drops every reverse-direction job. `TranslateRecord` special-cases it.

**Fine-tuning capture is EN → VI only.** `fine_tuning_examples` is `(source_en, approved_vi)`; a `vi->en` approval would invert every pair, and its English side is machine output a human merely accepted - not human-authored English. `captureFinetuningExample` skips anything where `t.Locale != "vi"`.

### Flow

```
admin POST /posts  →  PostService.Create
                          ├─ posts.InsertPost (English source saved instantly)
                          ├─ go discord.SendToDiscord (existing webhook)
                          └─ enqueueTranslation(job)   ←── goroutine, fire-and-forget
                                  │
                                  ▼
                            translation_jobs row (status='pending')
                                  │
                                  ▼  every 5s
                            Worker.tick() polls FOR UPDATE SKIP LOCKED
                                  │
                                  ▼
                            Translator.TranslateRecord
                                  ├─ sha256(source) lookup in `translations` (cache)
                                  ├─ on miss: Gemini (sole provider - Claude path removed 2026-07)
                                  └─ upsert by (record_id, field_name, locale)

public GET /posts?locale=vi  →  PostRepository.GetPosts
                                  └─ LEFT JOIN translations + COALESCE
                                     (English fallback per-field when missing)
```

### Files

| File | Responsibility |
|---|---|
| `models.go` | `TranslationJob`, `Translation`, `ContentType` (only `general` exists - the planned `pastoral`/Claude type was removed 2026-07, the site never translates sermons) |
| `prompt.go` | `PromptCache` - in-memory cache of the system prompt body, 5-minute TTL, falls back to stale on Supabase hiccup |
| `translator.go` | `Translator` - per-field translate-and-store, sha256 cache, raw HTTP to Gemini v1beta, upsert that resets `approved_by` on source change. Rejects any response with `finishReason != STOP` (truncation/blocking arrive inside HTTP 200 - see known-quirks) and joins multi-part answers |
| `queue.go` | `EnqueueTranslation` package-level helper + `EnqueueFn` function type that content services depend on |
| `worker.go` | `Worker` - background goroutine, polls every 5s, batches up to 5 jobs per tick, `FOR UPDATE SKIP LOCKED` for safe horizontal scaling, retries up to 3 times before marking `failed` |

### Wiring rules

- Content services depend on `translation.EnqueueFn` (a `func(TranslationJob)`), **not** on `*pgxpool.Pool`. Wiring happens in `main.go` via setters: `postSvc.SetTranslationQueue(enqueueTranslation)` etc.
- The enqueue closure in `main.go` launches its own goroutine and uses `context.Background()` (not the request context) so the calling HTTP request can return before the job-insert SQL runs.
- The closure is built whenever `dbPool != nil`. Whether the **worker** runs is gated separately on `GEMINI_API_KEY`: jobs always enqueue cleanly, but they only drain when the key is configured. Restarting the backend after adding the key picks up any backlog.
- Update handlers always **diff old vs new** before enqueuing. A PATCH that doesn't change a translatable field produces no translation job. See `PostService.Update`, `CalendarService.UpdateEvent`, `PageService.UpdatePageContent`.
- Locale flows through as a string query param (`?locale=vi`). The repository decides whether to add the `LEFT JOIN translations` clauses. English / missing locale uses the plain query path - **zero** translation joins on en, so unilingual visitors pay no overhead.

### Model IDs

- All content: `gemini-2.5-flash` via `https://generativelanguage.googleapis.com/v1beta` (was `gemini-2.0-flash` until Google retired it 2026-06). A Claude fallback (`claude-haiku-4-5`) existed until 2026-07 and was removed - one provider, one code path.

The client is raw `net/http`. SDKs were rejected to keep the Docker image and `go.mod` lean.

### Prompt versioning workflow

The system prompt is owned by the `system_prompts` table at runtime but
authored in `prompts/vi_translation_system_prompt.md` with a YAML front-matter
header (`key`, `version`). `prompts/CHANGELOG.md` records the **why** of every
version bump - patch (typo/wording), minor (vocabulary/rule additions), major
(register or audience change).

Lifecycle:

1. Edit `prompts/vi_translation_system_prompt.md` and bump `version:`.
2. Add a CHANGELOG entry that explains *why* (incident? feedback? new term?).
3. Run `scripts/sync-prompt.sh` (needs `DATABASE_URL`). The script parses the
   front-matter and upserts `(key, content, version)` via psql's `:'var'`
   substitution so apostrophes in the body are escaped safely.
4. The running backend's `PromptCache` has a 5-minute TTL - within that window
   the worker fetches the new prompt without a redeploy. `prompt.go` also
   falls back to the stale copy on a DB hiccup so a brief Supabase blip can't
   kill in-flight translations.
5. Click "Re-translate all pending" on `/admin/translations` (or POST
   `/api/v1/admin/translations/retranslate-all`). Every `approved_by IS NULL`
   row is deleted and re-queued; approved rows are deliberately skipped so a
   reviewer's edits are never auto-clobbered by a prompt change.
6. Commit `prompts/*.md` to git alongside any related code change. Git history
   = what changed; CHANGELOG = why.

The markdown-as-source / DB-as-runtime split keeps prompts diff-able and
review-able in PRs while still letting them be hot-swapped without a deploy.

### Fine-tuning data capture

Every approval on `/admin/translations` (approve-as-is or edit+approve) also
captures a gold `(source_en, approved_vi)` pair into `fine_tuning_examples` -
the dataset for a future fine-tuned open-source translation model. The hook
lives in `TranslationService.Approve` and is fire-and-forget, same pattern as
the translation enqueue: a capture failure is logged, never surfaced, and
never blocks the approval. Dedup is `ON CONFLICT (record_id, source_field,
record_table) DO NOTHING` so double-approval is a silent no-op.

Export the dataset as HuggingFace SFTTrainer JSONL with
`python scripts/export_training_pairs.py` (use `--dry-run` for a count-only
summary). Roadmap, base-model choice, and eval gates: `docs/FINE_TUNING_PLAN.md`.

---

## Place naming (`internal/service/place_namer.go`)

The calendar's Locations strip lists **venues**, not events. A place name is a
function of its address - two different places cannot share one - so
`calendar_places` is keyed by the normalized address (migration `000014`) and
the model is asked "what is this place called?" **once per address, ever**.

```
admin saves "Saturday BBS Church 7pm" @ "101 Main St, Saugus MA"
   │
   ▼  placeResolver.resolve
model.NormalizeAddressKey  ->  "101 main street saugus massachusetts"
   │
   ├── HIT  in calendar_places  ->  place_id attached. NO model call.   ← common path
   │
   └── MISS ->  insert { address_key, address, name: <event title>, name_source:'ai' }
                return to the admin immediately
                   │
                   └── go func():  Translator.Complete("place_name", ...)
                                   -> "Church" -> sanitize -> UpdatePlaceNameFromAI
```

**The three invariants**, each pinned by a test in `place_namer_test.go`:

| Invariant | Enforced by |
|---|---|
| A known address never costs a model call | `resolve` returns `isNew=false`; only the caller's `isNew` branch spends a call |
| An admin's rename is never undone | `UPDATE ... WHERE name_source = 'ai'` in `UpdatePlaceNameFromAI` |
| A failed call degrades to the event title | the place is created with a provisional name before the call is made |

**Reuses the translation engine, does not duplicate it.**
`Translator.Complete(ctx, promptKey, userText, maxTokens)` is the seam: same API
key, endpoint, TTL'd `PromptCache`, and `finishReason != STOP` rejection, but no
hashing, no caching by source text, and nothing written to `translations` - a
place name is a one-shot question about an address, not a translation.

**Fire-and-forget**, on `context.Background()` in a goroutine, same shape as the
fine-tuning capture above: an admin saving an event must never wait on Gemini,
and a Gemini outage must never fail a save. Known trade-off - a crash between
insert and answer leaves the provisional name, which an admin can fix by
renaming the place.

`placeNameMaxTokens` is **2048 for a one-to-four-word answer, deliberately**.
Gemini 2.5 thinks by default and thinking tokens count against
`maxOutputTokens`; a budget sized to the visible answer starves it. See
`docs/agents/known-quirks.md` → "Vietnamese AI translations truncated to a
single word". Do not tune this down.

The `place_name` prompt lives in `system_prompts`, so it is editable in Supabase
and picked up within the 5-minute `PromptCache` TTL. It encodes local knowledge
(which address is the church building) that changes as the church adds venues.

Model output never reaches the page raw. `sanitizePlaceName` takes the first
non-empty line, strips quotes, collapses whitespace, drops trailing sentence
punctuation, and rejects anything empty or over 40 runes - it lands on a public
page and inside the PNG shared to Discord, and `callGemini` guarantees the text
is *complete*, not that it is *sensible*.

Without `GEMINI_API_KEY` the namer is nil: addresses still resolve and still
dedupe, places just keep the provisional name. Same opt-in degradation as the
translation worker.

### Correcting a name

`PATCH /calendar/places/{id}` is the **only** correction path, and it has to
exist: the answer renders on the public calendar and inside the exported PNG,
and re-typing the event's address resolves back to the same place by design, so
there is no way to edit around a bad label. The rename sets
`name_source='admin'`, which permanently locks `UpdatePlaceNameFromAI` out of
that row - so a naming call still in flight for another event cannot undo it.

One rename relabels every event at the address, because the name lives on the
place. **The address is not editable through this endpoint**: it is the place's
identity (`address_key` derives from it), so changing it would silently redefine
which events belong here. Fixing a mistyped address is an edit to the *event*,
which re-resolves it to the correct place and leaves the old one behind.

---

## Analytics (`service/analytics.go`, `internal/analytics/`, migration `000019`)

First-party, cookie-free usage analytics. Decided 2026-10-21 (owner + chat): build our own pipeline rather than rely on a vendor dashboard, and keep Vercel Web Analytics mounted in the frontend as an independent cross-check of the visitor count. Plan and metric catalogue: `docs/scratchpad.md` (2026-10-28 entry).

**Privacy is enforced in the service, not the handler.** `AnalyticsService.Ingest` is the only code that sees the client IP. It derives `visitor_hash = sha256(ANALYTICS_SALT_SECRET || local-day || ip || user-agent)[:32]` and nothing else about the client reaches the repository. Because the calendar day (in `ANALYTICS_TIMEZONE`, default `America/New_York`) is part of the hash, one phone is one visitor within a day and an unlinkable string tomorrow - enough to count daily uniques, not enough to follow anyone. Consequences worth knowing:

- **`visitors` over a range is the sum of daily uniques**, not a de-duplicated count. The dashboard labels it so.
- **Return rate cannot come from the hash.** The browser keeps only a last-visit date in `localStorage` and sends `returning: true` on page views when that date is within the previous 30 days (`frontend/lib/analytics.ts`, `computeReturning`).
- **Audience is decided from a verified token, never from the client** (migration `000021`, 2026-11-05). The ingest route runs behind `middleware.OptionalAdmin`: a valid Supabase JWT whose email is in `admins` puts the email on the request context; anything else is anonymous. `AnalyticsService.decideAudience` then does one of three things - email in `ANALYTICS_EXCLUDE_EMAILS` (the owner): drop the batch; any other admin: `audience=admin`; nobody: `audience=public`. The email is compared and never written. Every row and every `analytics_daily` key carries `audience`; reads take `?audience=public|admin|all` (default public). The legacy client flag `is_admin` is honoured only when no token is present, so phones with a cached old bundle keep hiding their admin. Bot user agents (`IsBotUserAgent`) are discarded regardless. All of these still get `202`.
- **Why the first version leaked.** The old tracker set `is_admin` after `useAuth` resolved, and its first batch could leave before that. On the first production day the owner's own page views counted as public. The tracker now holds its first flush until auth is known (`TrackerAuth`, `frontend/lib/analytics.ts`) and sends the token instead of a flag.

**Path normalisation** (`service.NormalizePath`): query/fragment dropped, leading `/en` or `/vi` dropped (locale is its own column), UUID segments collapsed to `{id}` with the first one copied into `props.post_id`. This is what keeps the "top pages" table bounded and keeps arbitrary client strings out of it; the handler additionally enforces the allow-lists in `model.AnalyticsEventNames` / `model.AnalyticsPropKeys`.

**Three tables, three grains** (see `docs/agents/database.md` -> "Analytics tables"): raw `analytics_events`, pre-aggregated `analytics_daily` (what every dashboard read except the range-wide median and the content/pipeline joins goes through), and hourly `analytics_request_stats` from the logger middleware.

**The rollup worker** (`analytics.Rollup`, same Start/Stop/once shape as `translation.Worker`) ticks every `ANALYTICS_ROLLUP_INTERVAL` seconds (default 600): it rebuilds today and yesterday in `analytics_daily` (delete-then-insert in one transaction, so re-running is free and late beacons from a phone that was offline still land), flushes completed hourly request buckets, and once a day deletes raw events older than 400 days. `Stop()` flushes the current partial hour so a deploy does not lose it; the repository merges partial buckets on conflict.

**Request stats** (`middleware.RequestStats`) replace the old no-op `RequestLogger`. Buckets are keyed by chi route *pattern* (`/api/v1/posts/{id}`), never the URL, so cardinality is bounded by the route table; `/api/v1/health` is skipped because the cron-job.org pinger would dominate, and `OPTIONS` is skipped because CORS preflights are answered before chi routes anything and were piling up as `(unmatched)` (283 on the first production day, all one browser). `RouteStats` also leaves any remaining `(unmatched)` rows (scanners probing paths that do not exist) out of the dashboard, and migration `000022` deleted the preflight history. Up to 2000 samples per bucket feed nearest-rank p50/p95.

**Rate limiting** moved out of `AssistantService` into `service.IPRateLimiter` (`ratelimit.go`) so the analytics ingest and the assistant share one tested implementation. `AssistantService.CheckRateLimit` is a thin wrapper over it.

**Testing.** Handler tests mock the service (`handler/analytics_test.go`); service tests cover the pure pieces - hashing rotation across local midnight, bot/device classification, path normalisation, timestamp clamping (`service/analytics_test.go`); the limiter and the logger buckets have their own tests. The SQL was exercised against the local Postgres on 2026-10-28 (ingest, bot drop, 400 on a bad name, 401 on an unauthenticated read, rollup rows checked by hand).

---

## Environment variables

In production all env vars live in **Render's dashboard** (Settings → Environment). There is no `.env` file on the Render container disk.
For local development, create `backend/.env` (gitignored, never committed).

```
PORT=8080                                          # Render injects automatically in prod; set explicitly for local dev
DATABASE_URL=postgresql://...                      # Supabase session pooler URL with ?sslmode=require
SUPABASE_URL=https://<ref>.supabase.co             # used for JWKS endpoint (auth verification)
SUPABASE_JWT_SECRET=...                            # Supabase JWT secret (fallback for HS256; ES256 uses JWKS)
DISCORD_WEBHOOK_EVENTS=https://...
DISCORD_WEBHOOK_ANNOUNCEMENTS=https://...
DISCORD_WEBHOOK_BIBLE_STUDIES=https://...
DISCORD_WEBHOOK_PLAYLISTS=https://...
DISCORD_WEBHOOK_GALLERY=https://...
FRONTEND_ORIGIN=https://vgomne.org,https://www.vgomne.org,https://church-website-neon.vercel.app  # comma-separated CORS allowlist; first entry = Discord OAuth redirect base
S3_BUCKET=church-uploads-prod                      # R2 bucket name
S3_REGION=auto                                     # R2 has no regions
AWS_REGION=auto                                    # R2 has no regions
S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com  # set for R2; leave empty to use AWS S3
AWS_ACCESS_KEY_ID=...                              # R2 access key (R2 has no IAM roles, static creds required)
AWS_SECRET_ACCESS_KEY=...                          # R2 secret access key

# Translation engine (Phase 2 onwards)
GEMINI_API_KEY=...                                 # All translations. Worker stays disabled when empty.
SUPPORTED_LOCALES=vi                               # Comma-separated. Defaults to "vi" when empty.
TRANSLATION_WORKER_INTERVAL=5                      # Poll interval in seconds. Defaults to 5.

# Analytics (migration 000019)
ANALYTICS_SALT_SECRET=...                          # Random 32+ bytes. Salts the daily visitor hash; without it the pipeline runs but logs a warning. Rotating it just restarts the hashes.
ANALYTICS_TIMEZONE=America/New_York                # The congregation's zone: a "day" in analytics_daily ends at local midnight. Defaults to America/New_York (tzdata is embedded).
ANALYTICS_ROLLUP_INTERVAL=600                      # Rollup tick in seconds. Defaults to 600.
ANALYTICS_EXCLUDE_EMAILS=owner@example.org         # Comma list. Verified admin emails whose traffic is dropped entirely. Compared, never stored.
```

---

## JWT verification update (ES256 via JWKS)
This project uses Supabase JWTs signed with `ES256` (ECDSA). The middleware now:

- Fetches JWKS from `https://<SUPABASE_URL>/auth/v1/.well-known/jwks.json`
- Caches keyset for 1 hour in `internal/middleware/jwks.go`
- Validates incoming requests by `kid` + public key lookup
- Verifies token method type `SigningMethodECDSA` in `internal/middleware/auth.go`

This is required because old flow using `[]byte(SUPABASE_JWT_SECRET)` only worked for `HS256`.

---

## Key packages
```
github.com/go-chi/chi/v5        ← router
github.com/jackc/pgx/v5         ← Postgres driver
github.com/jackc/pgx/v5/pgxpool ← connection pooling
github.com/aws/aws-sdk-go-v2    ← S3-compatible uploads (Cloudflare R2 via custom BaseEndpoint)
github.com/golang-migrate/migrate/v4 ← schema migrations applied on startup
github.com/joho/godotenv        ← load .env for local dev only
```
