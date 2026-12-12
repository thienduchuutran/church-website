package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"mime/multipart"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/thienduchuutran/church-website/backend/internal/model"
	"github.com/thienduchuutran/church-website/backend/internal/service"
)

// GalleryService is the contract this handler requires.
// The real implementation lives in service/gallery.go.
// The mock in gallery_test.go also satisfies this interface.
type GalleryService interface {
	AddImageToPost(ctx context.Context, postID string, file multipart.File, header *multipart.FileHeader) (*model.PostImage, error)
	// Direct upload to R2 with smaller copies (gallery Phase 2, release 2).
	PresignImage(ctx context.Context, postID string, req model.PresignImageRequest) (*model.PresignImageResponse, error)
	ConfirmImage(ctx context.Context, postID string, req model.ConfirmImageRequest) (*model.PostImage, error)
	RemoveImage(ctx context.Context, postID, imageID string) error
}

type GalleryHandler struct {
	svc GalleryService
}

func NewGalleryHandler(svc GalleryService) *GalleryHandler {
	return &GalleryHandler{svc: svc}
}

// allowedImageTypes is the whitelist of content-types we accept.
// Anything not in this map is rejected before it reaches S3.
var allowedImageTypes = map[string]bool{
	"image/jpeg": true,
	"image/png":  true,
	"image/webp": true,
	"image/gif":  true,
}

func (h *GalleryHandler) UploadImage(w http.ResponseWriter, r *http.Request) {
	postID := chi.URLParam(r, "id")

	// Cap the request body at 10MB. ParseMultipartForm only limits how much
	// is held in memory - MaxBytesReader hard-stops the read at the network
	// level, preventing a large upload from exhausting server resources.
	r.Body = http.MaxBytesReader(w, r.Body, 10<<20)
	if err := r.ParseMultipartForm(10 << 20); err != nil {
		http.Error(w, "file too large or invalid form", http.StatusBadRequest)
		return
	}

	file, header, err := r.FormFile("image")
	if err != nil {
		http.Error(w, "missing image field", http.StatusBadRequest)
		return
	}
	defer file.Close()

	// Validate the file's own Content-Type header (set per-part by the browser).
	// We check the part header, not the request header, because the request
	// header just says "multipart/form-data" - it says nothing about the file.
	contentType := header.Header.Get("Content-Type")
	if !allowedImageTypes[contentType] {
		http.Error(w, "unsupported file type - use jpeg, png, webp, or gif", http.StatusBadRequest)
		return
	}

	img, err := h.svc.AddImageToPost(r.Context(), postID, file, header)
	if err != nil {
		log.Printf("UploadImage: %v", err)
		http.Error(w, "upload failed", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	json.NewEncoder(w).Encode(map[string]string{"key": img.StorageKey})
}

// maxDirectUploadJSON caps the small JSON bodies of presign and confirm. They
// carry a few numbers and a key, never file bytes.
const maxDirectUploadJSON = 16 << 10

// writeUploadError turns a service error into the status the uploader expects:
// 400 with the reason for a broken rule (so the admin can read why), 422 when
// R2 does not hold what was declared, 404 for a missing album or photo.
func writeUploadError(w http.ResponseWriter, op string, err error) {
	switch {
	case errors.Is(err, service.ErrInvalidUpload):
		http.Error(w, err.Error(), http.StatusBadRequest)
	case errors.Is(err, service.ErrUploadMismatch):
		http.Error(w, err.Error(), http.StatusUnprocessableEntity)
	case errors.Is(err, model.ErrNotFound):
		http.Error(w, "not found", http.StatusNotFound)
	default:
		log.Printf("%s: %v", op, err)
		http.Error(w, op+" failed", http.StatusInternalServerError)
	}
}

// PresignImage answers POST /posts/{id}/images/presign with three upload
// addresses for one photo. The service enforces the limits; this only checks
// that the request is well formed.
func (h *GalleryHandler) PresignImage(w http.ResponseWriter, r *http.Request) {
	var req model.PresignImageRequest
	r.Body = http.MaxBytesReader(w, r.Body, maxDirectUploadJSON)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid JSON", http.StatusBadRequest)
		return
	}
	if req.ContentType == "" || req.OriginalBytes <= 0 || req.DisplayBytes <= 0 || req.ThumbBytes <= 0 {
		http.Error(w, "content_type, original_bytes, display_bytes and thumb_bytes are required", http.StatusBadRequest)
		return
	}

	resp, err := h.svc.PresignImage(r.Context(), chi.URLParam(r, "id"), req)
	if err != nil {
		writeUploadError(w, "presign", err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(resp)
}

// ConfirmImage answers POST /posts/{id}/images/confirm after the browser has
// uploaded all three files, and returns the saved photo.
func (h *GalleryHandler) ConfirmImage(w http.ResponseWriter, r *http.Request) {
	var req model.ConfirmImageRequest
	r.Body = http.MaxBytesReader(w, r.Body, maxDirectUploadJSON)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid JSON", http.StatusBadRequest)
		return
	}
	if req.BaseKey == "" || req.ContentType == "" {
		http.Error(w, "base_key and content_type are required", http.StatusBadRequest)
		return
	}

	img, err := h.svc.ConfirmImage(r.Context(), chi.URLParam(r, "id"), req)
	if err != nil {
		writeUploadError(w, "confirm", err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	json.NewEncoder(w).Encode(img)
}

// RemoveImage answers DELETE /posts/{id}/images/{image_id}: one photo taken
// down, its files deleted.
func (h *GalleryHandler) RemoveImage(w http.ResponseWriter, r *http.Request) {
	err := h.svc.RemoveImage(r.Context(), chi.URLParam(r, "id"), chi.URLParam(r, "image_id"))
	if err != nil {
		writeUploadError(w, "remove image", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
