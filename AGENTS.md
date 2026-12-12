# AGENTS.md - Church Website

## Project overview
A public-facing church website for a Christian & Missionary Alliance congregation (~100 members).
Visitors browse events, announcements, gallery, and resources without logging in.
Admins log in via Google (Supabase Auth) to create, edit, and delete posts.
Each post auto-fires a Discord webhook to the matching channel.

## Tech stack
- **Frontend**: Next.js (App Router) → Vercel (`vgomne.org`, fallback `church-website-neon.vercel.app`, auto-deploys from `master`)
- **Backend**: Go (`chi` router, handler/service/repository pattern) → Render (`church-website-ff5w.onrender.com`, auto-deploys from `master`, Docker build)
- **Database**: Supabase Postgres (project `glcnqlffktqxaizdverk`, accessed via session pooler at `aws-1-us-east-1.pooler.supabase.com:5432`)
- **Auth**: Supabase Auth - Google OAuth + JWKS-verified JWT (same project as the database)
- **File Storage**: Cloudflare R2 (`church-uploads-prod` bucket, S3-compatible API), credentials kept in Render env
- **Migrations**: `backend/migrations/*.up.sql` (golang-migrate v4, embedded into the Go binary), auto-applied on backend startup. The `supabase/migrations/` folder holds the original Supabase-era files from before the RDS detour; it is not the source of truth and is not re-applied.
- **CI/CD**: Push to `master` triggers parallel auto-deploys on Render (backend) and Vercel (frontend). No build server, no SSH, no SCP.

## Infrastructure overview
Everything is hosted on managed serverless platforms - no servers to maintain, no AWS bill.
Render manages the Go backend container (HTTPS, restarts, scaling) and is kept warm by an external cron-job.org ping.
Vercel manages the Next.js frontend (edge-cached, automatic HTTPS, preview deploys per branch).
Supabase Postgres lives in `aws-us-east-1` and is reached through the session pooler (port 5432).
Cloudflare R2 has S3-compatible APIs - the Go backend uses `aws-sdk-go-v2` with a custom `BaseEndpoint` to talk to it instead of AWS S3.
Secrets live in Render's environment variable settings (backend) and Vercel's environment settings (frontend) - no `.env` file on any server disk.

```
Internet
   │
   ├── church-website-neon.vercel.app  → Next.js frontend on Vercel edge
   │                                       │
   │                                       └── /api/v1/* calls
   │                                            │
   └── church-website-ff5w.onrender.com  ←──────┘ (cross-origin via CORS)
              │
              ▼
        Go backend (Render Docker container)
              │
              ├──→ Supabase Postgres   (session pooler, port 5432)
              └──→ Cloudflare R2       (S3-compatible API, presigned URLs)

Auth layer: Supabase Auth (Google OAuth) → JWT → verified by Go backend via JWKS
```

## Monorepo layout
```
church-website/
├── frontend/     ← Next.js app
├── backend/      ← Go API
└── docs/agents/  ← AI child docs (read these when routed)
```

## How to run
```bash
# Frontend
cd frontend && npm run dev

# Backend
cd backend && go run ./cmd/server
```

## Global rules (apply everywhere)
- Read this file and the relevant `docs/agents/*.md` child doc before scanning the codebase. The routing table below says which child doc. Searching the source to rediscover something already written down costs many times more than reading the doc, and the doc is the version that was kept current on purpose.
- Never commit `.env`, `.env.local`, or any file containing secrets.
- All secrets live in environment variables only - never hardcoded.
- Write code in English only (comments, variable names, route paths).
- Prefer explicit over clever. Readable code beats terse code.
- Every new function needs at least one sentence comment explaining *why*, not just what.
- When in doubt about where a piece of logic belongs, prefer putting it in `service/` over `handler/` or `repository/`.
- Document every non-trivial architecture/security change in `docs/progress.md` and update the relevant child doc (`docs/agents/backend.md`, `docs/agents/auth.md`, etc.) as part of the same PR.

---

## Routing rules - read the child doc before answering

