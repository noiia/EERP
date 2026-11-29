package payment

import (
	"context"
	"testing"

	"github.com/google/uuid"
)

type fakeTerminal struct{ configured bool }

func (f fakeTerminal) Configured(context.Context, uuid.UUID) (bool, error) { return f.configured, nil }
func (fakeTerminal) PairReader(context.Context, uuid.UUID, string, string) (Reader, error) {
	return Reader{}, nil
}
func (fakeTerminal) Readers(context.Context, uuid.UUID) ([]Reader, error) { return nil, nil }
func (fakeTerminal) StartPayment(context.Context, uuid.UUID, string, TerminalPayment) (string, error) {
	return "", nil
}
func (fakeTerminal) Status(context.Context, uuid.UUID, string, string) (TerminalStatus, error) {
	return TerminalPending, nil
}
func (fakeTerminal) Cancel(context.Context, uuid.UUID, string) error { return nil }

func TestAvailableTerminal(t *testing.T) {
	t.Cleanup(reset)
	ctx, tenant := context.Background(), uuid.New()
	if _, ok, _ := AvailableTerminal(ctx, tenant); ok {
		t.Fatal("a terminal is available with none registered")
	}
	RegisterTerminal("off_module", fakeTerminal{configured: true})
	RegisterTerminal("unconfigured", fakeTerminal{configured: false})
	active := map[string]bool{"unconfigured": true}
	SetActiveCheck(func(name string) bool { return active[name] })
	if _, ok, _ := AvailableTerminal(ctx, tenant); ok {
		t.Fatal("inactive or unconfigured terminals count as available")
	}
	active["off_module"] = true
	r, ok, err := AvailableTerminal(ctx, tenant)
	if err != nil || !ok || r.Name != "off_module" {
		t.Fatalf("AvailableTerminal = %+v %v %v, want the active, configured terminal", r, ok, err)
	}
}

func TestLookupTerminal(t *testing.T) {
	t.Cleanup(reset)
	if _, ok := LookupTerminal("sumup"); ok {
		t.Fatal("LookupTerminal found a terminal that was never registered")
	}
	RegisterTerminal("sumup", fakeTerminal{configured: true})
	if p, ok := LookupTerminal("sumup"); !ok || p == nil {
		t.Fatal("LookupTerminal by name failed")
	}
	if _, ok := LookupTerminal("unknown"); ok {
		t.Fatal("LookupTerminal matched an unknown module")
	}
}

func TestTerminalAndCheckoutRegistriesAreSeparate(t *testing.T) {
	t.Cleanup(reset)
	RegisterTerminal("sumup", fakeTerminal{configured: true})
	if _, ok := Lookup("sumup"); ok {
		t.Fatal("a terminal leaked into the hosted-checkout registry")
	}
}
