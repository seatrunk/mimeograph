<p align="center">
  <img src="docs/assets/logo-wordmark.svg" alt="Mimeograph — Copy the cage, not the mistakes" width="520" />
</p>

<p align="center">
  <a href="https://github.com/seatrunk/mimeograph/actions/workflows/ci.yml"><img src="https://github.com/seatrunk/mimeograph/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-5B2EBF" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/rust-1.99.1-1C1530" alt="Rust 1.99.1" />
  <img src="https://img.shields.io/badge/packs-TS%20%C2%B7%20Python%20%C2%B7%20Go%20%C2%B7%20Rust-5B2EBF" alt="Language packs: TypeScript, Python, Go, Rust" />
</p>

<p align="center">
  <strong>A deterministic, repo-local mechanical cage for AI coding agents and humans.</strong><br />
  Copy the cage into a repository once. Every edit, from any harness or model, passes through the same gate.
</p>

---

## Why Mimeograph?

Prompt instructions drift. Put _"no comments, no `any`, no swallowed errors, respect module boundaries"_ in a system prompt or markdown guide, and sooner or later a coding agent under context pressure will still leave an empty `catch`, import across a feature boundary, or sneak in a lint-suppression comment.

**Mimeograph turns those rules into a mechanical gate that lives inside the repository.**

- **Deterministic, zero-LLM enforcement:** the native Rust `mimeograph` binary embeds `ast-grep-core 0.51.4` and the YAML rules from `rules/`, and runs alongside `Oxlint`, `tsc`, `knip`, `Prettier` and `Vitest` to fail with exact `path:line` diagnostics before a pull request is even opened.
- **Anti-evasion by design:** in TS/JS files under the source root it blocks computed `import()` / `require()` specifiers, hex/unicode string escapes, native error shadowing and path escapes; it also blocks symlinks under the source root and lint-suppression comments across the enabled language packs (`ast-grep-ignore`, `noqa`, `type: ignore`, `pyright:`, `# ty:` / `# ty: ignore`, `nolint`, `lint:ignore`, `#[allow(...)]`, `#[expect(...)]`).
- **One binary, no runtime:** the `mimeograph` binary is self-contained, with no Node or `pnpm` needed to scan or run adoption mode.
- **Works for greenfield and legacy code:** start from a strict template (**TypeScript**, **Python**, **Go**, or **Rust**) or drop the one-way **Adoption Mode** ratchet onto an existing repository without a day-one rewrite.

---

## Where Mimeograph Fits: Wranglers, Harnesses, and the Cage

Modern AI-assisted engineering usually splits into four layers. Mixing their responsibilities leads to brittle setups tied to a single vendor or agent. Mimeograph owns **Layer 3 — the repository contract**.

<p align="center">
  <img src="docs/assets/orchestration-stack.svg" alt="Architecture diagram showing Wranglers, Coding Harnesses, the Mimeograph Mechanical Cage, and Independent CI" width="960" />
</p>

| Layer                          | Responsibility                                                                   | Common tools                                                                       | Role of Mimeograph                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **1. Wrangler / Orchestrator** | Breaks work into tasks, creates isolated `git worktree`s, runs parallel sessions | Conductor, T3 Code, Claude Squad, Crystal, multi-agent & CI runners                | Stays stateless and worktree-safe so parallel tasks never collide                      |
| **2. Coding Harness**          | Reads repo context, edits files, runs shell commands in the worktree             | Claude Code, Codex CLI, OpenCode, Cursor, Aider, Cline                             | Reads [AGENTS.md](./AGENTS.md) and self-corrects against `pnpm check` failures locally |
| **3. Mechanical Cage**         | Enforces syntax, boundaries, types, dead code, formatting, and tests             | **Mimeograph** (`mimeograph scan`, `rules/`, `cli/`, `adoption/baseline.json`)     | Source of truth inside the repo — identical across models and harnesses                |
| **4. Review & CI**             | Verifies every PR in a clean environment before merge                            | GitHub Actions ([ci.yml](./.github/workflows/ci.yml)), human or cross-model review | Runs the exact same gate on `ubuntu-latest`, plus red-proof test checks                |

