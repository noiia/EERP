package pos

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"core/internal/version"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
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

func (h *Handler) Archive(c *echo.Context) error {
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
	if err := h.db.QueryRow(ctx, `SELECT code, public_key, genesis FROM pos_device WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL`, dev, tenant).
		Scan(&d.Code, &d.PublicKey, &d.Genesis); err != nil {
		if errors.Is(err, orm.ErrNotFound) {
			return errNotFound
		}
		return err
	}

	files := map[string][]byte{}
	order := []string{"tickets.jsonl", "events.jsonl", "closures.jsonl", "device.json", "VERIFY.md"}
	jl := func(name, sql string, args ...any) error {
		var buf bytes.Buffer
		rows, err := h.db.Query(ctx, sql, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		enc := json.NewEncoder(&buf)
		enc.SetEscapeHTML(false)
		for rows.Next() {
			vals, err := rows.Values()
			if err != nil {
				return err
			}
			names := rows.FieldDescriptions()
			m := map[string]any{}
			for i, v := range vals {
				m[names[i].Name] = v
			}
			if err := enc.Encode(m); err != nil {
				return err
			}
		}
		files[name] = buf.Bytes()
		return rows.Err()
	}
	if err := jl("tickets.jsonl", `SELECT number, ref, canonical, hash, signature FROM pos_ticket
		WHERE device_id=$1 AND tenant_id=$2 AND issued_at >= $3 AND issued_at < $4 ORDER BY number`, dev, tenant, from, end); err != nil {
		return err
	}
	if err := jl("events.jsonl", `SELECT seq, kind, at, payload, prev_hash, hash, signature FROM pos_event
		WHERE device_id=$1 AND tenant_id=$2 AND at >= $3 AND at < $4 ORDER BY seq`, dev, tenant, from, end); err != nil {
		return err
	}
	// Closures are few and each seals a whole period: all of the device's are included.
	if err := jl("closures.jsonl", `SELECT kind, period, total_ttc, total_tax, grand_total, tickets, signature, payload FROM pos_closure
		WHERE device_id=$1 AND tenant_id=$2 ORDER BY kind, period`, dev, tenant); err != nil {
		return err
	}
	files["device.json"], _ = json.Marshal(map[string]string{"code": d.Code, "public_key": d.PublicKey, "genesis": d.Genesis})
	files["VERIFY.md"] = []byte(verifyMD)

	m := archiveManifest{GeneratedAt: time.Now().UTC().Format(time.RFC3339), Version: version.Version}
	for _, n := range order {
		sum := sha256.Sum256(files[n])
		m.Files = append(m.Files, manifestFile{n, hex.EncodeToString(sum[:])})
	}
	raw, _ := json.Marshal(m)
	m.Signature = hmacHex(h.masterKey, raw)
	files["manifest.json"], _ = json.Marshal(m)

	var out bytes.Buffer
	zw := zip.NewWriter(&out)
	for _, n := range append(order, "manifest.json") {
		w, err := zw.Create(n)
		if err != nil {
			return err
		}
		if _, err := w.Write(files[n]); err != nil {
			return err
		}
	}
	if err := zw.Close(); err != nil {
		return err
	}
	c.Response().Header().Set("Content-Disposition", `attachment; filename="pos-`+d.Code+`-`+c.QueryParam("from")+`-`+c.QueryParam("to")+`.zip"`)
	return c.Blob(http.StatusOK, "application/zip", out.Bytes())
}
