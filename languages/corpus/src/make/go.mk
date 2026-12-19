# Release tooling.
GO ?= go
PKG := ./...
LDFLAGS := -s -w -X main.version=$(VERSION)

.PHONY: build test lint release
.DEFAULT_GOAL := build

build: ## Build the binary
	$(GO) build -ldflags "$(LDFLAGS)" -o bin/tool ./cmd/tool

test:
	$(GO) test -race $(PKG)

lint:
	golangci-lint run

help:
	@grep -E '^[a-z]+:.*##' $(MAKEFILE_LIST) | sort
