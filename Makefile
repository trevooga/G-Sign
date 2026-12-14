GO ?= go
.PHONY: demo test check build
demo:
	$(GO) run ./cmd/g-sign --demo
test:
	$(GO) test -race ./...
check:
	$(GO) vet ./...
build:
	mkdir -p bin
	$(GO) build -o bin/g-sign ./cmd/g-sign
