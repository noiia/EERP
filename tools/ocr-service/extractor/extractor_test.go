package extractor

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// writeFakeScript writes an executable shell script to a temp path and
// returns its path. Scripts are PATH-independent: tests pass the path
// explicitly to NewTesseractExtractor.
func writeFakeScript(t *testing.T, name, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"+body), 0o755); err != nil {
		t.Fatalf("write fake %s: %v", name, err)
	}
	return path
}

func TestExtract_ImageFakeTesseract(t *testing.T) {
	tess := writeFakeScript(t, "tesseract", `echo "hello world"`)

	ex := NewTesseractExtractor(tess, "unused-pdftoppm")
	got, err := ex.Extract(context.Background(), ExtractRequest{
		Data:     []byte("fake-png-bytes"),
		Mime:     "image/png",
		Language: "eng",
	})
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if got.Text != "hello world" {
		t.Errorf("Text = %q, want %q", got.Text, "hello world")
	}
	if got.Language != "eng" {
		t.Errorf("Language = %q, want %q", got.Language, "eng")
	}
	if got.Pages != 1 {
		t.Errorf("Pages = %d, want 1", got.Pages)
	}
}

func TestExtract_ImageTrimsTrailingWhitespace(t *testing.T) {
	tess := writeFakeScript(t, "tesseract", `printf 'hello world\n\n'`)

	ex := NewTesseractExtractor(tess, "unused-pdftoppm")
	got, err := ex.Extract(context.Background(), ExtractRequest{
		Data: []byte("fake"), Mime: "image/png", Language: "fra+eng",
	})
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if got.Text != "hello world" {
		t.Errorf("Text = %q, want trimmed %q", got.Text, "hello world")
	}
	if got.Language != "fra+eng" {
		t.Errorf("Language = %q, want %q", got.Language, "fra+eng")
	}
}

func TestExtract_ImageMissingBinary(t *testing.T) {
	ex := NewTesseractExtractor("/nonexistent/tesseract", "/nonexistent/pdftoppm")
	_, err := ex.Extract(context.Background(), ExtractRequest{
		Data: []byte("fake"), Mime: "image/png", Language: "eng",
	})
	if err == nil {
		t.Fatal("expected error for missing tesseract binary, got nil")
	}
	if !errors.Is(err, exec.ErrNotFound) && !strings.Contains(err.Error(), "tesseract") {
		t.Errorf("error %v does not look like a wrapped exec error", err)
	}
}

func TestExtract_PDFFakeBinaries(t *testing.T) {
	// pdftoppm fake: honour -l <last> by writing <prefix>-<i>.png for i in 1..last.
	pdftoppm := writeFakeScript(t, "pdftoppm", `
last=""
l=1
prev=""
for a in "$@"; do
  if [ "$prev" = "-l" ]; then l="$a"; fi
  prev="$a"; last="$a"
done
i=1
while [ "$i" -le "$l" ]; do
  : > "$last-$i.png"
  i=$((i+1))
done
`)
	// tesseract fake: echo the basename of the input file ($1).
	tess := writeFakeScript(t, "tesseract", `basename "$1"`)

	ex := NewTesseractExtractor(tess, pdftoppm)
	got, err := ex.Extract(context.Background(), ExtractRequest{
		Data: []byte("%PDF-fake"), Mime: "application/pdf", Language: "eng",
		MaxPages: 3, DPI: 300,
	})
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if got.Pages != 3 {
		t.Fatalf("Pages = %d, want 3", got.Pages)
	}
	if got.Text != "page-1.png\fpage-2.png\fpage-3.png" {
		t.Errorf("Text = %q, want pages in sorted order joined with form feed", got.Text)
	}
}

func TestExtract_PDFRespectsMaxPages(t *testing.T) {
	pdftoppm := writeFakeScript(t, "pdftoppm", `
last=""
l=1
prev=""
for a in "$@"; do
  if [ "$prev" = "-l" ]; then l="$a"; fi
  prev="$a"; last="$a"
done
i=1
while [ "$i" -le "$l" ]; do
  : > "$last-$i.png"
  i=$((i+1))
done
`)
	tess := writeFakeScript(t, "tesseract", `basename "$1"`)

	ex := NewTesseractExtractor(tess, pdftoppm)
	got, err := ex.Extract(context.Background(), ExtractRequest{
		Data: []byte("%PDF-fake"), Mime: "application/pdf", Language: "eng",
		MaxPages: 2, DPI: 150,
	})
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if got.Pages != 2 {
		t.Fatalf("Pages = %d, want 2 (capped by MaxPages)", got.Pages)
	}
	if got.Text != "page-1.png\fpage-2.png" {
		t.Errorf("Text = %q, want %q", got.Text, "page-1.png\fpage-2.png")
	}
}

func TestExtract_PDFMissingPdftoppm(t *testing.T) {
	tess := writeFakeScript(t, "tesseract", `echo hi`)
	ex := NewTesseractExtractor(tess, "/nonexistent/pdftoppm")
	_, err := ex.Extract(context.Background(), ExtractRequest{
		Data: []byte("%PDF-fake"), Mime: "application/pdf", Language: "eng",
		MaxPages: 20, DPI: 300,
	})
	if err == nil {
		t.Fatal("expected error for missing pdftoppm binary, got nil")
	}
}

func TestExtract_PDFFailurePropagates(t *testing.T) {
	pdftoppm := writeFakeScript(t, "pdftoppm", `echo boom >&2; exit 3`)
	tess := writeFakeScript(t, "tesseract", `echo hi`)
	ex := NewTesseractExtractor(tess, pdftoppm)
	_, err := ex.Extract(context.Background(), ExtractRequest{
		Data: []byte("%PDF-fake"), Mime: "application/pdf", Language: "eng",
		MaxPages: 20, DPI: 300,
	})
	if err == nil {
		t.Fatal("expected error when pdftoppm fails, got nil")
	}
	if !strings.Contains(err.Error(), "boom") {
		t.Errorf("error %v should include pdftoppm stderr", err)
	}
}

