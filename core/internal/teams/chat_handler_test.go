package teams_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"core/internal/auth"
	"core/internal/notify"
	"core/internal/teams"

	"github.com/google/uuid"
)

type pushed struct {
	tenant  uuid.UUID
	users   []uuid.UUID
	payload map[string]any
}

type fakePusher struct {
	mu     sync.Mutex
	frames []pushed
}

func (p *fakePusher) SendToUsers(tenant uuid.UUID, users []uuid.UUID, payload []byte) {
	var m map[string]any
	_ = json.Unmarshal(payload, &m)
	p.mu.Lock()
	defer p.mu.Unlock()
	p.frames = append(p.frames, pushed{tenant, slices.Clone(users), m})
}

type sentNote struct {
	user uuid.UUID
	msg  notify.Message
}

type fakeNotifier struct{ sent []sentNote }

func (n *fakeNotifier) Personal(_ context.Context, _, user uuid.UUID, m notify.Message) (notify.Notification, error) {
	n.sent = append(n.sent, sentNote{user, m})
	return notify.Notification{}, nil
}

type memStore struct {
	mu   sync.Mutex
	objs map[string][]byte
}

func (s *memStore) Put(_ context.Context, key, _ string, _ int64, body io.Reader) error {
	b, err := io.ReadAll(body)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.objs[key] = b
	return err
}

func (s *memStore) Get(_ context.Context, key string) (io.ReadCloser, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return io.NopCloser(bytes.NewReader(s.objs[key])), "application/octet-stream", nil
}

func (s *memStore) Delete(_ context.Context, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.objs, key)
	return nil
}

type chatFixture struct {
	fixture
	hub     *fakePusher
	notes   *fakeNotifier
	store   *memStore
	general uuid.UUID
}

func newChatFixture(t *testing.T, withStore bool) chatFixture {
	t.Helper()
	f := chatFixture{fixture: newFixture(t), hub: &fakePusher{}, notes: &fakeNotifier{}}
	if withStore {
		f.store = &memStore{objs: map[string][]byte{}}
		f.h = teams.NewHandler(f.repo, auth.NewUserRepository(f.app.DB), f.hub, f.notes, f.store)
	} else {
		f.h = teams.NewHandler(f.repo, auth.NewUserRepository(f.app.DB), f.hub, f.notes, nil)
	}
	chs, err := f.repo.ListChannels(context.Background(), f.tenant, f.team)
	if err != nil || len(chs) != 1 {
		t.Fatalf("channels: %v %v", chs, err)
	}
	f.general = chs[0].ID
	return f
}

func (f chatFixture) post(t *testing.T, as, channel uuid.UUID, body string) map[string]any {
	t.Helper()
	rec := serve(t, f.h.PostMessage, "POST", body, f.as(as), map[string]string{"channel": channel.String()})
	if rec.Code != 201 {
		t.Fatalf("post: %d %s", rec.Code, rec.Body)
	}
	var m map[string]any
	_ = jsonDecode(rec, &m)
	return m
}

