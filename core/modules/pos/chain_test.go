package pos

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"testing"

	"github.com/google/uuid"
)

type vectorFile struct {
	Tickets []struct {
		Ticket    WireTicket `json:"ticket"`
		Canonical string     `json:"canonical"`
		Prev      string     `json:"prev"`
		Hash      string     `json:"hash"`
	} `json:"tickets"`
	Events []struct {
		Event     WireEvent `json:"event"`
		Canonical string    `json:"canonical"`
		Prev      string    `json:"prev"`
		Hash      string    `json:"hash"`
	} `json:"events"`
	Signatures []struct {
		PublicKey string `json:"public_key"`
		Hash      string `json:"hash"`
		Signature string `json:"signature"`
	} `json:"signatures"`
}

func sp(s string) *string { return &s }

// sourceVectors are the inputs; with POS_GEN_VECTORS=1 the test rewrites the
// expected values from the implementation (review the diff by hand).
func sourceVectors() vectorFile {
	var f vectorFile
	add := func(t WireTicket, prev string) {
		f.Tickets = append(f.Tickets, struct {
			Ticket    WireTicket `json:"ticket"`
			Canonical string     `json:"canonical"`
			Prev      string     `json:"prev"`
			Hash      string     `json:"hash"`
		}{Ticket: t, Prev: prev})
	}
	g := Genesis(uuid.MustParse("00000000-0000-0000-0000-000000000001"))
	add(WireTicket{DeviceCode: "T01", Number: 1, SessionID: "s1", MarketID: "m1", Kind: "sale", IssuedAt: "2026-11-28T09:30:00.123Z",
		Lines:    []WireLine{{ProductID: "p1", Name: "Miel", Quantity: 2, UnitTTC: 600, TotalTTC: 1200, Tax: 200, RateBP: 2000}},
		Payments: []WirePayment{{Method: "cash", Amount: 1500}}, TotalTTC: 1200, TotalTax: 200, Change: 300, GrandTotal: 1200}, g)
	add(WireTicket{DeviceCode: "T01", Number: 2, SessionID: "s1", MarketID: "m1", Kind: "sale", IssuedAt: "2026-11-28T09:31:00.000Z",
		Lines:    []WireLine{{ProductID: "p2", VariantID: sp("v2"), Name: "Miel & <Thym> é € 🍯   ", Quantity: 1, UnitTTC: 550, TotalTTC: 550, Tax: 30, RateBP: 550}},
		Payments: []WirePayment{{Method: "card", Amount: 550, CardPaymentID: sp("pay_1")}}, TotalTTC: 550, TotalTax: 30, GrandTotal: 550}, "aa")
	add(WireTicket{DeviceCode: "T01", Number: 3, SessionID: "s1", MarketID: "m1", Kind: "cancel", CancelsRef: sp("T01-000001"), IssuedAt: "2026-11-28T09:40:00.500Z",
		Lines:    []WireLine{{ProductID: "p1", Name: "Miel", Quantity: -2, UnitTTC: 600, TotalTTC: -1200, Tax: -200, RateBP: 2000}},
		Payments: []WirePayment{{Method: "cash", Amount: -1200}}, TotalTTC: -1200, TotalTax: -200, GrandTotal: -1200}, "bb")
	f.Events = append(f.Events, struct {
		Event     WireEvent `json:"event"`
		Canonical string    `json:"canonical"`
		Prev      string    `json:"prev"`
		Hash      string    `json:"hash"`
	}{Event: WireEvent{DeviceCode: "T01", Seq: 1, Kind: "session_open", At: "2026-11-28T09:00:00.000Z", Payload: `{"float":5000,"note":"é<&>"}`}, Prev: g})
	add(WireTicket{DeviceCode: "T01", Number: 4, SessionID: "s1", MarketID: "m1", Kind: "sale", IssuedAt: "2026-11-28T09:41:00.000Z",
		Lines:    []WireLine{{ProductID: "p3", Name: "a\u0001b\bc\fd\ne", Quantity: 1, UnitTTC: 100, TotalTTC: 100, Tax: 17, RateBP: 2000}},
		Payments: []WirePayment{{Method: "cash", Amount: 100}}, TotalTTC: 100, TotalTax: 17, GrandTotal: 100}, "cc")
	return f
}

