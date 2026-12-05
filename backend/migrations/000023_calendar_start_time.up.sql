-- 000023_calendar_start_time.up.sql
-- Calendar events gain an optional start time. NULL means "all day", which is
-- what every event was before this migration, so no row needs a backfill.
--
-- `time` (no zone) rather than `timestamptz`, deliberately. `date` beside it is
-- already a plain calendar date with no zone, and a start time is the same kind
-- of fact: "7:00 PM in Saugus". The church is in one place, so the zone is
-- implicit (America/New_York). Storing a zone would invite the UTC slip where a
-- 9 PM Thursday event is filed as 2 AM Friday. Anything that talks to the
-- outside world in UTC - an .ics importer, a phone feed - converts at its own
-- edge, not here.
--
-- Idempotent (`if not exists`) because production has drifted from local
-- before - see "column ... does not exist" in docs/agents/known-quirks.md.
alter table calendar_events
  add column if not exists start_time time;

comment on column calendar_events.start_time is
  'Local wall-clock start time in America/New_York. NULL = all day. Copied to every occurrence of a recurring series. See migration 000023.';
