package domain

import (
	"reflect"
	"testing"
)

func TestDiffSchemas(t *testing.T) {
	ref := Schema{"a": "1", "b": "2", "c": "3"}
	d := DiffSchemas(ref, Schema{"a": "1", "b": "9", "d": "4"})
	if !reflect.DeepEqual(d.Missing, []string{"c"}) || !reflect.DeepEqual(d.Changed, []string{"b: want 2 got 9"}) ||
		!reflect.DeepEqual(d.Extra, []string{"d"}) || !d.Failed() {
		t.Errorf("bad diff %+v", d)
	}
	if DiffSchemas(ref, Schema{"a": "1", "b": "2", "c": "3", "x": "y"}).Failed() {
		t.Error("extras alone must not fail")
	}
	nv := DiffSchemas(Schema{"notvalid:t.c": ""}, Schema{"notvalid:t.c": ""})
	if nv.Failed() || !reflect.DeepEqual(nv.NotValid, []string{"constraint:t.c"}) || len(nv.Extra) > 0 {
		t.Errorf("not valid marker: %+v", nv)
	}
}

func TestDiffSchemas_LegacyRenames(t *testing.T) {
	ref := Schema{
		"column:invoice.id":           "uuid|null||",
		"column:sale_tax.rank":        "integer|not null||0|",
		"index:idx_invoice_tenant_id": "CREATE INDEX idx_invoice_tenant_id ON invoice USING btree (tenant_id)",
		"constraint:invoice.check":    "CHECK ((number <> ''::text))",
	}
	got := Schema{
		"column:legacy_invoice.id":        "uuid|null||",
		"column:legacy_sale_tax.rank":     "integer|not null||0|",
		"index:idx_invoice_tenant_id":     "CREATE INDEX idx_invoice_tenant_id ON legacy_invoice USING btree (tenant_id)",
		"constraint:legacy_invoice.check": "CHECK ((number <> ''::text))",
	}
	if d := DiffSchemas(ref, got); d.Failed() || len(d.Extra) > 0 {
		t.Errorf("legacy renames must match the fresh schema, got %+v", d)
	}
	// A real drift under a renamed table still fails.
	got["column:legacy_invoice.id"] = "text|null||"
	if d := DiffSchemas(ref, got); !d.Failed() {
		t.Errorf("changed column under legacy_invoice must fail, got %+v", d)
	}
}
