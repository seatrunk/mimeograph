# App

Go 1.27 project with gofmt, go vet, golangci-lint, `go test -race` and the Mimeograph adoption gate.

## Setup

```sh
go mod download
pnpm install
```

## Commands

- `pnpm check`: full gate (gofmt check, `go vet`, golangci-lint, adoption scan, ast-grep rule tests, `go test -race`), stopping at the first error.
- `pnpm ast`: adoption ratchet with the Go pack.
- `pnpm lint`: run golangci-lint.
- `pnpm test`: run `go test -race ./...`.
- `pnpm format`: format Go code with gofmt.
