package service

import (
	"context"
	"errors"
	"mime/multipart"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/thienduchuutran/church-website/backend/internal/model"
)

// --- fakes -------------------------------------------------------------------

type fakeR2Object struct {
	size        int64
	contentType string
}

// fakeR2 stands in for R2: a map of key -> object, plus a record of every
// presign and delete, so tests can see exactly what the service asked for.
type fakeR2 struct {
	objects   map[string]fakeR2Object
	presigned map[string][2]string // key -> {contentType, cacheControl}
	deleted   []string
}

func newFakeR2() *fakeR2 {
	return &fakeR2{objects: map[string]fakeR2Object{}, presigned: map[string][2]string{}}
}

func (f *fakeR2) UploadFile(context.Context, multipart.File, string, string) error {
	return nil
}
func (f *fakeR2) DeleteFile(_ context.Context, key string) error {
	f.deleted = append(f.deleted, key)
	return nil
}
func (f *fakeR2) PresignPut(_ context.Context, key, contentType, cacheControl string, _ time.Duration) (string, error) {
	f.presigned[key] = [2]string{contentType, cacheControl}
	return "https://upload.example/" + key, nil
}
func (f *fakeR2) Head(_ context.Context, key string) (int64, string, bool, error) {
	o, ok := f.objects[key]
	return o.size, o.contentType, ok, nil
}
func (f *fakeR2) DeleteMany(_ context.Context, keys []string) error {
	f.deleted = append(f.deleted, keys...)
	for _, k := range keys {
		delete(f.objects, k)
	}
	return nil
}
func (f *fakeR2) PublicURL(key string) string { return "https://photos.example/" + key }

// fakeGalleryRepo keeps pending uploads and images in memory.
type fakeGalleryRepo struct {
	pending  map[string]string // base key -> post id
	stale    []string
	images   map[string]*model.PostImage // image id -> image
	inserted []*model.PostImage
}

func newFakeGalleryRepo() *fakeGalleryRepo {
	return &fakeGalleryRepo{pending: map[string]string{}, images: map[string]*model.PostImage{}}
}

func (f *fakeGalleryRepo) InsertPostImage(_ context.Context, img *model.PostImage) error {
	img.ID = "new-image"
	f.inserted = append(f.inserted, img)
	return nil
}
func (f *fakeGalleryRepo) GetMaxDisplayOrder(context.Context, string) (int, error) { return 0, nil }
func (f *fakeGalleryRepo) InsertPending(_ context.Context, baseKey, postID string) error {
	f.pending[baseKey] = postID
	return nil
}
func (f *fakeGalleryRepo) PendingExists(_ context.Context, baseKey, postID string) (bool, error) {
	return f.pending[baseKey] == postID, nil
}
func (f *fakeGalleryRepo) DeletePending(_ context.Context, baseKeys []string) error {
	for _, k := range baseKeys {
		delete(f.pending, k)
	}
	return nil
}
func (f *fakeGalleryRepo) StalePending(context.Context, time.Time) ([]string, error) {
	return f.stale, nil
}
func (f *fakeGalleryRepo) GetImage(_ context.Context, postID, imageID string) (*model.PostImage, error) {
	img, ok := f.images[imageID]
	if !ok || img.PostID != postID {
		return nil, model.ErrNotFound
	}
	return img, nil
}
func (f *fakeGalleryRepo) DeleteImage(_ context.Context, imageID string) error {
	delete(f.images, imageID)
	return nil
}

// fakePurger records the URLs it was asked to clear from the CDN.
type fakePurger struct{ urls []string }

func (f *fakePurger) Purge(_ context.Context, urls []string) error {
	f.urls = append(f.urls, urls...)
	return nil
}

func newDirectService() (*GalleryService, *fakeR2, *fakeGalleryRepo, *fakePurger) {
	store, repo, purger := newFakeR2(), newFakeGalleryRepo(), &fakePurger{}
	svc := NewGalleryService(store, repo)
	svc.SetPurger(purger)
	return svc, store, repo, purger
}

func validPresignRequest() model.PresignImageRequest {
	return model.PresignImageRequest{
		ContentType:    "image/jpeg",
		OriginalBytes:  4_000_000,
		OriginalWidth:  4032,
		OriginalHeight: 3024,
		DisplayBytes:   600_000,
		ThumbBytes:     60_000,
	}
}

// --- PresignImage -------------------------------------------------------------

