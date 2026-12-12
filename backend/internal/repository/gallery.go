package repository

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/thienduchuutran/church-website/backend/internal/model"
)

type GalleryRepository struct {
	pool *pgxpool.Pool
}

func NewGalleryRepository(pool *pgxpool.Pool) *GalleryRepository {
	return &GalleryRepository{pool: pool}
}

// InsertPostImage adds an image record linked to a post.
func (r *GalleryRepository) InsertPostImage(ctx context.Context, img *model.PostImage) error {
	return r.pool.QueryRow(ctx,
		`INSERT INTO post_images
			(post_id, storage_key, display_order, width, height, display_key, thumb_key, placeholder)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		RETURNING id`,
		img.PostID, img.StorageKey, img.DisplayOrder,
		img.Width, img.Height, img.DisplayKey, img.ThumbKey, img.Placeholder,
	).Scan(&img.ID)
}

// GetImagesByPostIDs batch-loads images for a set of post ids and groups them by post_id.
// One query covers both the list endpoint (many posts) and the get endpoint
// (one post called with a length-1 slice), so we do not keep a separate
// single-post variant - that path was removed when this function landed.
// Returns an empty map (not nil) when no ids are supplied so callers can skip a nil-check.
//
// The tie-breaker is id, NOT created_at. Production's post_images table dates
// from the Supabase era (000001 was baselined there, never run), and ordering
// by created_at made this whole query fail there: every post lost its images
// on 2026-12-12 until this was changed. Only read columns that this code or a
// migration with `if not exists` is known to have on production. See known-quirks.
func (r *GalleryRepository) GetImagesByPostIDs(ctx context.Context, postIDs []string) (map[string][]model.PostImage, error) {
	out := make(map[string][]model.PostImage)
	if len(postIDs) == 0 {
		return out, nil
	}

	rows, err := r.pool.Query(ctx,
		`SELECT id, post_id, storage_key, display_order,
			width, height, display_key, thumb_key, placeholder
		FROM post_images WHERE post_id = ANY($1)
		ORDER BY post_id, display_order, id`,
		postIDs,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var img model.PostImage
		if err := rows.Scan(
			&img.ID, &img.PostID, &img.StorageKey, &img.DisplayOrder,
			&img.Width, &img.Height, &img.DisplayKey, &img.ThumbKey, &img.Placeholder,
		); err != nil {
			return nil, err
		}
		out[img.PostID] = append(out[img.PostID], img)
	}
	return out, rows.Err()
}

// GetMaxDisplayOrder returns the highest display_order value for a post,
// or 0 if the post has no images. Used to assign the next display order
// when adding images sequentially.
func (r *GalleryRepository) GetMaxDisplayOrder(ctx context.Context, postID string) (int, error) {
	var maxOrder int
	err := r.pool.QueryRow(ctx,
		`SELECT COALESCE(MAX(display_order), 0) FROM post_images WHERE post_id = $1`,
		postID,
	).Scan(&maxOrder)
	return maxOrder, err
}

// InsertPending records a set of upload addresses handed to the browser, so an
// upload that is never confirmed can be found and its files deleted. It only
// inserts when postID is a gallery album, because direct uploads (public files
// with copies) are a gallery feature, and returns model.ErrNotFound otherwise.
func (r *GalleryRepository) InsertPending(ctx context.Context, baseKey, postID string) error {
	tag, err := r.pool.Exec(ctx,
		`INSERT INTO pending_uploads (base_key, post_id)
		SELECT $1, id FROM posts WHERE id::text = $2 AND type = 'gallery_album'`,
		baseKey, postID,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return model.ErrNotFound
	}
	return nil
}

// PendingExists reports whether this album was handed this upload, which is
// how confirm refuses keys it never issued.
func (r *GalleryRepository) PendingExists(ctx context.Context, baseKey, postID string) (bool, error) {
	var exists bool
	err := r.pool.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM pending_uploads WHERE base_key = $1 AND post_id::text = $2)`,
		baseKey, postID,
	).Scan(&exists)
	return exists, err
}

// DeletePending removes pending rows once their upload is confirmed, refused or swept.
func (r *GalleryRepository) DeletePending(ctx context.Context, baseKeys []string) error {
	_, err := r.pool.Exec(ctx, `DELETE FROM pending_uploads WHERE base_key = ANY($1)`, baseKeys)
	return err
}

// StalePending lists uploads started before the cutoff that were never confirmed.
func (r *GalleryRepository) StalePending(ctx context.Context, before time.Time) ([]string, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT base_key FROM pending_uploads WHERE created_at < $1 ORDER BY created_at`,
		before,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var keys []string
	for rows.Next() {
		var k string
		if err := rows.Scan(&k); err != nil {
			return nil, err
		}
		keys = append(keys, k)
	}
	return keys, rows.Err()
}

// GetImage loads one photo of one album. Asking by album as well as by id means
// a request for album A can never reach a photo of album B. Returns
// model.ErrNotFound when there is no such photo in that album.
func (r *GalleryRepository) GetImage(ctx context.Context, postID, imageID string) (*model.PostImage, error) {
	var img model.PostImage
	err := r.pool.QueryRow(ctx,
		`SELECT id, post_id, storage_key, display_order,
			width, height, display_key, thumb_key, placeholder
		FROM post_images WHERE id::text = $1 AND post_id::text = $2`,
		imageID, postID,
	).Scan(
		&img.ID, &img.PostID, &img.StorageKey, &img.DisplayOrder,
		&img.Width, &img.Height, &img.DisplayKey, &img.ThumbKey, &img.Placeholder,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, model.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &img, nil
}

// DeleteImage removes one photo row. Its files are deleted by the service.
func (r *GalleryRepository) DeleteImage(ctx context.Context, imageID string) error {
	_, err := r.pool.Exec(ctx, `DELETE FROM post_images WHERE id::text = $1`, imageID)
	return err
}
