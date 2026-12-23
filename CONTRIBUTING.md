# Contributing

Mimeograph is a repository-local mechanical cage for TypeScript, Python, Go and Rust. Contributions are welcome; keep changes small, tested and aligned with the repository rules.

## Before you start

- Read [AGENTS.md](./AGENTS.md) and follow it. The gate enforces zero comments in TS/JS files, no `any`, no swallowed errors, no lint suppressions, no weakened tests, feature boundaries and the other rules listed there. Never commit secrets. Coding agents must never merge or push to `main`.
- Open an issue before changing a contract: the CLI, exit codes, `mimeograph.json`, `adoption/baseline.json`, baseline semantics, or rule ids. Contract changes need agreement before implementation.
- Keep one scope per pull request. Split behavior changes, refactors and unrelated documentation changes into separate PRs. The repository accepts squash merges only.

## Gate commands

Run the full gate before pushing:

```sh
pnpm check
```

`pnpm check` chains `pnpm lint`, `pnpm ast` (`mimeograph scan`), `pnpm typecheck`, `pnpm knip`, `pnpm format:check` and `pnpm test`. Use `pnpm format` to apply Prettier.

For adoption repositories, run `mimeograph scan`; when a cleaned file makes a baseline entry stale, update it in the same change with `mimeograph update` (or `pnpm adoption:update` in the root TypeScript template). In language templates, run the native gate from the template README:

- Python: `uv run ruff check && uv run ruff format --check && mimeograph scan && uv run ty check --error-on-warning && uv run pytest`
- Go: `test -z "$(gofmt -l .)" && go vet ./... && go tool golangci-lint run && mimeograph scan && go test -race ./...`
- Rust: `cargo fmt --all -- --check && cargo clippy --all-targets --all-features --locked -- -D warnings && mimeograph scan && cargo test --all-targets --locked`

## Pull requests and required checks

Every pull request must pass these required checks: `cli-rust`, `check`, `python-template`, `go-template`, `rust-template`, `typescript-template` and `prova de vermelho`.

The `prova de vermelho` workflow runs on every pull request, but it only measures changes when the pull request changes production paths (`tools/`, `rules/` or `src/`). In that case it checks newly added or modified tests under `tests/**/*.test.ts` whose lines changed, verifying that they fail against the base branch; Rust tests and rule tests are not measured. A measured test must prove what its title says and fail without the change. If a change cannot include a red test, exempt it by adding the `sem-vermelho` label and this line to the PR body:

```text
Sem vermelho: <reason>
```

The label without a non-empty line fails the check.

## Changelog

Add user-facing changes to `CHANGELOG.md` under `## [Unreleased]`, without duplicating existing entries. Release notes are extracted from the version section, so `[Unreleased]` content does not enter a published release until it is versioned.

## AI-assisted contributions

AI assistants and coding agents are allowed. The author is responsible for every contribution: review the diff, run the gate, verify tests and documentation, check licensing and never include secrets or tokens.

## Releases

After publishing a release, update the version pinned in [templates/typescript/.github/workflows/ci.yml](./templates/typescript/.github/workflows/ci.yml) (archive name and download URL) to the new release, then start the next `CHANGELOG.md` version section.
