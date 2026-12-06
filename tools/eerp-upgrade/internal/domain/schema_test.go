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
