package teams

import (
	"context"
	"core/internal/httperr"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"mime/multipart"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"core/internal/auth"
	"core/internal/common"
	"core/internal/notify"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
	"go.uber.org/zap"
)

const (
	maxBodyChars = 4000
	maxEmojiLen  = 16 // bytes
)

// attachmentJSON is a direct-message attachment (kind "attachment", /attachments/:id)
// or a team file sent in a channel (kind "file", /files/:id/download; Deleted once it's gone).
type attachmentJSON struct {
	ID       uuid.UUID `json:"id"`
	Kind     string    `json:"kind"`
	Filename string    `json:"filename"`
	Mime     string    `json:"mime"`
	Size     int64     `json:"size"`
	Deleted  bool      `json:"deleted,omitempty"`
	// where a live file sits, for the per-viewer redaction (never serialized)
	folder *uuid.UUID
	team   uuid.UUID
}

// redacted is how a file the viewer can't see goes out: like a deleted one.
func (a attachmentJSON) redacted() attachmentJSON {
	return attachmentJSON{ID: a.ID, Kind: "file", Deleted: true}
}

type reactionJSON struct {
	Emoji string `json:"emoji"`
	Count int    `json:"count"`
	Mine  bool   `json:"mine"`
}

// frameReaction is reactionJSON without mine: one frame goes to every reader.
type frameReaction struct {
	Emoji string `json:"emoji"`
	Count int    `json:"count"`
}

type messageJSON struct {
	ID              uuid.UUID        `json:"id"`
	ChannelID       uuid.UUID        `json:"channel_id"`
	AuthorID        uuid.UUID        `json:"author_id"`
	AuthorName      string           `json:"author_name"`
	AuthorHasAvatar bool             `json:"author_has_avatar"`
	Body            string           `json:"body"`
	CreatedAt       time.Time        `json:"created_at"`
	EditedAt        *time.Time       `json:"edited_at"`
	Attachments     []attachmentJSON `json:"attachments"`
	Reactions       []reactionJSON   `json:"reactions"`
	ReplyTo         *replyJSON       `json:"reply_to"`
}

// replyJSON quotes the message a reply answers; a deleted one keeps only its id.
type replyJSON struct {
	ID         uuid.UUID `json:"id"`
	AuthorName string    `json:"author_name"`
	Body       string    `json:"body"`
	Deleted    bool      `json:"deleted"`
}

// replyExcerpt is how much of the answered body a reply quotes.
const replyExcerpt = 200

func excerpt(body string) string {
	if r := []rune(body); len(r) > replyExcerpt {
		return string(r[:replyExcerpt]) + "…"
	}
	return body
}

type messageFrame struct {
	Type      string      `json:"type"`
	ChannelID uuid.UUID   `json:"channel_id"`
	TeamID    *uuid.UUID  `json:"team_id"`
	Message   messageJSON `json:"message"`
}

type reactionFrame struct {
	Type      string          `json:"type"`
	ChannelID uuid.UUID       `json:"channel_id"`
	MessageID uuid.UUID       `json:"message_id"`
	Reactions []frameReaction `json:"reactions"`
}

func notFound(c *echo.Context, what string) error {
	return httperr.Write(c, http.StatusNotFound, "NOT_FOUND", "No such "+what+".")
}

// participants splits a DirectKey into its two users.
func participants(key string) []uuid.UUID {
	var out []uuid.UUID
	for _, s := range strings.Split(key, ":") {
		if id, err := uuid.Parse(s); err == nil {
			out = append(out, id)
		}
	}
	return out
}