Because the cage lives inside Git rather than inside a specific agent's configuration, you can swap models, mix harnesses across tasks, or fan out parallel worktrees without weakening a single invariant.

---

## Agent-Ready Installation

Mimeograph ships with [INSTALL.md](./INSTALL.md): a literal, step-by-step installation protocol written specifically for coding agents to execute safely. It never runs `curl | sh`, never performs global installs without asking, never overwrites existing files or pushes without confirmation, and validates every step with an explicit check.

### 1. Hand this prompt to any coding harness

Works out of the box with **Claude Code**, **Codex CLI**, **OpenCode**, **Cursor**, **Aider**, **Cline**, or any CLI agent:

```text
Go to https://github.com/seatrunk/mimeograph and follow INSTALL.md literally, in order.
```

The agent will ask you which path you want, verify local prerequisites (`git`, the `mimeograph` binary on `PATH`, plus Node `>= 24` and `pnpm` only for Path A or a TypeScript repository in Path B, and the language toolchain for the chosen template), apply the cage, and run the gate to prove it passes.

### 2. Five installation paths

| Path       | Use case                            | Template / tool                                                               | Extra prerequisites                                                |
| ---------- | ----------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| **Path A** | New TypeScript project              | Root template (`src/`, strict Node >= 24)                                     | `git`, `mimeograph`, Node >= 24, `pnpm`                            |
| **Path B** | Existing repository (Adoption Mode) | Ratchet via `adoption/baseline.json` ([docs/adoption.md](./docs/adoption.md)) | `git`, `mimeograph`; Node >= 24 + `pnpm` only for TypeScript repos |
| **Path C** | New Python project                  | [templates/python](./templates/python) (Ruff, `ty 1.5.0` via `uv`, pytest)    | `git`, `mimeograph`, `uv`, Python >= 3.13                          |
| **Path D** | New Go project                      | [templates/go](./templates/go) (`gofmt`, `go vet`, `golangci-lint`, `-race`)  | `git`, `mimeograph`, Go 1.27                                       |
| **Path E** | New Rust project                    | [templates/rust](./templates/rust) (`rustfmt`, Clippy, `cargo test`)          | `git`, `mimeograph`, `rustup` + Rust 1.99.1                        |

### 3. Wiring Mimeograph into your harness and wrangler

Once installed, copy the minimal bridge below so your coding harness and orchestrator treat `pnpm check` (or the native gate of your language) as a non-negotiable exit gate:

#### Harness instructions (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules`)

Mimeograph already ships [AGENTS.md](./AGENTS.md) at the repository root (read natively by Codex CLI, OpenCode, and other `AGENTS.md`-aware harnesses). For harnesses that read a different entrypoint file (such as `CLAUDE.md` in Claude Code or a Cursor rule file), point it directly to the single source of truth instead of duplicating rules:

```markdown
Read and follow AGENTS.md before editing any file.
Never consider a task done until `pnpm check` exits 0 with zero modified files left unformatted.
If a rule fails, fix the code — never add comments, suppressions, or weakened assertions.
```

#### Wrangler / multi-agent task contract

When dispatching tasks from a wrangler (Conductor, T3 Code, Claude Squad, Crystal, or a CI runner), include two lines in your worker template:

1. **Isolation:** give each task its own `git worktree` and branch; Mimeograph stores zero global state outside the worktree.
2. **Completion gate:** require `pnpm check` (for new TypeScript projects), the template's native gate (for Python, Go or Rust) or `mimeograph scan` (for adoption repositories keeping their own test runner) to exit `0` on the final commit before opening or updating the PR.

#### Harness stop-hook (optional)

If your harness supports pre-commit or agent-stop hooks (for example Claude Code hooks or Git hooks), wire the same command directly so the loop closes automatically:

```sh
pnpm check
```

### 4. Manual quick start (TypeScript template)

Requires the `mimeograph` binary on `PATH`, plus Node `>= 24` and `pnpm` (version pinned in `packageManager` inside `package.json`):