func (f chatFixture) countMessages(t *testing.T, channel uuid.UUID) int {
	t.Helper()
	var n int
	if err := f.app.DB.QueryRow(context.Background(), `SELECT count(*) FROM chat_message WHERE channel_id=$1`, channel).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func sameSet(a, b []uuid.UUID) bool {
	a, b = slices.Clone(a), slices.Clone(b)
	cmp := func(x, y uuid.UUID) int { return strings.Compare(x.String(), y.String()) }
	slices.SortFunc(a, cmp)
	slices.SortFunc(b, cmp)
	return slices.Equal(a, b)
}

func TestPostMessage_GuestForbidden(t *testing.T) {
	f := newChatFixture(t, false)
	rec := serve(t, f.h.PostMessage, "POST", `{"body":"hi"}`, f.as(f.guest), map[string]string{"channel": f.general.String()})
	if rec.Code != 403 {
		t.Fatalf("guest post: %d %s", rec.Code, rec.Body)
	}
	if n := f.countMessages(t, f.general); n != 0 {
		t.Fatalf("rows = %d", n)
	}
	if rec := serve(t, f.h.PostMessage, "POST", `{"body":"hi"}`, f.as(f.outside), map[string]string{"channel": f.general.String()}); rec.Code != 404 {
		t.Fatalf("outsider post: %d", rec.Code)
	}
	if rec := serve(t, f.h.PostMessage, "POST", `{"body":"  "}`, f.as(f.member), map[string]string{"channel": f.general.String()}); rec.Code != 422 {
		t.Fatalf("empty post: %d", rec.Code)
	}
	if rec := serve(t, f.h.PostMessage, "POST", `{"body":"`+strings.Repeat("é", 4001)+`"}`, f.as(f.member), map[string]string{"channel": f.general.String()}); rec.Code != 422 {
		t.Fatalf("long post: %d", rec.Code)
	}
}

func TestPostMessage_PushesToTeamAudienceOnly(t *testing.T) {
	f := newChatFixture(t, false)
	m := f.post(t, f.member, f.general, `{"body":"hello"}`)
	if m["body"] != "hello" || m["author_id"] != f.member.String() || m["author_name"] != f.member.String()+"@t.test" {
		t.Fatalf("wire: %v", m)
	}
	if len(f.hub.frames) != 1 {
		t.Fatalf("frames: %d", len(f.hub.frames))
	}
	fr := f.hub.frames[0]
	if fr.tenant != f.tenant || !sameSet(fr.users, []uuid.UUID{f.owner, f.member, f.guest}) {
		t.Fatalf("recipients: %v", fr.users)
	}
	if fr.payload["type"] != "chat_message" || fr.payload["channel_id"] != f.general.String() || fr.payload["team_id"] != f.team.String() {
		t.Fatalf("frame: %v", fr.payload)
	}
}

func TestMessage_NotifiesEveryReaderButMuted(t *testing.T) {
	f := newChatFixture(t, false)
	body := `{"body":"hey @all","mentions":["` + f.guest.String() + `","` + f.outside.String() + `","` + f.member.String() + `"]}`
	f.post(t, f.member, f.general, body)
	got := map[uuid.UUID]notify.Message{}
	for _, n := range f.notes.sent {
		got[n.user] = n.msg
	}
	if len(f.notes.sent) != 2 || len(got) != 2 {
		t.Fatalf("notified: %+v", f.notes.sent)
	}
	n := got[f.guest]
	if n.Category != "teams" || n.Link != "/teams/"+f.team.String()+"/channels/"+f.general.String() ||
		n.Title != f.member.String()+"@t.test mentioned you" || n.Body != "hey @all" {
		t.Fatalf("mention: %+v", n)
	}
	if n := got[f.owner]; n.Title != f.member.String()+"@t.test in #general" {
		t.Fatalf("plain: %+v", n)
	}

	p := map[string]string{"channel": f.general.String()}
	if rec := serve(t, f.h.SetMuted, "PUT", `{"muted":true}`, f.as(f.guest), p); rec.Code != 200 {
		t.Fatalf("mute: %d %s", rec.Code, rec.Body)
	}
	f.notes.sent = nil
	f.post(t, f.member, f.general, body)
	if len(f.notes.sent) != 1 || f.notes.sent[0].user != f.owner {
		t.Fatalf("muted guest notified: %+v", f.notes.sent)
	}
	if rec := serve(t, f.h.SetMuted, "PUT", `{"muted":true}`, f.as(f.outside), p); rec.Code != 404 {
		t.Fatalf("outsider mute: %d", rec.Code)
	}
	rec := serve(t, f.h.ListChannels, "GET", "", f.as(f.guest), map[string]string{"id": f.team.String()})
	if !strings.Contains(rec.Body.String(), `"muted":true`) {
		t.Fatalf("list muted: %s", rec.Body)
	}
}

func TestDirect_HideClearsForCallerOnly(t *testing.T) {
	f := newChatFixture(t, false)
	_, a := direct(t, f, f.owner, f.staff)
	cleanupDirect(t, f, a)
	f.post(t, f.staff, a, `{"body":"one"}`)
	p := map[string]string{"channel": a.String()}
	if rec := serve(t, f.h.HideDirect, "DELETE", "", f.as(f.owner), p); rec.Code != 204 {
		t.Fatalf("hide: %d %s", rec.Code, rec.Body)
	}
	if rec := serve(t, f.h.HideDirect, "DELETE", "", f.as(f.owner), map[string]string{"channel": f.general.String()}); rec.Code != 404 {
		t.Fatalf("hide team channel: %d", rec.Code)
	}
	count := func(as uuid.UUID) int {
		var out struct{ Data []any }
		_ = jsonDecode(serve(t, f.h.ListDirect, "GET", "", f.as(as), nil), &out)
		return len(out.Data)
	}
	msgs := func(as uuid.UUID) int {
		var out struct{ Data []any }
		_ = jsonDecode(serve(t, f.h.ListMessages, "GET", "", f.as(as), p), &out)
		return len(out.Data)
	}
	if count(f.owner) != 0 || count(f.staff) != 1 || msgs(f.owner) != 0 || msgs(f.staff) != 1 {
		t.Fatalf("after hide: %d %d %d %d", count(f.owner), count(f.staff), msgs(f.owner), msgs(f.staff))
	}
	f.notes.sent = nil
	f.post(t, f.staff, a, `{"body":"two"}`)
	if count(f.owner) != 1 || msgs(f.owner) != 1 || msgs(f.staff) != 2 {
		t.Fatalf("after new message: %d %d %d", count(f.owner), msgs(f.owner), msgs(f.staff))
	}
	if len(f.notes.sent) != 1 || f.notes.sent[0].user != f.owner || f.notes.sent[0].msg.Title != f.staff.String()+"@t.test" {
		t.Fatalf("direct notification: %+v", f.notes.sent)
	}
}

func direct(t *testing.T, f chatFixture, as, with uuid.UUID) (int, uuid.UUID) {
	t.Helper()
	rec := serve(t, f.h.OpenDirect, "POST", `{"user_id":"`+with.String()+`"}`, f.as(as), nil)
	var out struct{ ID uuid.UUID }
	_ = jsonDecode(rec, &out)
	return rec.Code, out.ID
}

func cleanupDirect(t *testing.T, f chatFixture, id uuid.UUID) {
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = f.app.DB.Exec(ctx, `DELETE FROM chat_message WHERE channel_id=$1`, id)
		_, _ = f.app.DB.Exec(ctx, `DELETE FROM chat_channel_member WHERE channel_id=$1`, id)
		_, _ = f.app.DB.Exec(ctx, `DELETE FROM chat_channel WHERE id=$1`, id)
	})
}