// channelAccess resolves the caller's role in a channel and the users who read
// it: a team channel's audience (CanSeeChannel / ChannelAudience), or a direct
// conversation's two participants (role member). Anyone else, including a team
// member the channel's access list leaves out, gets a 404 (already written; role is then empty).
func (h *Handler) channelAccess(c *echo.Context, channel uuid.UUID) (Channel, string, []uuid.UUID, error) {
	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	ch, err := h.repo.FindChannel(ctx, id.TenantID, channel)
	if errors.Is(err, orm.ErrNotFound) {
		return Channel{}, "", nil, notFound(c, "channel")
	}
	if err != nil {
		return Channel{}, "", nil, err
	}
	if ch.TeamID == nil {
		users := participants(ch.DirectKey)
		for _, u := range users {
			if u == id.UserID {
				return ch, RoleMember, users, nil
			}
		}
		return Channel{}, "", nil, notFound(c, "channel")
	}
	role, err := h.repo.RoleOf(ctx, id.TenantID, *ch.TeamID, id.UserID)
	if errors.Is(err, orm.ErrNotFound) {
		return Channel{}, "", nil, notFound(c, "channel")
	}
	if err != nil {
		return Channel{}, "", nil, err
	}
	ok, err := h.repo.CanSeeChannel(ctx, id.TenantID, ch, id.UserID, role)
	if err != nil {
		return Channel{}, "", nil, err
	}
	if !ok {
		return Channel{}, "", nil, notFound(c, "channel")
	}
	audience, err := h.repo.ChannelAudience(ctx, id.TenantID, ch)
	if err != nil {
		return Channel{}, "", nil, err
	}
	return ch, role, audience, nil
}

// paramAccess is channelAccess on the :channel path param.
func (h *Handler) paramAccess(c *echo.Context) (Channel, string, []uuid.UUID, error) {
	chID, err := echo.PathParam[uuid.UUID](c, "channel")
	if err != nil {
		return Channel{}, "", nil, notFound(c, "channel")
	}
	return h.channelAccess(c, chID)
}

func forbidden(c *echo.Context) error {
	return httperr.Write(c, http.StatusForbidden, "FORBIDDEN", "Your role does not allow this.")
}

func (h *Handler) userMap(ctx context.Context, tenant uuid.UUID) (map[uuid.UUID]auth.Users, error) {
	us, err := h.users.ListByTenant(ctx, tenant)
	if err != nil {
		return nil, err
	}
	out := make(map[uuid.UUID]auth.Users, len(us))
	for _, u := range us {
		out[u.ID] = u
	}
	return out, nil
}

// wire renders messages with their attachments and reactions (mine for viewer).
func (h *Handler) wire(ctx context.Context, tenant, viewer uuid.UUID, msgs []Message) ([]messageJSON, error) {
	ids := make([]uuid.UUID, len(msgs))
	for i, m := range msgs {
		ids[i] = m.ID
	}
	atts, err := h.repo.AttachmentsOf(ctx, tenant, ids)
	if err != nil {
		return nil, err
	}
	sent, err := h.repo.MessageFilesOf(ctx, tenant, ids)
	if err != nil {
		return nil, err
	}
	reacts, err := h.repo.ReactionsOf(ctx, tenant, viewer, ids)
	if err != nil {
		return nil, err
	}
	users, err := h.userMap(ctx, tenant)
	if err != nil {
		return nil, err
	}
	var replyIDs []uuid.UUID
	for _, m := range msgs {
		if m.ReplyToID != nil {
			replyIDs = append(replyIDs, *m.ReplyToID)
		}
	}
	answered, err := h.repo.MessagesByID(ctx, tenant, replyIDs)
	if err != nil {
		return nil, err
	}
	out := make([]messageJSON, len(msgs))
	for i, m := range msgs {
		w := messageJSON{ID: m.ID, ChannelID: m.ChannelID, AuthorID: m.AuthorID, AuthorName: displayName(users[m.AuthorID]), AuthorHasAvatar: hasAvatar(users[m.AuthorID]),
			Body: m.Body, CreatedAt: m.CreatedAt, EditedAt: m.EditedAt, Attachments: []attachmentJSON{}, Reactions: []reactionJSON{}}
		for _, a := range atts[m.ID] {
			w.Attachments = append(w.Attachments, attachmentJSON{ID: a.ID, Kind: "attachment", Filename: a.Filename, Mime: a.Mime, Size: a.Size})
		}
		for _, f := range sent[m.ID] {
			a := attachmentJSON{ID: f.FileID, Kind: "file", Filename: f.Name, Mime: f.Mime, Size: f.Size, Deleted: f.Deleted, folder: f.FolderID}
			if f.TeamID != nil {
				a.team = *f.TeamID
			}
			w.Attachments = append(w.Attachments, a)
		}
		for _, r := range reacts[m.ID] {
			w.Reactions = append(w.Reactions, reactionJSON(r))
		}
		if m.ReplyToID != nil {
			w.ReplyTo = &replyJSON{ID: *m.ReplyToID, Deleted: true}
			if a, ok := answered[*m.ReplyToID]; ok && a.DeletedAt == nil {
				w.ReplyTo = &replyJSON{ID: a.ID, AuthorName: displayName(users[a.AuthorID]), Body: excerpt(a.Body)}
			}
		}
		out[i] = w
	}
	return out, nil
}

