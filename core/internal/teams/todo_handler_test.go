package teams_test

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"core/internal/auth"
	"core/internal/notify"
	"core/internal/teams"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

type stubNotifier struct {
	mu   sync.Mutex
	sent []notify.Message
	to   []uuid.UUID
	only uuid.UUID // when set, other tenants' notifications are dropped (sweeps span every tenant)
}

func (s *stubNotifier) Personal(_ context.Context, tenant, user uuid.UUID, m notify.Message) (notify.Notification, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.only != uuid.Nil && tenant != s.only {
		return notify.Notification{}, nil
	}
	s.sent, s.to = append(s.sent, m), append(s.to, user)
	return notify.Notification{}, nil
}

type stubPusher struct {
	mu     sync.Mutex
	frames []struct {
		users []uuid.UUID
		body  string
	}
}

func (s *stubPusher) SendToUsers(_ uuid.UUID, users []uuid.UUID, payload []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.frames = append(s.frames, struct {
		users []uuid.UUID
		body  string
	}{users, string(payload)})
}

func todoFixture(t *testing.T) (fixture, *stubNotifier, *stubPusher) {
	t.Helper()
	f := newFixture(t)
	n, p := &stubNotifier{}, &stubPusher{}
	f.h = teams.NewHandler(f.repo, auth.NewUserRepository(f.app.DB), p, n, nil)
	t.Cleanup(func() {
		_, _ = f.app.DB.Exec(context.Background(), `DELETE FROM todo_item WHERE tenant_id = $1`, f.tenant)
		_, _ = f.app.DB.Exec(context.Background(), `DELETE FROM todo_list WHERE tenant_id = $1`, f.tenant)
	})
	return f, n, p
}

func decodeID(t *testing.T, body string) string {
	t.Helper()
	var v struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal([]byte(body), &v); err != nil || v.ID == "" {
		t.Fatalf("no id in %s", body)
	}
	return v.ID
}

