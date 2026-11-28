package paymentsumup

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"

	"core/internal/payment"

	"github.com/google/uuid"
)

// call sends one Cloud API request with the tenant's API key (Bearer) and
// decodes a 2xx answer into out. Any other status is an error, except the
// codes listed in allow, which are returned with a nil error.
func (p *Provider) call(ctx context.Context, tenant uuid.UUID, method, path string, in, out any, allow ...int) (Settings, int, error) {
	s, err := p.load(ctx, tenant)
	if err != nil {
		return s, 0, err
	}
	if s.APIKey == "" || s.MerchantCode == "" {
		return s, 0, fmt.Errorf("sumup: not configured")
	}
	var body io.Reader
	if in != nil {
		raw, _ := json.Marshal(in)
		body = bytes.NewReader(raw)
	}
	r, err := http.NewRequestWithContext(ctx, method, p.baseURL+path, body)
	if err != nil {
		return s, 0, err
	}
	r.Header.Set("Authorization", "Bearer "+s.APIKey)
	if in != nil {
		r.Header.Set("Content-Type", "application/json")
	}
	res, err := p.client.Do(r)
	if err != nil {
		return s, 0, fmt.Errorf("sumup: %w", err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	for _, c := range allow {
		if res.StatusCode == c {
			return s, c, nil
		}
	}
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return s, res.StatusCode, fmt.Errorf("sumup: %s %s: %d %s", method, path, res.StatusCode, bytes.TrimSpace(raw))
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			return s, res.StatusCode, fmt.Errorf("sumup: unexpected answer: %w", err)
		}
	}
	return s, res.StatusCode, nil
}

func (p *Provider) merchant(ctx context.Context, tenant uuid.UUID) (string, error) {
	s, err := p.load(ctx, tenant)
	return "/v0.1/merchants/" + url.PathEscape(s.MerchantCode), err
}

// PairReader sends the code shown on a logged-out Solo (Connections → API → Connect).
func (p *Provider) PairReader(ctx context.Context, tenant uuid.UUID, pairingCode, name string) (payment.Reader, error) {
	m, err := p.merchant(ctx, tenant)
	if err != nil {
		return payment.Reader{}, err
	}
	var out struct{ ID, Name, Status string }
	_, _, err = p.call(ctx, tenant, http.MethodPost, m+"/readers", map[string]string{"pairing_code": pairingCode, "name": name}, &out)
	return payment.Reader{ID: out.ID, Name: out.Name, Status: out.Status}, err
}

// Readers lists the merchant's readers.
func (p *Provider) Readers(ctx context.Context, tenant uuid.UUID) ([]payment.Reader, error) {
	m, err := p.merchant(ctx, tenant)
	if err != nil {
		return nil, err
	}
	var out struct {
		Items []struct{ ID, Name, Status string }
	}
	if _, _, err := p.call(ctx, tenant, http.MethodGet, m+"/readers", nil, &out); err != nil {
		return nil, err
	}
	rs := make([]payment.Reader, 0, len(out.Items))
	for _, it := range out.Items {
		rs = append(rs, payment.Reader{ID: it.ID, Name: it.Name, Status: it.Status})
	}
	return rs, nil
}

// StartPayment sends a checkout to the reader and returns its client_transaction_id.
// The request's Reference goes out as the affiliate foreign_transaction_id,
// so a payment stays traceable in SumUp's dashboard even if this answer is lost.
func (p *Provider) StartPayment(ctx context.Context, tenant uuid.UUID, readerID string, req payment.TerminalPayment) (string, error) {
	s, err := p.load(ctx, tenant)
	if err != nil {
		return "", err
	}
	aff := map[string]string{"app_id": s.AffiliateAppID, "key": s.AffiliateKey}
	if req.Reference != "" {
		aff["foreign_transaction_id"] = req.Reference
	}
	in := map[string]any{
		"total_amount": map[string]any{"value": req.Amount, "currency": req.Currency, "minor_unit": 2},
		"affiliate":    aff,
	}
	if req.Description != "" {
		in["description"] = req.Description
	}
	if req.ReturnURL != "" {
		in["return_url"] = req.ReturnURL
	}
	var out struct {
		Data struct {
			ClientTransactionID string `json:"client_transaction_id"`
		} `json:"data"`
	}
	m, _ := p.merchant(ctx, tenant)
	if _, _, err := p.call(ctx, tenant, http.MethodPost, m+"/readers/"+url.PathEscape(readerID)+"/checkout", in, &out); err != nil {
		return "", err
	}
	if out.Data.ClientTransactionID == "" {
		return "", fmt.Errorf("sumup: checkout answer without client_transaction_id")
	}
	return out.Data.ClientTransactionID, nil
}

// Status reads the transaction by client_transaction_id. Not found yet (the
// cardholder hasn't started) is pending; REFUNDED means the charge went
// through (a refund is recorded by a cancellation ticket); unknown values stay pending.
func (p *Provider) Status(ctx context.Context, tenant uuid.UUID, clientTxID string) (payment.TerminalStatus, error) {
	s, err := p.load(ctx, tenant)
	if err != nil {
		return "", err
	}
	var out struct{ Status string }
	_, code, err := p.call(ctx, tenant, http.MethodGet, "/v2.1/merchants/"+url.PathEscape(s.MerchantCode)+"/transactions?client_transaction_id="+
		url.QueryEscape(clientTxID), nil, &out, http.StatusNotFound)
	if err != nil {
		return "", err
	}
	if code == http.StatusNotFound {
		return payment.TerminalPending, nil
	}
	switch out.Status {
	case "SUCCESSFUL", "REFUNDED":
		return payment.TerminalSuccessful, nil
	case "FAILED":
		return payment.TerminalFailed, nil
	case "CANCELLED":
		return payment.TerminalCancelled, nil
	}
	return payment.TerminalPending, nil
}

// Cancel terminates the reader's current checkout. SumUp sends no confirmation:
// re-read Status, the payment may have gone through meanwhile.
func (p *Provider) Cancel(ctx context.Context, tenant uuid.UUID, readerID string) error {
	m, err := p.merchant(ctx, tenant)
	if err != nil {
		return err
	}
	_, _, err = p.call(ctx, tenant, http.MethodPost, m+"/readers/"+url.PathEscape(readerID)+"/terminate", nil, nil)
	return err
}