// redact blanks, for viewer (holding role in the channel's team), every sent file
// in a folder they can't see unless it is shared with them explicitly.
func (h *Handler) redact(ctx context.Context, tenant, viewer uuid.UUID, role string, msgs []messageJSON) error {
	seen := map[uuid.UUID]bool{} // folder → visible
	for i := range msgs {
		for j, a := range msgs[i].Attachments {
			if a.Kind != "file" || a.Deleted || a.folder == nil {
				continue
			}
			ok, known := seen[*a.folder]
			if !known {
				var err error
				if ok, err = h.visibleFolder(ctx, tenant, a.team, viewer, role, a.folder); err != nil {
					return err
				}
				seen[*a.folder] = ok
			}
			if ok {
				continue
			}
			shared, err := h.repo.IsSharedWith(ctx, tenant, a.ID, viewer)
			if err != nil {
				return err
			}
			if !shared {
				msgs[i].Attachments[j] = a.redacted()
			}
		}
	}
	return nil
}

// pushMessage sends the chat_message frame: readers who can't see the folder
// of the message's files get them redacted (new files have no shares yet, and
// they all sit in the channel's one folder). On a lookup error everyone gets the
// redacted form: the message is already stored, so this fails closed, not the request.
// pushMessage sends a new (chat_message) or edited (chat_message_updated) message to the
// channel's audience, its files in a hidden folder redacted for those who can't see it.
func (h *Handler) pushMessage(ctx context.Context, tenant uuid.UUID, ch Channel, audience []uuid.UUID, typ string, m messageJSON) {
	frame := messageFrame{Type: typ, ChannelID: ch.ID, TeamID: ch.TeamID, Message: m}
	var folder *uuid.UUID
	for _, a := range m.Attachments {
		if a.Kind == "file" && !a.Deleted && a.folder != nil {
			folder = a.folder
		}
	}
	if folder == nil {
		h.push(tenant, audience, frame)
		return
	}
	see, hidden, err := h.splitByFolder(ctx, tenant, folder, audience)
	if err != nil {
		see, hidden = nil, audience
		if common.Logger != nil {
			common.Logger.Warn("teams: frame audience split failed", zap.Error(err))
		}
	}
	if len(see) > 0 {
		h.push(tenant, see, frame)
	}
	if len(hidden) > 0 {
		r := m
		r.Attachments = make([]attachmentJSON, len(m.Attachments))
		for i, a := range m.Attachments {
			if a.Kind == "file" && a.folder != nil && *a.folder == *folder {
				a = a.redacted()
			}
			r.Attachments[i] = a
		}
		frame.Message = r
		h.push(tenant, hidden, frame)
	}
}

func (h *Handler) push(tenant uuid.UUID, users []uuid.UUID, frame any) {
	if h.hub == nil {
		return
	}
	b, err := json.Marshal(frame)
	if err != nil {
		return
	}
	h.hub.SendToUsers(tenant, users, b)
}

// ListMessages serves GET /channels/:channel/messages: newest first, ?before=<RFC3339>, ?limit (50, max 100).
func (h *Handler) ListMessages(c *echo.Context) error {
	ch, role, _, err := h.paramAccess(c)
	if role == "" {
		return err
	}
	var before *time.Time
	if s := c.QueryParam("before"); s != "" {
		t, err := time.Parse(time.RFC3339Nano, s)
		if err != nil {
			return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "before must be an RFC3339 timestamp.")
		}
		before = &t
	}
	limit, err := strconv.Atoi(c.QueryParam("limit"))
	if err != nil || limit < 1 {
		limit = 50
	}
	limit = min(limit, 100)
	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	cleared, err := h.repo.ClearedAt(ctx, id.TenantID, ch.ID, id.UserID)
	if err != nil {
		return err
	}
	msgs, err := h.repo.ListMessages(ctx, id.TenantID, ch.ID, before, cleared, limit)
	if err != nil {
		return err
	}
	out, err := h.wire(ctx, id.TenantID, id.UserID, msgs)
	if err != nil {
		return err
	}
	if err := h.redact(ctx, id.TenantID, id.UserID, role, out); err != nil {
		return err
	}
	return c.JSON(http.StatusOK, map[string]any{"data": out})
}

