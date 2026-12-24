// Package bundle reads and writes /database/management extract zips:
// dump.dump, an optional version.json, and everything else (manifest.json, s3/*)
// carried through untouched.
package bundle

import (
	"archive/zip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"

	"core/internal/dbmanage"
)

const dumpEntry = "dump.dump"

// Input is an opened extract. Close it when done.
type Input struct {
	zip     *zip.ReadCloser
	dump    *zip.File
	Version string // from version.json; "" when the extract predates it
}

// Open opens an extract zip, requiring its dump and reading its version.json if present.
func Open(path string) (in *Input, err error) {
	zr, err := zip.OpenReader(path)
	if err != nil {
		return nil, fmt.Errorf("open %s: %w", path, err)
	}
	defer func() {
		if err != nil {
			zr.Close()
		}
	}()
	in = &Input{zip: zr}
	for _, f := range zr.File {
		switch f.Name {
		case dumpEntry:
			in.dump = f
		case dbmanage.VersionEntry:
			if in.Version, err = readVersion(f); err != nil {
				return nil, err
			}
		}
	}
	if in.dump == nil {
		return nil, fmt.Errorf("%s is not an extract: no %s entry", path, dumpEntry)
	}
	return in, nil
}

func readVersion(f *zip.File) (string, error) {
	rc, err := f.Open()
	if err != nil {
		return "", err
	}
	defer rc.Close()
	var vf dbmanage.VersionFile
	if err := json.NewDecoder(rc).Decode(&vf); err != nil {
		return "", fmt.Errorf("read %s: %w", dbmanage.VersionEntry, err)
	}
	return vf.Version, nil
}

func (in *Input) Close() error { return in.zip.Close() }

// ExtractDump writes the extract's dump.dump to dst.
func (in *Input) ExtractDump(dst string) error {
	rc, err := in.dump.Open()
	if err != nil {
		return err
	}
	defer rc.Close()
	w, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(w, rc); err != nil {
		w.Close()
		return err
	}
	return w.Close()
}

// Write writes out atomically (a .partial file renamed at the end): version.json
// stamped with targetVersion, the dump produced by dump, then every other entry of
// in copied raw. It returns how many s3/ entries were copied.
func Write(ctx context.Context, out string, in *Input, targetVersion string, dump func(io.Writer) error) (s3Objects int, err error) {
	partial := out + ".partial"
	f, err := os.OpenFile(partial, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return 0, err
	}
	defer func() {
		if err != nil {
			f.Close()
			os.Remove(partial)
		}
	}()
	zw := zip.NewWriter(f)
	if s3Objects, err = writeEntries(ctx, zw, in, targetVersion, dump); err != nil {
		return 0, err
	}
	if err = zw.Close(); err != nil {
		return 0, err
	}
	if err = f.Close(); err != nil {
		return 0, err
	}
	if err = os.Rename(partial, out); err != nil {
		return 0, err
	}
	return s3Objects, nil
}

func writeEntries(ctx context.Context, zw *zip.Writer, in *Input, targetVersion string, dump func(io.Writer) error) (int, error) {
	w, err := zw.Create(dbmanage.VersionEntry)
	if err != nil {
		return 0, err
	}
	if err := json.NewEncoder(w).Encode(dbmanage.VersionFile{Version: targetVersion}); err != nil {
		return 0, err
	}
	if w, err = zw.Create(dumpEntry); err != nil {
		return 0, err
	}
	if err := dump(w); err != nil {
		return 0, err
	}
	s3Objects := 0
	for _, e := range in.zip.File {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		if e.Name == dumpEntry || e.Name == dbmanage.VersionEntry {
			continue
		}
		if err := zw.Copy(e); err != nil {
			return 0, err
		}
		if strings.HasPrefix(e.Name, "s3/") && e.Name != "s3/" {
			s3Objects++
		}
	}
	return s3Objects, nil
}
