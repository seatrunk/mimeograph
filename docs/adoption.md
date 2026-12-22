# Adoption mode

How to put the cage on a repository that already has code, without fixing everything on day one and without letting it get worse. The agent procedure is in [INSTALL.md](../INSTALL.md) (path B); this page is the design.

## What it covers

Adoption mode is built into the native Rust `mimeograph` binary, which embeds `ast-grep-core 0.51.4`. The YAML rules in `rules/` and the boundary, symlink and suppression checks in `cli/src/packs/` (sharing the core in `cli/src/core/`) apply with a one-way ratchet. For the `typescript` pack, the swallowed catch, feature boundary, import, escape and `useEffect` rules only match files under `src/**` at the repository root; files elsewhere are outside their scope, and only `no-comments` applies across the repository. For the `python` pack, six rules apply across the repository to `.py` and `.pyi` files (`py-import-literal`, `py-no-comments`, `py-no-docstrings`, `py-no-shadow-builtin-exception`, `py-no-swallowed-except` and `py-string-escape`), with `py-no-comments` also blocking comments in `.py` and `.pyi` files, while `py-feature-boundaries` and `py-shared-boundaries` only apply under the source root. For the `go` pack, six rules apply across the repository to `.go` files (`go-feature-boundaries`, `go-import-allow`, `go-no-comments`, `go-no-shadow-predeclared`, `go-no-swallowed-err` and `go-string-escape`), with `go-no-comments` also blocking comments in `.go` files, while the module-import checks of `go-feature-boundaries` and `go-symlink-in-src` only apply under the source root. For the `rust` pack, the six ast-grep rules apply across the repository to `.rs` files excluding `node_modules/` at any level and `target/` at the root (`rs-no-comments`, `rs-no-suppression-attr`, `rs-no-unsafe`, `rs-string-escape`, `rs-no-panic-or-swallowed-err` and `rs-no-shadow-prelude`), while `rs-feature-boundaries` and `rs-symlink-in-src` only apply under the source root, and `rs-parse-error` reports parser `ERROR` nodes in every examined `.rs` file; `Cargo.toml` must exist at the repository root with a single `[package]` and a non-empty `name`, and no `workspace`. Suppression comments are prohibited in both modes: in TS/JS files a comment whose text from its first letter starts with `ast-grep-ignore`, in `.py` and `.pyi` files a comment containing any of `ast-grep-ignore`, `noqa`, `type: ignore`, `pyright:` or `ty:`, in `.go` files a comment containing any of `ast-grep-ignore`, `nolint` or `lint:ignore`, and in `.rs` files a comment containing `ast-grep-ignore` or any `#[allow(...)]`, `#![allow(...)]`, `#[expect(...)]` or `#![expect(...)]` attribute. It does not impose the template's Prettier, Oxlint, `tsconfig.json`, knip or Vitest probes (or the Python template's Ruff, `ty 1.5.0` and pytest checks, the Go template's gofmt, `go vet`, golangci-lint and `go test -race` checks, or the Rust template's rustfmt, Clippy and `cargo test` checks) on an existing repository; that repository keeps its own tooling. `mimeograph scan` is the only command whose behavior changes.

## Configuration

The native binary reads an optional `mimeograph.json` at the repository root:

```json
{
  "version": 1,
  "sourceRoot": "src",
  "packs": ["typescript"]
}
```

Without the file, those defaults apply and the behavior is unchanged. With the file:

