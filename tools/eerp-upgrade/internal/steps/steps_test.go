package steps

import (
	"testing"

	"core/tools/eerp-upgrade/internal/domain"
)

func TestAccountingStep(t *testing.T) {
	var found *domain.Step
	count := 0
	for i := range All {
		if All[i].Name == "accounting: move sale invoices" {
			count++
			found = &All[i]
		}
	}
	if count != 1 {
		t.Fatalf("All contains %d steps named %q, want exactly 1", count, "accounting: move sale invoices")
	}
	if found.Release != "0.254.0" {
		t.Errorf("accounting step Release = %q, want %q", found.Release, "0.254.0")
	}
	if found.Pre {
		t.Errorf("accounting step Pre = true, want false (post step)")
	}
	if found.Run == nil {
		t.Errorf("accounting step Run is nil")
	}

	got := domain.SelectSteps(All, "0.254.0", false)
	if len(got) != 1 || got[0].Name != "accounting: move sale invoices" {
		t.Errorf("SelectSteps(All, %q, false) = %v, want the accounting step", "0.254.0", got)
	}
	if got := domain.SelectSteps(All, "0.253.0", false); len(got) != 0 {
		t.Errorf("SelectSteps(All, %q, false) = %v, want none", "0.253.0", got)
	}
}
