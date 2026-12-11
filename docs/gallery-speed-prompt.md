Goal: make the public gallery fast on phones. Today, tapping an album downloads every photo in it at full size before the viewer opens. Fix it in two phases. Phase 1 ships first and on its own. Phase 2 needs a plan I approve before any code.

Follow AGENTS.md: read docs/agents/frontend.md, backend.md, database.md and known-quirks.md before scanning code, follow the TDD, scratchpad and doc-update rules, and write the docs in plain language. Verify every fact below against the code before relying on it. Treat it as a map, not as truth.

## What is already known (check it)

1. AlbumViewer.tsx waits for every image in the album to load (a Promise.all over new Image() probes) only to read its width and height, then opens PhotoSwipe. PhotoSwipe needs width and height up front, and by default loads only 1 slide before and 2 after the current one, so the probe works against the library. Its built-in button labels are English only.
2. The same file injects PhotoSwipe's CSS from cdn.jsdelivr.net at open time. The CSS ships in the installed photoswipe package.
3. AlbumGrid.tsx renders each cover (images[0]) as a plain <img> of the full original, with no loading="lazy". Empty albums are shown too.
4. post_images stores only storage_key and display_order. display_order is MAX+1 when each upload finishes, so order and the cover depend on which upload finishes first.
5. BulkUploader.tsx: 10 MB cap, files that are too big or the wrong type are dropped silently (a bare `continue`), up to 5 uploads run at once, previews are the full originals (createObjectURL), the login token is read once for the whole batch, fetch gives no upload progress, the percent and Retry only show on hover (group-hover), and there is a beforeunload leave-page warning. The accepted types list starts with image/jpeg, which makes iPhone Safari convert HEIC photos to JPEG before handing them over. Keep that list as it is. Files go browser -> Render -> R2, and gallery.go caps the body at 10 MB.
6. RecentMoments.tsx and PostCard.tsx use next/image (Vercel Image Optimization), which refuses sources over 8,192 px per side.
7. Gallery URLs are built at read time from R2_PUBLIC_URL + storage_key. Keys contain a nanosecond timestamp, so a key never points at different bytes. No Cache-Control is set on uploaded objects.
8. Editor body images (/api/v1/uploads/image, keys under images/body/) bake the R2_PUBLIC_URL address into saved post HTML and are not in post_images. Never break those URLs.
9. Deleting an album does not delete its files from R2. There is no way to remove a single photo.
10. The backend CORS middleware allows only the exact origins in FRONTEND_ORIGIN, so a Vercel branch preview gets blocked and shows an empty gallery.

What production looks like today: 6 albums, 64 photos, 137 MB in total. The largest album has 33 photos, and 2 albums have no photos. Over 90% of the bucket (about 1.7 GB in five folders) belongs to no public album, including 2,629 PNGs uploaded within two minutes on 17 May 2026 that look like a test batch.

Verified limits that decide the design:
- Render free/starter instance: 512 MB RAM. Go's image/jpeg decodes the whole image (width x height x 4 bytes, so a 200 MP photo is about 800 MB).
- iOS Safari: canvas area max 16,777,216 px, and a tab that runs out of memory reloads, so no error message can be shown after the fact.
- Safari (iOS and Mac) cannot encode WebP from a canvas. It silently returns a much larger PNG. Use JPEG for every copy.
- Browser uploads to R2 with presigned URLs need a CORS policy on the bucket. Every header the browser sends on the PUT must be listed in it.

## Phase 1: viewer and grid (frontend only, no schema change, upload cap stays 10 MB)

