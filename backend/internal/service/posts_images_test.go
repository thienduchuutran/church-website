package service

import (
	"context"
	"testing"
	"time"

	"github.com/thienduchuutran/church-website/backend/internal/model"
)

// fakeImageRepo returns a fixed set of images per post id, so attachImages can
// be tested without a database.
type fakeImageRepo struct {
	byPost map[string][]model.PostImage
}

func (f *fakeImageRepo) GetImagesByPostIDs(_ context.Context, _ []string) (map[string][]model.PostImage, error) {
	return f.byPost, nil
}

// fakePublicURLs mimics storage.S3Client.PublicURL for a bucket with public access.
type fakePublicURLs struct{}

func (fakePublicURLs) PublicURL(key string) string { return "https://photos.example/" + key }

// fakePresigner mimics a presigner, marking its URLs so tests can tell them apart.
type fakePresigner struct{}

func (fakePresigner) PresignedURL(_ context.Context, key string, _ time.Duration) (string, error) {
	return "https://signed.example/" + key, nil
}

func strPtr(s string) *string { return &s }
func intPtr(n int) *int       { return &n }

func TestAttachImages_galleryImageWithCopies_getsCopyURLs(t *testing.T) {
	svc := &PostService{
		images: &fakeImageRepo{byPost: map[string][]model.PostImage{
			"album": {{
				ID:          "img1",
				PostID:      "album",
				StorageKey:  "images/posts/album/1.jpg",
				DisplayKey:  strPtr("images/posts/album/1.display.jpg"),
				ThumbKey:    strPtr("images/posts/album/1.thumb.jpg"),
				Width:       intPtr(2048),
				Height:      intPtr(1536),
				Placeholder: strPtr("#a0b1c2"),
			}},
		}},
		publicURLs: fakePublicURLs{},
		presigner:  fakePresigner{},
	}
	posts := []model.Post{{ID: "album", Type: model.PostTypeGalleryAlbum}}

	if err := svc.attachImages(context.Background(), posts); err != nil {
		t.Fatalf("attachImages: %v", err)
	}
	img := posts[0].Images[0]
	if img.StorageURL != "https://photos.example/images/posts/album/1.jpg" {
		t.Errorf("storage_url = %q, want the original's public URL", img.StorageURL)
	}
	if img.DisplayURL != "https://photos.example/images/posts/album/1.display.jpg" {
		t.Errorf("display_url = %q, want the display copy's public URL", img.DisplayURL)
	}
	if img.ThumbURL != "https://photos.example/images/posts/album/1.thumb.jpg" {
		t.Errorf("thumb_url = %q, want the thumbnail's public URL", img.ThumbURL)
	}
	if img.Width == nil || *img.Width != 2048 || img.Height == nil || *img.Height != 1536 {
		t.Errorf("width/height = %v/%v, want 2048/1536", img.Width, img.Height)
	}
}

func TestAttachImages_galleryImageWithoutCopies_hasNoCopyURLs(t *testing.T) {
	svc := &PostService{
		images: &fakeImageRepo{byPost: map[string][]model.PostImage{
			"album": {{ID: "img1", PostID: "album", StorageKey: "images/posts/album/1.jpg"}},
		}},
		publicURLs: fakePublicURLs{},
	}
	posts := []model.Post{{ID: "album", Type: model.PostTypeGalleryAlbum}}

	if err := svc.attachImages(context.Background(), posts); err != nil {
		t.Fatalf("attachImages: %v", err)
	}
	img := posts[0].Images[0]
	if img.StorageURL == "" {
		t.Error("storage_url is empty, want the original's URL so the page can fall back to it")
	}
	if img.DisplayURL != "" || img.ThumbURL != "" {
		t.Errorf("display_url/thumb_url = %q/%q, want both empty until the backfill", img.DisplayURL, img.ThumbURL)
	}
}

func TestAttachImages_nonGalleryImage_staysPresigned(t *testing.T) {
	svc := &PostService{
		images: &fakeImageRepo{byPost: map[string][]model.PostImage{
			"event": {{ID: "img1", PostID: "event", StorageKey: "images/posts/event/1.jpg"}},
		}},
		publicURLs: fakePublicURLs{},
		presigner:  fakePresigner{},
	}
	posts := []model.Post{{ID: "event", Type: model.PostTypeEvent}}

	if err := svc.attachImages(context.Background(), posts); err != nil {
		t.Fatalf("attachImages: %v", err)
	}
	if got := posts[0].Images[0].StorageURL; got != "https://signed.example/images/posts/event/1.jpg" {
		t.Errorf("storage_url = %q, want a presigned URL for a non-gallery post", got)
	}
}
