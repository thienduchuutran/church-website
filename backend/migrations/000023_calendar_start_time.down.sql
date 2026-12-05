-- Inverse of 000023_calendar_start_time.up.sql. Nothing else references the
-- column, so dropping it is a clean rollback (the times typed since are lost).
alter table calendar_events
  drop column if exists start_time;