type postBody struct {
	Body     string      `json:"body"`
	Mentions []uuid.UUID `json:"mentions"`
	ReplyTo  *uuid.UUID  `json:"reply_to"`
}

// PostMessage serves POST /channels/:channel/messages, JSON {body, mentions, reply_to} or
// multipart (body, repeated mentions, reply_to, repeated files). reply_to must be a live
// message of the same channel (else 422).
func (h *Handler) PostMessage(c *echo.Context) error {
	ch, role, audience, err := h.paramAccess(c)
	if role == "" {
		return err
	}
	if !CanWrite(role) {
		return forbidden(c)
	}
	var b postBody
	var files []*multipart.FileHeader
	if strings.HasPrefix(c.Request().Header.Get(echo.HeaderContentType), echo.MIMEMultipartForm) {
		if h.objects == nil {
			return httperr.Write(c, http.StatusServiceUnavailable, "STORAGE_UNAVAILABLE", "File storage is not configured.")
		}
		form, err := c.MultipartForm()
		if err != nil {
			return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed multipart body.")
		}
		if v := form.Value["body"]; len(v) > 0 {
			b.Body = v[0]
		}
		if v := form.Value["reply_to"]; len(v) > 0 && v[0] != "" {
			u, err := uuid.Parse(v[0])
			if err != nil {
				return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "reply_to is not a message of this conversation.")
			}
			b.ReplyTo = &u
		}
		for _, s := range form.Value["mentions"] {
			if u, err := uuid.Parse(s); err == nil {
				b.Mentions = append(b.Mentions, u)
			}
		}
		files = form.File["files"]
	} else if err := c.Bind(&b); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	b.Body = strings.TrimSpace(b.Body)
	if len([]rune(b.Body)) > maxBodyChars {
		return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "A message is at most 4000 characters.")
	}
	if b.Body == "" && len(files) == 0 {
		return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "A message needs a body or a file.")
	}
	for _, f := range files {
		if f.Filename == "" {
			return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Every uploaded file needs a name.")
		}
		if _, err := validName(f.Filename); err != nil && ch.TeamID != nil {
			return badName(c) // they become team files: same rule as uploads into folders
		}
	}

	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	if b.ReplyTo != nil {
		answered, err := h.repo.FindMessage(ctx, id.TenantID, *b.ReplyTo)
		if errors.Is(err, orm.ErrNotFound) || (err == nil && answered.ChannelID != ch.ID) {
			return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "reply_to is not a message of this conversation.")
		}
		if err != nil {
			return err
		}
	}
	stored, err := h.storeFiles(ctx, id.TenantID, files)
	if err != nil {
		return err
	}
	keys := make([]string, len(stored)) // kept apart: CreateMessage returns nil attachments on failure
	for i, a := range stored {
		keys[i] = a.ObjectKey
	}
	m := Message{TenantID: id.TenantID, ChannelID: ch.ID, AuthorID: id.UserID, Body: b.Body, ReplyToID: b.ReplyTo}
	if ch.TeamID != nil && len(stored) > 0 {
		m, err = h.repo.CreateFileMessage(ctx, m, *ch.TeamID, stored)
	} else {
		m, _, err = h.repo.CreateMessage(ctx, m, stored)
	}
	if err != nil {
		h.deleteObjects(ctx, keys, "failed message insert")
		return err
	}
	if ch.TeamID == nil {
		// a participant who deleted the conversation gets it back with this message
		if err := h.repo.ShowDirect(ctx, id.TenantID, ch.ID, audience...); err != nil {
			return err
		}
	}
	out, err := h.wire(ctx, id.TenantID, id.UserID, []Message{m})
	if err != nil {
		return err
	}
	h.pushMessage(ctx, id.TenantID, ch, audience, "chat_message", out[0])
	if err := h.redact(ctx, id.TenantID, id.UserID, role, out); err != nil {
		// the message is stored: fail closed on its files, not the request
		if common.Logger != nil {
			common.Logger.Warn("teams: response redaction failed", zap.Error(err))
		}
		for i, a := range out[0].Attachments {
			if a.Kind == "file" {
				out[0].Attachments[i] = a.redacted()
			}
		}
	}
	h.notifyMessage(ctx, id, ch, audience, b.Mentions, out[0])
	return c.JSON(http.StatusCreated, out[0])
}