```sh
git clone https://github.com/seatrunk/mimeograph.git
cd mimeograph
mimeograph --version
pnpm install --frozen-lockfile
pnpm check
```

Delete `src/features/example-a`, `src/features/example-b`, and `docs/features/example-flow.md` once you add your first real feature. Run `pnpm check` before every commit; CI runs the exact same command.

---

## Inside the `pnpm check` Gate

`pnpm check` chains the deterministic stages with `&&` and halts on the first failure:

<p align="center">
  <img src="docs/assets/gate-pipeline.svg" alt="Sequential stages of pnpm check from Oxlint to Vitest attack probes" width="960" />
</p>

### What the cage blocks

- **Oxlint (`pnpm lint`):** correctness rules, `no-explicit-any`, no variable shadowing, no circular imports.
- **Mimeograph scan (`pnpm ast` runs `mimeograph scan`):** the native Rust binary with `ast-grep-core 0.51.4` embedded runs the YAML rules from `rules/` plus the boundary and suppression checks from `cli/src/packs/`:
  - **Zero comments** in TS/JS (only exception: `/// <reference types|lib="..." />` without a relative path), plus comment and docstring bans in Python, Go, and Rust packs.
  - **No swallowed errors:** blocks empty or error-swallowing `catch` (TS), `except` (Python), discarded errors (Go), and `unwrap`/`expect`/panic/swallowed `Err` patterns (Rust).
  - **Confined side effects:** `useEffect` and friends are allowed only under `src/shared/effects/**`.
  - **Strict feature boundaries:** features expose a single public entrypoint (`#features/<name>`), cannot use `..` internally, and `src/shared` never imports from a feature.
  - **Anti-evasion checks:** in TS/JS files under the source root, blocks computed `import()` / `require()` specifiers, hex/unicode string escapes, native error shadowing and path escapes (`/` or outside source root or non-`node:` schemes or backslashes); across the active packs it blocks shadowing native error/prelude/predeclared names, symlinks under the source root, and lint-suppression comments or attributes in TS/JS, Python, Go and Rust (including `# ty:` / `# ty: ignore` in Python).
- **Strict types, dead code, rule suites, formatting, and probes:**
  - `tsc --noEmit` (strict TypeScript, `pnpm typecheck`)
  - `knip` (orphan files, unused exports, unused dependencies, `pnpm knip`)
  - The embedded rule suite is validated by `cargo test --all-targets --locked` in `cli/` (positive/negative cases and snapshots for every YAML rule)
  - `Prettier` (`pnpm format:check`, formatting only)
  - `Vitest` (`pnpm test`: unit, integration, and **attack probes** that actively attempt to bypass the cage)

### Growing the cage: Second-Error Rule & Feature Map

- **Second-error rule:** any recurring mistake caught twice in review becomes a permanent rule YAML in `rules/second-error/` with a test in `rules/__tests__/` and an error message that teaches the right pattern.
- **Feature Map:** every screen or user flow has a short `.md` spec in [docs/features](./docs/features/README.md) kept in sync with the code so agents read intent without leaving comments in source files.

---

## Language Packs & Multi-Language Templates

Language packs are implemented in Rust under `cli/src/packs/<id>/` (built-in packs: `typescript`, `python`, `go`, and `rust`), sharing the core in `cli/src/core/`. Their YAML rules live in `rules/<pack>/` and are embedded into the `mimeograph` binary. You can combine packs in polyglot repositories via an optional `mimeograph.json` at the repo root:

```json
{
  "version": 1,
  "sourceRoot": "src",
  "packs": ["typescript", "python", "go", "rust"]
}
```

