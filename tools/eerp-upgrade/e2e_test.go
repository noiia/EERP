package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"core/internal/dbmanage"
	"core/internal/testdb"
	"core/internal/version"
	"core/tools/eerp-upgrade/internal/bundle"
	"core/tools/eerp-upgrade/internal/testenv"
)

func TestMain(m *testing.M) { testenv.Main(m) }

func TestUpgradeFrom_v0_108_0(t *testing.T) {
	cfg := testdb.Config(t)
	cfgPath := os.Getenv("CONFIG")
	ctx := context.Background()
	out := filepath.Join(t.TempDir(), "out.zip")
	rep, err := run(ctx, cfg, args{ConfigPath: cfgPath, In: "testdata/v0.108.0.zip", Out: out})
	if err != nil {
		t.Fatal(err)
	}
	if rep.Diff.Failed() {
		t.Fatalf("diff: %s", rep)
	}
	in, err := bundle.Open(out)
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	if in.Version != strings.TrimPrefix(version.Version, "v") {
		t.Errorf("output version = %q, want %q", in.Version, version.Version)
	}
	dump := filepath.Join(t.TempDir(), "out.dump")
	if err := in.ExtractDump(dump); err != nil {
		t.Fatal(err)
	}
	name := testenv.TempDB(t, cfg, "e2e")
	if err := dbmanage.PgRestore(ctx, dbmanage.ConnFromConfig(cfg), name, dump); err != nil {
		t.Fatal(err)
	}
	c := testenv.Connect(t, cfg, name)
	const invoiceID = "00000000-0000-4000-8000-000000000030"
	const saleLineID = "00000000-0000-4000-8000-000000000031"
	for q, want := range map[string]int{
		// event.backfillContacts: the unlinked booking got a contact
		`SELECT count(*) FROM event_booking WHERE contact_id IS NOT NULL`: 1,
		// remaining_seats is new since v0.108.0 and generated from the seeded row
		`SELECT remaining_seats FROM event_session`:                  7,
		`SELECT count(*) FROM pg_tables WHERE tablename = 'project'`: 1,
		`SELECT count(*) FROM quote_line`:                            1,
		// accounting.MigrateLegacySale: the seeded paid invoice became a
		// posted, paid account_move with its payment, line, tax link and
		// recipient, the legacy table was renamed, and anchors re-keyed.
		`SELECT count(*) FROM account_move WHERE id = '` + invoiceID + `' AND state = 'posted' AND payment_state = 'paid' AND number = 'INV-2026-0001'`: 1,
		`SELECT count(*) FROM account_payment WHERE move_id = '` + invoiceID + `'`:                                                                      1,
		`SELECT count(*) FROM account_move_line WHERE move_id = '` + invoiceID + `'`:                                                                    1,
		`SELECT count(*) FROM account_move_line_tax WHERE move_line_id = '` + saleLineID + `'`:                                                          1,
		`SELECT count(*) FROM account_move_recipient WHERE move_id = '` + invoiceID + `'`:                                                               1,
		`SELECT count(*) FROM pg_tables WHERE tablename = 'legacy_invoice'`:                                                                             1,
		`SELECT count(*) FROM pg_tables WHERE tablename = 'invoice'`:                                                                                    0,
		`SELECT count(*) FROM picture WHERE table_name = 'account_move'`:                                                                                1,
		`SELECT count(*) FROM chatter_message WHERE table_name = 'account_move'`:                                                                        1,
	} {
		var got int
		if err := c.QueryRow(ctx, q).Scan(&got); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		if got != want {
			t.Errorf("%s = %d, want %d", q, got, want)
		}
	}
}