// A conversation with yourself (notes, files to self, #117): one member row, keyed on
// the user id alone, listed first and named after yourself, never notifying or unread.
func TestDirect_Self(t *testing.T) {
	f := newChatFixture(t, false)
	_, pair := direct(t, f, f.owner, f.staff)
	cleanupDirect(t, f, pair)
	code, self := direct(t, f, f.owner, f.owner)
	if code != 200 || self == uuid.Nil || self == pair {
		t.Fatalf("self: %d %s", code, self)
	}
	cleanupDirect(t, f, self)
	var key string
	var members int
	_ = f.app.DB.QueryRow(context.Background(), `SELECT direct_key, (SELECT count(*) FROM chat_channel_member WHERE channel_id=c.id)
		FROM chat_channel c WHERE id=$1`, self).Scan(&key, &members)
	if key != f.owner.String() || members != 1 {
		t.Fatalf("self key %q members %d", key, members)
	}
	if code, again := direct(t, f, f.owner, f.owner); code != 200 || again != self {
		t.Fatalf("reopen self: %d %s", code, again)
	}
	f.post(t, f.owner, self, `{"body":"note","mentions":["`+f.owner.String()+`"]}`)
	if len(f.notes.sent) != 0 {
		t.Fatalf("a note to self notified: %+v", f.notes.sent)
	}
	if fr := f.hub.frames[len(f.hub.frames)-1]; !sameSet(fr.users, []uuid.UUID{f.owner}) {
		t.Fatalf("self frame audience: %v", fr.users)
	}
	var out struct {
		Data []struct {
			ID        uuid.UUID
			Unread    int
			Self      bool                   `json:"self"`
			OtherUser struct{ ID uuid.UUID } `json:"other_user"`
		}
	}
	if err := jsonDecode(serve(t, f.h.ListDirect, "GET", "", f.as(f.owner), nil), &out); err != nil || len(out.Data) != 2 {
		t.Fatalf("list: %v %+v", err, out)
	}
	if d := out.Data[0]; d.ID != self || !d.Self || d.OtherUser.ID != f.owner || d.Unread != 0 {
		t.Fatalf("self must come first, named after the caller, never unread: %+v", out.Data)
	}
	if out.Data[1].Self {
		t.Fatalf("a pair conversation is not self: %+v", out.Data[1])
	}
	if rec := serve(t, f.h.ListMessages, "GET", "", f.as(f.staff), map[string]string{"channel": self.String()}); rec.Code != 404 {
		t.Fatalf("someone else reads my notes: %d", rec.Code)
	}
}

func TestDirect_InvalidUsersAre422(t *testing.T) {
	f := newChatFixture(t, false)
	if code, _ := direct(t, f, f.owner, f.website); code != 422 {
		t.Fatalf("website user: %d", code)
	}
	if code, _ := direct(t, f, f.owner, uuid.New()); code != 422 {
		t.Fatalf("unknown user: %d", code)
	}
}

