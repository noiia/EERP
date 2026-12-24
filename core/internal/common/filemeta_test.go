package common

import (
	"reflect"
	"testing"

	"go.uber.org/zap"
)

func TestCheckDependencies(t *testing.T) {
	Logger = zap.NewNop()
	tests := []struct {
		name        string
		files       FileMetaMap
		wantOK      bool
		wantMissing map[string][]string
	}{
		{
			name: "inactive dependency is not missing",
			files: FileMetaMap{
				"a": {Path: "/m/crm/module.json", Active: false},
				"b": {Path: "/m/crminheritdemo/module.json", Active: true, Dependences: []string{"crm"}},
			},
			wantOK:      true,
			wantMissing: map[string][]string{},
		},
		{
			name: "absent dependency is missing",
			files: FileMetaMap{
				"b": {Path: "/m/crminheritdemo/module.json", Active: true, Dependences: []string{"crm"}},
			},
			wantOK:      false,
			wantMissing: map[string][]string{"crm": {"crminheritdemo"}},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ok, missing := tt.files.CheckDependencies()
			if ok != tt.wantOK || !reflect.DeepEqual(missing, tt.wantMissing) {
				t.Fatalf("got (%v, %v), want (%v, %v)", ok, missing, tt.wantOK, tt.wantMissing)
			}
		})
	}
}