- `version` must be `1`.
- `sourceRoot` is a single relative POSIX directory: no leading or trailing slash, no backslash, no `.` or `..` segment; it must exist and must not be a symbolic link. For the `typescript` pack, the ast-grep rules, the boundary and symlink checks and `relative-outside-src` (whose message uses the configured folder name) apply to that folder, and matching files outside it are not examined by those rules, while `no-comments` still applies to the whole repository. For the `python` pack, the six repository-wide rules still apply across the repository, `py-no-comments` still applies to all `.py` and `.pyi` files, and `py-feature-boundaries`, `py-shared-boundaries` and `py-symlink-in-src` apply to the configured folder. For the `go` pack, the six repository-wide rules still apply across the repository, while the module-import checks of `go-feature-boundaries` and `go-symlink-in-src` apply to the configured folder; `go.mod` must exist at the repository root with a `module` line. For the `rust` pack, the six repository-wide ast-grep rules, `rs-parse-error`, `rs-no-comments`, `rs-no-suppression-attr` and the suppression checks still apply across the repository excluding `node_modules/` at any level and `target/` at the root, while `rs-feature-boundaries` and `rs-symlink-in-src` apply to the configured folder; `Cargo.toml` must exist at the repository root with a single `[package]`, a non-empty `name` and no `workspace`. The rules in `rules/` are embedded in the binary at build time and are not edited: for a `sourceRoot` other than `src`, the binary rewrites the affected globs and messages in memory for the run and writes nothing to disk.
- `packs` is a non-empty list of known pack ids, with no repeats. The CLI currently provides the `typescript`, `python`, `go` and `rust` packs.
- A missing field, an unknown key, a `version` other than `1` or any value outside these rules is a configuration error: the command exits 2 with a `mimeograph.json:` message and never a pass. Field errors name the field; a file that cannot be read, is not valid JSON or is not a JSON object reports `mimeograph.json: could not be read`, `mimeograph.json: is not valid JSON` or `mimeograph.json: must be a JSON object` and names no field.

The `#features` and `#shared` aliases remain the repository's responsibility in its own `package.json`; point them at the configured source root when it is not `src/`.

## Language packs

A language pack is a Rust module at `cli/src/packs/<id>/` that implements the `Pack` trait from `cli/src/packs/mod.rs`. Each pack provides:

- `id`: text equal to the folder name.
- `extensions`: closed list of the extensions the pack examines.
- `rule_ids`: closed list of the rule ids the pack may return.
- `scan`: returns the counts per file and rule (the baseline shape) plus the diagnostics to print.
- `check_suppressions`: returns the files with a prohibited suppression comment.
- `describe_violations`: optionally formats diagnostics for selected problem files in adoption mode.

The `PackContext` gives the repository root, the configured source root, `files` and `paths`, and the scan mode; the pack does not call git itself. `files` and `paths` are `Option<Vec<String>>`: both are `None` when the directory is not a git repository (possible in strict mode), not an empty list, and the pack then walks the working tree instead of receiving the git file list. The core rejects, with an error, a pack that returns a rule id outside `rule_ids`, returns a file whose extension is outside `extensions`, or declares a rule id that another active pack also declares. Each rule id belongs to one active pack, so the baseline keeps plain rule ids with no pack prefix.

The binary registers the packs listed in `mimeograph.json` (currently `typescript`, `python`, `go` and `rust`) and passes the shared core in `cli/src/core/` the same context. The `typescript` pack covers `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` and `.cjs` and declares these rule ids:

| Rule id                        | Rule file                                             |
| ------------------------------ | ----------------------------------------------------- |
| `shared-no-features`           | `rules/core/shared-no-features.yml`                   |
| `feature-no-parent-import`     | `rules/core/feature-no-parent-import.yml`             |
| `no-comments`                  | `rules/core/no-comments.yml`                          |
| `no-shadow-native-error`       | `rules/core/no-shadow-native-error.yml`               |
| `no-use-effect`                | `rules/core/no-use-effect.yml`                        |
| `import-hash-specifier`        | `rules/core/import-hash-specifier.yml`                |
| `feature-public-api-only`      | `rules/core/feature-public-api-only.yml`              |
| `no-swallowed-catch`           | `rules/core/no-swallowed-catch.yml`                   |
| `catch-direct-propagation`     | `rules/second-error/catch-direct-propagation.yml`     |
| `import-literal-specifier`     | `rules/second-error/import-literal-specifier.yml`     |
| `string-no-hex-unicode-escape` | `rules/second-error/string-no-hex-unicode-escape.yml` |
| `symlink-in-src`               | `cli/src/packs/typescript/boundary.rs`                |
| `backslash-in-specifier`       | `cli/src/packs/typescript/boundary.rs`                |
| `absolute-specifier`           | `cli/src/packs/typescript/boundary.rs`                |
| `url-specifier`                | `cli/src/packs/typescript/boundary.rs`                |
| `relative-outside-src`         | `cli/src/packs/typescript/boundary.rs`                |