func TestDirect_IdempotentPair(t *testing.T) {
	f := newChatFixture(t, false)
	code, a := direct(t, f, f.owner, f.staff)
	if code != 200 || a == uuid.Nil {
		t.Fatalf("open: %d", code)
	}
	cleanupDirect(t, f, a)
	if code, b := direct(t, f, f.staff, f.owner); code != 200 || b != a {
		t.Fatalf("reopen: %d %s != %s", code, b, a)
	}
	var n int
	_ = f.app.DB.QueryRow(context.Background(), `SELECT count(*) FROM chat_channel_member WHERE channel_id=$1`, a).Scan(&n)
	if n != 2 {
		t.Fatalf("members = %d", n)
	}
	f.post(t, f.staff, a, `{"body":"psst","mentions":["`+f.owner.String()+`"]}`)
	if fr := f.hub.frames[0]; !sameSet(fr.users, []uuid.UUID{f.owner, f.staff}) || fr.payload["team_id"] != nil {
		t.Fatalf("direct frame: %v %v", fr.users, fr.payload)
	}
	if len(f.notes.sent) != 1 || f.notes.sent[0].msg.Link != "/teams/direct/"+a.String() {
		t.Fatalf("direct mention: %+v", f.notes.sent)
	}
	rec := serve(t, f.h.ListDirect, "GET", "", f.as(f.owner), nil)
	var out struct {
		Data []struct {
			ID            uuid.UUID
			Unread        int
			LastMessageAt *time.Time             `json:"last_message_at"`
			OtherUser     struct{ ID uuid.UUID } `json:"other_user"`
		}
	}
	if err := jsonDecode(rec, &out); err != nil || len(out.Data) != 1 || out.Data[0].ID != a ||
		out.Data[0].OtherUser.ID != f.staff || out.Data[0].Unread != 1 || out.Data[0].LastMessageAt == nil {
		t.Fatalf("list direct: %v %s", err, rec.Body)
	}
}

func TestDirect_OutsiderGets404(t *testing.T) {
	f := newChatFixture(t, false)
	_, a := direct(t, f, f.owner, f.staff)
	cleanupDirect(t, f, a)
	p := map[string]string{"channel": a.String()}
	if rec := serve(t, f.h.ListMessages, "GET", "", f.as(f.member), p); rec.Code != 404 {
		t.Fatalf("outsider read: %d", rec.Code)
	}
	if rec := serve(t, f.h.PostMessage, "POST", `{"body":"x"}`, f.as(f.member), p); rec.Code != 404 {
		t.Fatalf("outsider post: %d", rec.Code)
	}
	if rec := serve(t, f.h.ListMessages, "GET", "", f.as(f.staff), p); rec.Code != 200 {
		t.Fatalf("participant read: %d", rec.Code)
	}
}

func channelUnread(t *testing.T, f chatFixture, as uuid.UUID) int {
	t.Helper()
	rec := serve(t, f.h.ListChannels, "GET", "", f.as(as), map[string]string{"id": f.team.String()})
	var out struct{ Data []struct{ Unread int } }
	if err := jsonDecode(rec, &out); err != nil || len(out.Data) != 1 {
		t.Fatalf("channels: %s", rec.Body)
	}
	return out.Data[0].Unread
}

func TestUnread_CountsOthersSinceCursor(t *testing.T) {
	f := newChatFixture(t, false)
	f.post(t, f.member, f.general, `{"body":"1"}`)
	f.post(t, f.guest2(t), f.general, `{"body":"2"}`)
	f.post(t, f.owner, f.general, `{"body":"mine"}`)
	if n := channelUnread(t, f, f.owner); n != 2 {
		t.Fatalf("unread = %d", n)
	}
	rec := serve(t, f.h.ListTeams, "GET", "", f.as(f.owner), nil)
	if !strings.Contains(rec.Body.String(), `"unread":2`) {
		t.Fatalf("team unread: %s", rec.Body)
	}
	// guests may mark as read
	if rec := serve(t, f.h.MarkRead, "POST", "", f.as(f.guest), map[string]string{"channel": f.general.String()}); rec.Code != 204 {
		t.Fatalf("guest read: %d", rec.Code)
	}
	if rec := serve(t, f.h.MarkRead, "POST", "", f.as(f.owner), map[string]string{"channel": f.general.String()}); rec.Code != 204 {
		t.Fatalf("read: %d", rec.Code)
	}
	if n := channelUnread(t, f, f.owner); n != 0 {
		t.Fatalf("after read = %d", n)
	}
	// marking twice upserts the same cursor
	serve(t, f.h.MarkRead, "POST", "", f.as(f.owner), map[string]string{"channel": f.general.String()})
	f.post(t, f.member, f.general, `{"body":"3"}`)
	if n := channelUnread(t, f, f.owner); n != 1 {
		t.Fatalf("after new = %d", n)
	}
}

