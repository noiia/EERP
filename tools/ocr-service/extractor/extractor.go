// Package extractor turns image/PDF bytes into text via tesseract-ocr
// (and pdftoppm for PDFs), behind a small interface so the transports in
// front of it (HTTP, NATS) never touch the binaries directly.
package extractor

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// Defaults used when ExtractRequest fields are zero. The transports pass
// configured values; these keep the extractor usable standalone.
const (
	defaultLanguage = "eng"
	defaultMaxPages = 20
	defaultDPI      = 300
)

// ErrTooLarge is returned when ExtractRequest.Data exceeds MaxInputBytes.
var ErrTooLarge = errors.New("extractor: input exceeds MaxInputBytes")

// ExtractRequest is one extraction job: raw bytes plus how to treat them.
type ExtractRequest struct {
	Data          []byte
	Mime          string
	Language      string
	MaxPages      int
	DPI           int
	MaxInputBytes int64
}

// ExtractResult is the extracted text. Language echoes the effective
// language used; Pages is the number of pages actually OCRed (1 for
// images, the rasterized count for PDFs, capped by MaxPages).
type ExtractResult struct {
	Text     string `json:"text"`
	Language string `json:"language"`
	Pages    int    `json:"pages"`
}

// Extractor extracts text from image or PDF bytes.
type Extractor interface {
	Extract(ctx context.Context, req ExtractRequest) (ExtractResult, error)
}

// TesseractExtractor shells out to tesseract (images) and pdftoppm
// (PDF rasterization) with a fresh temp dir per job.
type TesseractExtractor struct {
	Binaries struct {
		Tesseract string
		PDFToPPM  string
	}
}

// NewTesseractExtractor builds an extractor invoking the given binaries.
// Empty paths fall back to PATH lookup via exec at call time.
func NewTesseractExtractor(tesseractBin, pdftoppmBin string) *TesseractExtractor {
	e := &TesseractExtractor{}
	e.Binaries.Tesseract = tesseractBin
	e.Binaries.PDFToPPM = pdftoppmBin
	return e
}

func (e *TesseractExtractor) Extract(ctx context.Context, req ExtractRequest) (ExtractResult, error) {
	if len(req.Data) == 0 {
		return ExtractResult{}, fmt.Errorf("extractor: empty input")
	}
	if req.MaxInputBytes > 0 && int64(len(req.Data)) > req.MaxInputBytes {
		return ExtractResult{}, fmt.Errorf("extractor: input is %d bytes: %w", len(req.Data), ErrTooLarge)
	}
	lang := req.Language
	if lang == "" {
		lang = defaultLanguage
	}
	if strings.EqualFold(strings.TrimSpace(req.Mime), "application/pdf") {
		return e.extractPDF(ctx, req, lang)
	}
	// Anything else goes through the image path: tesseract decides
	// whether it can read it, rather than rejecting on MIME alone.
	return e.extractImage(ctx, req, lang)
}

func (e *TesseractExtractor) extractImage(ctx context.Context, req ExtractRequest, lang string) (ExtractResult, error) {
	dir, err := os.MkdirTemp("", "ocr-*")
	if err != nil {
		return ExtractResult{}, fmt.Errorf("extractor: create temp dir: %w", err)
	}
	defer os.RemoveAll(dir)

	file := filepath.Join(dir, "input"+extForMime(req.Mime))
	if err := os.WriteFile(file, req.Data, 0o600); err != nil {
		return ExtractResult{}, fmt.Errorf("extractor: write input: %w", err)
	}
	text, err := runTesseract(ctx, e.Binaries.Tesseract, file, lang)
	if err != nil {
		return ExtractResult{}, err
	}
	return ExtractResult{Text: text, Language: lang, Pages: 1}, nil
}

func (e *TesseractExtractor) extractPDF(ctx context.Context, req ExtractRequest, lang string) (ExtractResult, error) {
	maxPages := req.MaxPages
	if maxPages <= 0 {
		maxPages = defaultMaxPages
	}
	dpi := req.DPI
	if dpi <= 0 {
		dpi = defaultDPI
	}

	dir, err := os.MkdirTemp("", "ocr-*")
	if err != nil {
		return ExtractResult{}, fmt.Errorf("extractor: create temp dir: %w", err)
	}
	defer os.RemoveAll(dir)

	pdf := filepath.Join(dir, "input.pdf")
	if err := os.WriteFile(pdf, req.Data, 0o600); err != nil {
		return ExtractResult{}, fmt.Errorf("extractor: write input pdf: %w", err)
	}
	prefix := filepath.Join(dir, "page")
	cmd := exec.CommandContext(ctx, e.Binaries.PDFToPPM,
		"-png", "-r", strconv.Itoa(dpi), "-f", "1", "-l", strconv.Itoa(maxPages), pdf, prefix)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return ExtractResult{}, fmt.Errorf("extractor: pdftoppm: %w: %s", err, strings.TrimSpace(stderr.String()))
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		return ExtractResult{}, fmt.Errorf("extractor: list rasterized pages: %w", err)
	}
	var pages []string
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".png") {
			pages = append(pages, filepath.Join(dir, entry.Name()))
		}
	}
	if len(pages) == 0 {
		return ExtractResult{}, fmt.Errorf("extractor: pdftoppm produced no pages")
	}
	sortPageFiles(pages)

	texts := make([]string, 0, len(pages))
	for _, page := range pages {
		text, err := runTesseract(ctx, e.Binaries.Tesseract, page, lang)
		if err != nil {
			return ExtractResult{}, err
		}
		texts = append(texts, text)
	}
	return ExtractResult{
		Text:     strings.Join(texts, "\f"),
		Language: lang,
		Pages:    len(texts),
	}, nil
}

// runTesseract OCRs a single image file and returns its text with trailing
// whitespace trimmed.
func runTesseract(ctx context.Context, bin, file, lang string) (string, error) {
	cmd := exec.CommandContext(ctx, bin, file, "stdout", "-l", lang, "--psm", "6")
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("extractor: tesseract %s: %w: %s", file, err, strings.TrimSpace(stderr.String()))
	}
	return strings.TrimRight(stdout.String(), " \t\r\n\f\v"), nil
}

// sortPageFiles orders pdftoppm outputs numerically by the page number in
// their name (page-2.png before page-10.png), falling back to lexical
// order for names without a trailing number.
func sortPageFiles(pages []string) {
	sort.Slice(pages, func(i, j int) bool {
		ni, okI := pageNumber(pages[i])
		nj, okJ := pageNumber(pages[j])
		if okI && okJ && ni != nj {
			return ni < nj
		}
		return pages[i] < pages[j]
	})
}

func pageNumber(path string) (int, bool) {
	base := filepath.Base(path)
	base = strings.TrimSuffix(base, filepath.Ext(base))
	idx := strings.LastIndex(base, "-")
	if idx < 0 {
		return 0, false
	}
	n, err := strconv.Atoi(base[idx+1:])
	return n, err == nil
}

func extForMime(mime string) string {
	switch strings.ToLower(strings.TrimSpace(mime)) {
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/tiff":
		return ".tif"
	case "image/gif":
		return ".gif"
	case "image/bmp":
		return ".bmp"
	case "image/webp":
		return ".webp"
	default:
		return ".png"
	}
}
