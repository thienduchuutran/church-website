-- 000024_post_image_copies.up.sql
-- Gallery speed, Phase 2 (docs/scratchpad.md, 2026-12-11).
--
-- Every gallery photo gets two smaller copies made in the admin's browser at
-- upload: a display copy (2,048 px on the long side) for the viewer, Recent
-- moments and post cards, and a thumbnail (640 px on the short side) for album
-- covers. Visitors then never download an original.
--
-- storage_key keeps meaning "the original" so every existing row stays valid.
-- All new columns are nullable: the 64 photos uploaded before this migration
-- have no copies until the admin backfill runs, and the read path falls back to
-- the original while they are null.
--
-- width/height describe the DISPLAY COPY after EXIF rotation, which is what the
-- viewer draws. placeholder is a "#rrggbb" colour shown behind a tile while its
-- thumbnail loads.
--
-- Idempotent (`if not exists`) because production has drifted from local
-- before - see "column ... does not exist" in docs/agents/known-quirks.md.
alter table post_images
  add column if not exists width       int,
  add column if not exists height      int,
  add column if not exists display_key text,
  add column if not exists thumb_key   text,
  add column if not exists placeholder text;

-- pending_uploads records every set of upload addresses handed to the browser.
-- A successful confirm deletes its row. A row older than a day means the upload
-- was abandoned (tab closed mid-batch), and a cleanup ticker deletes its files
-- from R2 so they stop costing storage. base_key is the original's key without
-- its extension; the display and thumb keys derive from it.
create table if not exists pending_uploads (
  base_key   text primary key,
  post_id    uuid not null references posts(id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists pending_uploads_created_at_idx on pending_uploads(created_at);
