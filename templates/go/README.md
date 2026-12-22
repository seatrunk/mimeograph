# App

Go 1.27 project with gofmt, go vet, golangci-lint, `go test -race` and the Mimeograph gate.

## Setup

```sh
go mod download
```

## Commands

- `test -z "$(gofmt -l .)" && go vet ./... && go tool golangci-lint run && mimeograph scan && go test -race ./...`: full gate (gofmt check, `go vet`, golangci-lint, Mimeograph scan, `go test -race`), stopping at the first error.
- `mimeograph scan`: run the Mimeograph gate.
- `mimeograph init`: record the current violations in the adoption baseline.
- `mimeograph update`: shrink the adoption baseline after fixing violations.
- `gofmt -l .`: list Go files that need formatting.
- `go vet ./...`: run `go vet`.
- `go tool golangci-lint run`: run golangci-lint.
- `go test -race ./...`: run the test suite with the race detector.
