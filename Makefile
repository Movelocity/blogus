SHELL := /bin/sh

-include .env

PNPM ?= pnpm
COMPOSE ?= docker compose
BLOGUS_DATA_DIR ?= ./.data

.DEFAULT_GOAL := help

.PHONY: help install dev dev-client dev-server build start serve typecheck check clean env data-dirs services-up services-down services-restart services-ps services-logs db-logs minio-logs install-skill install-cli reset-password release release-next release-patch release-minor deploy

help: ## Show available commands
	@awk 'BEGIN {FS = ":.*##"; printf "Blogus commands:\n"} /^[a-zA-Z0-9_-]+:.*##/ {printf "  %-18s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

install: ## Install workspace dependencies
	$(PNPM) install

dev: ## Start client and server in development mode
	exec $(PNPM) dev

dev-client: ## Start only the Vite client
	exec $(PNPM) --filter @blogus/client dev

dev-server: ## Start only the Fastify server
	exec $(PNPM) --filter @blogus/server dev

build: ## Build all workspace packages
	$(PNPM) build

start: ## Start production server (run `make build` first)
	cd server && node --env-file=../.env dist/index.js

serve: build start ## Build and start production server

typecheck: ## Typecheck all workspace packages
	$(PNPM) typecheck

check: typecheck ## Run the default local verification suite

clean: ## Remove local build output
	find . -type d \( -name dist -o -name coverage \) -prune -exec rm -rf {} +

env: ## Create .env from .env.example if missing
	cp -n .env.example .env

data-dirs: ## Create local service data directories
	mkdir -p $(BLOGUS_DATA_DIR)/postgres $(BLOGUS_DATA_DIR)/minio

services-up: data-dirs ## Start Postgres and MinIO with Docker Compose
	$(COMPOSE) up -d

services-down: ## Stop Docker Compose services
	$(COMPOSE) down

services-restart: ## Restart Docker Compose services
	$(COMPOSE) restart

services-ps: ## Show Docker Compose service status
	$(COMPOSE) ps

services-logs: ## Tail all Docker Compose service logs
	$(COMPOSE) logs -f

db-logs: ## Tail Postgres logs
	$(COMPOSE) logs -f postgres

minio-logs: ## Tail MinIO logs
	$(COMPOSE) logs -f minio

# ── CLI & Agent Skill ─────────────────────────────────────────

install-skill: ## Symlink skills/blogus into ~/.agents/skills/blogus (and ~/.gemini/config/skills if present)
	mkdir -p "$$HOME/.agents/skills"
	ln -sfn "$(CURDIR)/skills/blogus" "$$HOME/.agents/skills/blogus"
	@if [ -d "$$HOME/.gemini/config/skills" ]; then \
		ln -sfn "$$HOME/.agents/skills/blogus" "$$HOME/.gemini/config/skills/blogus"; \
	fi

install-cli: install-skill ## Build and install blogus-cli + global blogus skill symlink (run again to update)
	$(PNPM) --filter @blogus/cli build
	cd client/cli && npm link

# ── Account ───────────────────────────────────────────────────

reset-password: ## Reset a user password interactively (server-local)
	$(PNPM) --filter @blogus/server reset-password

# ── Release ───────────────────────────────────────────────────

LATEST_TAG := $(shell git tag --sort=-v:refname 2>/dev/null | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$$' | head -1)

release-next: ## Show next patch version (based on latest tag)
	@set -e; \
	LATEST='$(LATEST_TAG)'; \
	if [ -z "$$LATEST" ]; then echo "error: no existing vX.Y.Z tag found" >&2; exit 1; fi; \
	NEXT=$$(echo "$$LATEST" | sed 's/^v//' | awk -F. '{printf "v%d.%d.%d\n", $$1, $$2, $$3+1}'); \
	echo "$$LATEST -> $$NEXT"

release: ## Push main and deploy tag (make release VERSION=v0.3.12)
	@set -e; \
	if [ -z "$(VERSION)" ]; then echo "error: VERSION required, e.g. make release VERSION=v0.3.12" >&2; exit 1; fi; \
	echo "$(VERSION)" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$$' || { echo "error: VERSION must match vX.Y.Z" >&2; exit 1; }; \
	if [ -n "$$(git status --porcelain)" ]; then echo "error: working tree not clean" >&2; exit 1; fi; \
	if [ "$$(git branch --show-current)" != "main" ]; then echo "error: must be on main branch" >&2; exit 1; fi; \
	if git rev-parse "$(VERSION)" >/dev/null 2>&1; then echo "error: tag $(VERSION) already exists" >&2; exit 1; fi; \
	echo "Releasing $(VERSION)..."; \
	git push origin main; \
	git tag "$(VERSION)"; \
	git push origin "$(VERSION)"; \
	echo "Released $(VERSION). Deploy triggered via webhook."

release-patch: ## Bump patch version and deploy (v0.3.11 -> v0.3.12)
	@set -e; \
	LATEST='$(LATEST_TAG)'; \
	if [ -z "$$LATEST" ]; then echo "error: no existing vX.Y.Z tag found" >&2; exit 1; fi; \
	VERSION=$$(echo "$$LATEST" | sed 's/^v//' | awk -F. '{printf "v%d.%d.%d\n", $$1, $$2, $$3+1}'); \
	$(MAKE) release VERSION=$$VERSION

release-minor: ## Bump minor version and deploy (v0.3.11 -> v0.4.0)
	@set -e; \
	LATEST='$(LATEST_TAG)'; \
	if [ -z "$$LATEST" ]; then echo "error: no existing vX.Y.Z tag found" >&2; exit 1; fi; \
	VERSION=$$(echo "$$LATEST" | sed 's/^v//' | awk -F. '{printf "v%d.%d.%d\n", $$1, $$2+1, 0}'); \
	$(MAKE) release VERSION=$$VERSION

# ── Deploy (server) ───────────────────────────────────────────

deploy: ## Server: redeploy a tag (make deploy TAG=v0.3.12)
	@set -e; \
	if [ -z "$(TAG)" ]; then echo "error: TAG required, e.g. make deploy TAG=v0.3.12" >&2; exit 1; fi; \
	echo "$(TAG)" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$$' || { echo "error: TAG must match vX.Y.Z" >&2; exit 1; }; \
	bash scripts/deploy.sh "$(TAG)"