1. AlbumViewer opens PhotoSwipe immediately on tap, using the tapped cover (already cached, same URL) as the first slide's placeholder (msrc).
2. Until stored dimensions exist, give slides a placeholder size, and when a slide's image loads, set its real width/height and refresh that slide (check PhotoSwipe 5's loadComplete event and refreshSlideContent in node_modules/photoswipe/dist). No stretched frame while the size is wrong. Use stored width/height directly once Phase 2 provides them.
3. Import photoswipe/style.css instead of the CDN link.
4. Covers: loading="lazy" and decoding="async". Hide albums with no photos from the public grid.
5. Translate PhotoSwipe's built-in labels (close, zoom, next, previous, counter) with next-intl, English and Vietnamese.
6. Tests first: put the slide-sizing logic in a small pure helper and write its tests in __tests__ before the component change. Add a known-quirks.md entry and a routing row in AGENTS.md.
7. Measure at a 390 x 844 viewport with a local test album of at least 50 images (production's largest has 33): time from tap to first visible slide, and image requests at open, before and after.
8. When the tests pass and the measurements look right, push straight to master (no branch preview). Tell me the commit so I can check the live gallery on my phone, and how to revert it if something looks wrong.
9. In docs/progress.md, list what stays broken after Phase 1 alone: covers and viewer still load originals, and any photo over 8,192 px still breaks Recent moments and post cards.

## Phase 2: smaller copies at upload

Ask me first whether to convene the design council on two forks: where resizing happens, and whether originals are kept. My instinct going in is below (browser resizing, keep originals). Give the council that instinct as the starting position to test, not as settled. If I say yes, the council runs before the detailed plan and its decision feeds it. Then write the plan in docs/scratchpad.md with the phase tables AGENTS.md describes, and wait for my approval.

My instinct going in:
1. Resizing happens in the browser. Two JPEG copies per photo: a thumbnail at 640 px on its short side (covers are square crops) and a display copy at 2,048 px on its long side, used by the viewer, Recent moments and post cards. The stored width and height describe the display copy after rotation. The canvas re-encode removes location data from the copies.
2. Keep the original and add a "Download original" button in the viewer. Before upload, remove only the GPS part of the original's EXIF without re-encoding. Keep the rotation tag and the date taken, or portrait originals turn sideways.
3. New upload cap: 100 MB per file, plus a pixel limit read from the file header before the photo is opened: about 50 MP on phones and tablets (a 48 MP iPhone photo must pass) and about 250 MP on desktops. Over the limit means a message naming the file. On a phone it says the photo is too large for a phone and can be uploaded from a computer (for example a 200 MP Samsung photo). Never open the photo first. Test the phone number on a real iPhone and adjust.
4. HEIC: iPhone Safari already converts to JPEG because of the accepted types list. A .heic file from a desktop browser gets a clear message saying to convert to JPEG.

Decisions already made (argue only if you find a real problem):
1. Every skipped or rejected file gets a message with the reason (too big, too many pixels, wrong type, decode failed).
2. Keep the leave-page warning and Retry. On touch screens, show the percent and Retry without hover.
3. On phones, resize one photo at a time and preview with the thumbnail, never the original. Uploads of finished copies can still run in parallel.
4. Request each file's upload address just before that file starts, and read the login token fresh for each file, so a long batch never runs on an expired token or address.
5. display_order follows the order the admin selected the files, decided before upload starts. The first selected photo is the cover.
6. Add "Add photos" to an existing album (also how an interrupted upload gets finished), and a way to remove a single photo.

The plan must also cover:
1. Migration: nullable width, height, thumb_key, display_key, the original's key (reuse storage_key or add original_key, explain which) and a tiny placeholder (pick BlurHash or a dominant color, with reasons). Old rows keep working with nulls.
2. Direct upload to R2: an admin-only endpoint issues presigned PUT URLs only after checking the declared size, type and pixel count. The signed URL pins Content-Type, uploads use XMLHttpRequest for real progress, and a Cache-Control value is set on each object (pick a max-age that fits point 4 below). A confirm step runs HeadObject to check the object exists and its size and type match, and deletes it and refuses otherwise. A photo row is created only when both copies exist, so an oversized original is never served by itself.
3. Cleanup of abandoned uploads (presigned but never confirmed). Propose a mechanism.
4. Removing a photo or deleting an album deletes all its files in R2 (original, display, thumbnail). Say how a removed photo is cleared from Cloudflare's cache (purge by URL from the delete flow, or a manual step) and how long visitors' browsers may keep it, given the Cache-Control chosen in point 2.
5. Orphan cleanup script: decides from the database, never from the public site. Keys in use = post_images keys + hero video keys + every image URL found in post body HTML (images/body/ keys are only referenced there). It lists first (dry run with counts and sizes per folder), and deletes only after I confirm.
6. Bucket CORS policy as a written manual step for me, exact JSON: AllowedOrigins https://vgomne.org (plus www if it serves the site, and the fallback Vercel address), AllowedMethods PUT and GET (GET lets the browser backfill read existing photos), AllowedHeaders Content-Type and Cache-Control, ExposeHeaders ETag. For testing, say to add http://localhost:3000 and the branch preview address, and to remove them afterward.
7. Read path: the API returns width, height, thumb URL, display URL and original URL. Fall back to the original only for old rows that have not been backfilled.
8. Backfill of the existing 64 photos: a button on an admin page that runs the same browser resize code on each existing photo (run it from a computer). No Go command and no temporary write key. Take a fresh database backup before running it. Safe to re-run.
9. Release order, each step shipping backend first, then frontend: migration and read path, then the new upload path, then the backfill, then raise the cap to 100 MB last. Until the backfill is done, the cap stays at 10 MB. Keep the old Render gallery upload route at 10 MB until the new path is proven in production, then retire it. Editor body images keep their current 10 MB route through Render.
10. photos.vgomne.org as a manual setup step for me: connect the domain to the bucket in Cloudflare (vgomne.org's DNS is already on Cloudflare, so confirm it is in the same account as the bucket), add a cache rule for it, then switch in this order: domain live, then frontend deployed with photos.vgomne.org in images.remotePatterns, then R2_PUBLIC_URL changed on Render. Keep pub-*.r2.dev in remotePatterns and leave the r2.dev address enabled, because old post HTML still points there.
11. Storage cost at 100 MB originals, with real numbers: R2 is free up to 10 GB, then $0.015 per GB-month.
12. Note in DECISIONS.md that leaving R2 later means recreating the bucket CORS policy and the photos.vgomne.org domain at the new provider.
13. Keep a known-gaps list in docs/progress.md and close each gap only when its fix ships.

Finish each phase by updating docs/api.md, docs/components.md, docs/agents/*.md, docs/progress.md, known-quirks.md, and DECISIONS.md for the Phase 2 choices, in the same commit as the code.