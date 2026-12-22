# AGENTS.md (Mimeograph)

## Commands

- `pnpm check`: full gate (lint, Mimeograph scan, typecheck, knip, Prettier format check, test). Fails on the first error.
- `mimeograph scan`: run the Mimeograph gate through the native Rust binary with `ast-grep-core 0.51.4` embedded. `mimeograph init`: record the current violations in the adoption baseline. `mimeograph update`: shrink the adoption baseline after fixing violations. The binary does not need Node, `pnpm`, or an external rule configuration.
- `pnpm ast` runs `mimeograph scan`; `pnpm adoption:init` runs `mimeograph init`; `pnpm adoption:update` runs `mimeograph update`.
- `pnpm format`: applies Prettier. `pnpm test`: Vitest. `pnpm typecheck`: `tsc --noEmit`. `pnpm lint`: Oxlint. `pnpm knip`: unused files, exports and dependencies. `pnpm format:check`: Prettier check. `pnpm release:pack`: build the source archive and `SHA256SUMS.txt`.

## Adoption mode

With `adoption/baseline.json`, `mimeograph scan` (and `pnpm ast`) accepts only the old violations already recorded in files you have not touched. A new or changed file is strict. The baseline only shrinks: run `mimeograph init` (or `pnpm adoption:init`) once to create it, and run `mimeograph update` (or `pnpm adoption:update`) after cleaning up a file, never edit the JSON by hand. Details in `docs/adoption.md`.

## Hard rules

- Zero comments in any TS/JS file in the repository. Only exception: `/// <reference types="..." />` or `lib="..."`, without a relative path.
- No `any`. No empty `catch` or one that swallows the error. `useEffect` only in `src/shared/effects/**`.
- Suppressions are blocked across the enabled packs: `ast-grep-ignore` in TS/JS; `ast-grep-ignore`, `noqa`, `type: ignore`, `pyright:` and `# ty:` / `# ty: ignore` in Python; `ast-grep-ignore`, `nolint` and `lint:ignore` in Go; `ast-grep-ignore`, `#[allow(...)]` and `#[expect(...)]` in Rust. The Python template uses `ty 1.5.0` via `uv`.
- No weakened tests (do not delete or relax an assert to make it pass).
- No merge and no push to `main`. No secrets in the repo.

## Feature boundaries

- `src/features/<name>/index.ts` is the only public entry point of a feature.
- Another feature only via `#features/<name>`; common code via `#shared/<file>`.
- Inside a feature, relative imports only with `./`. `src/shared` does not import from features.

## Second-error rule

An error flagged 2x in review becomes a rule YAML in `rules/second-error/`, with a test in `rules/__tests__/` and a `message` saying the right way. The rules are embedded in `cli/` and validated by the Rust rule suites.

## Feature Map

Every screen or flow has a `.md` in `docs/features/` (format in `docs/features/README.md`). Read it before changing anything; update it together with the change.
