//go:build !wasip1

// Package all blank-imports every Go module so their init() functions fire
// and they enlist themselves via module.RegisterGoModule.
// This is the only file that needs to change when a new Go module is added.
package all

import (
	_ "core/modules/accounting"
	_ "core/modules/appstore"
	_ "core/modules/attachments"
	_ "core/modules/auth"
	_ "core/modules/chatter"
	_ "core/modules/company"
	_ "core/modules/contact"
	_ "core/modules/crm"
	_ "core/modules/crminheritdemo"
	_ "core/modules/cron"
	_ "core/modules/event"
	_ "core/modules/graphfield"
	_ "core/modules/mail"
	_ "core/modules/notebook"
	_ "core/modules/notify"
	_ "core/modules/payment_stripe"
	_ "core/modules/payment_sumup"
	_ "core/modules/pictures"
	_ "core/modules/pos"
	_ "core/modules/presence"
	_ "core/modules/project"
	_ "core/modules/reportarchive"
	_ "core/modules/reportlayout"
	_ "core/modules/sale"
	_ "core/modules/savedfilter"
	_ "core/modules/settings"
	_ "core/modules/teams"
	_ "core/modules/warehouse"
	_ "core/modules/website"
)