// storeFiles uploads the files under <tenant>/teams/<uuid>; on failure the ones already stored are removed.
func (h *Handler) storeFiles(ctx context.Context, tenant uuid.UUID, files []*multipart.FileHeader) ([]Attachment, error) {
	var atts []Attachment
	undo := func() {
		keys := make([]string, len(atts))
		for i, a := range atts {
			keys[i] = a.ObjectKey
		}
		h.deleteObjects(ctx, keys, "failed upload")
	}
	for _, fh := range files {
		mt := fh.Header.Get("Content-Type")
		if mt == "" {
			mt = "application/octet-stream"
		}
		f, err := fh.Open()
		if err != nil {
			undo()
			return nil, fmt.Errorf("teams: open upload: %w", err)
		}
		key := fmt.Sprintf("%s/teams/%s", tenant, uuid.NewString())
		err = h.objects.Put(ctx, key, mt, fh.Size, f)
		_ = f.Close()
		if err != nil {
			undo()
			return nil, fmt.Errorf("teams: store object: %w", err)
		}
		atts = append(atts, Attachment{Filename: fh.Filename, Mime: mt, Size: fh.Size, ObjectKey: key})
	}
	return atts, nil
}

// notifyMessage notifies every reader of the channel but the author and those
// who muted it: "mentioned you" for the mentioned ones, a plain new-message
// notification for the others. Failures are only logged.
func (h *Handler) notifyMessage(ctx context.Context, id auth.Identity, ch Channel, audience, mentions []uuid.UUID, m messageJSON) {
	if h.notifier == nil {
		return
	}
	muted, err := h.repo.MutedUsers(ctx, id.TenantID, ch.ID)
	if err != nil {
		if common.Logger != nil {
			common.Logger.Warn("teams: muted users lookup failed", zap.Error(err))
		}
		return
	}
	link := "/teams/direct/" + ch.ID.String()
	title := m.AuthorName
	if ch.TeamID != nil {
		link = "/teams/" + ch.TeamID.String() + "/channels/" + ch.ID.String()
		title = m.AuthorName + " in #" + ch.Name
	}
	body := []rune(m.Body)
	if len(body) > 140 {
		body = body[:140]
	}
	mentioned := map[uuid.UUID]bool{}
	for _, u := range mentions {
		mentioned[u] = true
	}
	seen := map[uuid.UUID]bool{id.UserID: true}
	for _, u := range audience {
		if seen[u] || muted[u] {
			continue
		}
		seen[u] = true
		t := title
		if mentioned[u] {
			t = m.AuthorName + " mentioned you"
		}
		if _, err := h.notifier.Personal(ctx, id.TenantID, u, notify.Message{Category: "teams",
			Title: t, Body: string(body), Link: link}); err != nil && common.Logger != nil {
			common.Logger.Warn("teams: message notification failed", zap.String("user", u.String()), zap.Error(err))
		}
	}
}

// SetMuted serves PUT /channels/:channel/mute {muted}: the caller's own notification mute, any reader.
func (h *Handler) SetMuted(c *echo.Context) error {
	ch, role, _, err := h.paramAccess(c)
	if role == "" {
		return err
	}
	var b struct {
		Muted bool `json:"muted"`
	}
	if err := c.Bind(&b); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	if err := h.repo.SetMuted(ctx, id.TenantID, ch.ID, id.UserID, b.Muted); err != nil {
		return err
	}
	return c.JSON(http.StatusOK, map[string]any{"muted": b.Muted})
}

// HideDirect serves DELETE /direct/:channel: the conversation leaves the caller's
// list and its history is cleared for them only; a new message brings it back.
func (h *Handler) HideDirect(c *echo.Context) error {
	ch, role, _, err := h.paramAccess(c)
	if role == "" {
		return err
	}
	if ch.TeamID != nil {
		return notFound(c, "channel")
	}
	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	if err := h.repo.HideDirect(ctx, id.TenantID, ch.ID, id.UserID); err != nil {
		return err
	}
	return c.NoContent(http.StatusNoContent)
}