func TestPresignImage_success_issuesThreeAddressesAndRecordsThePendingUpload(t *testing.T) {
	svc, store, repo, _ := newDirectService()

	resp, err := svc.PresignImage(context.Background(), "p1", validPresignRequest())
	if err != nil {
		t.Fatalf("PresignImage: %v", err)
	}
	if !strings.HasPrefix(resp.BaseKey, "images/posts/p1/") {
		t.Errorf("base key %q is not under the album's folder", resp.BaseKey)
	}
	if resp.Original.Key != resp.BaseKey+".jpg" ||
		resp.Display.Key != resp.BaseKey+".display.jpg" ||
		resp.Thumb.Key != resp.BaseKey+".thumb.jpg" {
		t.Errorf("keys = %q, %q, %q", resp.Original.Key, resp.Display.Key, resp.Thumb.Key)
	}
	if repo.pending[resp.BaseKey] != "p1" {
		t.Error("the upload was not recorded in pending_uploads, so an abandoned upload could never be cleaned up")
	}
	if got := store.presigned[resp.Display.Key]; got[0] != "image/jpeg" || got[1] != galleryCacheControl {
		t.Errorf("display presign = %v, want image/jpeg and %q", got, galleryCacheControl)
	}
	if resp.Original.Headers["Cache-Control"] != galleryCacheControl || resp.Original.Headers["Content-Type"] != "image/jpeg" {
		t.Errorf("original headers = %v, the browser must be told exactly what to send", resp.Original.Headers)
	}
}

func TestPresignImage_pngOriginal_keepsItsExtension(t *testing.T) {
	svc, _, _, _ := newDirectService()
	req := validPresignRequest()
	req.ContentType = "image/png"

	resp, err := svc.PresignImage(context.Background(), "p1", req)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(resp.Original.Key, ".png") || !strings.HasSuffix(resp.Display.Key, ".display.jpg") {
		t.Errorf("keys = %q, %q: the original keeps its type, copies are always JPEG", resp.Original.Key, resp.Display.Key)
	}
}

func TestPresignImage_rejections(t *testing.T) {
	cases := map[string]func(*model.PresignImageRequest){
		"unsupported type":     func(r *model.PresignImageRequest) { r.ContentType = "image/heic" },
		"original over cap":    func(r *model.PresignImageRequest) { r.OriginalBytes = 10<<20 + 1 },
		"original empty":       func(r *model.PresignImageRequest) { r.OriginalBytes = 0 },
		"too many pixels":      func(r *model.PresignImageRequest) { r.OriginalWidth, r.OriginalHeight = 20_000, 20_000 },
		"no pixel size":        func(r *model.PresignImageRequest) { r.OriginalWidth = 0 },
		"display copy too big": func(r *model.PresignImageRequest) { r.DisplayBytes = 10<<20 + 1 },
		"thumbnail empty":      func(r *model.PresignImageRequest) { r.ThumbBytes = 0 },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			svc, _, repo, _ := newDirectService()
			req := validPresignRequest()
			mutate(&req)

			_, err := svc.PresignImage(context.Background(), "p1", req)
			if !errors.Is(err, ErrInvalidUpload) {
				t.Fatalf("err = %v, want ErrInvalidUpload", err)
			}
			if len(repo.pending) != 0 {
				t.Error("a refused upload must not be recorded as pending")
			}
		})
	}
}

func TestPresignImage_capComesFromSettings(t *testing.T) {
	svc, _, _, _ := newDirectService()
	svc.SetMaxOriginalBytes(100 << 20)
	req := validPresignRequest()
	req.OriginalBytes = 60 << 20

	if _, err := svc.PresignImage(context.Background(), "p1", req); err != nil {
		t.Errorf("a 60 MB original under a 100 MB cap was refused: %v", err)
	}
}

// --- ConfirmImage -------------------------------------------------------------

// uploadedSet puts the three objects a successful upload leaves in R2.
func uploadedSet(store *fakeR2, base string) {
	store.objects[base+".jpg"] = fakeR2Object{4_000_000, "image/jpeg"}
	store.objects[base+".display.jpg"] = fakeR2Object{600_000, "image/jpeg"}
	store.objects[base+".thumb.jpg"] = fakeR2Object{60_000, "image/jpeg"}
}

func validConfirmRequest(base string) model.ConfirmImageRequest {
	return model.ConfirmImageRequest{
		BaseKey:       base,
		ContentType:   "image/jpeg",
		OriginalBytes: 4_000_000,
		DisplayBytes:  600_000,
		ThumbBytes:    60_000,
		Width:         2048,
		Height:        1536,
		Placeholder:   "#a0b1c2",
		DisplayOrder:  7,
	}
}

