package service

import (
	"context"
	"errors"
	"fmt"
	"log"
	"mime/multipart"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/thienduchuutran/church-website/backend/internal/model"
)

// ImageStore is the subset of storage.S3Client this service needs.
// Defining our own interface here (rather than importing storage.S3Client
// directly) means this service stays decoupled from the storage package.
// A future test could swap in a fake ImageStore without touching S3 at all.
type ImageStore interface {
	UploadFile(ctx context.Context, file multipart.File, key, contentType string) error
	DeleteFile(ctx context.Context, key string) error
	// The four below serve the direct-upload flow (gallery Phase 2).
	PresignPut(ctx context.Context, key, contentType, cacheControl string, expiry time.Duration) (string, error)
	Head(ctx context.Context, key string) (size int64, contentType string, found bool, err error)
	DeleteMany(ctx context.Context, keys []string) error
	PublicURL(key string) string
}

// GalleryRepository is the subset of repository.GalleryRepository this service needs.
type GalleryRepository interface {
	InsertPostImage(ctx context.Context, img *model.PostImage) error
	GetMaxDisplayOrder(ctx context.Context, postID string) (int, error)
	InsertPending(ctx context.Context, baseKey, postID string) error
	PendingExists(ctx context.Context, baseKey, postID string) (bool, error)
	DeletePending(ctx context.Context, baseKeys []string) error
	StalePending(ctx context.Context, before time.Time) ([]string, error)
	GetImage(ctx context.Context, postID, imageID string) (*model.PostImage, error)
	DeleteImage(ctx context.Context, imageID string) error
}

// CachePurger clears URLs from a CDN cache (Cloudflare, once photos are served
// from photos.vgomne.org). Optional: without one, removals are only logged.
type CachePurger interface {
	Purge(ctx context.Context, urls []string) error
}

type GalleryService struct {
	store            ImageStore
	repo             GalleryRepository
	purger           CachePurger
	maxOriginalBytes int64
}

func NewGalleryService(store ImageStore, repo GalleryRepository) *GalleryService {
	return &GalleryService{store: store, repo: repo, maxOriginalBytes: defaultMaxOriginalBytes}
}

// SetPurger wires the CDN cache purger. A separate setter, like SetTagRepository
// on PostService, because it is optional: it only exists once Cloudflare sits in
// front of the photos.
func (s *GalleryService) SetPurger(p CachePurger) { s.purger = p }

// SetMaxOriginalBytes sets the per-photo upload cap (GALLERY_MAX_BYTES). It is a
// setting rather than a constant because the plan raises it from 10 MB to
// 100 MB as the very last release step, after the backfill.
func (s *GalleryService) SetMaxOriginalBytes(n int64) {
	if n > 0 {
		s.maxOriginalBytes = n
	}
}

// Rules for the direct-upload flow. The browser checks the same limits so it
// can explain a refusal before uploading anything; these are the ones that
// count, because a browser can be made to send anything.
const (
	defaultMaxOriginalBytes = 10 << 20 // raised to 100 MB in the last release step
	maxOriginalPixels       = 250_000_000
	maxCopyBytes            = 10 << 20
	maxDisplayEdge          = 2560 // copies are made at 2,048 px; leave headroom
	presignPutTTL           = 15 * time.Minute

	// galleryCacheControl is stored on every gallery object. One week, not a
	// year: a removed photo can live on in a visitor's browser cache this long.
	galleryCacheControl = "public, max-age=604800"
	copyContentType     = "image/jpeg"
)

var (
	// ErrInvalidUpload means a declared upload breaks a rule (type, size,
	// pixels, a key outside the album). The wrapped message says which.
	ErrInvalidUpload = errors.New("invalid upload")
	// ErrUploadMismatch means R2 does not hold what the browser declared.
	ErrUploadMismatch = errors.New("uploaded files do not match")

	placeholderPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

	originalExtensions = map[string]string{
		"image/jpeg": ".jpg",
		"image/png":  ".png",
		"image/webp": ".webp",
		"image/gif":  ".gif",
	}
)

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidUpload, fmt.Sprintf(format, args...))
}

// albumPrefix is the folder every file of one album lives in. Confirm refuses
// any key outside it, so one album can never claim another album's files.
func albumPrefix(postID string) string { return "images/posts/" + postID + "/" }

