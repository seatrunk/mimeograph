# Adoption mode

How to put the cage on a repository that already has code, without fixing everything on day one and without letting it get worse. The agent procedure is in [INSTALL.md](../INSTALL.md) (path B); this page is the design.

## What it covers

Adoption mode applies to the ast-grep rules in `rules/` (comments, swallowed `catch`, `useEffect`, feature boundaries, computed import specifiers and the rest) and to the boundary check for specifiers and symlinks under `src/`. For the `typescript` pack, the swallowed catch, feature boundary, import, escape and `useEffect` rules only match files under `src/**` at the repository root; files elsewhere are outside their scope, and only `no-comments` applies across the repository. For the `python` pack, six rules apply across the repository to `.py` and `.pyi` files (`py-import-literal`, `py-no-comments`, `py-no-docstrings`, `py-no-shadow-builtin-exception`, `py-no-swallowed-except` and `py-string-escape`), with `py-no-comments` also blocking comments in `.py` and `.pyi` files, while `py-feature-boundaries` and `py-shared-boundaries` only apply under the source root. For the `go` pack, six rules apply across the repository to `.go` files (`go-feature-boundaries`, `go-import-allow`, `go-no-comments`, `go-no-shadow-predeclared`, `go-no-swallowed-err` and `go-string-escape`), with `go-no-comments` also blocking comments in `.go` files, while the module-import checks of `go-feature-boundaries` and `go-symlink-in-src` only apply under the source root. Suppression comments are prohibited in both modes: in TS/JS files a comment whose text from its first letter starts with `ast-grep-ignore`, in `.py` and `.pyi` files a comment containing any of `ast-grep-ignore`, `noqa`, `type: ignore` or `pyright:`, and in `.go` files a comment containing any of `ast-grep-ignore`, `nolint` or `lint:ignore`. It does not impose the template's Prettier, Oxlint, `tsconfig.json`, knip or Vitest probes (or the Go template's gofmt, `go vet`, golangci-lint and `go test -race` checks) on an existing repository; that repository keeps its own tooling. `pnpm ast` is the only command whose behavior changes.

## Configuration

The adoption tool reads an optional `mimeograph.json` at the repository root:

```json
{
  "version": 1,
  "sourceRoot": "src",
  "packs": ["typescript"]
}
```

Without the file, those defaults apply and the behavior is unchanged. With the file:

- `version` must be `1`.
- `sourceRoot` is a single relative POSIX directory: no leading or trailing slash, no backslash, no `.` or `..` segment; it must exist and must not be a symbolic link. For the `typescript` pack, the ast-grep rules, the boundary and symlink checks and `relative-outside-src` (whose message uses the configured folder name) apply to that folder, and matching files outside it are not examined by those rules, while `no-comments` still applies to the whole repository. For the `python` pack, the six repository-wide rules still apply across the repository, `py-no-comments` still applies to all `.py` and `.pyi` files, and `py-feature-boundaries`, `py-shared-boundaries` and `py-symlink-in-src` apply to the configured folder. For the `go` pack, the six repository-wide rules still apply across the repository, while the module-import checks of `go-feature-boundaries` and `go-symlink-in-src` apply to the configured folder; `go.mod` must exist at the repository root with a `module` line. The rules in `rules/` are not edited: for a `sourceRoot` other than `src`, the tool prepares a rewritten copy of `sgconfig.yml` and `rules/` inside `os.tmpdir()` for the run and removes it afterwards.
- `packs` is a non-empty list of known pack ids, with no repeats. The CLI currently provides the `typescript`, `python` and `go` packs.
- A missing field, an unknown key, a `version` other than `1` or any value outside these rules is a configuration error: the command exits 2 with a `mimeograph.json:` message and never a pass. Field errors name the field; a file that cannot be read, is not valid JSON or is not a JSON object reports `mimeograph.json: could not be read`, `mimeograph.json: is not valid JSON` or `mimeograph.json: must be a JSON object` and names no field.

The `#features` and `#shared` aliases remain the repository's responsibility in its own `package.json`; point them at the configured source root when it is not `src/`.

## Language packs

A language pack is a module at `tools/adoption/packs/<id>/index.mts` whose default export provides:

- `id`: text equal to the folder name.
- `extensions`: closed list of the extensions the pack examines.
- `scan(ctx)`: returns the counts per file and rule (the baseline shape) plus the diagnostics to print.
- `suppressions(ctx)`: returns the files with a prohibited suppression comment.
- `ruleIds()`: closed list of the rule ids `scan` may return.

The `ctx` gives the repository root, the configured source root, `files` and `paths`, and the scan mode; the pack does not call git itself. `files` and `paths` are `string[] | null`: both are `null` when the directory is not a git repository (possible in strict mode), not an empty list, and the pack then walks the working tree instead of receiving the git file list. The core rejects, with an error, a pack that returns a rule id outside `ruleIds()`, returns a file whose extension is outside `extensions`, or declares a rule id that another active pack also declares. Each rule id belongs to one active pack, so the baseline keeps plain rule ids with no pack prefix.

