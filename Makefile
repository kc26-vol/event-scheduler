ENV ?= staging
.DEFAULT_GOAL := help
.PHONY: help install dev build test preview deploy init-local

help:
	@echo "make install | dev | build | test | preview | sync-staging | deploy ENV=staging"

install:
	cd web && pnpm install --frozen-lockfile

init-local:
	cd web && pnpm run init:local

dev:
	cd web && pnpm dev

build:
	cd web && pnpm run build:worker

test:
	cd web && pnpm run typecheck && pnpm test

preview: build init-local
	cd web && pnpm run preview

deploy:
	gh workflow run deploy.yml --ref main -f target="$(ENV)"

.PHONY: sync-staging
sync-staging:
	cd web && node --env-file-if-exists=../.env.staging-sync --import tsx scripts/sync-staging.ts