The `python` pack covers `.py` and `.pyi` and declares these rule ids:

| Rule id                          | Rule file                                         |
| -------------------------------- | ------------------------------------------------- |
| `py-feature-boundaries`          | `rules/python/py-feature-boundaries.yml`          |
| `py-import-literal`              | `rules/python/py-import-literal.yml`              |
| `py-no-comments`                 | `rules/python/py-no-comments.yml`                 |
| `py-no-docstrings`               | `rules/python/py-no-docstrings.yml`               |
| `py-no-shadow-builtin-exception` | `rules/python/py-no-shadow-builtin-exception.yml` |
| `py-no-swallowed-except`         | `rules/python/py-no-swallowed-except.yml`         |
| `py-shared-boundaries`           | `rules/python/py-shared-boundaries.yml`           |
| `py-string-escape`               | `rules/python/py-string-escape.yml`               |
| `py-symlink-in-src`              | `cli/src/packs/python/mod.rs`                     |

The `go` pack covers `.go`, requires a `go.mod` with a `module` line at the repository root, and declares these rule ids:

| Rule id                    | Rule file                               |
| -------------------------- | --------------------------------------- |
| `go-feature-boundaries`    | `rules/go/go-feature-boundaries.yml`    |
| `go-import-allow`          | `rules/go/go-import-allow.yml`          |
| `go-no-comments`           | `rules/go/go-no-comments.yml`           |
| `go-no-shadow-predeclared` | `rules/go/go-no-shadow-predeclared.yml` |
| `go-no-swallowed-err`      | `rules/go/go-no-swallowed-err.yml`      |
| `go-string-escape`         | `rules/go/go-string-escape.yml`         |
| `go-symlink-in-src`        | `cli/src/packs/go/mod.rs`               |

`go-feature-boundaries` also receives the module-import boundary diagnostics from `cli/src/packs/go/mod.rs`.

The `rust` pack covers `.rs` files, requires a `Cargo.toml` at the repository root with a single `[package]`, a non-empty `name` and no `workspace`, and declares these rule ids:

| Rule id                        | Rule file                                     |
| ------------------------------ | --------------------------------------------- |
| `rs-no-comments`               | `rules/rust/rs-no-comments.yml`               |
| `rs-no-suppression-attr`       | `rules/rust/rs-no-suppression-attr.yml`       |
| `rs-no-unsafe`                 | `rules/rust/rs-no-unsafe.yml`                 |
| `rs-no-panic-or-swallowed-err` | `rules/rust/rs-no-panic-or-swallowed-err.yml` |
| `rs-string-escape`             | `rules/rust/rs-string-escape.yml`             |
| `rs-no-shadow-prelude`         | `rules/rust/rs-no-shadow-prelude.yml`         |
| `rs-feature-boundaries`        | `cli/src/packs/rust/boundary.rs`              |
| `rs-symlink-in-src`            | `cli/src/packs/rust/analysis.rs`              |
| `rs-parse-error`               | `cli/src/packs/rust/analysis.rs`              |

What each Rust rule enforces:

