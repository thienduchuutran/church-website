// gallery_direct_test.go covers the direct-upload endpoints (gallery Phase 2,
// release 2): presign, confirm and remove-one-photo. As with gallery_test.go,
// these tests were written before the handler methods they exercise.
package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/thienduchuutran/church-website/backend/internal/model"
	"github.com/thienduchuutran/church-website/backend/internal/service"
)

// The original multipart mock only needs AddImageToPost. These stubs let it
// keep satisfying the grown GalleryService interface without changing it.
func (m *mockGalleryService) PresignImage(context.Context, string, model.PresignImageRequest) (*model.PresignImageResponse, error) {
	return nil, nil
}
func (m *mockGalleryService) ConfirmImage(context.Context, string, model.ConfirmImageRequest) (*model.PostImage, error) {
	return nil, nil
}
func (m *mockGalleryService) RemoveImage(context.Context, string, string) error { return nil }

// mockDirectService returns whatever each test sets, and records what the
// handler passed in so tests can check the parsing.
type mockDirectService struct {
	mockGalleryService
	presignResp *model.PresignImageResponse
	image       *model.PostImage
	err         error

	gotPostID  string
	gotImageID string
	gotPresign model.PresignImageRequest
	gotConfirm model.ConfirmImageRequest
}

func (m *mockDirectService) PresignImage(_ context.Context, postID string, req model.PresignImageRequest) (*model.PresignImageResponse, error) {
	m.gotPostID, m.gotPresign = postID, req
	return m.presignResp, m.err
}
func (m *mockDirectService) ConfirmImage(_ context.Context, postID string, req model.ConfirmImageRequest) (*model.PostImage, error) {
	m.gotPostID, m.gotConfirm = postID, req
	return m.image, m.err
}
func (m *mockDirectService) RemoveImage(_ context.Context, postID, imageID string) error {
	m.gotPostID, m.gotImageID = postID, imageID
	return m.err
}

// serveDirect routes one request through a real chi router so URL params work
// exactly as they do in production.
func serveDirect(svc GalleryService, method, path string, body []byte) *httptest.ResponseRecorder {
	h := NewGalleryHandler(svc)
	r := chi.NewRouter()
	r.Post("/posts/{id}/images/presign", h.PresignImage)
	r.Post("/posts/{id}/images/confirm", h.ConfirmImage)
	r.Delete("/posts/{id}/images/{image_id}", h.RemoveImage)

	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	return rec
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

var validPresign = model.PresignImageRequest{
	ContentType:    "image/jpeg",
	OriginalBytes:  4_000_000,
	OriginalWidth:  4032,
	OriginalHeight: 3024,
	DisplayBytes:   600_000,
	ThumbBytes:     60_000,
}

// --- Presign -----------------------------------------------------------------

func TestGalleryHandler_Presign_success(t *testing.T) {
	svc := &mockDirectService{presignResp: &model.PresignImageResponse{BaseKey: "images/posts/p1/1"}}
	rec := serveDirect(svc, http.MethodPost, "/posts/p1/images/presign", mustJSON(t, validPresign))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %q)", rec.Code, rec.Body.String())
	}
	if svc.gotPostID != "p1" || svc.gotPresign.OriginalBytes != 4_000_000 {
		t.Errorf("service got post %q, request %+v", svc.gotPostID, svc.gotPresign)
	}
	var resp model.PresignImageResponse
	if err := json.NewDecoder(rec.Body).Decode(&resp); err != nil || resp.BaseKey != "images/posts/p1/1" {
		t.Errorf("response = %+v (%v), want the service's base key", resp, err)
	}
}

func TestGalleryHandler_Presign_invalidJSON(t *testing.T) {
	rec := serveDirect(&mockDirectService{}, http.MethodPost, "/posts/p1/images/presign", []byte("{not json"))
	if rec.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", rec.Code)
	}
}

func TestGalleryHandler_Presign_missingFields(t *testing.T) {
	rec := serveDirect(&mockDirectService{}, http.MethodPost, "/posts/p1/images/presign", mustJSON(t, model.PresignImageRequest{}))
	if rec.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400 when content_type and sizes are missing", rec.Code)
	}
}

