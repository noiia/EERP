package domain

import "testing"

func TestSelectSteps(t *testing.T) {
	all := []Step{
		{Release: "0.180.0", Pre: true, Name: "b"},
		{Release: "0.150.0", Pre: true, Name: "a"},
		{Release: "0.160.0", Pre: false, Name: "c"},
	}
	names := func(s []Step) string {
		o := ""
		for _, x := range s {
			o += x.Name
		}
		return o
	}
	for _, c := range []struct {
		target string
		pre    bool
		want   string
	}{{"0.170.0", true, "a"}, {"dev", true, "ab"}, {"dev", false, "c"}} {
		if got := names(SelectSteps(all, c.target, c.pre)); got != c.want {
			t.Errorf("SelectSteps(%s, pre=%v) = %q, want %q", c.target, c.pre, got, c.want)
		}
	}
}