| Pack             | File scope                                                   | Enforced rules                                                                                                                         | Blocked suppressions                                                                      | Standalone template                             |
| ---------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------- |
| **`typescript`** | `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` | Comments, swallowed `catch`, `useEffect`, `#features`/`#shared` boundaries, literal specifiers, escapes, native error shadow, symlinks | `ast-grep-ignore`                                                                         | Root repo (Path A)                              |
| **`python`**     | `.py`, `.pyi`                                                | Comments, docstrings, swallowed `except`, feature & shared boundaries, literal imports, escapes, builtin exception shadow, symlinks    | `ast-grep-ignore`, `noqa`, `type: ignore`, `pyright:`, `# ty:` / `# ty: ignore`           | [templates/python](./templates/python) (Path C) |
| **`go`**         | `.go`                                                        | Comments, swallowed errors, feature boundaries, import allowlist, escapes, predeclared shadow, symlinks                                | `ast-grep-ignore`, `nolint`, `lint:ignore`                                                | [templates/go](./templates/go) (Path D)         |
| **`rust`**       | `.rs` + root `Cargo.toml`                                    | Comments, `unsafe`, panic/swallowed `Err`, prelude shadow, escapes, feature boundaries, symlinks, parser `ERROR` nodes                 | `ast-grep-ignore`, `#[allow(...)]`, `#![allow(...)]`, `#[expect(...)]`, `#![expect(...)]` | [templates/rust](./templates/rust) (Path E)     |

The Python template runs `ty 1.5.0` through `uv` and replaces Pyright with `uv run ty check --error-on-warning`; suppression comments such as `# ty: ignore[rule]` are blocked by the `python` pack.

---

## Existing Repositories: Adoption Mode

You do not need to clean up an entire legacy codebase to turn on Mimeograph. Adoption mode adds a **one-way ratchet** on top of your existing repository while letting you keep your current linter, formatter, and test runner.

<p align="center">
  <img src="docs/assets/adoption-ratchet.svg" alt="Adoption Mode one-way ratchet diagram showing strict new files, frozen legacy files, and shrinking baseline" width="960" />
</p>

1. Run `mimeograph init` (in the root TypeScript template, `pnpm adoption:init`) once to snapshot current violations into a committed `adoption/baseline.json`.
2. On every PR, `mimeograph scan` (or `pnpm ast`) compares against the merge-base:
   - **New or modified files** are **STRICT** (zero violations allowed).
   - **Untouched legacy files** are **FROZEN** at their baseline count (raising a count by hand fails as **GROWTH**).
   - **Cleaned legacy files** require `mimeograph update` (or `pnpm adoption:update`) in the same PR so the baseline locks in the lower number.

