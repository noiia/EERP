// Package payment: card-present terminals (Point of Sale). A terminal provider
// (the SumUp connector) registers beside the hosted-checkout providers above;
// the till asks AvailableTerminal for a reader-capable provider that is active
// and configured for the tenant. The webhook is only a trigger: the payment
// status is always re-read with Status, never taken from an unsigned body.
package payment

import (
	"context"
	"errors"

	"github.com/google/uuid"
)

// Reader is a card reader paired to the tenant's provider account.
type Reader struct{ ID, Name, Status string }

// TerminalPayment is one card-present charge, in minor units (cents).
// Reference is the caller's own id for it, sent to the provider when it can
// carry one (reconciliation if an answer is lost).
type TerminalPayment struct {
	Amount                                      int64
	Currency, Description, ReturnURL, Reference string
}

// TerminalStatus is the state of a card-present payment.
type TerminalStatus string

const (
	TerminalPending    TerminalStatus = "pending"
	TerminalSuccessful TerminalStatus = "successful"
	TerminalFailed     TerminalStatus = "failed"
	TerminalCancelled  TerminalStatus = "cancelled"
)

// ErrTerminalRefused: the provider definitely refused the request (a 4xx).
// Any other StartPayment error is ambiguous: the charge may have been taken.
var ErrTerminalRefused = errors.New("payment: refused by the terminal provider")

// ErrNoTransaction: Status found no transaction (yet) for the payment.
var ErrNoTransaction = errors.New("payment: no such terminal transaction")

// TerminalProvider is one card-present payment service. Status looks the
// payment up by clientTxID, or by the TerminalPayment's Reference when
// clientTxID is empty (a start whose answer was lost).
type TerminalProvider interface {
	Configured(ctx context.Context, tenant uuid.UUID) (bool, error)
	PairReader(ctx context.Context, tenant uuid.UUID, pairingCode, name string) (Reader, error)
	Readers(ctx context.Context, tenant uuid.UUID) ([]Reader, error)
	StartPayment(ctx context.Context, tenant uuid.UUID, readerID string, req TerminalPayment) (clientTxID string, err error)
	Status(ctx context.Context, tenant uuid.UUID, clientTxID, reference string) (TerminalStatus, error)
	Cancel(ctx context.Context, tenant uuid.UUID, readerID string) error
}

// RegisteredTerminal is a terminal provider and the module that registered it.
type RegisteredTerminal struct {
	Name     string
	Provider TerminalProvider
}

var terminals []RegisteredTerminal

// RegisterTerminal adds a terminal provider under its module's name; call from init().
func RegisterTerminal(module string, p TerminalProvider) {
	mu.Lock()
	defer mu.Unlock()
	terminals = append(terminals, RegisteredTerminal{Name: module, Provider: p})
}

// AvailableTerminal returns the first registered terminal provider whose module
// is active (the same check as Available) and which is configured for tenant.
func AvailableTerminal(ctx context.Context, tenant uuid.UUID) (RegisteredTerminal, bool, error) {
	mu.RLock()
	list, active := append([]RegisteredTerminal(nil), terminals...), isActive
	mu.RUnlock()
	for _, r := range list {
		if !active(r.Name) {
			continue
		}
		ok, err := r.Provider.Configured(ctx, tenant)
		if err != nil {
			return RegisteredTerminal{}, false, err
		}
		if ok {
			return r, true, nil
		}
	}
	return RegisteredTerminal{}, false, nil
}

// LookupTerminal finds a terminal provider by module name (its webhook route names it).
func LookupTerminal(module string) (TerminalProvider, bool) {
	mu.RLock()
	defer mu.RUnlock()
	for _, r := range terminals {
		if r.Name == module {
			return r.Provider, true
		}
	}
	return nil, false
}