// copyKeys derives the three object keys of one photo from its base key.
func copyKeys(baseKey, contentType string) (original, display, thumb string) {
	return baseKey + originalExtensions[contentType], baseKey + ".display.jpg", baseKey + ".thumb.jpg"
}

// PresignImage checks one declared photo against every rule, records it as a
// pending upload, and returns three short-lived PUT addresses (original,
// display copy, thumbnail) so the browser can upload straight to R2 without
// the files passing through this server.
func (s *GalleryService) PresignImage(ctx context.Context, postID string, req model.PresignImageRequest) (*model.PresignImageResponse, error) {
	if _, ok := originalExtensions[req.ContentType]; !ok {
		return nil, invalid("%q is not a supported photo type (use JPEG, PNG, WebP or GIF)", req.ContentType)
	}
	if req.OriginalBytes <= 0 || req.OriginalBytes > s.maxOriginalBytes {
		return nil, invalid("the photo must be between 1 byte and %d MB", s.maxOriginalBytes>>20)
	}
	if req.OriginalWidth <= 0 || req.OriginalHeight <= 0 {
		return nil, invalid("the photo's width and height are missing")
	}
	if int64(req.OriginalWidth)*int64(req.OriginalHeight) > maxOriginalPixels {
		return nil, invalid("the photo has more than %d megapixels", maxOriginalPixels/1_000_000)
	}
	if req.DisplayBytes <= 0 || req.DisplayBytes > maxCopyBytes || req.ThumbBytes <= 0 || req.ThumbBytes > maxCopyBytes {
		return nil, invalid("the smaller copies must be between 1 byte and %d MB", maxCopyBytes>>20)
	}

	baseKey := fmt.Sprintf("%s%d", albumPrefix(postID), time.Now().UnixNano())
	originalKey, displayKey, thumbKey := copyKeys(baseKey, req.ContentType)

	original, err := s.target(ctx, originalKey, req.ContentType)
	if err != nil {
		return nil, err
	}
	display, err := s.target(ctx, displayKey, copyContentType)
	if err != nil {
		return nil, err
	}
	thumb, err := s.target(ctx, thumbKey, copyContentType)
	if err != nil {
		return nil, err
	}

	// Recorded last, so a failed presign leaves nothing behind to sweep.
	if err := s.repo.InsertPending(ctx, baseKey, postID); err != nil {
		if errors.Is(err, model.ErrNotFound) {
			return nil, err // not a gallery album: the handler answers 404
		}
		return nil, fmt.Errorf("record pending upload: %w", err)
	}

	return &model.PresignImageResponse{
		BaseKey:   baseKey,
		Original:  original,
		Display:   display,
		Thumb:     thumb,
		ExpiresIn: int(presignPutTTL / time.Second),
	}, nil
}

// target presigns one PUT and lists the headers the browser must send with it,
// since Content-Type and Cache-Control are part of the signature.
func (s *GalleryService) target(ctx context.Context, key, contentType string) (model.UploadTarget, error) {
	url, err := s.store.PresignPut(ctx, key, contentType, galleryCacheControl, presignPutTTL)
	if err != nil {
		return model.UploadTarget{}, fmt.Errorf("presign %s: %w", key, err)
	}
	return model.UploadTarget{
		Key: key,
		URL: url,
		Headers: map[string]string{
			"Content-Type":  contentType,
			"Cache-Control": galleryCacheControl,
		},
	}, nil
}

