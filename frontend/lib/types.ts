export type PostType =
  | 'event'
  | 'announcement'
  | 'bible_study'
  | 'playlist'
  | 'gallery_album'

export interface Tag {
  id: string
  name: string
  created_at: string
}

export interface Post {
  id: string
  type: PostType
  title: string
  body: string | null
  event_date: string | null
  external_link: string | null
  admin_id: string | null
  created_at: string
  updated_at: string
  // Timestamp set when an admin manually moves an event into the "Past" section,
  // null otherwise. Combined with event_date by lib/events.ts to decide whether
  // an event is Upcoming or Past. Always present (sent as null, not omitted).
  archived_at: string | null
  // Backend fills `images` from a join on post_images and presigns each storage_url
  // on the fly. The field is omitted (not empty array) when the post has no images.
  images?: PostImage[]
  // Backend populates tags only for gallery_album posts
  tags?: Tag[]
  // True when this response is in a non-English locale AND at least one
  // served field (title or body) came from an unapproved AI translation.
  // Omitted on English responses (the backend uses Go's omitempty). The
  // MachineTranslatedBadge component reads this to decide whether to render.
  machine_translated?: boolean
}

export interface PostImage {
  id: string
  post_id: string
  storage_key: string
  // The original file. Permanent and public for gallery albums, a short-lived
  // presigned URL (about 1h) for every other post type, so never store it.
  storage_url: string
  display_order: number
  // Gallery photos uploaded or backfilled after migration 000024 also have
  // smaller copies (gallery plan, Phase 2). Older rows have none of these, and
  // every reader falls back to storage_url.
  //   display_url  2,048 px on the long side: viewer, Recent moments, post cards
  //   thumb_url    640 px on the short side: album covers
  //   width/height the DISPLAY COPY's size after rotation (lib/album-slides.ts)
  //   placeholder  "#rrggbb" shown behind a tile while its thumbnail loads
  display_url?: string | null
  thumb_url?: string | null
  width?: number | null
  height?: number | null
  placeholder?: string | null
}

export interface ReactionCount {
  emoji: string
  count: number
}

export interface HeroVideo {
  id: string
  file_name: string
  file_size: number | null
  content_type: string | null
  uploaded_by: string | null
  is_active: boolean
  is_visible: boolean
  created_at: string
  // Short-lived presigned S3 URL. Omitted when no S3 creds are configured (dev).
  video_url?: string
}

export interface Admin {
  id: string
  email: string
  display_name: string | null
  created_at: string
}