Tell your coding agent the same prompt from [Agent-Ready Installation](#agent-ready-installation) and choose **Path B** in [INSTALL.md](./INSTALL.md). Full design details are in [docs/adoption.md](./docs/adoption.md). Adoption mode needs only the `mimeograph` binary; Python, Go and Rust repositories do not get a `package.json` or Node tooling.

---

## Release Artifacts and Verification

Releases publish four prebuilt multi-OS binaries, a deterministic source archive and a checksum manifest:

- `mimeograph-<version>-x86_64-unknown-linux-gnu.tar.gz`: Linux x86_64 binary and `LICENSE`.
- `mimeograph-<version>-aarch64-unknown-linux-gnu.tar.gz`: Linux arm64 binary and `LICENSE`.
- `mimeograph-<version>-aarch64-apple-darwin.tar.gz`: macOS arm64 binary and `LICENSE`.
- `mimeograph-<version>-x86_64-pc-windows-msvc.zip`: Windows x86_64 `mimeograph.exe` and `LICENSE`.
- `mimeograph-<version>-source.tar.gz`: the complete tracked repository tree, built from `git archive HEAD`.
- `SHA256SUMS.txt`: SHA-256 digests in `<sha256>  <file>` format for the source archive and the four binary archives.

Maintainers can build the source archive and checksum manifest locally with `pnpm release:pack -- --version 0.2.0 --out dist`. See [CHANGELOG.md](./CHANGELOG.md) for release notes. Download the archives and `SHA256SUMS.txt` into the same directory, then verify them before unpacking:

```sh
sha256sum -c SHA256SUMS.txt
```

Every line must print `OK`. If any line fails, do not unpack or run the files.

Releases after `0.2.0` also publish GitHub build provenance attestations for each binary archive, the source archive and `SHA256SUMS.txt`. For those releases, verify a downloaded artifact with:

```sh
gh attestation verify mimeograph-<version>-x86_64-unknown-linux-gnu.tar.gz --repo seatrunk/mimeograph
```

Replace the archive name with any of the six published files you downloaded. Releases up to and including `0.2.0` do not have attestations, so `gh attestation verify` applies only to releases after `0.2.0`.

---

## CI Workflows

Mimeograph ships with three GitHub Actions workflows. `ci.yml` and `prova-vermelho.yml` cancel concurrent runs on the same ref, while `release.yml` serializes runs per ref (`cancel-in-progress: false`).

- **[.github/workflows/ci.yml](./.github/workflows/ci.yml):** runs on pushes to `main` and pull requests with full git history (`fetch-depth: 0`) across six jobs:
  - `cli-rust` requires both parallel jobs to pass on Rust `1.99.1`. `cli-quality` runs `cargo fmt`, strict `cargo clippy` and `cargo test --all-targets --locked`. `cli-binary` builds the release binary, verifies `mimeograph --version`, uploads the Linux binary artifact and times `mimeograph scan`.
  - `check`: downloads the `mimeograph` binary, adds it to `PATH`, installs Node from `.nvmrc` and `pnpm` from `packageManager`, then runs `pnpm check`.
  - `python-template`: archives `templates/python` untouched into a fresh repo and runs `uv sync --frozen` plus the native gate `uv run ruff check && uv run ruff format --check && mimeograph scan && uv run ty check --error-on-warning && uv run pytest` with no Node or `pnpm`.
  - `go-template`: archives `templates/go` untouched into a fresh repo and runs `go mod download` plus the native gate `test -z "$(gofmt -l .)" && go vet ./... && go tool golangci-lint run && mimeograph scan && go test -race ./...` with no Node or `pnpm`.
  - `rust-template`: archives `templates/rust` untouched into a fresh repo, verifies Cargo metadata and Rust `1.99.1`, and runs `cargo fmt --all -- --check && cargo clippy --all-targets --all-features --locked -- -D warnings && mimeograph scan && cargo test --all-targets --locked` with no Node or `pnpm`.
  - `typescript-template`: assembles the root TypeScript template into a fresh repo, runs Steps 5 and 6 from [INSTALL.md](./INSTALL.md), installs dependencies, runs `pnpm check`, and executes the `Install mimeograph` step extracted from `templates/typescript/.github/workflows/ci.yml` under `bash -eo pipefail`.
- **[.github/workflows/prova-vermelho.yml](./.github/workflows/prova-vermelho.yml):** runs on every pull request; when a pull request changes production paths (`tools/`, `rules/` or `src/`), it measures only newly added or modified tests under `tests/**/*.test.ts` whose lines changed, verifying that they fail against the base branch (preventing no-op tests). Rust tests and rule tests are not measured.
- **[.github/workflows/release.yml](./.github/workflows/release.yml):** runs on `v<major>.<minor>.<patch>` tags and manual dry-run dispatches with read-only workflow permissions, validates the version against `package.json` and `cli/Cargo.toml`, builds the four OS/arch binaries, runs `pnpm check`, packs and verifies `SHA256SUMS.txt` and extracts release notes from `CHANGELOG.md`. Only the `publish` job, restricted to `refs/tags/v*`, receives `contents: write`, `id-token: write` and `attestations: write`; it verifies the checksums, creates build provenance attestations for the archives and `SHA256SUMS.txt`, and publishes the GitHub Release.

---

## Limits

The cage is syntactic and enforces only what it explicitly lists — never semantic correctness or security invariants outside its rules. See [docs/limits.md](./docs/limits.md) for the full, declared list of what each language pack does not catch.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for one-scope pull requests, gate commands, required checks, the red-proof rule and release notes. Contributors are expected to follow [AGENTS.md](./AGENTS.md).

## Security

Report suspected vulnerabilities privately as described in [SECURITY.md](./SECURITY.md). Do not open a public issue for security reports.

## License

[MIT](./LICENSE), copyright 2026 seatrunk.
