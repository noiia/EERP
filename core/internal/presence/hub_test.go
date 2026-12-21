package presence

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
)

func TestHub_SendToUsers_OnlyTargets(t *testing.T) {
	h := NewHub()
	tenant, other := uuid.New(), uuid.New()
	alice, bob, carol := uuid.New(), uuid.New(), uuid.New()
	mk := func(tn, u uuid.UUID) *client {
		c := &client{tenantID: tn, userID: u, send: make(chan []byte, 4)}
		h.register(c)
		return c
	}
	aliceTab1, aliceTab2, bobTab := mk(tenant, alice), mk(tenant, alice), mk(tenant, bob)
	carolElsewhere := mk(other, carol)

	h.SendToUsers(tenant, []uuid.UUID{alice, carol}, []byte("x"))

	tests := []struct {
		name string
		c    *client
		want int
	}{
		{"alice tab 1", aliceTab1, 1},
		{"alice tab 2", aliceTab2, 1},
		{"bob not targeted", bobTab, 0},
		{"carol targeted but in another tenant", carolElsewhere, 0},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := len(tc.c.send); got != tc.want {
				t.Errorf("frames = %d, want %d", got, tc.want)
			}
		})
	}
}

// CloseAll drops every live socket (a database switch), whoever owns it; the
// peer sees its connection end.
func TestHub_CloseAll(t *testing.T) {
	h := NewHub()
	serverConns := make(chan *websocket.Conn, 2)
	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		serverConns <- conn
	}))
	defer srv.Close()

	url := "ws" + strings.TrimPrefix(srv.URL, "http")
	var peers []*websocket.Conn
	for range 2 {
		peer, _, err := websocket.DefaultDialer.Dial(url, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = peer.Close() }()
		peers = append(peers, peer)
		h.register(&client{conn: <-serverConns, tenantID: uuid.New(), userID: uuid.New(), send: make(chan []byte, 1)})
	}

	h.CloseAll()
	for i, peer := range peers {
		_ = peer.SetReadDeadline(time.Now().Add(2 * time.Second))
		if _, _, err := peer.ReadMessage(); err == nil {
			t.Errorf("peer %d still connected after CloseAll", i)
		}
	}
	h.CloseAll() // nothing left: a no-op
}

// CloseUser drops only that user's sockets in that tenant.
func TestHub_CloseUser(t *testing.T) {
	h := NewHub()
	serverConns := make(chan *websocket.Conn, 3)
	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		serverConns <- conn
	}))
	defer srv.Close()
	url := "ws" + strings.TrimPrefix(srv.URL, "http")
	tenant, other, alice, bob := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	owners := [][2]uuid.UUID{{tenant, alice}, {tenant, bob}, {other, alice}}
	var peers []*websocket.Conn
	for _, o := range owners {
		peer, _, err := websocket.DefaultDialer.Dial(url, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = peer.Close() }()
		peers = append(peers, peer)
		h.register(&client{conn: <-serverConns, tenantID: o[0], userID: o[1], send: make(chan []byte, 1)})
	}
	h.CloseUser(tenant, alice)
	for i, wantClosed := range []bool{true, false, false} {
		_ = peers[i].SetReadDeadline(time.Now().Add(300 * time.Millisecond))
		_, _, err := peers[i].ReadMessage()
		closed := err != nil && !strings.Contains(err.Error(), "timeout")
		if closed != wantClosed {
			t.Errorf("peer %d closed = %v (%v), want %v", i, closed, err, wantClosed)
		}
	}
}

// SendToWatchers reaches only the tenant's tabs whose chatter shows that record.
func TestHub_SendToWatchers(t *testing.T) {
	h := NewHub()
	tenant, other := uuid.New(), uuid.New()
	rec, rec2 := uuid.New(), uuid.New()
	mk := func(tn uuid.UUID, table string, id uuid.UUID) *client {
		c := &client{tenantID: tn, userID: uuid.New(), send: make(chan []byte, 4)}
		h.register(c)
		h.watch(c, table, id)
		return c
	}
	viewer, viewer2 := mk(tenant, "invoice", rec), mk(tenant, "invoice", rec)
	otherRecord, otherTable := mk(tenant, "invoice", rec2), mk(tenant, "quote", rec)
	otherTenant, idle := mk(other, "invoice", rec), mk(tenant, "", uuid.Nil)

	h.SendToWatchers(tenant, "invoice", rec, []byte("x"))
	for name, tc := range map[string]struct {
		c    *client
		want int
	}{
		"viewer": {viewer, 1}, "second viewer": {viewer2, 1}, "other record": {otherRecord, 0},
		"other table": {otherTable, 0}, "other tenant": {otherTenant, 0}, "no chatter open": {idle, 0},
	} {
		if got := len(tc.c.send); got != tc.want {
			t.Errorf("%s: %d frames, want %d", name, got, tc.want)
		}
	}
}

// readPump applies "watch" frames; a malformed one clears the previous watch.
func TestReadPump_Watch(t *testing.T) {
	h := NewHandler(nil, NewHub())
	serverConn := make(chan *websocket.Conn, 1)
	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		serverConn <- conn
	}))
	defer srv.Close()
	peer, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = peer.Close() }()
	cl := &client{conn: <-serverConn, tenantID: uuid.New(), userID: uuid.New(), send: make(chan []byte, 1)}
	h.hub.register(cl)
	go h.readPump(t.Context(), cl)

	watched := func() (string, uuid.UUID) {
		h.hub.mu.Lock()
		defer h.hub.mu.Unlock()
		return cl.watchTable, cl.watchID
	}
	waitFor := func(table string, id uuid.UUID) {
		t.Helper()
		for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
			if gt, gid := watched(); gt == table && gid == id {
				return
			}
		}
		gt, gid := watched()
		t.Fatalf("watching %q %s, want %q %s", gt, gid, table, id)
	}
	rec := uuid.New()
	send := func(s string) {
		if err := peer.WriteMessage(websocket.TextMessage, []byte(s)); err != nil {
			t.Fatal(err)
		}
	}
	send(`{"type":"watch","table":"invoice","record":"` + rec.String() + `"}`)
	waitFor("invoice", rec)
	send(`{"type":"watch","table":"Bad;Table","record":"` + rec.String() + `"}`)
	waitFor("", uuid.Nil)
	send(`{"type":"watch","table":"invoice","record":"` + rec.String() + `"}`)
	waitFor("invoice", rec)
	send(`{"type":"watch"}`)
	waitFor("", uuid.Nil)
}
