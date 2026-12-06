package eerp

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestContext(t *testing.T) {
	var last request
	transport = func(req []byte) []byte {
		_ = json.Unmarshal(req, &last)
		switch {
		case last.Path == "/api/v1/crm" && last.Method == "GET":
			return []byte(`{"status":200,"data":{"data":[{"id":"1"}],"total":1}}`)
		case strings.HasPrefix(last.Path, "/api/v1/crm/"):
			return []byte(`{"status":403,"data":{"error":"forbidden"}}`)
		default:
			return []byte(`{"error":"API call limit reached"}`)
		}
	}
	defer func() { transport = nil }()
	ctx := &Context{}

	page, err := ctx.List("crm", Query{"page_size": "1"})
	if err != nil || page.Total != 1 || page.Data[0]["id"] != "1" || last.Query["page_size"] != "1" {
		t.Fatalf("List = %+v, %v (query %v)", page, err, last.Query)
	}
	if _, err := ctx.Update("crm", "1", map[string]any{"x": 1}); err == nil || !strings.Contains(err.Error(), "403") {
		t.Errorf("Update error = %v, want HTTP 403", err)
	}
	if last.Method != "PUT" || last.Path != "/api/v1/crm/1" {
		t.Errorf("Update sent %s %s", last.Method, last.Path)
	}
	if err := ctx.Delete("contact", "2"); err == nil || !strings.Contains(err.Error(), "limit") {
		t.Errorf("Delete error = %v, want the host error", err)
	}
}