func TestTodoRoutes(t *testing.T) {
	f, notes, pushes := todoFixture(t)
	team := map[string]string{"id": f.team.String()}

	// Team lists: owners and members create, guests read, outsiders get 404.
	for _, c := range []struct {
		user uuid.UUID
		want int
	}{{f.owner, 201}, {f.member, 201}, {f.guest, 403}, {f.outside, 404}} {
		if rec := serve(t, f.h.CreateTeamTodoList, "POST", `{"name":"L"}`, f.as(c.user), team); rec.Code != c.want {
			t.Fatalf("create by %v = %d, want %d: %s", c.user, rec.Code, c.want, rec.Body)
		}
	}
	rec := serve(t, f.h.CreateTeamTodoList, "POST", `{"name":"Sprint"}`, f.as(f.member), team)
	list := decodeID(t, rec.Body.String())
	byList := map[string]string{"list": list}
	if rec := serve(t, f.h.ListTeamTodoLists, "GET", "", f.as(f.guest), team); rec.Code != 200 || !strings.Contains(rec.Body.String(), "Sprint") {
		t.Fatalf("guest list = %d %s", rec.Code, rec.Body)
	}
	if rec := serve(t, f.h.ListTodoItems, "GET", "", f.as(f.outside), byList); rec.Code != 404 {
		t.Fatalf("outsider items = %d", rec.Code)
	}
	if rec := serve(t, f.h.CreateTeamTodoList, "POST", `{"name":"  "}`, f.as(f.owner), team); rec.Code != 422 {
		t.Fatalf("blank name = %d", rec.Code)
	}

	t.Run("only the creator or a team owner renames or deletes a list", func(t *testing.T) {
		mine := decodeID(t, serve(t, f.h.CreateTeamTodoList, "POST", `{"name":"Owner's"}`, f.as(f.owner), team).Body.String())
		if rec := serve(t, f.h.UpdateTodoList, "PUT", `{"name":"X"}`, f.as(f.member), map[string]string{"list": mine}); rec.Code != 403 {
			t.Fatalf("member renames owner's list = %d", rec.Code)
		}
		if rec := serve(t, f.h.UpdateTodoList, "PUT", `{"name":"Sprint 2"}`, f.as(f.owner), byList); rec.Code != 200 {
			t.Fatalf("owner renames member's list = %d %s", rec.Code, rec.Body)
		}
		if rec := serve(t, f.h.DeleteTodoList, "DELETE", "", f.as(f.owner), map[string]string{"list": mine}); rec.Code != 204 {
			t.Fatalf("owner deletes = %d", rec.Code)
		}
	})

	t.Run("items: guests read only, assignee rules, assignment notification", func(t *testing.T) {
		if rec := serve(t, f.h.CreateTodoItem, "POST", `{"text":"x"}`, f.as(f.guest), byList); rec.Code != 403 {
			t.Fatalf("guest adds = %d", rec.Code)
		}
		if rec := serve(t, f.h.CreateTodoItem, "POST", `{"text":"x","assignee_id":"`+f.guest.String()+`"}`, f.as(f.owner), byList); rec.Code != 422 {
			t.Fatalf("guest assignee = %d", rec.Code)
		}
		if rec := serve(t, f.h.CreateTodoItem, "POST", `{"text":"x","assignee_id":"`+f.outside.String()+`"}`, f.as(f.owner), byList); rec.Code != 422 {
			t.Fatalf("outsider assignee = %d", rec.Code)
		}
		if rec := serve(t, f.h.CreateTodoItem, "POST", `{"text":""}`, f.as(f.owner), byList); rec.Code != 422 {
			t.Fatalf("empty text = %d", rec.Code)
		}
		due := time.Now().Add(72 * time.Hour).UTC().Format(time.RFC3339)
		rec := serve(t, f.h.CreateTodoItem, "POST", `{"text":"Ship it","assignee_id":"`+f.member.String()+`","due_at":"`+due+`"}`, f.as(f.owner), byList)
		if rec.Code != 201 || !strings.Contains(rec.Body.String(), f.member.String()) {
			t.Fatalf("create item = %d %s", rec.Code, rec.Body)
		}
		item := decodeID(t, rec.Body.String())
		if len(notes.to) != 1 || notes.to[0] != f.member || !strings.Contains(notes.sent[0].Link, "/todo/"+list) {
			t.Fatalf("assignment notifications = %v %+v", notes.to, notes.sent)
		}
		byItem := map[string]string{"item": item}
		if rec := serve(t, f.h.UpdateTodoItem, "PUT", `{"checked":true}`, f.as(f.guest), byItem); rec.Code != 403 {
			t.Fatalf("guest ticks = %d", rec.Code)
		}
		if rec := serve(t, f.h.UpdateTodoItem, "PUT", `{"checked":true}`, f.as(f.outside), byItem); rec.Code != 404 {
			t.Fatalf("outsider ticks = %d", rec.Code)
		}
		rec = serve(t, f.h.UpdateTodoItem, "PUT", `{"checked":true}`, f.as(f.member), byItem)
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"checked":true`) {
			t.Fatalf("member ticks = %d %s", rec.Code, rec.Body)
		}
		// Self-assignment and an unchanged assignee notify no one.
		serve(t, f.h.UpdateTodoItem, "PUT", `{"assignee_id":"`+f.owner.String()+`"}`, f.as(f.owner), byItem)
		serve(t, f.h.UpdateTodoItem, "PUT", `{"assignee_id":"`+f.owner.String()+`","text":"Ship"}`, f.as(f.member), byItem)
		if len(notes.to) != 1 {
			t.Fatalf("extra notifications: %v", notes.to)
		}
		rec = serve(t, f.h.UpdateTodoItem, "PUT", `{"assignee_id":null,"due_at":null}`, f.as(f.member), byItem)
		if !strings.Contains(rec.Body.String(), `"assignee_id":null`) || !strings.Contains(rec.Body.String(), `"due_at":null`) {
			t.Fatalf("clearing = %s", rec.Body)
		}
		if rec := serve(t, f.h.DeleteTodoItem, "DELETE", "", f.as(f.member), byItem); rec.Code != 204 {
			t.Fatalf("delete item = %d", rec.Code)
		}
		if rec := serve(t, f.h.UpdateTodoItem, "PUT", `{"checked":false}`, f.as(f.member), byItem); rec.Code != 404 {
			t.Fatalf("tick deleted item = %d", rec.Code)
		}
	})

	t.Run("frames go to every team member", func(t *testing.T) {
		last := pushes.frames[len(pushes.frames)-1]
		if !strings.Contains(last.body, `"type":"todo_item"`) || len(last.users) != 3 {
			t.Fatalf("last frame = %d users %s", len(last.users), last.body)
		}
	})

	t.Run("personal lists belong to their owner alone", func(t *testing.T) {
		rec := serve(t, f.h.CreatePersonalTodoList, "POST", `{"name":"Mine"}`, f.as(f.member), nil)
		mine := decodeID(t, rec.Body.String())
		other := map[string]string{"list": mine}
		for _, h := range []struct {
			fn     echo.HandlerFunc
			method string
			body   string
		}{{f.h.ListTodoItems, "GET", ""}, {f.h.UpdateTodoList, "PUT", `{"name":"X"}`}, {f.h.CreateTodoItem, "POST", `{"text":"x"}`}} {
			if rec := serve(t, h.fn, h.method, h.body, f.as(f.owner), other); rec.Code != 404 {
				t.Fatalf("another user's personal list = %d", rec.Code)
			}
		}
		if rec := serve(t, f.h.CreateTodoItem, "POST", `{"text":"x","assignee_id":"`+f.member.String()+`"}`, f.as(f.member), other); rec.Code != 422 {
			t.Fatalf("assignee on a personal list = %d", rec.Code)
		}
		if rec := serve(t, f.h.ListPersonalTodoLists, "GET", "", f.as(f.owner), nil); strings.Contains(rec.Body.String(), "Mine") {
			t.Fatalf("someone else's personal list listed: %s", rec.Body)
		}
		serve(t, f.h.CreateTodoItem, "POST", `{"text":"x"}`, f.as(f.member), other)
		last := pushes.frames[len(pushes.frames)-1]
		if len(last.users) != 1 || last.users[0] != f.member {
			t.Fatalf("personal frame audience = %v", last.users)
		}
	})
}
