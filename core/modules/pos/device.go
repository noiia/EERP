package pos

import (
	"context"
	"fmt"

	"core/orm"

	"github.com/google/uuid"
)

// RegisterDevice stores a till's key and assigns the tenant's next T<nn> code.
// A second registration from the same browser is a new device, by design.
func (h *Handler) RegisterDevice(ctx context.Context, tenant uuid.UUID, name, publicKey string) (Device, error) {
	if _, err := parsePublicKey(publicKey); err != nil {
		return Device{}, err
	}
	d := Device{Name: name, PublicKey: publicKey}
	d.ID = uuid.New()
	d.Genesis = Genesis(d.ID)
	err := orm.Transact(ctx, h.db, func(tx *orm.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('pos_device:'||$1::text))`, tenant); err != nil {
			return err
		}
		var n int
		// Live and deleted rows both count: the unique (tenant, code) index spans them.
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM pos_device WHERE tenant_id = $1`, tenant).Scan(&n); err != nil {
			return err
		}
		d.Code = fmt.Sprintf("T%02d", n+1)
		_, err := tx.Exec(ctx, `INSERT INTO pos_device (id, tenant_id, code, name, public_key, genesis, last_hash, last_event_hash)
			VALUES ($1,$2,$3,$4,$5,$6,$6,$6)`, d.ID, tenant, d.Code, name, publicKey, d.Genesis)
		return err
	})
	return d, err
}