- `rs-no-comments`: Rejects line and block comments, doc comments and `#[doc = ...]` / `#![doc = ...]` attributes in `.rs` files.
- `rs-no-suppression-attr`: Rejects `#[allow(...)]`, `#![allow(...)]`, `#[expect(...)]` and `#![expect(...)]` lint suppressions, including raw identifiers and nested `cfg_attr`.
- `rs-no-unsafe`: Rejects `unsafe` blocks, functions, traits, impls, function pointer types and attributes, `extern` blocks, `transmute` and `transmute_copy`.
- `rs-no-panic-or-swallowed-err`: Rejects `unwrap`, `expect`, `unwrap_unchecked`, `unwrap_err`, `expect_err` and `unwrap_err_unchecked`; `panic!`, `todo!`, `unimplemented!`, `unreachable!` and `dbg!`; empty or unit `Err(...)` arms; and discarded calls, macros or `await` with `let _ = ...;` or `_ = ...;`.
- `rs-string-escape`: In interpreted strings accepts only `\\`, `\"`, `\n`, `\r` and `\t`; in character literals only `\\`, `\'`, `\n`, `\r` and `\t`; raw literals are not checked for escapes.
- `rs-no-shadow-prelude`: Rejects shadowing `Result`, `Ok`, `Err`, `Option`, `Some` or `None` in declarations, imports, parameters, generic parameters or bindings, and redefining the guarded panic and assertion macros with `macro_rules!`.
- `rs-feature-boundaries`: Under the source root, features are reachable only through their root module (`mod.rs` or the sibling feature file) public exports, modules inside a feature stay private and in separate files, `#[path = ...]`, `include!(...)` and glob imports of features are rejected, and files under `shared` cannot reference `features`.
- `rs-symlink-in-src`: Rejects symbolic links under the source root.
- `rs-parse-error`: Rejects parser `ERROR` nodes in examined `.rs` files.

The six YAML Rust rules are embedded into the binary through `cli/src/engine/catalog.rs` from `rules/rust/` and tested by `cli/tests/embedded_rules.rs`. When `sourceRoot` is not `src`, the pack applies rewritten globs and messages in memory for the run and writes nothing to disk. `rs-feature-boundaries` is implemented only in `cli/src/packs/rust/boundary.rs`; there is no YAML rule file for it.

## Modes

- **Strict** (no `adoption/baseline.json`): `mimeograph scan` runs the ast-grep scan plus the boundary and suppression checks, and error diagnostics fail (warnings are printed). This is the template's default and what a new project gets.
- **Adoption** (`adoption/baseline.json` exists): `mimeograph scan` runs the ast-grep scan plus the boundary and suppression checks, then judges every violation by whether its file is new or changed.

Deleting the baseline returns the repository to strict mode, which is never weaker.

Suppression comments are prohibited in both modes. In a git repository the check reads `git ls-files -co --exclude-standard`, so untracked ignored files and `node_modules` are not examined. In an examined TS/JS file, a comment whose text from its first letter starts with `ast-grep-ignore` (for example `// ast-grep-ignore` or `/* ast-grep-ignore */`) fails `mimeograph scan` in strict and adoption mode. In an examined `.py` or `.pyi` file, a comment whose text contains any of `ast-grep-ignore`, `noqa`, `type: ignore`, `pyright:` or `ty:` fails the same way; `# ty: ignore` and `# ty: ignore[rule]` are blocked as suppressions. In an examined `.go` file, a comment whose text contains any of `ast-grep-ignore`, `nolint` or `lint:ignore` fails the same way. In an examined `.rs` file (the `rust` pack excludes `node_modules/` at any level and `target/` at the root), a comment whose text contains `ast-grep-ignore` or any `#[allow(...)]`, `#![allow(...)]`, `#[expect(...)]` or `#![expect(...)]` attribute fails the same way. `mimeograph init` and `mimeograph update` refuse to write the baseline while one exists. Suppressions are never recorded in the baseline.

## Baseline format

`adoption/baseline.json`, committed:

```json
{
  "version": 1,
  "violations": {
    "src/legacy/a.ts": { "no-comments": 2, "no-swallowed-catch": 1 },
    "src/legacy/b.ts": { "no-comments": 1 }
  }
}
```

- One entry per file and rule id, with the number of violations the scan reports today. Counts, not line numbers, so the baseline does not break when unrelated code moves. A baselined file is by definition untouched, so its count is exact.
- Keys are sorted and the file is written with two-space JSON, so it is stable under Prettier and diffs show only real changes.
- Only ast-grep diagnostics with severity `error`, plus the boundary diagnostics, are counted in the baseline. Diagnostics with `severity: warning` or lower are not counted and never block. Strict mode prints them once the suppression check passes; adoption mode prints them only for files reported as STRICT or NEW, at most 50 files (the cap counts files, not diagnostics). Suppression comments, STALE and GROWTH can fail the gate without being baseline counts.
- Every count is a positive integer; an unknown key, version or shape is an error, not a pass.