func TestCanonicalTicket_Vectors(t *testing.T) {
	const path = "testdata/chain_vectors.json"
	if os.Getenv("POS_GEN_VECTORS") == "1" {
		f := sourceVectors()
		if old, err := os.ReadFile(path); err == nil { // signatures come from real WebCrypto, never regenerated
			var prev vectorFile
			if json.Unmarshal(old, &prev) == nil {
				f.Signatures = prev.Signatures
			}
		}
		for i := range f.Tickets {
			v := &f.Tickets[i]
			v.Ticket.PrevHash = v.Prev
			v.Canonical = string(CanonicalTicket(v.Ticket))
			v.Hash = ChainHash([]byte(v.Canonical), v.Prev)
		}
		for i := range f.Events {
			v := &f.Events[i]
			v.Event.PrevHash = v.Prev
			v.Canonical = string(CanonicalEvent(v.Event))
			v.Hash = ChainHash([]byte(v.Canonical), v.Prev)
		}
		b, _ := json.MarshalIndent(f, "", "  ")
		if err := os.WriteFile(path, append(b, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var f vectorFile
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Tickets) < 3 || len(f.Events) < 1 {
		t.Fatal("too few vectors")
	}
	for i, v := range f.Tickets {
		if got := string(CanonicalTicket(v.Ticket)); got != v.Canonical {
			t.Errorf("ticket %d canonical:\n got %s\nwant %s", i, got, v.Canonical)
		}
		if got := ChainHash([]byte(v.Canonical), v.Prev); got != v.Hash {
			t.Errorf("ticket %d hash %s want %s", i, got, v.Hash)
		}
	}
	for i, v := range f.Events {
		if got := string(CanonicalEvent(v.Event)); got != v.Canonical {
			t.Errorf("event %d canonical:\n got %s\nwant %s", i, got, v.Canonical)
		}
		if got := ChainHash([]byte(v.Canonical), v.Prev); got != v.Hash {
			t.Errorf("event %d hash %s want %s", i, got, v.Hash)
		}
	}
	// Hand-checked first vector.
	want := `[1,"T01",1,"s1","m1","sale",null,"2026-11-28T09:30:00.123Z",[["p1",null,"Miel",2,600,1200,200,2000]],[["cash",1500,null]],1200,200,300,1200,"` + f.Tickets[0].Prev + `"]`
	if f.Tickets[0].Canonical != want {
		t.Errorf("hand-checked canonical mismatch:\n got %s\nwant %s", f.Tickets[0].Canonical, want)
	}
}

func TestVerifySignature(t *testing.T) {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	der, _ := x509.MarshalPKIXPublicKey(&key.PublicKey)
	pub := base64.StdEncoding.EncodeToString(der)
	hashHex := ChainHash([]byte("x"), "y")
	hb, _ := hex.DecodeString(hashHex)
	digest := sha256.Sum256(hb) // WebCrypto hashes its input again
	r, s, _ := ecdsa.Sign(rand.Reader, key, digest[:])
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	s.FillBytes(sig[32:])
	b64 := base64.StdEncoding.EncodeToString(sig)

	if err := VerifySignature(pub, hashHex, b64); err != nil {
		t.Fatal(err)
	}
	bad := append([]byte(nil), sig...)
	bad[10] ^= 1
	if VerifySignature(pub, hashHex, base64.StdEncoding.EncodeToString(bad)) == nil {
		t.Error("flipped bit accepted")
	}
	if VerifySignature(pub, hashHex, base64.StdEncoding.EncodeToString(append(sig, 0))) == nil {
		t.Error("65-byte signature accepted")
	}
	if VerifySignature(pub, "zz", b64) == nil || VerifySignature("!!", hashHex, b64) == nil || VerifySignature(base64.StdEncoding.EncodeToString([]byte("junk")), hashHex, b64) == nil {
		t.Error("bad inputs accepted")
	}
	k384, _ := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	d384, _ := x509.MarshalPKIXPublicKey(&k384.PublicKey)
	if VerifySignature(base64.StdEncoding.EncodeToString(d384), hashHex, b64) == nil {
		t.Error("non P-256 key accepted")
	}
	if VerifySignature(pub, hashHex, "!!") == nil {
		t.Error("bad base64 sig accepted")
	}
}

func TestVerifySignature_WebCryptoVector(t *testing.T) {
	raw, err := os.ReadFile("testdata/chain_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var f vectorFile
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Signatures) == 0 {
		t.Fatal("no signature vectors")
	}
	for i, v := range f.Signatures {
		if err := VerifySignature(v.PublicKey, v.Hash, v.Signature); err != nil {
			t.Errorf("signature %d: %v", i, err)
		}
	}
}

func TestGenesis(t *testing.T) {
	id := uuid.MustParse("00000000-0000-0000-0000-000000000001")
	sum := sha256.Sum256([]byte("eerp-pos-genesis:" + id.String()))
	if got := Genesis(id); got != hex.EncodeToString(sum[:]) || len(got) != 64 {
		t.Errorf("genesis %s", got)
	}
}
