GO ?= go
NPM ?= npm
.PHONY: frontend demo test check build
frontend:
	$(NPM) --prefix frontend ci --no-audit --no-fund
	$(NPM) --prefix frontend run build
demo: frontend
	$(GO) run ./cmd/g-sign --demo
test: frontend
	$(NPM) --prefix frontend test
	$(GO) test -race ./...
check: frontend
	$(GO) vet ./...
build: frontend
	mkdir -p bin
	$(GO) build -o bin/g-sign ./cmd/g-sign
