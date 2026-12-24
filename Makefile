root := $(CURDIR)

.PHONY: rebuild-and-run clean build run run-back run-back-tests run-pdf-tests run-ocr-tests run-front-tests run-deadcode run-coverage-gate test test-back test-pdf test-ocr test-front test-cron-builder run-front-dev garage-init logs run-docker-prod bootstrap bootstrap-prod renew-certs-prod build-upgrade test-upgrade

CONFIG ?= $(root)/eerp-config.json

# Go's default install dir, appended so the Go targets work from a shell whose PATH
# lacks it; a `go` already on PATH still wins.
export PATH := $(PATH):/usr/local/go/bin

# Which `docker compose` invocation the compose-touching targets below use.
# run-docker-prod overrides this to layer compose.prod.yml on top (see there) — every
# other target keeps the plain dev default, unchanged.
COMPOSE ?= docker compose
PROD_COMPOSE := docker compose -f $(root)/compose.yml -f $(root)/compose.prod.yml

rebuild-and-run:
	make clean
	make build
	make run

clean:
	@for dir in $(root)/core/modules/*/; do \
		name=$$(basename $$dir); \
		echo "Cleaning $$name..."; \
		rm -rf $$dir/build/;\
	done
	rm -rf $(root)/core/cmd/app/cache
	find $(root) -name '__debug_bin*' -delete

build:
	@for dir in $(root)/core/modules/*/; do \
		name=$$(basename $$dir); \
		echo "Building $$name..."; \
		GOOS=wasip1 GOARCH=wasm go build -C $(root)/core -o $$dir/build/$$name.wasm ./modules/$$name; \
	done

run-back:
	$(COMPOSE) up -d core-back
# 	cd $(root)/core/cmd/app && go run main.go -config="$(CONFIG)" --debug=0


BACKTESTPATH ?= ./...
run-back-tests:
	$(COMPOSE) up -d --wait db garage
	cd $(root)/core && CONFIG="$(CONFIG)" go test $(BACKTESTPATH) $(ARGS)

run-pdf-tests:
	cd $(root)/tools/pdf-service && go test ./... $(ARGS)

run-ocr-tests:
	cd $(root)/tools/ocr-service && go test ./... $(ARGS)

# The cron builder (tools/cron-builder) and its SDK, a module of its own.
test-cron-builder:
	cd $(root)/tools/cron-builder && go test ./... $(ARGS) && cd sdk/eerp && go test ./...

# The CI's dead code gate (.github/workflows/test-check.yml): fails on any Go
# function unreachable from core's main that isn't deliberate public API listed
# in .github/deadcode-allowlist.txt. Same tool version and C-locale sort as CI;
# installs deadcode into $(go env GOPATH)/bin when missing.
DEADCODE_VERSION ?= v0.50.0
run-deadcode:
	@cd $(root)/core && bin="$$(go env GOPATH)/bin/deadcode" && \
		{ [ -x "$$bin" ] || go install golang.org/x/tools/cmd/deadcode@$(DEADCODE_VERSION); } && \
		out=$$(mktemp) && allow=$$(mktemp) && \
		"$$bin" -f '{{range .Funcs}}{{$$.Path}}.{{.Name}}{{"\n"}}{{end}}' ./... > "$$out" || { rm -f "$$out" "$$allow"; exit 1; }; \
		sed '/^#/d' ../.github/deadcode-allowlist.txt | LC_ALL=C sort > "$$allow"; \
		new=$$(LC_ALL=C sort "$$out" | LC_ALL=C comm -23 - "$$allow"); \
		rm -f "$$out" "$$allow"; \
		if [ -n "$$new" ]; then \
			echo "Dead code not in .github/deadcode-allowlist.txt (delete it, or allowlist deliberate public API):"; \
			echo "$$new"; exit 1; \
		fi; \
		echo "dead code gate: ok"

# pnpm pinned to the workspace's packageManager version through npx (a broken
# corepack shim can't get in the way); override with PNPM=pnpm. The engine is
# built first: the shell and the modules import its dist/, as in CI.
PNPM ?= npx -y pnpm@12.18.0
# FRONT_TEST=test:coverage (what `make test` passes) also enforces each package's
# vitest coverage thresholds, as CI does.
FRONT_TEST ?= test
run-front-tests:
	cd $(root)/core-front && $(PNPM) install --frozen-lockfile && \
		$(PNPM) --filter @eerp/core-front build && \
		$(PNPM) lint && $(PNPM) typecheck && $(PNPM) $(FRONT_TEST)

# The Go coverage gate CI applies (vladopajic/go-test-coverage, same config files):
# COVER_CONFIG names the .testcoverage*.yml whose `profile` was just written.
GO_TEST_COVERAGE_VERSION ?= v2.21.0
COVER_CONFIG ?= .github/.testcoverage.yml
run-coverage-gate:
	cd $(root) && go run github.com/vladopajic/go-test-coverage/v2@$(GO_TEST_COVERAGE_VERSION) --config=$(COVER_CONFIG)

# Every check the CI runs, coverage gates included — what must pass before a push
# (CLAUDE.md "Before pushing"), as independent chains run at the same time:
# test-back (Go backend + the Redis-backed cache tests, its total coverage floor,
# the dead code gate), test-pdf (pdf-service and its floor), test-ocr
# (ocr-service and its floor) and test-front (the frontend's lint, typecheck
# and tests with each package's vitest thresholds). Each chain stops at its own
# first failure; make fails once they've all ended.
# A chain's output is printed whole when it ends (--output-sync), so the logs
# don't interleave: the shorter chains report first. Run one chain alone with
# `make test-back` (or test-pdf, test-ocr, test-front). Pitfall: the Go figure is measured
# against your dev database; CI uses a fresh one (see .github/.testcoverage.yml).
GO_COVER_ARGS := -coverprofile=./cover.out -covermode=atomic -coverpkg=./...
test:
	@$(MAKE) --no-print-directory -j5 --output-sync=target test-back test-pdf test-ocr test-front test-cron-builder