Commands:

- `mimeograph init` writes the baseline from the current scan. It refuses to run when the file already exists or a suppression comment exists.
- `mimeograph update` rewrites the baseline as `min(baseline, current)` per file and rule and drops entries that reach zero. It never adds a file or a rule and never raises a count, and it refuses to run while a suppression comment exists.
- `mimeograph scan` is the gate. In the root TypeScript template, `pnpm ast` runs `mimeograph scan`, `pnpm adoption:init` runs `mimeograph init` and `pnpm adoption:update` runs `mimeograph update`.

## What counts as a changed file

A file is **changed** when it differs from the base, or is not tracked yet:

- the base is the merge-base of `HEAD` and the branch you merge into: `ADOPTION_BASE` if set, else `origin/$GITHUB_BASE_REF` in a CI pull request, else the first that exists of `origin/HEAD`, `origin/main`, `origin/master`, `main`, `master`;
- changed files are `git diff --name-only --no-renames --diff-filter=d <merge-base>` (the working tree against the base: committed and unstaged work), the same with `--cached` (the index against the base, so a staged change counts even when the working tree was reverted, because a commit would take the index), plus the untracked files that are not ignored;
- a rename is a new path, so a renamed file is changed; the old path is deleted;
- if `HEAD` is the base itself, only the uncommitted work counts;
- if the base cannot be resolved (for example a shallow clone), the scan fails with a message; it never guesses.

The comparison is by content against the base, not by what the agent says it touched: whitespace, a mode change or a one-line edit all make the file changed, and a file edited and then restored is not changed.

## What the gate does in adoption mode

For every file and rule, with `n` violations now and `b` in the baseline:

| File      | Condition                                                    | Result                                                  |
| --------- | ------------------------------------------------------------ | ------------------------------------------------------- |
| changed   | `n > 0`                                                      | **STRICT**: fails, the baseline gives no allowance      |
| unchanged | `n > b`                                                      | **NEW**: fails, the baseline never grows                |
| any       | `n < b` (a changed file only when `n = 0`; otherwise STRICT) | **STALE**: fails until `mimeograph update` is committed |
| unchanged | `n = b`                                                      | passes                                                  |

So new and changed files meet the full rules; untouched legacy files are held at exactly their recorded level; and when a legacy file is cleaned, the baseline has to be shrunk in the same change, which keeps the ratchet honest.

In all four packs, symbolic links are not followed when reading examined files: a symlink under `sourceRoot` is reported by `*symlink-in-src` without reading its target, and a symlink outside `sourceRoot` is ignored. If a TypeScript repository has an `adoption/baseline.json` entry recorded through a tracked symlink outside `sourceRoot`, the scan no longer sees that violation and reports the entry as `STALE` (exit `1`) until `mimeograph update` shrinks the baseline; there is no automatic baseline migration.

## How the baseline can only shrink

Three mechanisms, none of which relies on an agent behaving:

1. The tools cannot raise it: `init` refuses an existing file and `update` only takes the minimum.
2. A hand edit that raises an entry is caught against the base: the gate reads `adoption/baseline.json` at the merge-base and fails with **GROWTH** for any file and rule whose count is higher, or new, in the working tree. The exception is the pull request that introduces the baseline, because the base has none.
3. Raising a count to hide a new violation also fails the first two checks: the file is new or changed, so it is **STRICT**.

## CI

CI needs the history to find the base: `actions/checkout` with `fetch-depth: 0` (the template's `ci.yml` has it). The pull request base is read from `GITHUB_BASE_REF`; for any other setup, set `ADOPTION_BASE`. The gate is the standalone `mimeograph` binary, which embeds `ast-grep-core 0.51.4` and the rules; it does not need Node or `pnpm`. Put the binary on `PATH` in CI.

## Limits

See [limits.md](./limits.md#existing-repositories).
