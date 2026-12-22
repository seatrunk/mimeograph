# AGENTS.md (App)

## Commands

- `test -z "$(gofmt -l .)" && go vet ./... && go tool golangci-lint run && mimeograph scan && go test -race ./...`: full gate (gofmt check, `go vet`, golangci-lint, Mimeograph scan, `go test -race`). Fails on the first error.
- `mimeograph scan`: run the Mimeograph gate. `mimeograph init`: record the current violations in the adoption baseline. `mimeograph update`: shrink the adoption baseline after fixing violations. `gofmt -w .`: format Go code. `go tool golangci-lint run`: golangci-lint. `go test -race ./...`: tests.

## Adoption mode

With `adoption/baseline.json`, `mimeograph scan` accepts only the old violations already recorded in files you have not touched. A new or changed file is strict. The baseline only shrinks: run `mimeograph update` after cleaning up a file, never edit the JSON by hand.

## Hard rules

- Zero comments in any Go file. Only `//go:build <expr>` before the package clause, `//go:embed <patterns>` directly above a var declaration and `//go:generate <cmd>` on their own line are accepted. Remove every other comment, including doc comments, block comments, `//nolint`, `//lint:ignore` and `// +build`.
- Propagate errors: an `if err != nil` block must return the error or panic with it. Do not discard a call result into `_` and do not call `recover()`.
- Imports need a literal path and either no alias or an identifier alias. No dot imports; a blank import is allowed only for `_ "embed"`. Do not import `plugin`, `unsafe`, `reflect` or `"C"`. Relative imports are forbidden.
- In interpreted strings accept only `\\`, `\"`, `\n`, `\r` and `\t`; in rune literals accept only `\\`, `\'`, `\n`, `\r` and `\t`. Raw literals are not parsed for escapes.
- Do not declare a name that shadows a Go 1.27 predeclared identifier; use `_` for an unused result or binding.
- No weakened tests (do not delete or relax an assert to make it pass).
- No merge and no push to `main`. No secrets in the repo.

## Feature boundaries

- Code lives under `internal/`; each feature in `internal/features/<name>/` exposes its public API from its root package.
- Another feature only through `<module>/internal/features/<name>`, never through one of its subpackages from outside the feature.
- Packages in `internal/shared/` cannot import features or anything below them.
- Symbolic links inside `internal/` are forbidden.
