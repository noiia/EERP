package locks

import (
	"go/ast"
	"go/parser"
	"go/token"
	"testing"
)

// Every key in locks.go is distinct: a collision would make two unrelated jobs
// exclude each other (or worse, one release the other's lock) without an error.
// Parsing the file means a new constant can't be forgotten in some list.
func TestKeysAreUnique(t *testing.T) {
	f, err := parser.ParseFile(token.NewFileSet(), "locks.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]string{}
	for _, d := range f.Decls {
		g, ok := d.(*ast.GenDecl)
		if !ok || g.Tok != token.CONST {
			continue
		}
		for _, s := range g.Specs {
			v := s.(*ast.ValueSpec)
			for i, name := range v.Names {
				lit, ok := v.Values[i].(*ast.BasicLit)
				if !ok {
					t.Fatalf("%s must be a plain integer literal", name.Name)
				}
				if other, dup := seen[lit.Value]; dup {
					t.Fatalf("%s and %s share the key %s", name.Name, other, lit.Value)
				}
				seen[lit.Value] = name.Name
			}
		}
	}
	if len(seen) < 4 {
		t.Fatalf("found %d keys, expected at least 4", len(seen))
	}
}
