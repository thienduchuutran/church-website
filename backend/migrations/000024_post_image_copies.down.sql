-- Inverse of 000024_post_image_copies.up.sql. Rolling back loses the copies'
-- keys and sizes (the files stay in R2 until the orphan cleanup removes them),
-- and the site falls back to serving originals.
drop table if exists pending_uploads;

alter table post_images
  drop column if exists placeholder,
  drop column if exists thumb_key,
  drop column if exists display_key,
  drop column if exists height,
  drop column if exists width;
