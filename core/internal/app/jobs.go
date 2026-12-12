package app

import (
	"context"
	"errors"
	"fmt"
	"time"

	"core/internal/chatter"
	"core/internal/common"
	"core/internal/jobs"
	"core/internal/mail"
	"core/internal/presence"
	"core/internal/searchindex"
	eventmodule "core/modules/event"
	"core/modules/sale"

	"github.com/google/uuid"
	"go.uber.org/zap"
)

// backgroundJobs is every fixed periodic loop App.Run starts (internal/jobs: panic
// recovery, uniform logs). The cron scheduler, automated backups and live exchange
// rates keep their own loops: per-cron concurrency, a cancel-and-await on shutdown,
// and a retry interval that depends on the last result.
func (a *App) backgroundJobs() []jobs.Job {
	db := a.db.DB
	presenceRepo := presence.NewRepository(db)
	eventSvc := eventmodule.NewService(db, chatter.NewRepository(db), a.cfg.SiteURL)
	list := []jobs.Job{
		// "If the valid until date is reached, the quote expires" (modules/sale/expiry.go);
		// at start too, so a quote already overdue at boot doesn't wait an hour.
		{Name: "sale.expire_quotes", Every: time.Hour, RunAtStart: true, Run: func(ctx context.Context, _ time.Time) error {
			if !a.modules.IsActive("sale") {
				return nil
			}
			return sale.ExpireOverdueQuotes(ctx, db)
		}},
		// Module data purges whose grace period is over (internal/module/purge_run.go).
		{Name: "module.purges", Every: time.Hour, RunAtStart: true, Run: a.purges.RunDue},
		// Notification retention: 7 days for finished activities, 30 for personal.
		{Name: "notify.retention", Every: time.Hour, RunAtStart: true, Run: func(ctx context.Context, now time.Time) error {
			_, err := a.notify.Repo().Sweep(ctx, now)
			return err
		}},
		// Presence absent -> offline: no request happens when the 30 minutes elapse.
		{Name: "presence.absent_to_offline", Every: time.Minute, Run: func(ctx context.Context, _ time.Time) error {
			return presence.SweepAbsentToOffline(ctx, presenceRepo, a.presenceHub)
		}},
		// Trigram indexes the statistics say are worth one (ADR-032), right after boot
		// and hourly; off the boot path, since a first build can take minutes.
		{Name: "searchindex.ensure", Every: time.Hour, RunAtStart: true, Run: func(ctx context.Context, _ time.Time) error {
			created, err := searchindex.Ensure(ctx, db)
			if len(created) > 0 {
				common.Logger.Info("searchindex: built trigram indexes", zap.Strings("indexes", created))
			}
			return err
		}},
		// POS monthly/yearly closures (ADR-045).
		{Name: "pos.closures", Every: time.Hour, RunAtStart: true, Run: a.posClosures()},
		// Event booking reminders, expired waiting-list offers, unpaid payment holds.
		{Name: "event.sweep", Every: 5 * time.Minute, Run: func(ctx context.Context, _ time.Time) error {
			if !a.modules.IsActive("event") {
				return nil
			}
			_, err := eventSvc.SendReminders(ctx)
			return errors.Join(wrap("send reminders", err), wrap("expire waiting-list offers", eventSvc.ExpireOffers(ctx)),
				wrap("release unpaid holds", eventSvc.ExpireHolds(ctx)))
		}},
		// Teams to-do reminders: open items due within 24 h, once each (internal/teams).
		{Name: "teams.todo_reminders", Every: 5 * time.Minute, Run: func(ctx context.Context, now time.Time) error {
			if !a.modules.IsActive("teams") {
				return nil
			}
			_, err := a.teams.SendTodoReminders(ctx, now)
			return err
		}},
	}
	// Mail outbox: without smtp_host, queued mail stays pending until SMTP is configured.
	if mail.Configured(a.cfg) {
		sender := mail.NewSender(db, mail.NewSMTPTransport(a.cfg))
		list = append(list, jobs.Job{Name: "mail.send", Every: mail.TickInterval, Run: func(ctx context.Context, _ time.Time) error {
			_, _, err := sender.Tick(ctx, uuid.Nil)
			return err
		}})
	} else {
		common.Logger.Warn("smtp_host not configured — queued mail will not be sent")
	}
	return list
}

func wrap(what string, err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("%s: %w", what, err)
}
