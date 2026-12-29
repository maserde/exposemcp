# Short commands for work on ExposeMCP. "make" shows them all. The npm scripts stay the only place for how the
# checks, tests and builds work.
#
# No target runs "docker compose up" or starts the Relay as a service: on a machine that also has a real Hub or Relay,
# that would replace it. The development Hub and Relay keep their data in data/, which Git ignores.

SHELL := /bin/bash
.DEFAULT_GOAL := help

# Debian instead of the Alpine image of the Hub, because GitHub runs the tests on Ubuntu, which is closer to Debian.
NODE_IMAGE := $(shell sed -n 's/^FROM .*\(node:[^ ]*\)-alpine AS build$$/\1-slim/p' Dockerfile)
POSTGRES_IMAGE := $(shell sed -n 's/^ *image: \(postgres:.*\)$$/\1/p' .github/workflows/check.yml)
POSTGRES_CONTAINER := exposemcp-test-postgres
POSTGRES_PORT ?= 55432

HUB_PORT ?= 8080
MCP_PORT ?= 9100
DEV_HUB := DATA_DIR="$(CURDIR)/data/hub" TUNNEL_DIR="$(CURDIR)/data/hub"
DEV_RELAY := DATA_DIR="$(CURDIR)/data/relay"

CURRENT_VERSION = $(shell node -p "require('./packages/hub/package.json').version")
VERSION_FILES := README.md manual/README.md manual/quickstart.md compose.yml $(wildcard packages/*/package.json) \
	packages/dummy-mcp/src/start-dummy-mcp.ts packages/relay/src/mcp/mcp-session.ts

# Starts a temporary PostgreSQL for one shell command, and stops it afterwards, also after a failure.
define start_postgres
docker run --rm -d --name $(POSTGRES_CONTAINER) -e POSTGRES_PASSWORD=test \
	-p 127.0.0.1:$(POSTGRES_PORT):5432 $(POSTGRES_IMAGE) >/dev/null || exit 1; \
trap 'docker stop $(POSTGRES_CONTAINER) >/dev/null' EXIT; \
until docker exec $(POSTGRES_CONTAINER) pg_isready -q -h 127.0.0.1 -U postgres; do sleep 1; done
endef

.PHONY: help install format check test test-postgres test-linux verify build-relay build-image \
	dev-hub dev-relay dev-mcp hub relay version release

##@ Check and test

install: ## Install the exact dependencies of the lockfile
	npm ci --ignore-scripts

format: ## Format the code and apply fixes
	npm run format

check: ## Check types, formatting, lint rules and import directions
	npm run check

test: ## Run all tests, or one file: make test FILE=packages/.../x.test.ts
	$(if $(FILE),node --test "$(FILE)",npm test)

test-postgres: ## Run all tests, also the database tests on a temporary PostgreSQL
	@$(start_postgres); \
	TEST_POSTGRES_URL=postgres://postgres:test@127.0.0.1:$(POSTGRES_PORT)/postgres npm test

# The tests run as a normal user, because root ignores the file permissions that some tests check. With two processors,
# Node.js runs one test file at a time. The tests of encrypted backups need up to 850 MB each, so more of them at the
# same time can use all memory of Docker, and Linux then stops a test without an error message.
test-linux: ## Run all tests in a Linux container, because GitHub also runs them on Linux
	@$(start_postgres); \
	docker run --rm --network container:$(POSTGRES_CONTAINER) -v "$(CURDIR)":/source:ro \
		--user node -w /home/node --cpuset-cpus 0,1 \
		-e TEST_POSTGRES_URL=postgres://postgres:test@127.0.0.1:5432/postgres $(NODE_IMAGE) \
		sh -c 'mkdir app && cd app && tar -C /source --exclude=./node_modules --exclude=./.git --exclude=./data -cf - . | tar -xf - \
			&& npm ci --ignore-scripts --no-audit --no-fund && npm test'

verify: check test-postgres build-relay ## Run everything that must pass before a commit

##@ Build

build-relay: ## Build the Relay into packages/relay/dist
	npm run build -w @exposemcp/relay

build-image: ## Build the Hub image as exposemcp-hub:dev
	docker build -t exposemcp-hub:dev .

##@ Run for development

dev-hub: ## Run a Hub from the source, with its data in data/hub
	@mkdir -p data/hub
	$(DEV_HUB) PORT=$(HUB_PORT) node packages/hub/src/main.ts

dev-relay: ## Run a Relay from the source, with its data in data/relay
	@mkdir -p data/relay
	$(DEV_RELAY) node packages/relay/src/cli/main.ts run

dev-mcp: ## Run the dummy MCP for tests
	PORT=$(MCP_PORT) node packages/dummy-mcp/src/main.ts

hub: ## Run a command of the development Hub: make hub ARGS="relays create home"
	@$(DEV_HUB) node packages/hub/src/cli/main.ts $(value ARGS)

relay: ## Run a command of the development Relay: make relay ARGS="pair http://localhost:8080"
	@case "$(firstword $(value ARGS))" in start|stop) \
		echo 'This would change the Relay service of this machine. Use "make dev-relay" instead.' >&2; exit 1;; esac
	@$(DEV_RELAY) node packages/relay/src/cli/main.ts $(value ARGS)

##@ Release

version: ## Set a new version in all files: make version VERSION=1.2.3
	@[[ "$(VERSION)" =~ ^[0-9]+\.[0-9]+\.[0-9]+$$ ]] || { echo 'Use make version VERSION=1.2.3' >&2; exit 1; }
	@OLD="$(CURRENT_VERSION)" NEW="$(VERSION)" \
		perl -pi -e 's/(?<![\d.])\Q$$ENV{OLD}\E(?![\d.])/$$ENV{NEW}/g' $(VERSION_FILES)
	@npm install --package-lock-only --ignore-scripts --no-audit --no-fund >/dev/null
	@git diff --stat

release: ## Push the tag of the current version. GitHub then publishes the image and the npm package
	@git fetch -q origin main
	@[ "$$(git branch --show-current)" = main ] || { echo 'Switch to main first.' >&2; exit 1; }
	@[ -z "$$(git status --porcelain)" ] || { echo 'Commit your changes first.' >&2; exit 1; }
	@[ "$$(git rev-parse HEAD)" = "$$(git rev-parse origin/main)" ] || { echo 'Push or pull main first.' >&2; exit 1; }
	@[ -z "$$(git ls-remote --tags origin v$(CURRENT_VERSION))" ] \
		|| { echo 'v$(CURRENT_VERSION) exists already. Set a new version with "make version".' >&2; exit 1; }
	@[ "$$(gh run list --workflow check.yml --commit "$$(git rev-parse HEAD)" --json conclusion \
		--jq '.[0].conclusion')" = success ] \
		|| { echo 'The checks on GitHub have not passed for this commit.' >&2; exit 1; }
	@read -r -p 'Publish v$(CURRENT_VERSION)? This cannot be undone on npm. Type yes: ' answer; [ "$$answer" = yes ]
	git tag v$(CURRENT_VERSION)
	git push origin v$(CURRENT_VERSION)

help: ## Show this help
	@awk 'BEGIN { FS = ":.*## " } /^##@/ { printf "\n%s\n", substr($$0, 5) } \
		/^[a-z-]+:.*## / { printf "  %-14s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)