The CLI loads the packs listed in `mimeograph.json` from `tools/adoption/packs/` (currently `typescript`, `python` and `go`) and passes them to the core; tests may pass another pack directly to the core API. The `typescript` pack covers `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` and `.cjs`. The `python` pack covers `.py` and `.pyi` and declares these rule ids:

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
| `py-symlink-in-src`              | `tools/adoption/packs/python/boundary.mts`        |

The `go` pack covers `.go`, requires a `go.mod` with a `module` line at the repository root, and declares these rule ids:

| Rule id                    | Rule file                               |
| -------------------------- | --------------------------------------- |
| `go-feature-boundaries`    | `rules/go/go-feature-boundaries.yml`    |
| `go-import-allow`          | `rules/go/go-import-allow.yml`          |
| `go-no-comments`           | `rules/go/go-no-comments.yml`           |
| `go-no-shadow-predeclared` | `rules/go/go-no-shadow-predeclared.yml` |
| `go-no-swallowed-err`      | `rules/go/go-no-swallowed-err.yml`      |
| `go-string-escape`         | `rules/go/go-string-escape.yml`         |
| `go-symlink-in-src`        | `tools/adoption/packs/go/boundary.mts`  |

`go-feature-boundaries` also receives the module-import boundary diagnostics from `tools/adoption/packs/go/boundary.mts`.

## Modes

- **Strict** (no `adoption/baseline.json`): `pnpm ast` runs the ast-grep scan plus the boundary and suppression checks, and error diagnostics fail (warnings are printed). This is the template's default and what a new project gets.
- **Adoption** (`adoption/baseline.json` exists): `pnpm ast` runs the ast-grep scan plus the boundary and suppression checks, then judges every violation by whether its file is new or changed.

Deleting the baseline returns the repository to strict mode, which is never weaker.

Suppression comments are prohibited in both modes. In a git repository the check reads `git ls-files -co --exclude-standard`, so untracked ignored files and `node_modules` are not examined. In an examined TS/JS file, a comment whose text from its first letter starts with `ast-grep-ignore` (for example `// ast-grep-ignore` or `/* ast-grep-ignore */`) fails `pnpm ast` in strict and adoption mode. In an examined `.py` or `.pyi` file, a comment whose text contains any of `ast-grep-ignore`, `noqa`, `type: ignore` or `pyright:` fails the same way. In an examined `.go` file, a comment whose text contains any of `ast-grep-ignore`, `nolint` or `lint:ignore` fails the same way. `pnpm adoption:init` and `pnpm adoption:update` refuse to write the baseline while one exists. Suppressions are never recorded in the baseline.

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

- `pnpm adoption:init` writes the baseline from the current scan. It refuses to run when the file already exists or a suppression comment exists.
- `pnpm adoption:update` rewrites the baseline as `min(baseline, current)` per file and rule and drops entries that reach zero. It never adds a file or a rule and never raises a count, and it refuses to run while a suppression comment exists.
- `pnpm ast` is the gate.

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

| File      | Condition                                                    | Result                                                     |
| --------- | ------------------------------------------------------------ | ---------------------------------------------------------- |
| changed   | `n > 0`                                                      | **STRICT**: fails, the baseline gives no allowance         |
| unchanged | `n > b`                                                      | **NEW**: fails, the baseline never grows                   |
| any       | `n < b` (a changed file only when `n = 0`; otherwise STRICT) | **STALE**: fails until `pnpm adoption:update` is committed |
| unchanged | `n = b`                                                      | passes                                                     |

So new and changed files meet the full rules; untouched legacy files are held at exactly their recorded level; and when a legacy file is cleaned, the baseline has to be shrunk in the same change, which keeps the ratchet honest.

## How the baseline can only shrink

Three mechanisms, none of which relies on an agent behaving:

1. The tools cannot raise it: `init` refuses an existing file and `update` only takes the minimum.
2. A hand edit that raises an entry is caught against the base: the gate reads `adoption/baseline.json` at the merge-base and fails with **GROWTH** for any file and rule whose count is higher, or new, in the working tree. The exception is the pull request that introduces the baseline, because the base has none.
3. Raising a count to hide a new violation also fails the first two checks: the file is new or changed, so it is **STRICT**.

## CI

CI needs the history to find the base: `actions/checkout` with `fetch-depth: 0` (the template's `ci.yml` has it). The pull request base is read from `GITHUB_BASE_REF`; for any other setup, set `ADOPTION_BASE`. Node 24 or newer is required to run the tool (it is TypeScript run by Node).

## Limits

See [limits.md](./limits.md#existing-repositories).