// MarkRead serves POST /channels/:channel/read: any reader, guests included.
func (h *Handler) MarkRead(c *echo.Context) error {
	ch, role, _, err := h.paramAccess(c)
	if role == "" {
		return err
	}
	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	if err := h.repo.MarkRead(ctx, id.TenantID, ch.ID, id.UserID); err != nil {
		return err
	}
	return c.NoContent(http.StatusNoContent)
}

// ToggleReaction serves POST /messages/:message/reactions {emoji}.
func (h *Handler) ToggleReaction(c *echo.Context) error {
	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	msgID, err := echo.PathParam[uuid.UUID](c, "message")
	if err != nil {
		return notFound(c, "message")
	}
	m, err := h.repo.FindMessage(ctx, id.TenantID, msgID)
	if errors.Is(err, orm.ErrNotFound) {
		return notFound(c, "message")
	}
	if err != nil {
		return err
	}
	_, role, audience, err := h.channelAccess(c, m.ChannelID)
	if role == "" {
		return err
	}
	if !CanWrite(role) {
		return forbidden(c)
	}
	var b struct {
		Emoji string `json:"emoji"`
	}
	if err := c.Bind(&b); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	b.Emoji = strings.TrimSpace(b.Emoji)
	if b.Emoji == "" || len(b.Emoji) > maxEmojiLen {
		return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "emoji must be 1-16 bytes.")
	}
	if err := h.repo.ToggleReaction(ctx, id.TenantID, m.ID, id.UserID, b.Emoji); err != nil {
		return err
	}
	counts, err := h.repo.ReactionsOf(ctx, id.TenantID, id.UserID, []uuid.UUID{m.ID})
	if err != nil {
		return err
	}
	out, frame := []reactionJSON{}, []frameReaction{}
	for _, r := range counts[m.ID] {
		out = append(out, reactionJSON(r))
		frame = append(frame, frameReaction{r.Emoji, r.Count})
	}
	h.push(id.TenantID, audience, reactionFrame{Type: "chat_reaction", ChannelID: m.ChannelID, MessageID: m.ID, Reactions: frame})
	return c.JSON(http.StatusOK, map[string]any{"reactions": out})
}

// DeleteMessage serves DELETE /messages/:message: its author (member or owner), or a team
// owner, removes it; the channel's audience gets a chat_message_deleted frame.
func (h *Handler) DeleteMessage(c *echo.Context) error {
	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	msgID, err := echo.PathParam[uuid.UUID](c, "message")
	if err != nil {
		return notFound(c, "message")
	}
	m, err := h.repo.FindMessage(ctx, id.TenantID, msgID)
	if errors.Is(err, orm.ErrNotFound) {
		return notFound(c, "message")
	}
	if err != nil {
		return err
	}
	_, role, audience, err := h.channelAccess(c, m.ChannelID)
	if role == "" {
		return err
	}
	if !CanEditItem(role, m.AuthorID, id.UserID) {
		return forbidden(c)
	}
	if err := h.repo.DeleteMessage(ctx, id.TenantID, m.ID); err != nil {
		return err
	}
	h.push(id.TenantID, audience, deletedFrame{Type: "chat_message_deleted", ChannelID: m.ChannelID, MessageID: m.ID})
	return c.NoContent(http.StatusNoContent)
}