| If the user asks about...                                 | Read this file first                    |
|-----------------------------------------------------------|-----------------------------------------|
| Database tables, columns, types, migrations, R2 storage   | `docs/agents/database.md`              |
| Go backend: routes, handlers, services, repositories      | `docs/agents/backend.md`               |
| Next.js frontend: pages, components, lib, styling         | `docs/agents/frontend.md`              |
| Google login, Supabase Auth, JWT, admin whitelist         | `docs/agents/auth.md`                  |
| Discord webhooks, channel mapping, webhook payload format | `docs/agents/discord.md`               |
| A Discord post shows an admin's @handle instead of their name, server nickname vs display name, `DISCORD_GUILD_ID`, `guilds.members.read`, Re-link | `docs/agents/known-quirks.md` ("Admin posts land in Discord under their @handle") + `docs/agents/discord.md` -> "The name ladder". **The member lookup is best-effort - never let it fail the link** |
| Translation engine, `?locale=` query param, `machine_translated` field, AI prompt edits | `docs/agents/backend.md` → "Translation engine" + `docs/agents/database.md` → "Translation tables" |
| Fine-tuning, training data capture, `fine_tuning_examples`, export script, local model plans | `docs/FINE_TUNING_PLAN.md` + `docs/agents/backend.md` → "Fine-tuning data capture" |
| Frontend i18n, next-intl routing, language switcher, `[locale]` segment, message JSON files | `docs/agents/frontend.md` → "i18n routing (next-intl)" |
| Hosting, deployment, Render, Vercel, R2, CI/CD          | `docs/agents/deployment.md`            |
| A bug or quirk that was previously solved                 | `docs/agents/known-quirks.md`          |
| Posts/events/announcements not showing up after a write   | `docs/agents/known-quirks.md` ("Posts created on production don't show up in the UI") |
| Events not appearing in Upcoming, or the Upcoming/Past split, `archived_at`, the Past carousel | `docs/agents/known-quirks.md` ("Dateless events never appeared in the homepage Upcoming list") + `frontend/lib/events.ts` |
| FK violation on `posts_admin_id_fkey` or similar          | `docs/agents/known-quirks.md` ("Posting fails with `posts_admin_id_fkey`...") |
| Vietnamese text showing as `?` after a script/seed on Windows | `docs/agents/known-quirks.md` ("Vietnamese text corrupts to `?` when piped through PowerShell 5.1") |
| A pending translation won't go away / "Clean up orphans" doesn't remove it | `docs/agents/known-quirks.md` ("Clearing a calendar month note leaves a stale translation that 'Clean up orphans' won't catch") - use the `Dismiss` action instead |
| Calendar Locations strip, venue names, `calendar_places`, address dedupe, why one address prints twice, AI place naming | `docs/agents/backend.md` → "Place naming" + `docs/agents/frontend.md` → "The Locations strip is a list of places" + `docs/agents/known-quirks.md` ("The Locations strip shows two rows for what is obviously one address") |
| Editing address matching / `NormalizeAddressKey` / adding a street or state abbreviation | `backend/internal/model/address.go` + its test. **Never reimplement this in TypeScript** - the DB's `address_key` UNIQUE constraint depends on there being exactly one normalizer |
| AI translations cut short / one-word Vietnamese, `MAX_TOKENS`, thinking-token budgets, model version bumps | `docs/agents/known-quirks.md` ("Vietnamese AI translations truncated to a single word") |
| Prerender error on a `/en/*` or `/vi/*` page mentioning `use-intl` / `usePathname`, especially after merging master | `docs/agents/known-quirks.md` ("Merging master resurrects `app/layout.tsx` and breaks the i18n build") |
| Production 500 on all dynamic routes (static pages fine), `ERR_REQUIRE_ESM`, jsdom, `@exodus/bytes`, HTML sanitization, `isomorphic-dompurify` vs `sanitize-html` | `docs/agents/known-quirks.md` ("Whole site 500s on Vercel (`ERR_REQUIRE_ESM` from jsdom) but works locally") |
| Whether an endpoint should require auth / "should I protect this read?" | `docs/agents/backend.md` → Auth contract + `cmd/server/main.go` route comments. **Default answer: no - public reads are intentional.** |
| REST API endpoints, request/response shapes, models       | `docs/api.md`                          |
| Frontend components, props, data flow                     | `docs/components.md`                   |
| Learning Go, "where do I start reading", explaining a file's concepts to the owner, onboarding | `docs/learning/README.md` (module map, all 89 Go files) + `docs/learning/go-primer.md` (language concepts anchored to real lines) |
| Recurring calendar events, `series_id`, the this-one/this-and-following/all scope prompt, why a birthday repeats as rows instead of a rule, February 29 | `DECISIONS.md` (2026-09-14) for the decision and what would reverse it + `docs/agents/database.md` → "Recurring events" + `docs/agents/backend.md` → "Recurring calendar events". **Never enqueue a translation per occurrence** - only the series anchor is enqueued |
| Calendar month data: why it is cached, the cache key, stale-while-revalidate, prefetching neighbours, "another month's chips showed up on this month" | `docs/components.md` ("CalendarShell - where the month's data comes from") + `docs/agents/known-quirks.md` ("The month grid briefly showed the previous month's chips"). **The shell derives month data from `lib/use-month-cache.ts`; never put it back in `useState`** |
| A touch on the month grid opens the day sheet when the visitor meant to swipe; tap-vs-swipe slop; a motion drag that starts and instantly snaps back on touch (`pointercancel`) | `docs/agents/known-quirks.md` ("A firm, slightly rolling touch on the month grid opened the day sheet") + `docs/components.md` ("CalendarShell - swipe to change month"). **With `dragListener={false}` the element must declare `touch-action: pan-y` itself** |
| Mobile calendar layout: full-bleed/*tràn viền* grid, why a negative margin didn't widen anything, which element owns the page gutter | `docs/agents/known-quirks.md` ("The mobile calendar grid never went edge-to-edge"). **The bleed lives on `CalendarShell`'s `overflow-hidden` slide wrapper** - a negative margin inside it gets clipped, not honored |
| Desktop navbar dropdown (News, Account) closing mid-hover, flickering, or disappearing before a slow drag reaches the panel | `docs/agents/known-quirks.md` ("Desktop nav dropdowns (News, Account) close mid-drag on a slow hover"). **Close on hover is delayed and cancellable (`HOVER_CLOSE_DELAY_MS` in `Navbar.tsx`)** - do not revert to an instant `setDesktopDropdown(null)` on `mouseleave` |
| Text in a category/accent colour looking washed out or invisible in dark mode (birthday names, accent labels, the month title, a multi-day ribbon with no visible body) | `docs/agents/known-quirks.md` ("Category-coloured text is unreadable in dark mode wherever it has no fill behind it") + `docs/components.md` ("Calendar colours in dark mode"). **`colors.text` and `deriveRamp().text` are always DARK** - they assume a light `highlight` fill behind them. Painting one straight onto the page ground needs both ends of the ramp; use `.ink-on-ground` for text and `.fill-on-ground` for a solid bar with text on it - never a JS theme check |
| A modal, sheet or picker with `position: fixed` opening off screen or far down the page on mobile (the calendar FAB accent picker), a backdrop that does not cover the screen | `docs/agents/known-quirks.md` ("The mobile accent picker opened below the screen"). **Portal fixed overlays to `<body>`** - `PageTransition`'s fade leaves `translateY(0)` on every page wrapper, which traps `fixed` children |
| Fonts in the exported calendar PNG, "the title is a different font", Baloo 2 vs Nunito in the export | `docs/components.md` ("The exported PNG is set in one typeface"). **The `[data-exporting] *` rule forces Nunito for the capture only** - the live page keeps Baloo 2 headings on purpose |
| Text in the post body editor (Tiptap) unreadable in dark mode, "white-on-white input", a `<select>` opening a white option list in dark mode, date/time picker icons invisible, hex literals in a `*.module.css` | `docs/agents/known-quirks.md` ("The post body editor showed white text on a white field in dark mode"). **No hex literals in CSS modules** - `RichBodyEditor.module.css` reads tokens, and `color-scheme` is declared in `globals.css` for both `.dark` and the media fallback |
| Translation review page: Previous/Next bar jumping, scroll-to-top on page turn, sticky tab row and pager, why the scroll is in the click handler and not an effect | `docs/agents/known-quirks.md` ("Translation review pager jumped under the cursor on Next/Previous"). **Only `goToPage()` scrolls - never add a scroll effect on `page`**, approve/retranslate/dismiss refetch and must not move the reviewer |
| Analytics: visitor counts, the `/admin/analytics` dashboard, the tracker, `analytics_events` / `analytics_daily`, `visitor_hash`, why "visitors" sums daily uniques, adding a tracked event, `ANALYTICS_SALT_SECRET`, Vercel Web Analytics | `docs/agents/backend.md` → "Analytics" + `docs/agents/frontend.md` → "Analytics tracking" + `docs/agents/database.md` → "Analytics tables" + `docs/api.md` → "Admin analytics". **Never store an IP, a cookie value or a stable browser id** - the privacy model is the daily-salted hash, and the event name / prop key allow-lists in `model/types.go` are the ingest's security boundary |
| Admin traffic showing up as public visitors, `audience` on analytics rows, Public/Admins/All on the dashboard, `ANALYTICS_EXCLUDE_EMAILS`, the tracker's auth hold, `(unmatched)` requests / CORS `OPTIONS` preflights in the requests table | `docs/agents/known-quirks.md` ("The owner's own page views showed up as public traffic") + `docs/agents/backend.md` → "Analytics" (audience paragraph). **Audience is decided from the verified token via `OptionalAdmin`, never from a client flag** |
| A query that works locally but 500s on production with `column ... does not exist`, local-vs-production schema drift, baselined migration 000001, `reactions.created_at` being NULL | `docs/agents/known-quirks.md` ("The analytics pipeline panel 500ed on production with `column \"created_at\" does not exist`"). **A local pass proves the SQL, not the production columns** - add what you rely on in a migration with `if not exists` |
| A migration failing with `syntax error at or near "returning"`, a `dirty` `schema_migrations` row, or pgx `mismatched param and argument count` | `docs/agents/known-quirks.md` ("Migration 000019 failed with `syntax error at or near \"returning\"`") |
| Gallery viewer slow to open, tapping an album downloads every photo, PhotoSwipe slide sizes, a photo stretched or jumping while it loads, `loadComplete` / `slideInit` / `refreshSlideContent`, PhotoSwipe labels in English, a branch preview with an empty gallery | `docs/agents/known-quirks.md` ("Tapping a gallery album downloaded every photo in it before the viewer opened") + `docs/components.md` -> `AlbumViewer`. **Never load a photo just to learn its size** - slide sizes come from `lib/album-slides.ts` |
| Gallery uploads failing in the browser (CORS error, 403, blocked PUT), the R2 CORS policy, `Cache-Control` on uploads, Safari copies coming out as PNG, a phone tab reloading during an upload, portrait originals sideways, GPS in originals, `pending_uploads`, `GALLERY_MAX_BYTES` | `docs/agents/known-quirks.md` ("Gallery direct upload: the traps it was built around") + `docs/agents/deployment.md` ("R2 bucket CORS policy") + `docs/api.md` ("Direct gallery upload"). **Copies are always JPEG, and the pixel check reads the header, never the decoded photo** |
| Posts or albums suddenly have no images (no `images` key in the API, empty gallery, empty Recent moments) with no visible error, a query on `post_images` that works locally but not on production, `post_images.created_at` | `docs/agents/known-quirks.md` ("Every post lost its images after gallery release 1"). **`attachImages` fails silently, and production's `post_images` is not the local schema** - after a read-path release, count the images on production |
| A genuine architectural fork - caching strategy, service boundaries, schema shape for a new content type, model routing, anything that would earn a DECISIONS.md paragraph | `.claude/design-council.md` + `DECISIONS.md` (check what was already decided). **Ask before convening - councils cost real money.** |

> When routing, read the child file **silently** before responding. Do not announce that you are reading it.

---

## Design decisions go to a council, never the code

This rule is in force every session. It changes how design forks get
answered. It does not change who writes the code, you still type it
yourself.

What a subagent is. A subagent is a second Claude session started from
inside the current one. It has its own context, the pile of text a model
can see at one moment. A subagent's context starts empty except for the
instructions it is given, so it cannot see the other subagents' reasoning
and cannot drift toward it. It works, then returns one written report. Each
can be given a different model (Opus, Sonnet, Haiku). Without the separate
contexts, "here are three approaches" is one mind producing three
variations of the same instinct, which is not a second opinion at all.

When to convene it. Only at a genuine fork in the road, a decision that
will still be shaping the site weeks later and is expensive to reverse.
Whether the translation engine caches per record or re-translates on read.
Whether translation work moves out of the Go process into its own worker
service or stays in-process behind `internal/translation/`. The Postgres
schema shape for a new bilingual content type, once a migration in
`backend/migrations/` has shipped and a rollback means another migration.
Model routing and failover if a second provider is ever added back
alongside Gemini. Whether a new surface is a React Server Component tree or
a client island, when that choice locks in how the data is fetched.
Anything that would earn a DECISIONS.md paragraph.

When not to. Never for writing code. Never for small reversible choices
such as a field type in `internal/model/types.go`, a handler name, or a
Tailwind token, answer those directly. Six agents each start cold and
re-read `docs/agents/*.md` and the Go or Next.js source before they can say
anything, so a council costs roughly six times the reading of a normal
answer. That is worth spending on a decision that shapes the site for
months and worthless on one that lives for eight minutes.

Note on naming. This repo already has a file called verifier.md under
.cursor/agents/, a different, unrelated agent that checks finished work
against acceptance criteria. The design council's verifier lives under
.claude/agents/ and does something else entirely, adversarial testing of
proposals before any code is written. Same filename, different directory,
different job, don't conflate them.

The shape.
1. Three proposers. Each gets the same problem statement and the same
   forces, in its own context, and returns one approach with its
   trade-offs. They are told to commit to a position rather than survey
   options.
2. Verifier A reads all three and checks each against the actual codebase,
   does it hold up under real production load, does it contradict a
   decision already in DECISIONS.md, does it assume a library or service
   this project does not have.
3. Verifier B audits Verifier A's report, not the proposals. Its job is to
   catch the failure where a reviewer waves everything through, invents a
   flaw that is not there, or quietly favors the most elaborate option.
4. The chairman synthesizes. It may pick one proposal, or combine two, and
   it must state plainly what was rejected and where that option breaks.

The output is prose, not files. The chairman produces a DECISIONS.md
paragraph, what was chosen, what was rejected, why, plus a plain-language
explanation of the fork for you. It never produces application code or a
diff. A finished feature handed over by six agents is code that appeared
without understanding, which is already a failed turn.

Ask before convening. Name the fork in one line, say a council would help,
and wait for a yes. Councils cost real money and you decide when to spend
it.

Why this shape. The proposers exist because a single answer hides the fact
that a choice was even made. Verifier A exists because a confident wrong
answer reads exactly like a confident right one. Verifier B exists because
a lone reviewer tends to agree with whatever it just read. The chairman
exists because five reports is not a decision, and what goes in
DECISIONS.md has to be one paragraph you can say out loud.

Full step-by-step process lives in .claude/design-council.md. One copy of
the process, kept in one file, so it cannot drift out of sync with this
section the way it did in another project.

---

## Feature development workflow

Follow these steps **in order** every time you build a new backend feature or endpoint.
Never skip a step, never do them out of order.

### Step 1 - Write the test first (TDD)
File: `backend/internal/handler/<feature>_test.go`

Write a mock of the service interface and HTTP tests for every case:
success, missing fields, invalid input, service error. The code will not
compile yet - that is expected and correct.

```go
// Example: reactions_test.go
type mockReactionService struct { ... }
func TestReactionHandler_Upsert_success(t *testing.T) { ... }
func TestReactionHandler_Upsert_missingFields(t *testing.T) { ... }
```

### Step 2 - Define the model / types
File: `backend/internal/model/types.go`

Add any new structs the feature needs - domain objects, request shapes,
response shapes. Think of this as declaring what the data looks like before
writing any logic.

```go
// Example: new response type
type ReactionSummary struct {
    Counts     []ReactionCount `json:"counts"`
    MyReaction *string         `json:"my_reaction"`
}
```

### Step 3 - Write the repository function
File: `backend/internal/repository/<feature>.go`

Write the raw SQL query. No business logic here - just take inputs, run a
query against the DB, return rows or an error. Use `pgx.ErrNoRows` for
not-found cases; do not let pgx errors leak upward as-is.

```go
// Example
func (r *ReactionRepository) GetMyReaction(ctx context.Context, postID, fingerprint string) (*string, error) {
    // SELECT ... WHERE post_id = $1 AND fingerprint = $2
}
```

### Step 4 - Write the service function
File: `backend/internal/service/<feature>.go`

Call the repository function. This is where business logic lives - rate
limiting, combining multiple repo calls, enforcing rules that go beyond a
single query. For simple pass-throughs it may just delegate, but the layer
must always exist so logic has a home when it grows.

```go
func (s *ReactionService) GetMyReaction(ctx context.Context, postID, fingerprint string) (*string, error) {
    return s.repo.GetMyReaction(ctx, postID, fingerprint)
}
```

Also add the new method to the **service interface** declared at the top of
`handler/<feature>.go` - the handler depends on the interface, not the
concrete struct. This is what lets tests swap in a mock.

### Step 5 - Write the handler function
File: `backend/internal/handler/<feature>.go`

Parse and validate the HTTP request, call the service, write the response.
Three responsibilities only - no SQL, no business logic.

```go
func (h *ReactionHandler) GetCounts(w http.ResponseWriter, r *http.Request) {
    // 1. Parse inputs (URL params, query params, body)
    // 2. Validate (missing fields, invalid values) → 400 on failure
    // 3. Call service → 500 on error
    // 4. Write JSON response with correct status code
}
```

### Step 6 - Register the route
File: `backend/cmd/server/main.go`

Wire the handler method to a URL path and HTTP method inside the chi router.
Public endpoints go outside the `RequireAdmin` group. Admin-only endpoints
go inside it.

```go
// Public
r.Get("/reactions/{post_id}", reactionHandler.GetCounts)

// Admin only
r.Group(func(r chi.Router) {
    r.Use(appMiddleware.RequireAdmin(adminRepo, jwksCache))
    r.Post("/posts", postHandler.Create)
})
```

This is the step that makes the endpoint callable from the outside world.
Without it, the handler exists but nothing routes HTTP traffic to it.

### Step 7 - Build the UI
Files: `frontend/components/features/<domain>/` or `frontend/app/`

- Use `apiGet` / `apiPostAnon` / `apiDeleteAnon` from `lib/api.ts` - never
  call Supabase directly for data that goes through the backend.
- Add `"use client"` only when the component needs `useState`, `useEffect`,
  event handlers, or browser APIs.
- Keep components in `components/ui/` if they have no business logic, or
  `components/features/` if they do.

### Step 8 - Update the docs
Do this in the same commit, not as an afterthought.

| What changed | Update this file |
|---|---|
| New or changed endpoint | `docs/api.md` + route table in `docs/agents/backend.md` |
| New or changed component | `docs/components.md` + folder list in `docs/agents/frontend.md` |
| Non-obvious bug fixed | `docs/agents/known-quirks.md` + routing rule in `AGENTS.md` |
| New model type | Models section of `docs/api.md` and `docs/agents/backend.md` |

---

## Scratchpad rule
For any feature that touches more than 2 files, create `docs/scratchpad.md` and write a **phased implementation plan** before writing any code. Wait for approval before executing.

### Phase structure
Order phases by dependency - each phase must be complete before the next can start:

| Phase | Covers |
|---|---|
| 1. Database | Schema migrations - everything else depends on the column/table existing |
| 2. Backend | Model types → repository queries → handler logic → route registration |
| 3. Frontend form | TypeScript types → API lib payloads → input UI (modals, forms) |
| 4. Display + export | Read-only rendering, strip/list views, export behaviour, auth gates |

### Per-phase table format
Each phase gets a table with three columns:

| File | Change | Why |
|---|---|---|
| `path/to/file` | What specifically changes - field name, method signature, query | The bigger-picture reason: what it enables, what it protects, why this layer owns it |

### After the tables
- **End-to-end flow** - short step-by-step diagram showing data moving from admin input → DB → API → public view → export
- **Security callouts** - any auth gates added, any gaps closed or introduced
- **Scope estimate** - rough time per phase so nothing is a surprise

## TDD rule
Do not write implementation code until you have written the unit test for it first. Tests live in `_test.go` files (Go) or `__tests__/` (Next.js).

## Self-documentation rule
When a non-obvious bug is solved, add it to `docs/agents/known-quirks.md` and add a routing rule in this file.

When updating/adding/developing any features/components/functions/layers, update the corresponding .md file along the way.

## API documentation rule
Every new or changed REST endpoint **must** be documented in `docs/api.md` in the same PR/commit:
- Add the route, method, query params, request body, and response shape.
- Add or update any model types in the Models section.
- Update the route table in `docs/agents/backend.md`.

## Component documentation rule
Every new or changed frontend component **must** be documented in `docs/components.md` in the same PR/commit:
- Add the component name, props table, client/server designation, and a brief data-flow description.
- Update the folder structure in `docs/agents/frontend.md` if the file is new.