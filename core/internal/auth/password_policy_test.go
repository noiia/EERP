package auth

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"testing"

	"github.com/google/uuid"
)

// The same vectors drive the frontend's checklist (core-front password-policy.test.ts),
// so the live rules and the server agree.
func TestPasswordPolicyVectors(t *testing.T) {
	raw, err := os.ReadFile("testdata/password_policy_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors []struct {
		Name     string         `json:"name"`
		Policy   PasswordPolicy `json:"policy"`
		Password string         `json:"password"`
		Failed   []string       `json:"failed"`
	}
	if err := json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	for _, v := range vectors {
		t.Run(v.Name, func(t *testing.T) {
			got := v.Policy.Check(v.Password)
			if len(got) == 0 && len(v.Failed) == 0 {
				return
			}
			if !reflect.DeepEqual(got, v.Failed) {
				t.Errorf("Check(%q) = %v, want %v", v.Password, got, v.Failed)
			}
		})
	}
}

func TestPasswordPolicyMessage(t *testing.T) {
	got := DefaultPasswordPolicy.Message([]string{"min_length", "special"})
	want := "Password must have at least 12 characters and a special character."
	if got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}

type memSettings map[string]string

func (m memSettings) Get(_ context.Context, tenant, company uuid.UUID, key string) (string, bool, error) {
	v, ok := m[tenant.String()+company.String()+key]
	return v, ok, nil
}

func (m memSettings) Set(_ context.Context, tenant, company uuid.UUID, key, value string) error {
	m[tenant.String()+company.String()+key] = value
	return nil
}

func TestPasswordPolicyStore(t *testing.T) {
	ctx := context.Background()
	tenant := uuid.New()

	t.Run("absent reads the default", func(t *testing.T) {
		p, err := NewPasswordPolicyStore(memSettings{}).Load(ctx, tenant)
		if err != nil || p != DefaultPasswordPolicy {
			t.Errorf("got %+v, %v", p, err)
		}
	})
	t.Run("unreadable reads the default", func(t *testing.T) {
		m := memSettings{tenant.String() + uuid.Nil.String() + PasswordPolicyKey: "{nope"}
		p, err := NewPasswordPolicyStore(m).Load(ctx, tenant)
		if err != nil || p != DefaultPasswordPolicy {
			t.Errorf("got %+v, %v", p, err)
		}
	})
	t.Run("round trip, every rule off", func(t *testing.T) {
		s := NewPasswordPolicyStore(memSettings{})
		want := PasswordPolicy{MinLength: 8}
		if err := s.Save(ctx, tenant, want); err != nil {
			t.Fatal(err)
		}
		if p, err := s.Load(ctx, tenant); err != nil || p != want {
			t.Errorf("got %+v, %v", p, err)
		}
	})
	for _, n := range []int{7, 73} {
		if err := NewPasswordPolicyStore(memSettings{}).Save(ctx, tenant, PasswordPolicy{MinLength: n}); !errors.Is(err, ErrInvalidPasswordPolicy) {
			t.Errorf("min_length %d: got %v", n, err)
		}
	}
}