// guest2 promotes a second writer so two different authors post.
func (f chatFixture) guest2(t *testing.T) uuid.UUID {
	t.Helper()
	if err := f.repo.SetRole(context.Background(), f.tenant, f.team, f.guest, teams.RoleMember); err != nil {
		t.Fatal(err)
	}
	return f.guest
}

func TestReaction_Toggle(t *testing.T) {
	f := newChatFixture(t, false)
	m := f.post(t, f.member, f.general, `{"body":"react"}`)
	p := map[string]string{"message": m["id"].(string)}
	type out struct {
		Reactions []struct {
			Emoji string
			Count int
			Mine  bool
		}
	}
	rec := serve(t, f.h.ToggleReaction, "POST", `{"emoji":"👍"}`, f.as(f.owner), p)
	var o out
	if err := jsonDecode(rec, &o); rec.Code != 200 || err != nil || len(o.Reactions) != 1 || o.Reactions[0].Count != 1 || !o.Reactions[0].Mine {
		t.Fatalf("add: %d %s", rec.Code, rec.Body)
	}
	fr := f.hub.frames[len(f.hub.frames)-1]
	rs := fr.payload["reactions"].([]any)
	if fr.payload["type"] != "chat_reaction" || len(rs) != 1 || rs[0].(map[string]any)["mine"] != nil {
		t.Fatalf("frame: %v", fr.payload)
	}
	rec = serve(t, f.h.ToggleReaction, "POST", `{"emoji":"👍"}`, f.as(f.owner), p)
	o = out{}
	if err := jsonDecode(rec, &o); rec.Code != 200 || err != nil || len(o.Reactions) != 0 {
		t.Fatalf("remove: %d %s", rec.Code, rec.Body)
	}
	if rec := serve(t, f.h.ToggleReaction, "POST", `{"emoji":"👍"}`, f.as(f.guest), p); rec.Code != 403 {
		t.Fatalf("guest react: %d", rec.Code)
	}
	if rec := serve(t, f.h.ToggleReaction, "POST", `{"emoji":"`+strings.Repeat("x", 17)+`"}`, f.as(f.owner), p); rec.Code != 422 {
		t.Fatalf("long emoji: %d", rec.Code)
	}
	if rec := serve(t, f.h.ToggleReaction, "POST", `{"emoji":"👍"}`, f.as(f.outside), p); rec.Code != 404 {
		t.Fatalf("outsider react: %d", rec.Code)
	}
}

func TestEditMessage(t *testing.T) {
	f := newChatFixture(t, false)
	m := f.post(t, f.member, f.general, `{"body":"helo"}`)
	p := map[string]string{"message": m["id"].(string)}
	other := f.post(t, f.member, f.general, `{"body":"second"}`)
	if m["edited_at"] != nil {
		t.Fatalf("a new message isn't edited: %v", m["edited_at"])
	}
	for _, c := range []struct {
		name string
		as   uuid.UUID
		body string
		want int
	}{
		{"outsider", f.outside, `{"body":"x"}`, 404},
		{"guest", f.guest, `{"body":"x"}`, 403},
		{"team owner, someone else's", f.owner, `{"body":"x"}`, 403},
		{"empty body, no file", f.member, `{"body":"  "}`, 422},
		{"too long", f.member, `{"body":"` + strings.Repeat("a", 4001) + `"}`, 422},
		{"malformed", f.member, `{`, 400},
	} {
		if rec := serve(t, f.h.EditMessage, "PUT", c.body, f.as(c.as), p); rec.Code != c.want {
			t.Fatalf("%s: %d %s", c.name, rec.Code, rec.Body)
		}
	}
	// Unchanged (after trimming): answered as is, not marked edited, still pushed.
	rec := serve(t, f.h.EditMessage, "PUT", `{"body":" helo "}`, f.as(f.member), p)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), `"edited_at":"`) {
		t.Fatalf("unchanged: %d %s", rec.Code, rec.Body)
	}
	rec = serve(t, f.h.EditMessage, "PUT", `{"body":"hello"}`, f.as(f.member), p)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"body":"hello"`) || !strings.Contains(rec.Body.String(), `"edited_at":"`) {
		t.Fatalf("author: %d %s", rec.Code, rec.Body)
	}
	fr := f.hub.frames[len(f.hub.frames)-1]
	msg, _ := fr.payload["message"].(map[string]any)
	if fr.payload["type"] != "chat_message_updated" || msg["id"] != m["id"] || msg["body"] != "hello" || msg["edited_at"] == nil {
		t.Fatalf("frame: %v", fr.payload)
	}
	// The list serves the new body; the other message is untouched.
	list := serve(t, f.h.ListMessages, "GET", "", f.as(f.owner), map[string]string{"channel": f.general.String()}).Body.String()
	if !strings.Contains(list, `"body":"hello"`) || strings.Contains(list, `"body":"helo"`) || !strings.Contains(list, `"body":"second"`) {
		t.Fatalf("list: %s", list)
	}
	_ = other
	// A deleted message can't be edited.
	if rec := serve(t, f.h.DeleteMessage, "DELETE", "", f.as(f.member), p); rec.Code != 204 {
		t.Fatalf("delete: %d", rec.Code)
	}
	if rec := serve(t, f.h.EditMessage, "PUT", `{"body":"again"}`, f.as(f.member), p); rec.Code != 404 {
		t.Fatalf("deleted: %d", rec.Code)
	}
	if rec := serve(t, f.h.EditMessage, "PUT", `{"body":"x"}`, f.as(f.member), map[string]string{"message": "x"}); rec.Code != 404 {
		t.Fatalf("bad id: %d", rec.Code)
	}
}