// ConfirmImage turns a finished upload into a gallery photo. It checks with R2
// that all three files exist with the declared size and type. On any mismatch
// it deletes all three and saves nothing, so a photo row only ever exists with
// both of its copies.
func (s *GalleryService) ConfirmImage(ctx context.Context, postID string, req model.ConfirmImageRequest) (*model.PostImage, error) {
	if !strings.HasPrefix(req.BaseKey, albumPrefix(postID)) || strings.Contains(req.BaseKey, "..") {
		return nil, invalid("this upload does not belong to this album")
	}
	if _, ok := originalExtensions[req.ContentType]; !ok {
		return nil, invalid("%q is not a supported photo type", req.ContentType)
	}
	if req.Width <= 0 || req.Height <= 0 || req.Width > maxDisplayEdge || req.Height > maxDisplayEdge {
		return nil, invalid("the display copy's size is out of range")
	}
	if !placeholderPattern.MatchString(req.Placeholder) {
		return nil, invalid("the placeholder must be a #rrggbb colour")
	}
	if req.DisplayOrder < 0 {
		return nil, invalid("display order cannot be negative")
	}
	pending, err := s.repo.PendingExists(ctx, req.BaseKey, postID)
	if err != nil {
		return nil, fmt.Errorf("check pending upload: %w", err)
	}
	if !pending {
		return nil, invalid("this upload was not started here, or has expired")
	}

	originalKey, displayKey, thumbKey := copyKeys(req.BaseKey, req.ContentType)
	checks := []struct {
		key, label, contentType string
		size                    int64
	}{
		{originalKey, "original", req.ContentType, req.OriginalBytes},
		{displayKey, "display copy", copyContentType, req.DisplayBytes},
		{thumbKey, "thumbnail", copyContentType, req.ThumbBytes},
	}
	for _, c := range checks {
		size, contentType, found, err := s.store.Head(ctx, c.key)
		if err != nil {
			return nil, fmt.Errorf("check %s: %w", c.label, err)
		}
		problem := ""
		switch {
		case !found:
			problem = "is missing"
		case size != c.size:
			problem = fmt.Sprintf("is %d bytes, not the declared %d", size, c.size)
		case contentType != c.contentType:
			problem = fmt.Sprintf("is %q, not %q", contentType, c.contentType)
		}
		if problem != "" {
			s.discard(ctx, req.BaseKey, []string{originalKey, displayKey, thumbKey})
			return nil, fmt.Errorf("%w: the %s %s", ErrUploadMismatch, c.label, problem)
		}
	}

	width, height, placeholder := req.Width, req.Height, strings.ToLower(req.Placeholder)
	img := &model.PostImage{
		PostID:       postID,
		StorageKey:   originalKey,
		DisplayOrder: req.DisplayOrder,
		Width:        &width,
		Height:       &height,
		DisplayKey:   &displayKey,
		ThumbKey:     &thumbKey,
		Placeholder:  &placeholder,
	}
	if err := s.repo.InsertPostImage(ctx, img); err != nil {
		// Leave the files and the pending row: the sweep removes them in a day,
		// and the admin's Retry can confirm again in the meantime.
		return nil, fmt.Errorf("db insert: %w", err)
	}
	if err := s.repo.DeletePending(ctx, []string{req.BaseKey}); err != nil {
		// The photo is saved. A leftover pending row would let the sweep delete
		// a live photo's files, so this is worth a loud log line.
		log.Printf("ConfirmImage: photo %s saved but its pending row %s was not deleted: %v", img.ID, req.BaseKey, err)
	}

	img.StorageURL = s.store.PublicURL(originalKey)
	img.DisplayURL = s.store.PublicURL(displayKey)
	img.ThumbURL = s.store.PublicURL(thumbKey)
	return img, nil
}

// discard deletes a refused upload's files and its pending row, best effort.
func (s *GalleryService) discard(ctx context.Context, baseKey string, keys []string) {
	if err := s.store.DeleteMany(ctx, keys); err != nil {
		log.Printf("discard upload %s: delete files: %v", baseKey, err)
	}
	if err := s.repo.DeletePending(ctx, []string{baseKey}); err != nil {
		log.Printf("discard upload %s: delete pending row: %v", baseKey, err)
	}
}

// imageKeys lists every R2 file of one photo: the original and, when it has
// them, both copies.
func imageKeys(img model.PostImage) []string {
	keys := []string{img.StorageKey}
	if img.DisplayKey != nil {
		keys = append(keys, *img.DisplayKey)
	}
	if img.ThumbKey != nil {
		keys = append(keys, *img.ThumbKey)
	}
	return keys
}

// RemoveImage takes one photo down: its row first (so it disappears from the
// site at once), then its files from R2 and from the CDN cache.
func (s *GalleryService) RemoveImage(ctx context.Context, postID, imageID string) error {
	img, err := s.repo.GetImage(ctx, postID, imageID)
	if err != nil {
		return err // model.ErrNotFound passes through for a 404
	}
	if err := s.repo.DeleteImage(ctx, imageID); err != nil {
		return fmt.Errorf("delete image row: %w", err)
	}
	s.RemoveImageFiles(ctx, []model.PostImage{*img})
	return nil
}

