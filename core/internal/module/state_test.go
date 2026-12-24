package module

import (
	"strings"
	"testing"
)

func TestReconcile(t *testing.T) {
	h := func(s string) string { return hashManifest([]byte(s)) }
	t.Run("new module seeds from file", func(t *testing.T) {
		f := `{"name":"crm","active":false,"version":"1"}`
		n, err := reconcile(nil, []byte(f))
		if err != nil || n.Active || n.ManifestHash != h(f) || n.Name != "crm" {
			t.Fatalf("got %+v %v", n, err)
		}
	})
	t.Run("unchanged file keeps db", func(t *testing.T) {
		f := `{"name":"crm","active":true}`
		s := &ModuleState{Name: "crm", Active: false, Manifest: f, ManifestHash: h(f)}
		n, err := reconcile(s, []byte(f))
		if err != nil || n.Active || n.ManifestHash != h(f) {
			t.Fatalf("got %+v %v", n, err)
		}
	})
	t.Run("version bump keeps active", func(t *testing.T) {
		old := `{"active":true,"version":"1"}`
		f := `{"active":true,"version":"2"}`
		s := &ModuleState{Name: "crm", Active: false, Manifest: old, ManifestHash: h(old)}
		n, err := reconcile(s, []byte(f))
		if err != nil || n.Active || !strings.Contains(n.Manifest, `"version":"2"`) || n.ManifestHash != h(f) {
			t.Fatalf("got %+v %v", n, err)
		}
	})
	t.Run("deliberate active edit wins", func(t *testing.T) {
		old, f := `{"active":true}`, `{"active":false}`
		s := &ModuleState{Name: "crm", Active: true, Manifest: old, ManifestHash: h(old)}
		n, err := reconcile(s, []byte(f))
		if err != nil || n.Active {
			t.Fatalf("got %+v %v", n, err)
		}
	})
	t.Run("new module with auto_install seeds active", func(t *testing.T) {
		f := `{"name":"crm","active":false,"auto_install":true}`
		n, err := reconcile(nil, []byte(f))
		if err != nil || !n.Active || n.ManifestHash != h(f) || n.Name != "crm" {
			t.Fatalf("got %+v %v", n, err)
		}
	})
	t.Run("new module with auto_install false keeps file active", func(t *testing.T) {
		f := `{"name":"crm","active":false,"auto_install":false}`
		n, err := reconcile(nil, []byte(f))
		if err != nil || n.Active {
			t.Fatalf("got %+v %v", n, err)
		}
	})
	t.Run("stored inactive row is not resurrected by auto_install", func(t *testing.T) {
		f := `{"name":"crm","active":false,"auto_install":true}`
		s := &ModuleState{Name: "crm", Active: false, Manifest: f, ManifestHash: h(f)}
		n, err := reconcile(s, []byte(f))
		if err != nil || n.Active {
			t.Fatalf("got %+v %v", n, err)
		}
	})
	t.Run("stored inactive row with changed manifest is not resurrected by auto_install", func(t *testing.T) {
		old := `{"name":"crm","active":false,"version":"1"}`
		f := `{"name":"crm","active":false,"auto_install":true,"version":"2"}`
		s := &ModuleState{Name: "crm", Active: false, Manifest: old, ManifestHash: h(old)}
		n, err := reconcile(s, []byte(f))
		if err != nil || n.Active || n.ManifestHash != h(f) || !strings.Contains(n.Manifest, `"version":"2"`) {
			t.Fatalf("got %+v %v", n, err)
		}
	})
	t.Run("new module with non-bool auto_install seeds inactive", func(t *testing.T) {
		f := `{"name":"crm","active":false,"auto_install":"yes"}`
		n, err := reconcile(nil, []byte(f))
		if err != nil || n.Active || n.ManifestHash != h(f) || n.Name != "crm" {
			t.Fatalf("got %+v %v", n, err)
		}
	})
	t.Run("invalid json", func(t *testing.T) {
		if _, err := reconcile(nil, []byte("{")); err == nil {
			t.Fatal("want error")
		}
	})
}