func TestExtract_TooLarge(t *testing.T) {
	tess := writeFakeScript(t, "tesseract", `echo should-not-run`)
	ex := NewTesseractExtractor(tess, "unused")
	_, err := ex.Extract(context.Background(), ExtractRequest{
		Data: []byte("0123456789"), Mime: "image/png", Language: "eng",
		MaxInputBytes: 4,
	})
	if err == nil {
		t.Fatal("expected ErrTooLarge, got nil")
	}
	if !errors.Is(err, ErrTooLarge) {
		t.Errorf("error %v does not wrap ErrTooLarge", err)
	}
}

func TestExtract_EmptyData(t *testing.T) {
	tess := writeFakeScript(t, "tesseract", `echo hi`)
	ex := NewTesseractExtractor(tess, "unused")
	if _, err := ex.Extract(context.Background(), ExtractRequest{
		Mime: "image/png", Language: "eng",
	}); err == nil {
		t.Fatal("expected error for empty input, got nil")
	}
}

func TestExtract_NonImageMimeStillAttemptsImage(t *testing.T) {
	// Review focus: a non-PDF, non-image MIME still goes through the
	// image path (tesseract decides), not a 400-style rejection.
	tess := writeFakeScript(t, "tesseract", `echo ocr-anyway`)
	ex := NewTesseractExtractor(tess, "unused")
	got, err := ex.Extract(context.Background(), ExtractRequest{
		Data: []byte("whatever"), Mime: "application/octet-stream", Language: "eng",
	})
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if got.Text != "ocr-anyway" {
		t.Errorf("Text = %q, want %q", got.Text, "ocr-anyway")
	}
}

func TestExtract_Defaults(t *testing.T) {
	// Empty language / zero MaxPages / zero DPI fall back to defaults and
	// still extract.
	tess := writeFakeScript(t, "tesseract", `echo ok`)
	ex := NewTesseractExtractor(tess, "unused")
	got, err := ex.Extract(context.Background(), ExtractRequest{Data: []byte("x")})
	if err != nil {
		t.Fatalf("Extract: %v", err)
	}
	if got.Language == "" {
		t.Error("expected a default language to be reported")
	}
	if got.Pages != 1 {
		t.Errorf("Pages = %d, want 1", got.Pages)
	}
}

func TestExtract_RealTesseractImage(t *testing.T) {
	tessBin, err := exec.LookPath("tesseract")
	if err != nil {
		t.Skip("tesseract not on PATH; skipping real-binary test")
	}
	// Generate a PNG with Go's image/png: white background with a black
	// block. There is no text to recognise, so the assertion is that the
	// real binary runs end-to-end (Pages==1, no error), not specific text.
	img := image.NewRGBA(image.Rect(0, 0, 200, 100))
	for x := 0; x < 200; x++ {
		for y := 0; y < 100; y++ {
			img.Set(x, y, color.White)
		}
	}
	for x := 40; x < 160; x++ {
		for y := 30; y < 70; y++ {
			img.Set(x, y, color.Black)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode: %v", err)
	}

	ex := NewTesseractExtractor(tessBin, "unused-pdftoppm")
	got, err := ex.Extract(context.Background(), ExtractRequest{
		Data: buf.Bytes(), Mime: "image/png", Language: "eng",
	})
	if err != nil {
		t.Fatalf("Extract with real tesseract: %v", err)
	}
	if got.Pages != 1 {
		t.Errorf("Pages = %d, want 1", got.Pages)
	}
	if got.Language != "eng" {
		t.Errorf("Language = %q, want eng", got.Language)
	}
}

// minimalPDF is a one-page PDF with a single Helvetica text line. It is a
// static byte slice (no external generator); if pdftoppm/tesseract cannot
// read it, the real-binary test below reports that rather than masking it.
var minimalPDF = []byte(`%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]
   /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>
endobj
4 0 obj
<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>
endobj
5 0 obj
<< /Length 49 >>
stream
BT /F1 36 Tf 72 700 Td (Hello) Tj ET
endstream
endobj
xref
0 6
0000000000 65535 f
0000000009 00000 n
0000000058 00000 n
0000000115 00000 n
0000000268 00000 n
0000000361 00000 n
trailer
<< /Size 6 /Root 1 0 R >>
startxref
460
%%EOF
`)

func TestExtract_RealBinariesPDF(t *testing.T) {
	tessBin, err := exec.LookPath("tesseract")
	if err != nil {
		t.Skip("tesseract not on PATH; skipping real-binary test")
	}
	pdfBin, err := exec.LookPath("pdftoppm")
	if err != nil {
		t.Skip("pdftoppm not on PATH; skipping real-binary test")
	}
	ex := NewTesseractExtractor(tessBin, pdfBin)
	got, err := ex.Extract(context.Background(), ExtractRequest{
		Data: minimalPDF, Mime: "application/pdf", Language: "eng",
		MaxPages: 20, DPI: 300,
	})
	if err != nil {
		t.Fatalf("Extract with real pdftoppm/tesseract: %v", err)
	}
	if got.Pages != 1 {
		t.Errorf("Pages = %d, want 1", got.Pages)
	}
	if !strings.Contains(got.Text, "Hello") {
		t.Errorf("real-binary PDF OCR text = %q, want it to contain %q", got.Text, "Hello")
	}
}
