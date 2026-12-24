package pos

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"core/internal/common"
	"core/internal/version"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
	"go.uber.org/zap"
)

type manifestFile struct {
	Name   string `json:"name"`
	SHA256 string `json:"sha256"`
}

// archiveManifest lists every other file of the zip. Signature is the HMAC of
// the manifest marshalled with Signature empty (omitted).
type archiveManifest struct {
	Files       []manifestFile `json:"files"`
	GeneratedAt string         `json:"generated_at"`
	Version     string         `json:"version"`
	Signature   string         `json:"signature,omitempty"`
}

const verifyMD = `# Verifying this archive

1. manifest.json: for each file, sha256(file bytes) must equal the listed value.
   Then remove "signature" from manifest.json, re-serialize it as compact JSON with the
   same key order (files, generated_at, version) and check HMAC-SHA256(master key, those bytes)
   equals "signature".
2. tickets.jsonl: each line has "canonical", "hash", "signature". Per device, in number order,
   hash = hex(sha256(canonical || prev_hash)) where prev_hash is the previous ticket's hash
   (the first one's is device.json "genesis" = hex(sha256("eerp-pos-genesis:" + device id))).
   canonical embeds prev_hash, so a gap or a changed ticket breaks every later hash.
3. signature is the till's ECDSA P-256 signature (raw r||s, base64) over sha256(hash bytes),
   checked with device.json "public_key" (base64 SPKI DER).
4. events.jsonl follows the same rules on the device's second chain, with its own genesis.
5. closures.jsonl: "signature" = HMAC-SHA256(master key, "payload") (hex).
`

func (h *Handler) Archive(c *echo.Context) (err error) {
	ctx, tenant := c.Request().Context(), tenantOf(c)
	dev, err := uuid.Parse(c.QueryParam("device"))
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "device is required")
	}
	from, e1 := time.Parse("2006-01-02", c.QueryParam("from"))
	to, e2 := time.Parse("2006-01-02", c.QueryParam("to"))
	if e1 != nil || e2 != nil || from.After(to) {
		return echo.NewHTTPError(http.StatusBadRequest, "from and to must be YYYY-MM-DD dates, from <= to")
	}
	end := to.AddDate(0, 0, 1) // inclusive day
	var d Device
	if err := h.db.QueryRow(ctx, `SELECT code, public_key, genesis FROM pos_device WHERE id=$1 AND tenant_id=$2`, dev, tenant).
		Scan(&d.Code, &d.PublicKey, &d.Genesis); err != nil {
		if errors.Is(err, orm.ErrNotFound) {
			return errNotFound
		}
		return err
	}

	// The response is committed from here on: the server's error handler would skip a failure, so log it.
	defer func() {
		if err != nil {
			if l := common.Logger; l != nil {
				l.Error("pos: archive failed mid-stream", zap.String("tenant", tenant.String()), zap.String("device", d.Code), zap.Error(err))
			}
		}
	}()
	resp := c.Response()
	resp.Header().Set("Content-Type", "application/zip")
	resp.Header().Set("Content-Disposition", `attachment; filename="pos-`+d.Code+`-`+c.QueryParam("from")+`-`+c.QueryParam("to")+`.zip"`)
	zw := zip.NewWriter(resp)
	m := archiveManifest{GeneratedAt: time.Now().UTC().Format(time.RFC3339), Version: version.Version}
	// entry streams one zip file, hashing what it writes for the manifest.
	entry := func(name string, fill func(w io.Writer) error) error {
		zf, err := zw.Create(name)
		if err != nil {
			return err
		}
		sum := sha256.New()
		if err := fill(io.MultiWriter(zf, sum)); err != nil {
			return err
		}
		m.Files = append(m.Files, manifestFile{name, hex.EncodeToString(sum.Sum(nil))})
		return nil
	}
	jl := func(name, sql string, args ...any) error {
		return entry(name, func(w io.Writer) error {
			rows, err := h.db.Query(ctx, sql, args...)
			if err != nil {
				return err
			}
			defer rows.Close()
			enc := json.NewEncoder(w)
			enc.SetEscapeHTML(false)
			for rows.Next() {
				vals, err := rows.Values()
				if err != nil {
					return err
				}
				row := map[string]any{}
				for i, v := range vals {
					row[rows.FieldDescriptions()[i].Name] = v
				}
				if err := enc.Encode(row); err != nil {
					return err
				}
			}
			return rows.Err()
		})
	}
	if err := jl("tickets.jsonl", `SELECT number, ref, canonical, hash, signature FROM pos_ticket
		WHERE device_id=$1 AND tenant_id=$2 AND issued_at >= $3 AND issued_at < $4 ORDER BY number`, dev, tenant, from, end); err != nil {
		return err
	}
	if err := jl("events.jsonl", `SELECT seq, kind, canonical, hash, signature FROM pos_event
		WHERE device_id=$1 AND tenant_id=$2 AND at >= $3 AND at < $4 ORDER BY seq`, dev, tenant, from, end); err != nil {
		return err
	}
	// Closures are few and each seals a whole period: all of the device's are included.
	if err := jl("closures.jsonl", `SELECT kind, period, total_ttc, total_tax, grand_total, tickets, signature, payload FROM pos_closure
		WHERE device_id=$1 AND tenant_id=$2 ORDER BY kind, period`, dev, tenant); err != nil {
		return err
	}
	if err := entry("device.json", func(w io.Writer) error {
		return json.NewEncoder(w).Encode(map[string]string{"code": d.Code, "public_key": d.PublicKey, "genesis": d.Genesis})
	}); err != nil {
		return err
	}
	if err := entry("VERIFY.md", func(w io.Writer) error { _, err := io.WriteString(w, verifyMD); return err }); err != nil {
		return err
	}
	raw, _ := json.Marshal(m)
	m.Signature = hmacHex(h.masterKey, raw)
	zf, err := zw.Create("manifest.json")
	if err != nil {
		return err
	}
	if err := json.NewEncoder(zf).Encode(m); err != nil {
		return err
	}
	return zw.Close()
}