// RemoveImageFiles deletes the R2 files of photos whose rows are already gone,
// and purges their public URLs from the CDN. Best effort and logged: a file
// left behind costs pennies and is found later by the orphan cleanup, while
// failing the request would leave the admin unsure the photo was removed.
// PostService.Delete calls it when an album is deleted.
func (s *GalleryService) RemoveImageFiles(ctx context.Context, imgs []model.PostImage) {
	var keys []string
	for _, img := range imgs {
		keys = append(keys, imageKeys(img)...)
	}
	if len(keys) == 0 {
		return
	}
	if err := s.store.DeleteMany(ctx, keys); err != nil {
		log.Printf("RemoveImageFiles: delete %d files: %v", len(keys), err)
	}
	urls := make([]string, 0, len(keys))
	for _, k := range keys {
		if u := s.store.PublicURL(k); u != "" {
			urls = append(urls, u)
		}
	}
	if s.purger == nil {
		log.Printf("RemoveImageFiles: no CDN purger configured, %d URLs may stay cached until they expire", len(urls))
		return
	}
	if err := s.purger.Purge(ctx, urls); err != nil {
		log.Printf("RemoveImageFiles: purge %d URLs: %v", len(urls), err)
	}
}

// SweepAbandoned deletes uploads that were presigned but never confirmed (a tab
// closed mid-batch) once they are older than maxAge, so they stop costing
// storage. The original's type is not recorded, so every possible original
// extension is deleted; deleting a key that does not exist is harmless.
func (s *GalleryService) SweepAbandoned(ctx context.Context, maxAge time.Duration) (int, error) {
	stale, err := s.repo.StalePending(ctx, time.Now().Add(-maxAge))
	if err != nil {
		return 0, fmt.Errorf("list stale uploads: %w", err)
	}
	if len(stale) == 0 {
		return 0, nil
	}
	var keys []string
	for _, base := range stale {
		for _, ext := range []string{".jpg", ".png", ".webp", ".gif"} {
			keys = append(keys, base+ext)
		}
		keys = append(keys, base+".display.jpg", base+".thumb.jpg")
	}
	if err := s.store.DeleteMany(ctx, keys); err != nil {
		return 0, fmt.Errorf("delete abandoned files: %w", err)
	}
	if err := s.repo.DeletePending(ctx, stale); err != nil {
		return 0, fmt.Errorf("delete stale pending rows: %w", err)
	}
	return len(stale), nil
}

// AddImageToPost uploads the file to S3 and saves its key to the database.
//
// The two-phase design (S3 first, then DB) means we could end up with a file
// in S3 that has no DB row pointing to it if the DB insert fails. We handle
// this by calling DeleteFile to clean up S3 before returning the error.
// The alternative - DB first - is worse: you'd have a DB row pointing to a
// file that doesn't exist yet, and a failed upload would leave dangling rows.
func (s *GalleryService) AddImageToPost(
	ctx context.Context,
	postID string,
	file multipart.File,
	header *multipart.FileHeader,
) (*model.PostImage, error) {
	// Build the S3 key.
	// We use only the file extension from the original filename - never the full
	// name. User-supplied filenames can contain spaces, unicode, or path
	// traversal sequences like "../../../etc/passwd". Using just the extension
	// keeps the key clean and safe while preserving the file type information.
	ext := filepath.Ext(header.Filename)
	key := fmt.Sprintf("images/posts/%s/%d%s", postID, time.Now().UnixNano(), ext)

	contentType := header.Header.Get("Content-Type")
	if err := s.store.UploadFile(ctx, file, key, contentType); err != nil {
		return nil, fmt.Errorf("s3 upload: %w", err)
	}

	maxOrder, err := s.repo.GetMaxDisplayOrder(ctx, postID)
	if err != nil {
		if cleanupErr := s.store.DeleteFile(ctx, key); cleanupErr != nil {
			log.Printf("AddImageToPost: failed to clean up s3 key %s after get max order error: %v", key, cleanupErr)
		}
		return nil, fmt.Errorf("get max display order: %w", err)
	}

	img := &model.PostImage{
		PostID:       postID,
		StorageKey:   key,
		DisplayOrder: maxOrder + 1,
	}

	if err := s.repo.InsertPostImage(ctx, img); err != nil {
		// DB insert failed after a successful S3 upload.
		// Delete the orphaned S3 object so storage stays consistent with the DB.
		// We log the cleanup result but don't return it - the original DB error
		// is what the caller needs to know about.
		if cleanupErr := s.store.DeleteFile(ctx, key); cleanupErr != nil {
			log.Printf("AddImageToPost: failed to clean up s3 key %s after db error: %v", key, cleanupErr)
		}
		return nil, fmt.Errorf("db insert: %w", err)
	}

	return img, nil
}