func TestGalleryHandler_Presign_rejectedByService(t *testing.T) {
	svc := &mockDirectService{err: fmt.Errorf("%w: file is larger than 10 MB", service.ErrInvalidUpload)}
	rec := serveDirect(svc, http.MethodPost, "/posts/p1/images/presign", mustJSON(t, validPresign))

	if rec.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400 for a rule the service refused", rec.Code)
	}
	if !bytes.Contains(rec.Body.Bytes(), []byte("larger than 10 MB")) {
		t.Errorf("body = %q, want the service's reason so the uploader can show it", rec.Body.String())
	}
}

func TestGalleryHandler_Presign_notAGalleryAlbum(t *testing.T) {
	svc := &mockDirectService{err: model.ErrNotFound}
	rec := serveDirect(svc, http.MethodPost, "/posts/p1/images/presign", mustJSON(t, validPresign))
	if rec.Code != http.StatusNotFound {
		t.Errorf("status = %d, want 404 when the post is not a gallery album", rec.Code)
	}
}

func TestGalleryHandler_Presign_serviceError(t *testing.T) {
	svc := &mockDirectService{err: errors.New("r2 down")}
	rec := serveDirect(svc, http.MethodPost, "/posts/p1/images/presign", mustJSON(t, validPresign))
	if rec.Code != http.StatusInternalServerError {
		t.Errorf("status = %d, want 500", rec.Code)
	}
}

// --- Confirm -----------------------------------------------------------------

var validConfirm = model.ConfirmImageRequest{
	BaseKey:       "images/posts/p1/1",
	ContentType:   "image/jpeg",
	OriginalBytes: 4_000_000,
	DisplayBytes:  600_000,
	ThumbBytes:    60_000,
	Width:         2048,
	Height:        1536,
	Placeholder:   "#a0b1c2",
	DisplayOrder:  3,
}

func TestGalleryHandler_Confirm_success(t *testing.T) {
	svc := &mockDirectService{image: &model.PostImage{ID: "img1", PostID: "p1"}}
	rec := serveDirect(svc, http.MethodPost, "/posts/p1/images/confirm", mustJSON(t, validConfirm))

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201 (body %q)", rec.Code, rec.Body.String())
	}
	if svc.gotConfirm.DisplayOrder != 3 || svc.gotConfirm.BaseKey != "images/posts/p1/1" {
		t.Errorf("service got %+v", svc.gotConfirm)
	}
}

func TestGalleryHandler_Confirm_missingBaseKey(t *testing.T) {
	req := validConfirm
	req.BaseKey = ""
	rec := serveDirect(&mockDirectService{}, http.MethodPost, "/posts/p1/images/confirm", mustJSON(t, req))
	if rec.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", rec.Code)
	}
}

func TestGalleryHandler_Confirm_filesDoNotMatch(t *testing.T) {
	svc := &mockDirectService{err: fmt.Errorf("%w: display copy is missing", service.ErrUploadMismatch)}
	rec := serveDirect(svc, http.MethodPost, "/posts/p1/images/confirm", mustJSON(t, validConfirm))
	if rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("status = %d, want 422 when the uploaded files do not match what was declared", rec.Code)
	}
}

func TestGalleryHandler_Confirm_serviceError(t *testing.T) {
	svc := &mockDirectService{err: errors.New("db down")}
	rec := serveDirect(svc, http.MethodPost, "/posts/p1/images/confirm", mustJSON(t, validConfirm))
	if rec.Code != http.StatusInternalServerError {
		t.Errorf("status = %d, want 500", rec.Code)
	}
}

// --- Remove one photo --------------------------------------------------------

func TestGalleryHandler_Remove_success(t *testing.T) {
	svc := &mockDirectService{}
	rec := serveDirect(svc, http.MethodDelete, "/posts/p1/images/img9", nil)

	if rec.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want 204", rec.Code)
	}
	if svc.gotPostID != "p1" || svc.gotImageID != "img9" {
		t.Errorf("service got post %q image %q", svc.gotPostID, svc.gotImageID)
	}
}

func TestGalleryHandler_Remove_notFound(t *testing.T) {
	svc := &mockDirectService{err: model.ErrNotFound}
	rec := serveDirect(svc, http.MethodDelete, "/posts/p1/images/img9", nil)
	if rec.Code != http.StatusNotFound {
		t.Errorf("status = %d, want 404", rec.Code)
	}
}

func TestGalleryHandler_Remove_serviceError(t *testing.T) {
	svc := &mockDirectService{err: errors.New("db down")}
	rec := serveDirect(svc, http.MethodDelete, "/posts/p1/images/img9", nil)
	if rec.Code != http.StatusInternalServerError {
		t.Errorf("status = %d, want 500", rec.Code)
	}
}