func TestConfirmImage_success_insertsTheRowWithItsCopies(t *testing.T) {
	svc, store, repo, _ := newDirectService()
	base := "images/posts/p1/123"
	repo.pending[base] = "p1"
	uploadedSet(store, base)

	img, err := svc.ConfirmImage(context.Background(), "p1", validConfirmRequest(base))
	if err != nil {
		t.Fatalf("ConfirmImage: %v", err)
	}
	if img.StorageKey != base+".jpg" || *img.DisplayKey != base+".display.jpg" || *img.ThumbKey != base+".thumb.jpg" {
		t.Errorf("keys = %q, %v, %v", img.StorageKey, *img.DisplayKey, *img.ThumbKey)
	}
	if *img.Width != 2048 || *img.Height != 1536 || *img.Placeholder != "#a0b1c2" || img.DisplayOrder != 7 {
		t.Errorf("row = %+v", img)
	}
	if _, still := repo.pending[base]; still {
		t.Error("the pending row survived a successful confirm, so the sweep would delete a live photo")
	}
	if img.DisplayURL != "https://photos.example/"+base+".display.jpg" {
		t.Errorf("display_url = %q", img.DisplayURL)
	}
}

func TestConfirmImage_baseKeyFromAnotherAlbum_isRefused(t *testing.T) {
	svc, store, repo, _ := newDirectService()
	base := "images/posts/OTHER/123"
	repo.pending[base] = "p1"
	uploadedSet(store, base)

	_, err := svc.ConfirmImage(context.Background(), "p1", validConfirmRequest(base))
	if !errors.Is(err, ErrInvalidUpload) {
		t.Errorf("err = %v, want ErrInvalidUpload for a key outside this album", err)
	}
}

func TestConfirmImage_neverPresigned_isRefused(t *testing.T) {
	svc, store, _, _ := newDirectService()
	base := "images/posts/p1/123"
	uploadedSet(store, base)

	_, err := svc.ConfirmImage(context.Background(), "p1", validConfirmRequest(base))
	if !errors.Is(err, ErrInvalidUpload) {
		t.Errorf("err = %v, want ErrInvalidUpload for an upload this server never handed out", err)
	}
}

func TestConfirmImage_mismatches_deleteAllThreeFiles(t *testing.T) {
	cases := map[string]func(*fakeR2, string){
		"display copy missing":  func(s *fakeR2, b string) { delete(s.objects, b+".display.jpg") },
		"original size differs": func(s *fakeR2, b string) { s.objects[b+".jpg"] = fakeR2Object{9_000_000, "image/jpeg"} },
		"thumbnail wrong type":  func(s *fakeR2, b string) { s.objects[b+".thumb.jpg"] = fakeR2Object{60_000, "image/png"} },
		"original wrong type":   func(s *fakeR2, b string) { s.objects[b+".jpg"] = fakeR2Object{4_000_000, "text/html"} },
	}
	for name, breakIt := range cases {
		t.Run(name, func(t *testing.T) {
			svc, store, repo, _ := newDirectService()
			base := "images/posts/p1/123"
			repo.pending[base] = "p1"
			uploadedSet(store, base)
			breakIt(store, base)

			_, err := svc.ConfirmImage(context.Background(), "p1", validConfirmRequest(base))
			if !errors.Is(err, ErrUploadMismatch) {
				t.Fatalf("err = %v, want ErrUploadMismatch", err)
			}
			if len(repo.inserted) != 0 {
				t.Error("a row was inserted for files that do not match")
			}
			sort.Strings(store.deleted)
			want := []string{base + ".display.jpg", base + ".jpg", base + ".thumb.jpg"}
			if strings.Join(store.deleted, ",") != strings.Join(want, ",") {
				t.Errorf("deleted %v, want all three %v", store.deleted, want)
			}
			if _, still := repo.pending[base]; still {
				t.Error("the pending row should go once its files are deleted")
			}
		})
	}
}

func TestConfirmImage_badDeclarations_areRefused(t *testing.T) {
	cases := map[string]func(*model.ConfirmImageRequest){
		"placeholder not a colour":  func(r *model.ConfirmImageRequest) { r.Placeholder = "red;background:url(x)" },
		"display copy too large":    func(r *model.ConfirmImageRequest) { r.Width = 5000 },
		"display copy has no size":  func(r *model.ConfirmImageRequest) { r.Height = 0 },
		"negative order":            func(r *model.ConfirmImageRequest) { r.DisplayOrder = -1 },
		"unsupported original type": func(r *model.ConfirmImageRequest) { r.ContentType = "image/heic" },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			svc, store, repo, _ := newDirectService()
			base := "images/posts/p1/123"
			repo.pending[base] = "p1"
			uploadedSet(store, base)
			req := validConfirmRequest(base)
			mutate(&req)

			if _, err := svc.ConfirmImage(context.Background(), "p1", req); !errors.Is(err, ErrInvalidUpload) {
				t.Errorf("err = %v, want ErrInvalidUpload", err)
			}
		})
	}
}