// EditMessage serves PUT /messages/:message {body}: only its author (not a guest) rewrites
// it — unlike delete, a team owner can't put words in someone else's message. The body
// follows PostMessage's rules (trimmed, ≤ maxBodyChars, empty only beside files); files and
// reactions stay. edited_at is set (unless the body is unchanged) and the channel's audience
// gets a chat_message_updated frame. Mentions added by an edit notify no one.
func (h *Handler) EditMessage(c *echo.Context) error {
	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	msgID, err := echo.PathParam[uuid.UUID](c, "message")
	if err != nil {
		return notFound(c, "message")
	}
	m, err := h.repo.FindMessage(ctx, id.TenantID, msgID)
	if errors.Is(err, orm.ErrNotFound) {
		return notFound(c, "message")
	}
	if err != nil {
		return err
	}
	ch, role, audience, err := h.channelAccess(c, m.ChannelID)
	if role == "" {
		return err
	}
	if !CanWrite(role) || m.AuthorID != id.UserID {
		return forbidden(c)
	}
	var b postBody
	if err := c.Bind(&b); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	b.Body = strings.TrimSpace(b.Body)
	if len([]rune(b.Body)) > maxBodyChars {
		return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "A message is at most 4000 characters.")
	}
	if b.Body != m.Body {
		if b.Body == "" {
			cur, err := h.wire(ctx, id.TenantID, id.UserID, []Message{m})
			if err != nil {
				return err
			}
			if len(cur[0].Attachments) == 0 {
				return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "A message needs a body or a file.")
			}
		}
		if m, err = h.repo.EditMessage(ctx, id.TenantID, m.ID, b.Body); errors.Is(err, orm.ErrNotFound) {
			return notFound(c, "message") // deleted meanwhile
		} else if err != nil {
			return err
		}
	}
	return h.answerUpdated(c, ch, role, audience, m)
}

// SetCheck serves PUT /messages/:message/checks {index, checked}: ticks or clears the
// message's index-th checkbox (a `- [ ]` Markdown line, 0-based, outside code blocks).
// Not only its author: anyone who may react to it may tick it (guests may not). The message
// isn't marked edited; the channel's audience gets a chat_message_updated frame.
func (h *Handler) SetCheck(c *echo.Context) error {
	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	msgID, err := echo.PathParam[uuid.UUID](c, "message")
	if err != nil {
		return notFound(c, "message")
	}
	m, err := h.repo.FindMessage(ctx, id.TenantID, msgID)
	if errors.Is(err, orm.ErrNotFound) {
		return notFound(c, "message")
	}
	if err != nil {
		return err
	}
	ch, role, audience, err := h.channelAccess(c, m.ChannelID)
	if role == "" {
		return err
	}
	if !CanWrite(role) {
		return forbidden(c)
	}
	var b struct {
		Index   *int  `json:"index"`
		Checked *bool `json:"checked"`
	}
	if err := c.Bind(&b); err != nil || b.Index == nil || b.Checked == nil || *b.Index < 0 {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "index (≥ 0) and checked are required.")
	}
	m, err = h.repo.SetCheck(ctx, id.TenantID, m.ID, *b.Index, *b.Checked)
	if errors.Is(err, orm.ErrNotFound) {
		return notFound(c, "message") // deleted meanwhile
	}
	if errors.Is(err, ErrNoSuchCheck) {
		return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "The message has no checkbox at that index.")
	}
	if err != nil {
		return err
	}
	return h.answerUpdated(c, ch, role, audience, m)
}

// answerUpdated sends a changed message to the channel's audience (chat_message_updated)
// and answers it to the caller, its files redacted for what they may see.
func (h *Handler) answerUpdated(c *echo.Context, ch Channel, role string, audience []uuid.UUID, m Message) error {
	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	out, err := h.wire(ctx, id.TenantID, id.UserID, []Message{m})
	if err != nil {
		return err
	}
	h.pushMessage(ctx, id.TenantID, ch, audience, "chat_message_updated", out[0])
	if err := h.redact(ctx, id.TenantID, id.UserID, role, out); err != nil {
		if common.Logger != nil {
			common.Logger.Warn("teams: response redaction failed", zap.Error(err))
		}
		for i, a := range out[0].Attachments {
			if a.Kind == "file" {
				out[0].Attachments[i] = a.redacted()
			}
		}
	}
	return c.JSON(http.StatusOK, out[0])
}

type deletedFrame struct {
	Type      string    `json:"type"`
	ChannelID uuid.UUID `json:"channel_id"`
	MessageID uuid.UUID `json:"message_id"`
}

