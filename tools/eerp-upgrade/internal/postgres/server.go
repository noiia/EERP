// Package postgres is the scratch database server the upgrade runs on: it creates
// and drops the tool's own temporary databases, restores and dumps them, reads
// their catalogs and runs upgrade steps on them. It never writes the database
// the config names.
package postgres

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"os/exec"
	"regexp"

	"core/internal/common"
	"core/internal/dbmanage"
	"core/internal/types"
	"core/orm"
	"core/tools/eerp-upgrade/internal/domain"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"go.uber.org/zap"
)

// maintenanceDB is the database the server is reached through to create/drop others.
const maintenanceDB = "postgres"

// Server is a Postgres server reached with the config's db_* credentials.
type Server struct {
	cfg  *types.Config
	conn dbmanage.Conn
}

func New(cfg *types.Config) *Server {
	return &Server{cfg: cfg, conn: dbmanage.ConnFromConfig(cfg)}
}

// Check fails fast, with a hint, when the client tools are missing or the server
// can't be reached: both otherwise surface only after a restore has started.
func (s *Server) Check(ctx context.Context) error {
	for _, tool := range []string{"pg_dump", "pg_restore"} {
		if _, err := exec.LookPath(tool); err != nil {
			return fmt.Errorf("%s not found on PATH: install the PostgreSQL 18 client tools (e.g. postgresql-client-18)", tool)
		}
	}
	return s.Ping(ctx)
}

// Ping connects to the server's maintenance database, explaining the usual misconfigurations.
func (s *Server) Ping(ctx context.Context) error {
	c, err := pgx.Connect(ctx, s.conn.DSN(maintenanceDB))
	if err != nil {
		return fmt.Errorf("connect to %s:%d as %s: %w%s", s.cfg.DbHost, s.cfg.DbPort, s.cfg.DbUser, err, connectHint(s.cfg, err))
	}
	return c.Close(ctx)
}

func connectHint(cfg *types.Config, err error) string {
	var dns *net.DNSError
	var pg *pgconn.PgError
	switch {
	case errors.As(err, &dns):
		return fmt.Sprintf("\nhint: db_host %q does not resolve on this machine. A Docker Compose service name only "+
			"resolves inside the compose network; eerp-upgrade runs outside it, so use the published address "+
			"(e.g. 127.0.0.1) and port", cfg.DbHost)
	case errors.As(err, &pg) && pg.Code == "28P01":
		return "\nhint: db_password does not match the server's (for the postgres image: the POSTGRES_PASSWORD " +
			"the data volume was first initialised with)"
	}
	return ""
}

// tempName matches the only databases DropTemp agrees to drop.
var tempName = regexp.MustCompile(`^eerp_upgrade_(tmp|ref)_[0-9a-f]{8}$`)

// CreateTemp creates an empty eerp_upgrade_<kind>_<random> database; kind is "tmp" or "ref".
func (s *Server) CreateTemp(ctx context.Context, kind string) (string, error) {
	name := TempName(kind)
	return name, dbmanage.CreateDatabase(ctx, s.conn, name)
}

// TempName returns a fresh eerp_upgrade_<kind>_<8 hex> name.
func TempName(kind string) string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return "eerp_upgrade_" + kind + "_" + hex.EncodeToString(b)
}

// DropTemp drops one of the tool's own scratch databases, kicking out any
// connection a released server left open (WITH (FORCE)). Any other name is refused.
func (s *Server) DropTemp(ctx context.Context, name string) error {
	if !tempName.MatchString(name) {
		return fmt.Errorf("refusing to drop %q: not a temp upgrade database", name)
	}
	c, err := pgx.Connect(ctx, s.conn.DSN(maintenanceDB))
	if err != nil {
		return err
	}
	defer c.Close(ctx)
	_, err = c.Exec(ctx, "DROP DATABASE IF EXISTS "+pgx.Identifier{name}.Sanitize()+" WITH (FORCE)")
	return err
}

func (s *Server) Restore(ctx context.Context, db, dumpPath string) error {
	return dbmanage.PgRestore(ctx, s.conn, db, dumpPath)
}

func (s *Server) Dump(ctx context.Context, db string, w io.Writer) error {
	return dbmanage.PgDump(ctx, s.conn, db, w)
}

// Schema snapshots db's public schema.
func (s *Server) Schema(ctx context.Context, db string) (domain.Schema, error) {
	c, err := pgx.Connect(ctx, s.conn.DSN(db))
	if err != nil {
		return nil, err
	}
	defer c.Close(ctx)
	return LoadSchema(ctx, c)
}

// RunSteps runs steps on db, in order.
func (s *Server) RunSteps(ctx context.Context, db string, steps []domain.Step) error {
	if len(steps) == 0 {
		return nil
	}
	c := *s.cfg
	c.DbName = db
	app, err := orm.New(c.PoolConfig(c.DSN()), common.Logger)
	if err != nil {
		return err
	}
	defer app.Close()
	for _, st := range steps {
		common.Logger.Info("upgrade step", zap.String("step", st.Name))
		if err := st.Run(ctx, app.DB); err != nil {
			return fmt.Errorf("step %s: %w", st.Name, err)
		}
	}
	return nil
}
