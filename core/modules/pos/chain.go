package pos

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math/big"

	"github.com/google/uuid"
)

// Wire shapes of a till's tickets and events. The device (TypeScript twin)
// and the server must produce identical canonical bytes, pinned by
// testdata/chain_vectors.json.
type WireLine struct {
	ProductID string  `json:"product_id"`
	VariantID *string `json:"variant_id"`
	Name      string  `json:"name"`
	Quantity  int64   `json:"quantity"`
	UnitTTC   int64   `json:"unit_ttc"`
	TotalTTC  int64   `json:"total_ttc"`
	Tax       int64   `json:"tax"`
	RateBP    int64   `json:"rate_bp"`
}

type WirePayment struct {
	Method        string  `json:"method"`
	Amount        int64   `json:"amount"`
	CardPaymentID *string `json:"card_payment_id"`
}

type WireTicket struct {
	DeviceCode string        `json:"device_code"`
	Number     int64         `json:"number"`
	SessionID  string        `json:"session_id"`
	MarketID   string        `json:"market_id"`
	Kind       string        `json:"kind"`
	CancelsRef *string       `json:"cancels_ref"`
	IssuedAt   string        `json:"issued_at"`
	Lines      []WireLine    `json:"lines"`
	Payments   []WirePayment `json:"payments"`
	TotalTTC   int64         `json:"total_ttc"`
	TotalTax   int64         `json:"total_tax"`
	Change     int64         `json:"change"`
	GrandTotal int64         `json:"grand_total"`
	PrevHash   string        `json:"prev_hash"`
	Hash       string        `json:"hash"`
	Signature  string        `json:"signature"`
}

type WireEvent struct {
	DeviceCode string `json:"device_code"`
	Seq        int64  `json:"seq"`
	Kind       string `json:"kind"`
	At         string `json:"at"`
	Payload    string `json:"payload"`
	PrevHash   string `json:"prev_hash"`
	Hash       string `json:"hash"`
	Signature  string `json:"signature"`
}

// encode writes a JSON array with no HTML escaping and no trailing newline.
// Go always escapes U+2028/U+2029 as  / ; the TS twin must do the same.
func encode(v []any) []byte {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v) // []any of strings/ints/nil never fails
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n"))
}

func CanonicalTicket(t WireTicket) []byte {
	lines := make([]any, 0, len(t.Lines))
	for _, l := range t.Lines {
		lines = append(lines, []any{l.ProductID, l.VariantID, l.Name, l.Quantity, l.UnitTTC, l.TotalTTC, l.Tax, l.RateBP})
	}
	pays := make([]any, 0, len(t.Payments))
	for _, p := range t.Payments {
		pays = append(pays, []any{p.Method, p.Amount, p.CardPaymentID})
	}
	return encode([]any{1, t.DeviceCode, t.Number, t.SessionID, t.MarketID, t.Kind, t.CancelsRef, t.IssuedAt,
		lines, pays, t.TotalTTC, t.TotalTax, t.Change, t.GrandTotal, t.PrevHash})
}

func CanonicalEvent(e WireEvent) []byte {
	return encode([]any{1, e.DeviceCode, e.Seq, e.Kind, e.At, e.Payload, e.PrevHash})
}

// ChainHash is hex(sha256(canonical || prev)).
func ChainHash(canonical []byte, prev string) string {
	h := sha256.New()
	h.Write(canonical)
	h.Write([]byte(prev))
	return hex.EncodeToString(h.Sum(nil))
}

// Genesis is the first prev hash of a device's ticket chain and of its event chain.
func Genesis(deviceID uuid.UUID) string {
	sum := sha256.Sum256([]byte("eerp-pos-genesis:" + deviceID.String()))
	return hex.EncodeToString(sum[:])
}

// parsePublicKey decodes a std-base64 SPKI DER ECDSA P-256 public key.
func parsePublicKey(publicKeyB64 string) (*ecdsa.PublicKey, error) {
	der, err := base64.StdEncoding.DecodeString(publicKeyB64)
	if err != nil {
		return nil, errors.New("pos: public key is not base64")
	}
	parsed, err := x509.ParsePKIXPublicKey(der)
	if err != nil {
		return nil, errors.New("pos: public key is not SPKI DER")
	}
	pub, ok := parsed.(*ecdsa.PublicKey)
	if !ok || pub.Curve != elliptic.P256() {
		return nil, errors.New("pos: public key is not ECDSA P-256")
	}
	return pub, nil
}

// VerifySignature checks a WebCrypto ECDSA P-256/SHA-256 signature (raw r||s)
// over the 32 hash bytes. WebCrypto digests its input, so we verify sha256(hashBytes).
func VerifySignature(publicKeyB64, hashHex, sigB64 string) error {
	pub, err := parsePublicKey(publicKeyB64)
	if err != nil {
		return err
	}
	hb, err := hex.DecodeString(hashHex)
	if err != nil || len(hb) != 32 {
		return errors.New("pos: hash is not 32 hex bytes")
	}
	sig, err := base64.StdEncoding.DecodeString(sigB64)
	if err != nil || len(sig) != 64 {
		return errors.New("pos: signature must be 64 base64 bytes")
	}
	digest := sha256.Sum256(hb)
	if !ecdsa.Verify(pub, digest[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		return errors.New("pos: signature mismatch")
	}
	return nil
}