func TestDeleteMessage(t *testing.T) {
	f := newChatFixture(t, false)
	m := f.post(t, f.member, f.general, `{"body":"oops"}`)
	p := map[string]string{"message": m["id"].(string)}
	other := f.post(t, f.owner, f.general, `{"body":"owner's"}`)
	op := map[string]string{"message": other["id"].(string)}
	if rec := serve(t, f.h.DeleteMessage, "DELETE", "", f.as(f.outside), p); rec.Code != 404 {
		t.Fatalf("outsider: %d", rec.Code)
	}
	if rec := serve(t, f.h.DeleteMessage, "DELETE", "", f.as(f.guest), p); rec.Code != 403 {
		t.Fatalf("guest: %d", rec.Code)
	}
	if rec := serve(t, f.h.DeleteMessage, "DELETE", "", f.as(f.member), op); rec.Code != 403 {
		t.Fatalf("member deleting another's: %d", rec.Code)
	}
	if rec := serve(t, f.h.DeleteMessage, "DELETE", "", f.as(f.member), p); rec.Code != 204 {
		t.Fatalf("author: %d %s", rec.Code, rec.Body)
	}
	fr := f.hub.frames[len(f.hub.frames)-1]
	if fr.payload["type"] != "chat_message_deleted" || fr.payload["message_id"] != m["id"] {
		t.Fatalf("frame: %v", fr.payload)
	}
	// Gone: a second delete, a reaction and the list no longer find it.
	if rec := serve(t, f.h.DeleteMessage, "DELETE", "", f.as(f.member), p); rec.Code != 404 {
		t.Fatalf("again: %d", rec.Code)
	}
	if rec := serve(t, f.h.ToggleReaction, "POST", `{"emoji":"👍"}`, f.as(f.owner), p); rec.Code != 404 {
		t.Fatalf("react on deleted: %d", rec.Code)
	}
	rec := serve(t, f.h.ListMessages, "GET", "", f.as(f.owner), map[string]string{"channel": f.general.String()})
	if strings.Contains(rec.Body.String(), "oops") {
		t.Fatalf("still listed: %s", rec.Body)
	}
	// An owner deletes anyone's message.
	byMember := f.post(t, f.member, f.general, `{"body":"by member"}`)
	if rec := serve(t, f.h.DeleteMessage, "DELETE", "", f.as(f.owner), map[string]string{"message": byMember["id"].(string)}); rec.Code != 204 {
		t.Fatalf("owner: %d", rec.Code)
	}
	if rec := serve(t, f.h.DeleteMessage, "DELETE", "", f.as(f.member), map[string]string{"message": "x"}); rec.Code != 404 {
		t.Fatalf("bad id: %d", rec.Code)
	}
}

func multipartReq(t *testing.T, body string, files map[string]string) (*bytes.Buffer, string) {
	t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	_ = w.WriteField("body", body)
	for name, content := range files {
		fw, err := w.CreateFormFile("files", name)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = fw.Write([]byte(content))
	}
	_ = w.Close()
	return &buf, w.FormDataContentType()
}