// --- RemoveImage --------------------------------------------------------------

func TestRemoveImage_withCopies_deletesRowFilesAndPurgesTheCache(t *testing.T) {
	svc, store, repo, purger := newDirectService()
	dk, tk := "images/posts/p1/1.display.jpg", "images/posts/p1/1.thumb.jpg"
	repo.images["img1"] = &model.PostImage{ID: "img1", PostID: "p1", StorageKey: "images/posts/p1/1.jpg", DisplayKey: &dk, ThumbKey: &tk}

	if err := svc.RemoveImage(context.Background(), "p1", "img1"); err != nil {
		t.Fatalf("RemoveImage: %v", err)
	}
	if _, still := repo.images["img1"]; still {
		t.Error("the row was not deleted")
	}
	if len(store.deleted) != 3 {
		t.Errorf("deleted %v, want the original and both copies", store.deleted)
	}
	if len(purger.urls) != 3 || purger.urls[0] != "https://photos.example/images/posts/p1/1.jpg" {
		t.Errorf("purged %v, want the three public URLs", purger.urls)
	}
}

func TestRemoveImage_olderPhotoWithoutCopies_deletesOnlyTheOriginal(t *testing.T) {
	svc, store, repo, _ := newDirectService()
	repo.images["img1"] = &model.PostImage{ID: "img1", PostID: "p1", StorageKey: "images/posts/p1/1.jpg"}

	if err := svc.RemoveImage(context.Background(), "p1", "img1"); err != nil {
		t.Fatal(err)
	}
	if len(store.deleted) != 1 || store.deleted[0] != "images/posts/p1/1.jpg" {
		t.Errorf("deleted %v", store.deleted)
	}
}

func TestRemoveImage_photoFromAnotherAlbum_isNotFound(t *testing.T) {
	svc, store, repo, _ := newDirectService()
	repo.images["img1"] = &model.PostImage{ID: "img1", PostID: "OTHER", StorageKey: "images/posts/OTHER/1.jpg"}

	if err := svc.RemoveImage(context.Background(), "p1", "img1"); !errors.Is(err, model.ErrNotFound) {
		t.Errorf("err = %v, want ErrNotFound", err)
	}
	if len(store.deleted) != 0 {
		t.Error("a file from another album was deleted")
	}
}

// --- RemoveImageFiles (album delete) -------------------------------------------

func TestRemoveImageFiles_collectsEveryKeyOfEveryPhoto(t *testing.T) {
	svc, store, _, purger := newDirectService()
	dk := "images/posts/p1/1.display.jpg"
	imgs := []model.PostImage{
		{StorageKey: "images/posts/p1/1.jpg", DisplayKey: &dk},
		{StorageKey: "images/posts/p1/2.jpg"},
	}

	svc.RemoveImageFiles(context.Background(), imgs)

	if len(store.deleted) != 3 || len(purger.urls) != 3 {
		t.Errorf("deleted %v, purged %v", store.deleted, purger.urls)
	}
}

// --- SweepAbandoned ------------------------------------------------------------

func TestSweepAbandoned_deletesEveryPossibleFileAndThePendingRows(t *testing.T) {
	svc, store, repo, _ := newDirectService()
	base := "images/posts/p1/123"
	repo.pending[base] = "p1"
	repo.stale = []string{base}

	n, err := svc.SweepAbandoned(context.Background(), 24*time.Hour)
	if err != nil || n != 1 {
		t.Fatalf("SweepAbandoned = %d, %v", n, err)
	}
	joined := strings.Join(store.deleted, ",")
	for _, suffix := range []string{".jpg", ".png", ".webp", ".gif", ".display.jpg", ".thumb.jpg"} {
		if !strings.Contains(joined, base+suffix+",") && !strings.HasSuffix(joined, base+suffix) {
			t.Errorf("did not delete %s%s (the original's type is not recorded, so every candidate goes)", base, suffix)
		}
	}
	if len(repo.pending) != 0 {
		t.Error("the pending row survived the sweep")
	}
}
