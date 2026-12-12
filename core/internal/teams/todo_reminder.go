package teams

import (
	"context"
	"time"

	"core/internal/common"
	"core/internal/notify"
	"core/orm"

	"github.com/google/uuid"
	"go.uber.org/zap"
)

const todoReminderBatch = 100

type todoReminder struct {
	tenant, user uuid.UUID
	text         string
	list         TodoList
}

// SendTodoReminders notifies whoever must do an open item due within the next
// 24 hours, once: the assignee of a team item (still an owner or member of the
// team), the owner of a personal item. An item with no one to remind stays
// unmarked, so assigning it later still reminds. Rows are claimed with SKIP
// LOCKED and marked in the same transaction, so concurrent sweeps never send twice.
func (h *Handler) SendTodoReminders(ctx context.Context, now time.Time) (int, error) {
	total := 0
	for {
		batch, err := h.claimTodoReminders(ctx, now)
		if err != nil {
			return total, err
		}
		for _, r := range batch {
			if h.notifier == nil {
				continue
			}
			if _, err := h.notifier.Personal(ctx, r.tenant, r.user, notify.Message{Category: "teams",
				Title: "A task is due soon", Body: r.text, Link: todoLink(r.list)}); err != nil && common.Logger != nil {
				common.Logger.Warn("teams: to-do reminder failed", zap.String("user", r.user.String()), zap.Error(err))
			}
		}
		total += len(batch)
		if len(batch) < todoReminderBatch {
			return total, nil
		}
	}
}

func (h *Handler) claimTodoReminders(ctx context.Context, now time.Time) ([]todoReminder, error) {
	var out []todoReminder
	err := orm.Transact(ctx, h.repo.db, func(tx *orm.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT i.id, i.tenant_id, i.text, l.id, l.team_id, l.owner_id,
			       CASE WHEN l.team_id IS NULL THEN l.owner_id ELSE i.assignee_id END
			FROM todo_item i
			JOIN todo_list l ON l.id = i.list_id AND l.deleted_at IS NULL
			WHERE i.checked = false AND i.reminder_sent_at IS NULL AND i.deleted_at IS NULL
			  AND i.due_at > $1 AND i.due_at <= $1 + interval '24 hours'
			  AND (l.team_id IS NULL OR EXISTS (
			        SELECT 1 FROM team_member m WHERE m.team_id = l.team_id AND m.user_id = i.assignee_id
			          AND m.role IN ('owner', 'member') AND m.deleted_at IS NULL))
			ORDER BY i.due_at
			LIMIT $2
			FOR UPDATE OF i SKIP LOCKED`, now, todoReminderBatch)
		if err != nil {
			return err
		}
		var ids []uuid.UUID
		for rows.Next() {
			var id uuid.UUID
			var r todoReminder
			if err := rows.Scan(&id, &r.tenant, &r.text, &r.list.ID, &r.list.TeamID, &r.list.OwnerID, &r.user); err != nil {
				rows.Close()
				return err
			}
			ids, out = append(ids, id), append(out, r)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if len(ids) == 0 {
			return nil
		}
		_, err = tx.Exec(ctx, `UPDATE todo_item SET reminder_sent_at = $1 WHERE id = ANY($2)`, now, ids)
		return err
	})
	return out, err
}