func TestPostMessage_MultipartFile(t *testing.T) {
	f := newChatFixture(t, true)
	buf, ct := multipartReq(t, "", map[string]string{"notes.txt": "hello file"})
	req := httptest.NewRequest("POST", "/", buf)
	req.Header.Set("Content-Type", ct)
	rec := serveReq(t, f.h.PostMessage, req, f.as(f.member), map[string]string{"channel": f.general.String()})
	if rec.Code != 201 {
		t.Fatalf("post: %d %s", rec.Code, rec.Body)
	}
	var m struct {
		Attachments []struct {
			ID       uuid.UUID
			Kind     string
			Filename string
			Size     int64
		}
	}
	if err := jsonDecode(rec, &m); err != nil || len(m.Attachments) != 1 || m.Attachments[0].Kind != "file" ||
		m.Attachments[0].Filename != "notes.txt" || m.Attachments[0].Size != 10 {
		t.Fatalf("wire: %s", rec.Body)
	}
	for k := range f.store.objs {
		if !strings.HasPrefix(k, f.tenant.String()+"/teams/") {
			t.Fatalf("key %q", k)
		}
	}
	p := map[string]string{"file": m.Attachments[0].ID.String()}
	rec = serve(t, f.h.DownloadFile, "GET", "", f.as(f.guest), p)
	if rec.Code != 200 || rec.Body.String() != "hello file" || !strings.Contains(rec.Header().Get("Content-Disposition"), `filename=notes.txt`) {
		t.Fatalf("download: %d %q %q", rec.Code, rec.Body, rec.Header().Get("Content-Disposition"))
	}
	if rec := serve(t, f.h.DownloadFile, "GET", "", f.as(f.outside), p); rec.Code != 404 {
		t.Fatalf("outsider download: %d", rec.Code)
	}
	// deleting the channel removes its messages but the files outlive the chat
	if _, err := f.repo.CreateChannel(context.Background(), f.tenant, f.team, "other"); err != nil {
		t.Fatal(err)
	}
	if rec := serve(t, f.h.DeleteChannel, "DELETE", "", f.as(f.owner), map[string]string{"id": f.team.String(), "channel": f.general.String()}); rec.Code != 204 {
		t.Fatalf("delete channel: %d", rec.Code)
	}
	if len(f.store.objs) != 1 || f.countMessages(t, f.general) != 0 {
		t.Fatalf("after delete: %d objects, %d messages", len(f.store.objs), f.countMessages(t, f.general))
	}
	if rec := serve(t, f.h.DownloadFile, "GET", "", f.as(f.guest), p); rec.Code != 200 {
		t.Fatalf("download after channel delete: %d", rec.Code)
	}
}

func TestPostMessage_NoS3Multipart503(t *testing.T) {
	f := newChatFixture(t, false)
	buf, ct := multipartReq(t, "hi", map[string]string{"a.txt": "x"})
	req := httptest.NewRequest("POST", "/", buf)
	req.Header.Set("Content-Type", ct)
	rec := serveReq(t, f.h.PostMessage, req, f.as(f.member), map[string]string{"channel": f.general.String()})
	if rec.Code != 503 || !strings.Contains(rec.Body.String(), "STORAGE_UNAVAILABLE") {
		t.Fatalf("got %d %s", rec.Code, rec.Body)
	}
}

func TestListMessages_BeforePagination(t *testing.T) {
	f := newChatFixture(t, false)
	for _, b := range []string{"a", "b", "c"} {
		f.post(t, f.member, f.general, `{"body":"`+b+`"}`)
	}
	type page struct {
		Data []struct {
			Body      string
			CreatedAt time.Time `json:"created_at"`
		}
	}
	p := map[string]string{"channel": f.general.String()}
	req := httptest.NewRequest("GET", "/?limit=2", nil)
	rec := serveReq(t, f.h.ListMessages, req, f.as(f.guest), p)
	var first page
	if err := jsonDecode(rec, &first); err != nil || len(first.Data) != 2 || first.Data[0].Body != "c" || first.Data[1].Body != "b" {
		t.Fatalf("first page: %s", rec.Body)
	}
	req = httptest.NewRequest("GET", "/?limit=2&before="+url.QueryEscape(first.Data[1].CreatedAt.Format(time.RFC3339Nano)), nil)
	rec = serveReq(t, f.h.ListMessages, req, f.as(f.guest), p)
	var second page
	if err := jsonDecode(rec, &second); err != nil || len(second.Data) != 1 || second.Data[0].Body != "a" {
		t.Fatalf("second page: %s", rec.Body)
	}
	req = httptest.NewRequest("GET", "/?before=nope", nil)
	if rec := serveReq(t, f.h.ListMessages, req, f.as(f.guest), p); rec.Code != 400 {
		t.Fatalf("bad before: %d", rec.Code)
	}
}