// GetAttachment serves GET /attachments/:id as a download, to the channel's readers only.
func (h *Handler) GetAttachment(c *echo.Context) error {
	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	attID, err := echo.PathParam[uuid.UUID](c, "id")
	if err != nil {
		return notFound(c, "attachment")
	}
	a, err := h.repo.FindAttachment(ctx, id.TenantID, attID)
	if errors.Is(err, orm.ErrNotFound) {
		return notFound(c, "attachment")
	}
	if err != nil {
		return err
	}
	m, err := h.repo.FindMessage(ctx, id.TenantID, a.MessageID)
	if errors.Is(err, orm.ErrNotFound) {
		return notFound(c, "attachment")
	}
	if err != nil {
		return err
	}
	if _, role, _, err := h.channelAccess(c, m.ChannelID); role == "" {
		return err
	}
	if h.objects == nil {
		return httperr.Write(c, http.StatusServiceUnavailable, "STORAGE_UNAVAILABLE", "File storage is not configured.")
	}
	body, contentType, err := h.objects.Get(ctx, a.ObjectKey)
	if err != nil {
		return fmt.Errorf("teams: read object: %w", err)
	}
	defer func() { _ = body.Close() }()
	if a.Mime != "" {
		contentType = a.Mime
	}
	c.Response().Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": a.Filename}))
	return c.Stream(http.StatusOK, contentType, body)
}

type directJSON struct {
	ID            uuid.UUID     `json:"id"`
	OtherUser     directoryJSON `json:"other_user"`
	Unread        int           `json:"unread"`
	LastMessageAt *time.Time    `json:"last_message_at"`
	Muted         bool          `json:"muted"`
	// Self marks the caller's conversation with themselves (notes to self), listed first.
	Self bool `json:"self"`
}

func (h *Handler) directEntries(ctx context.Context, id auth.Identity) ([]directJSON, error) {
	ds, err := h.repo.ListDirect(ctx, id.TenantID, id.UserID)
	if err != nil {
		return nil, err
	}
	ids := make([]uuid.UUID, len(ds))
	for i, d := range ds {
		ids[i] = d.Channel.ID
	}
	unread, err := h.repo.UnreadCounts(ctx, id.TenantID, id.UserID, ids)
	if err != nil {
		return nil, err
	}
	users, err := h.userMap(ctx, id.TenantID)
	if err != nil {
		return nil, err
	}
	out := make([]directJSON, len(ds))
	for i, d := range ds {
		other := id.UserID
		for _, u := range participants(d.Channel.DirectKey) {
			if u != id.UserID {
				other = u
			}
		}
		u := users[other]
		out[i] = directJSON{d.Channel.ID, directoryJSON{other, displayName(u), u.Email, hasAvatar(u)}, unread[d.Channel.ID], d.LastMessageAt, d.Muted,
			d.Channel.DirectKey == id.UserID.String()}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Self && !out[j].Self })
	return out, nil
}

// ListDirect serves GET /direct: the caller's conversations, most recent first.
func (h *Handler) ListDirect(c *echo.Context) error {
	out, err := h.directEntries(c.Request().Context(), auth.MustIdentity(c.Request().Context()))
	if err != nil {
		return err
	}
	return list(c, out)
}

// OpenDirect serves POST /direct {user_id}: get or create the conversation with another staff user.
func (h *Handler) OpenDirect(c *echo.Context) error {
	ctx := c.Request().Context()
	id := auth.MustIdentity(ctx)
	var b struct {
		UserID uuid.UUID `json:"user_id"`
	}
	if err := c.Bind(&b); err != nil {
		return httperr.Write(c, http.StatusBadRequest, "VALIDATION_ERROR", "Malformed request body.")
	}
	users, err := h.userMap(ctx, id.TenantID)
	if err != nil {
		return err
	}
	if _, ok := users[b.UserID]; !ok {
		return httperr.Write(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "user_id is not a staff user of this workspace.")
	}
	ch, err := h.repo.GetOrCreateDirect(ctx, id.TenantID, id.UserID, b.UserID)
	if err != nil {
		return err
	}
	all, err := h.directEntries(ctx, id)
	if err != nil {
		return err
	}
	for _, d := range all {
		if d.ID == ch.ID {
			return c.JSON(http.StatusOK, d)
		}
	}
	return orm.ErrNotFound
}

// SetDirectOrder serves PUT /direct/order: the caller's own order of their conversations.
func (h *Handler) SetDirectOrder(c *echo.Context) error {
	id := auth.MustIdentity(c.Request().Context())
	ds, err := h.repo.ListDirect(c.Request().Context(), id.TenantID, id.UserID)
	if err != nil {
		return err
	}
	ids := make(map[uuid.UUID]bool, len(ds))
	for _, d := range ds {
		ids[d.Channel.ID] = true
	}
	return h.setOrder(c, ids)
}