# The database upgrade tool (tools/eerp-upgrade): not part of `make test`, see its README.
build-upgrade:
	cd $(root)/tools/eerp-upgrade && go build -ldflags "-X core/internal/version.Version=$$(git describe --tags --exact-match 2>/dev/null | sed 's/^v//' | rg . || echo dev)" -o $(root)/bin/eerp-upgrade .

test-upgrade:
	$(COMPOSE) up -d --wait db
	cd $(root)/tools/eerp-upgrade && CONFIG="$(CONFIG)" EERP_UPGRADE_SLOW=1 go test ./... -timeout 30m $(ARGS)

# The same, for a host without PostgreSQL 18 client tools: runs in a Go + pg 18
# client container on the host network, as the host user, sharing the Go caches.
test-upgrade-docker:
	$(COMPOSE) up -d --wait db
	docker build -q -t eerp-test-upgrade -f $(root)/tools/eerp-upgrade/docker/test.Dockerfile $(root)/tools/eerp-upgrade/docker
	docker run --rm --network host -u $$(id -u):$$(id -g) -e HOME=/tmp -e GOFLAGS=-buildvcs=false -e GOTOOLCHAIN=local \
		-v $(abspath $(root)/..):$(abspath $(root)/..) -v $$(go env GOMODCACHE):$$(go env GOMODCACHE) -v $$(go env GOCACHE):$$(go env GOCACHE) \
		-e GOMODCACHE=$$(go env GOMODCACHE) -e GOCACHE=$$(go env GOCACHE) -w $(abspath $(root))/tools/eerp-upgrade eerp-test-upgrade \
		sh -c 'CONFIG="$(abspath $(CONFIG))" EERP_UPGRADE_SLOW=1 go test ./... -timeout 30m $(ARGS)'

test-back:
	$(COMPOSE) up -d --wait redis
	REDIS_URL=redis://127.0.0.1:6379/0 $(MAKE) --no-print-directory run-back-tests ARGS="-timeout 30m $(GO_COVER_ARGS) $(ARGS)"
	$(MAKE) --no-print-directory run-coverage-gate COVER_CONFIG=.github/.testcoverage.yml
	$(MAKE) --no-print-directory run-deadcode

test-pdf:
	$(MAKE) --no-print-directory run-pdf-tests ARGS="$(GO_COVER_ARGS) $(ARGS)"
	$(MAKE) --no-print-directory run-coverage-gate COVER_CONFIG=.github/.testcoverage-pdf-service.yml

test-ocr:
	$(MAKE) --no-print-directory run-ocr-tests ARGS="$(GO_COVER_ARGS) $(ARGS)"
	$(MAKE) --no-print-directory run-coverage-gate COVER_CONFIG=.github/.testcoverage-ocr-service.yml

test-front:
	$(MAKE) --no-print-directory run-front-tests FRONT_TEST=test:coverage

run-front-dev:
	cd $(root)/core-front && npm run dev -- --host 0.0.0.0

run:
	$(COMPOSE) up -d
	@set -e; \
	npm --prefix "$(root)/core-front" run dev -- --host 0.0.0.0 & \
	FRONT_PID=$$!; \
	trap 'kill $$FRONT_PID' EXIT INT TERM; \
	$(MAKE) --no-print-directory run-back

logs:
	$(COMPOSE) logs -f -n 50

# Whole dev stack in one run: generates missing secrets into .env, fills every
# gitignored config that needs them (created from the *.example.json templates),
# starts + waits on every service, bootstraps Garage. Safe to re-run; ROTATE=1
# regenerates the secrets. See infra/bootstrap.sh.
bootstrap:
	bash $(root)/infra/bootstrap.sh

# Production launch on a single Docker host, in one idempotent command: settings
# (ERP_HOST, ACME_EMAIL, … from the environment, .env or prompts), secrets, the
# prod config, the CI images (only those missing; PULL=1 re-pulls), Let's Encrypt
# HTTPS and its renewal cron, after checking every tool and file it needs is there.
# See infra/bootstrap-prod.sh.
bootstrap-prod:
	bash $(root)/infra/bootstrap-prod.sh

# Renews the Let's Encrypt certificate when due (certbot skips it otherwise), installs
# it for the gateway and reloads nginx. Scheduled twice a day by bootstrap-prod.
renew-certs-prod:
	$(PROD_COMPOSE) run --rm certbot renew --non-interactive --deploy-hook "sh /install-cert.sh"
	$(PROD_COMPOSE) exec -T api-gateway nginx -s reload

# One-time (idempotent) bootstrap of the dev Garage node: layout, dev S3 key, eerp bucket.
garage-init:
	$(COMPOSE) up -d garage
	bash $(root)/infra/garage/init.sh

# Full prod stack: pulls the ghcr.io images (compose.prod.yml overrides compose.yml's
# local `build:`), with db/garage off the host network entirely. See compose.prod.yml's
# own header comment for the API_BASE/EERP_IMAGE_TAG details.
run-docker-prod:
	$(MAKE) COMPOSE="$(PROD_COMPOSE)" garage-init
	$(PROD_COMPOSE) up -d
	$(MAKE) COMPOSE="$(PROD_COMPOSE)" logs