func TestPostMessage_Reply(t *testing.T) {
	f := newChatFixture(t, false)
	orig := f.post(t, f.owner, f.general, `{"body":"question?"}`)
	reply := f.post(t, f.member, f.general, `{"body":"answer","reply_to":"`+orig["id"].(string)+`"}`)
	rt, _ := reply["reply_to"].(map[string]any)
	if rt["id"] != orig["id"] || rt["body"] != "question?" || rt["author_name"] != f.owner.String()+"@t.test" || rt["deleted"] != false {
		t.Fatalf("reply_to: %v", reply["reply_to"])
	}
	if plain := f.post(t, f.member, f.general, `{"body":"x"}`); plain["reply_to"] != nil {
		t.Fatalf("plain message reply_to: %v", plain["reply_to"])
	}

	// a message of another channel, an unknown id: 422
	other, err := f.repo.CreateChannel(context.Background(), f.tenant, f.team, "other")
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{orig["id"].(string), uuid.NewString()} {
		p := map[string]string{"channel": other.ID.String()}
		if rec := serve(t, f.h.PostMessage, "POST", `{"body":"y","reply_to":"`+id+`"}`, f.as(f.member), p); rec.Code != 422 {
			t.Fatalf("foreign reply_to: %d %s", rec.Code, rec.Body)
		}
	}

	// the answered message deleted: the reply keeps only its id
	if rec := serve(t, f.h.DeleteMessage, "DELETE", "", f.as(f.owner), map[string]string{"message": orig["id"].(string)}); rec.Code != 204 {
		t.Fatalf("delete: %d", rec.Code)
	}
	var out struct {
		Data []struct {
			ID      string
			ReplyTo *struct {
				ID      string
				Body    string
				Deleted bool
			} `json:"reply_to"`
		}
	}
	_ = jsonDecode(serve(t, f.h.ListMessages, "GET", "", f.as(f.member), map[string]string{"channel": f.general.String()}), &out)
	for _, m := range out.Data {
		if m.ID == reply["id"] && (m.ReplyTo == nil || !m.ReplyTo.Deleted || m.ReplyTo.Body != "" || m.ReplyTo.ID != orig["id"]) {
			t.Fatalf("deleted reply_to: %+v", m.ReplyTo)
		}
	}
}

// Every conversation exists once: concurrent opens of the same pair, or of a self
// conversation, all land on one channel — also after a per-user hide.
func TestDirect_ConcurrentOpensMakeOne(t *testing.T) {
	f := newChatFixture(t, false)
	for _, c := range []struct {
		name string
		a, b uuid.UUID
	}{{"pair", f.owner, f.staff}, {"self", f.owner, f.owner}} {
		t.Run(c.name, func(t *testing.T) {
			open := func() []uuid.UUID {
				ids := make([]uuid.UUID, 8)
				var wg sync.WaitGroup
				for i := range ids {
					wg.Add(1)
					go func() {
						defer wg.Done()
						as, with := c.a, c.b
						if i%2 == 1 {
							as, with = c.b, c.a
						}
						code, id := direct(t, f, as, with)
						if code != 200 {
							t.Errorf("open %d: %d", i, code)
						}
						ids[i] = id
					}()
				}
				wg.Wait()
				return ids
			}
			ids := open()
			cleanupDirect(t, f, ids[0])
			for _, id := range ids {
				if id != ids[0] {
					t.Fatalf("two conversations: %v", ids)
				}
			}
			if rec := serve(t, f.h.HideDirect, "DELETE", "", f.as(c.a), map[string]string{"channel": ids[0].String()}); rec.Code != 204 {
				t.Fatalf("hide: %d", rec.Code)
			}
			for _, id := range open() {
				if id != ids[0] {
					t.Fatalf("a new conversation after hide: %s != %s", id, ids[0])
				}
			}
			var n int
			_ = f.app.DB.QueryRow(context.Background(), `SELECT count(*) FROM chat_channel WHERE tenant_id=$1 AND direct_key=$2 AND deleted_at IS NULL`,
				f.tenant, teams.DirectKey(c.a, c.b)).Scan(&n)
			if n != 1 {
				t.Fatalf("live conversations for the key: %d", n)
			}
		})
	}
}
