// Package eerp is the library user cron code is written against
// (docs/adr/ADR-046-user-cron-code-wasm.md). A code cron is a package main
// with
//
//	func Run(ctx *eerp.Context) error
//
// Every call goes through the EERP API with the rights of the cron's run-as
// user: permissions, tenant isolation, field and row rules all apply. There
// is no other way out of the sandbox — no network, no files, no database.
package eerp

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
)

// Context is a run's handle on EERP.
type Context struct{}

// Query holds API query parameters: page, page_size, order=-created_at,
// filter[col]=v, search[col]=v, in[col]=a,b, gte[col]=v …
type Query map[string]string

// Page is one page of a list.
type Page struct {
	Data  []map[string]any `json:"data"`
	Total int              `json:"total"`
}

// Response is a raw API answer, for Call.
type Response struct {
	Status int             `json:"status"`
	Data   json.RawMessage `json:"data"`
	Error  string          `json:"error"`
}

type request struct {
	Method string            `json:"method"`
	Path   string            `json:"path"`
	Query  map[string]string `json:"query,omitempty"`
	Body   any               `json:"body,omitempty"`
}

// transport sends one request to the host; set by host_wasip1.go.
var transport func(req []byte) []byte

// Call sends any API request the run-as user may make. path is relative to
// /api/v1 ("crm/123") or absolute ("/api/v1/crm/123"). A status >= 400 is
// returned as an error, with the response.
func (c *Context) Call(method, path string, q Query, body any) (Response, error) {
	if len(path) == 0 || path[0] != '/' {
		path = "/api/v1/" + path
	}
	raw, err := json.Marshal(request{Method: method, Path: path, Query: q, Body: body})
	if err != nil {
		return Response{}, err
	}
	if transport == nil {
		return Response{}, fmt.Errorf("eerp: not running inside EERP")
	}
	var resp Response
	if err := json.Unmarshal(transport(raw), &resp); err != nil {
		return Response{}, fmt.Errorf("eerp: unreadable response: %w", err)
	}
	if resp.Error != "" {
		return resp, fmt.Errorf("eerp: %s %s: %s", method, path, resp.Error)
	}
	if resp.Status >= 400 {
		return resp, fmt.Errorf("eerp: %s %s: HTTP %d: %s", method, path, resp.Status, resp.Data)
	}
	return resp, nil
}

// List reads one page of an entity ("crm", "contact", …).
func (c *Context) List(entity string, q Query) (Page, error) {
	resp, err := c.Call("GET", entity, q, nil)
	if err != nil {
		return Page{}, err
	}
	var p Page
	return p, json.Unmarshal(resp.Data, &p)
}

// Get reads one record.
func (c *Context) Get(entity, id string) (map[string]any, error) {
	return c.record("GET", entity+"/"+url.PathEscape(id), nil)
}

// Create creates a record and returns it.
func (c *Context) Create(entity string, body map[string]any) (map[string]any, error) {
	return c.record("POST", entity, body)
}

// Update changes a record and returns it.
func (c *Context) Update(entity, id string, body map[string]any) (map[string]any, error) {
	return c.record("PUT", entity+"/"+url.PathEscape(id), body)
}

// Delete deletes a record.
func (c *Context) Delete(entity, id string) error {
	_, err := c.Call("DELETE", entity+"/"+url.PathEscape(id), nil, nil)
	return err
}

func (c *Context) record(method, path string, body any) (map[string]any, error) {
	resp, err := c.Call(method, path, nil, body)
	if err != nil {
		return nil, err
	}
	var rec map[string]any
	if len(resp.Data) > 0 && string(resp.Data) != "null" {
		err = json.Unmarshal(resp.Data, &rec)
	}
	return rec, err
}

// Log writes a line to the run's log (fmt.Println works too).
func (c *Context) Log(format string, args ...any) {
	fmt.Fprintf(os.Stdout, format+"\n", args...)
}
