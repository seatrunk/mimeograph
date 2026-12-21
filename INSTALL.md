# INSTALL.md

This guide is written for a coding agent. A human told you: "go to the Mimeograph repository and follow INSTALL.md". Follow it literally, in order. Mimeograph source: `https://github.com/seatrunk/mimeograph.git`.

## Hard rules

These apply to every step. If a step would break one, stop and ask the human.

1. No `curl | sh`, no piping a download into a shell, no running a script you have not read.
2. No global installs (`npm -g`, `corepack enable`, `brew`, `apt`, version managers, and similar) without asking first.
3. No secrets. Never ask for, read, print or write tokens, passwords or `.env` files. If git needs credentials you do not have, stop and tell the human.
4. Ask the human before: overwriting or deleting any file that existed before you started; changing `.github/workflows/ci.yml` after step 4, adding other files under `.github/`, or touching any CI setting or repository variable; running any `git push` or creating a remote repository.
5. Touch only the target directory. Nothing else.
6. If a safety tool or hook blocks a command, do not reword or split it to get around the block. Tell the human and ask.

## Verifying release downloads

GitHub Releases attach two archives and a `SHA256SUMS.txt` checksum file:

- `mimeograph-<version>-source.tar.gz`: the complete tracked repository tree.
- `mimeograph-<version>-adoption.tar.gz`: the minimal cage for Path B with `sgconfig.yml`, `rules/`, `tools/adoption/`, `INSTALL.md`, `docs/adoption.md`, `docs/limits.md` and `LICENSE`.

Download the archives and `SHA256SUMS.txt` into the same directory, then verify them before extracting:

```sh
sha256sum -c SHA256SUMS.txt
```

Every line must end in `OK`. If any line fails, stop and do not extract or run the files.

A file you copied into the target during this run is not a "file that existed before you started". Anything already in the target before step 4 is. Step 4 copies the template's `.github/workflows/ci.yml` unchanged; that copy is part of the template and needs no question.

Steps that change something have a **Skip if** (already done) and every step ends with a **Check**. If the check fails after you ran the step, stop and show the human the command and its output. Shell variables and the current directory do not survive between commands in some tools, so set the variables again and `cd` again in each command.

Talk to the human in the human's language, including the final report in step 9 or B7: translate its labels too. Commands, file names, URLs and variable names stay as written.

## Step 1. Choose the path

Ask the human which one they want:

- **A. New project**: create a new directory from the template. Continue with step 2.
- **B. Existing repository**: add the cage to a repository that already has files or history.
- **C. New Python project**: create a new directory from the Python template. Continue with step 2, then follow **Path C** (after Path B).
- **D. New Go project**: create a new directory from the Go template. Continue with step 2, then follow **Path D** (after Path C).
- **E. New Rust project**: create a new directory from the Rust template (Node 24, pnpm, and `rustup` with Rust `1.99.1` including `rustfmt` and `clippy`). Continue with step 2, then follow **Path E** (after Path D).

If the answer is **B**: do step 2, then follow **Path B** (steps B1 to B7, after step 9). Do not use steps 3 to 9: they copy the whole template and delete files, which is only right for a new project.

If the answer is **C**: do step 2 with the extra `uv --version` check, then follow **Path C** (after Path B). Do not use steps 4 to 9: they copy and strip the TypeScript template, not the Python one.

If the answer is **D**: do step 2 with the extra `go version` check, then follow **Path D** (after Path C). Do not use steps 4 to 9: they copy and strip the TypeScript template, not the Go one.

If the answer is **E**: do step 2 with the extra `rustup`, `rustc`, `cargo fmt` and `cargo clippy` checks for Rust `1.99.1`, then follow **Path E** (after Path D). Do not use steps 4 to 9: they copy and strip the TypeScript template, not the Rust one.

If the human only says "install it" and the current directory already has files or a `.git`, ask; do not assume.

## Step 2. Check the tools

```sh
git --version
node -p "process.versions.node.split('.')[0] >= 24"
pnpm --version
```

Check: `git` and `pnpm` print a version, and the `node` line prints `true`.

If something is missing or Node is older than 24, stop and tell the human what is missing. Do not install it yourself (hard rule 2); ask how they want it installed.

Path C also requires `uv`. When the answer to step 1 was **C**, also run:

```sh
uv --version
```

Check: `uv` prints a version. If it is missing, stop and ask the human how they want it installed (hard rule 2).

Path D also requires Go 1.27 or newer. When the answer to step 1 was **D**, also run:

```sh
go version
```

Check: it prints `go1.27` or a newer version. If it is missing or older than 1.27, stop and ask the human how they want it installed (hard rule 2).

Path E also requires `rustup` and Rust `1.99.1` with the `rustfmt` and `clippy` components. When the answer to step 1 was **E**, also run:

```sh
rustup --version
rustup toolchain list
rustc --version
cargo fmt --version
cargo clippy --version
```

Check: `rustup --version` prints a version, `rustup toolchain list` lists `1.99.1`, `rustc --version` contains `1.99.1`, and `cargo fmt --version` and `cargo clippy --version` print versions. If `rustup`, Rust `1.99.1`, `rustfmt` or `clippy` is missing or the version is different, stop and ask the human how they want it installed (hard rule 2).

## Step 3. Ask for the name and the directory

Ask the human for:

- the **project name**: lowercase letters, digits and hyphens, starting with a letter. Check: `printf '%s' "$NAME" | grep -Eq '^[a-z][a-z0-9-]*$'`;
- the **target directory**, default `./$NAME` under the current directory.

Check the target:

```sh
if [ ! -e "$TARGET" ] || [ -z "$(ls -A "$TARGET")" ]; then
  echo ok-empty
elif [ "$(ls -A "$TARGET")" = ".git" ]; then
  if [ -L "$TARGET/.git" ] || [ ! -d "$TARGET/.git" ]; then
    echo dotgit-not-a-directory
  elif [ -z "$(ls -A "$TARGET/.git")" ]; then
    echo dotgit-empty
  elif [ "$(git -C "$TARGET" rev-parse --show-toplevel 2>/dev/null)" = "$(cd "$TARGET" && pwd -P)" ] && ! git -C "$TARGET" rev-parse --verify -q HEAD >/dev/null; then
    echo ok-git-only
  else
    echo not-empty
  fi
else
  echo not-empty
fi
```

- `ok-empty`: continue with step 4.
- `ok-git-only`: `$TARGET` holds only a valid git repository with no commits, which is what a previous attempt leaves when `git init` worked and `git fetch` failed. Continue with step 4.
- `dotgit-not-a-directory`: `.git` is a regular file or a symlink, as in a linked worktree or a submodule checkout that points at another repository. This is not a leftover of this guide. Stop, change nothing, tell the human what `.git` is, and ask for another directory.
- `dotgit-empty`: `.git` is an empty directory. `git init` never leaves that, so it is not a leftover of this guide. Stop, change nothing, tell the human, and ask whether to use another directory. Do not delete it yourself (hard rule 4).
- `not-empty` and it already holds a previous run of this guide (`$TARGET/sgconfig.yml` exists and the command below prints `$NAME` or `mimeograph`): skip step 4 and continue with step 5.
- `not-empty` otherwise: stop and ask the human for another directory. Do not copy over it.

```sh
node -p "JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8')).name" "$TARGET/package.json"
```

## Step 4. Create the repository and copy the template

**Skip if** step 3 found a previous run.

```sh
mkdir -p "$TARGET"
git -C "$TARGET" rev-parse --show-toplevel
```

- It fails: `$TARGET` is not in a git repository. Run `git init -b main "$TARGET"`.
- It prints `$(cd "$TARGET" && pwd -P)`: already a repository root, continue.
- It prints any other directory: `$TARGET` is inside a different repository. Stop and ask the human.

Then fetch the template into it. Use the branch or tag the human names in place of `HEAD`; otherwise take the default branch.

```sh
git -C "$TARGET" fetch --depth 1 https://github.com/seatrunk/mimeograph.git HEAD
git -C "$TARGET" archive FETCH_HEAD | tar -x -C "$TARGET"
```

`git archive` unpacks the files of the fetched commit into the directory without touching the index, so nothing is staged and nothing is committed; the files show up as untracked. There is no temporary directory and nothing to delete. Do not add a remote and do not commit; that is for the human.

If `git fetch` fails because the repository is private or you have no access, stop and tell the human. Do not ask for tokens (hard rule 3).

Check:

```sh
test -f "$TARGET/sgconfig.yml" && test -d "$TARGET/rules/core" && test -z "$(git -C "$TARGET" diff --cached --name-only)" && echo ok
git -C "$TARGET" rev-parse --show-toplevel
```

The first prints `ok`; the second prints the resolved `$TARGET`.

## Step 5. Strip the template-only files

These belong to Mimeograph itself, not to the new project. This step refuses to run when `TARGET` or `NAME` is not set, when `$TARGET` is not the copied template, or when `$TARGET` already has commits, so that nothing is deleted in the wrong folder. The chain below stops at the first link that fails. If it does not print `step5-ok`, do not run anything else in this step, including the `README.md` replacement, and tell the human why.

```sh
: "${TARGET:?TARGET is not set: do not run this step, ask the human}" "${NAME:?NAME is not set: do not run this step, ask the human}" \
  && test -f "$TARGET/sgconfig.yml" \
  && if git -C "$TARGET" rev-parse --verify -q HEAD >/dev/null 2>&1; then echo "refused: $TARGET already has commits, so nothing was deleted: ask the human" >&2; false; fi \
  && cd "$TARGET" \
  && rm -f INSTALL.md docs/assets/logo-mark.svg docs/assets/logo-wordmark.svg docs/assets/orchestration-stack.svg docs/assets/gate-pipeline.svg docs/assets/adoption-ratchet.svg .github/CODEOWNERS \
  && if [ -d docs/assets ]; then rmdir docs/assets; fi \
  && echo step5-ok
```

It must print `step5-ok`. Anything else means it refused and changed nothing: an error message names the missing variable, a `refused: ... already has commits` message means `$TARGET` has commits and the human must choose another directory, and no output at all means `$TARGET/sgconfig.yml` does not exist, so `$TARGET` is not the copied template.

Keep `LICENSE`, `.github/workflows/`, `AGENTS.md`, `docs/features/`, `docs/limits.md` and the example features. `.github/CODEOWNERS` is template-only because it names Mimeograph's maintainer; create your own for the new project. Do not edit `.github/workflows/ci.yml` (hard rule 4).

Then replace `$TARGET/README.md` with this text (use `$NAME`):

```md
# <name>

Built on the Mimeograph cage. Run `pnpm check` before every commit; CI runs the same command. Rules for agents are in [AGENTS.md](./AGENTS.md).
```

**Skip replacing `README.md` if** its first line is already `# $NAME`.

Check:

```sh
cd "${TARGET:?TARGET is not set}" && test ! -e INSTALL.md && test ! -e .github/CODEOWNERS && test ! -d docs/assets && head -1 README.md
```

The last command must print `# ` followed by the project name.

## Step 6. Rename the project

This step refuses to run when `TARGET` or `NAME` is not set, when `$TARGET` is not the copied template, or when `$TARGET` already has commits, so that no file is edited in the wrong folder. Run the guard first:

```sh
: "${TARGET:?TARGET is not set: do not run this step, ask the human}" "${NAME:?NAME is not set: do not run this step, ask the human}" \
  && test -f "$TARGET/sgconfig.yml" \
  && test -f "$TARGET/package.json" \
  && if git -C "$TARGET" rev-parse --verify -q HEAD >/dev/null 2>&1; then echo "refused: $TARGET already has commits, so no file was edited: ask the human" >&2; false; fi \
  && echo guard-ok
```

Edit only if it printed `guard-ok`. If it printed an error or nothing, make no edit and tell the human which variable is missing, that `$TARGET` is not the copied template, or that `$TARGET` already has commits (a `refused: ... already has commits` message).

Then, using the full paths under `$TARGET`: in `$TARGET/package.json`, change the `"name"` field from `mimeograph` to `$NAME`. In `$TARGET/AGENTS.md`, change the first line from `# AGENTS.md (Mimeograph)` to `# AGENTS.md`. Edit only those two lines.

**Skip if** already done.

Check:

```sh
cd "${TARGET:?TARGET is not set}" && node -p "require('./package.json').name" && head -1 AGENTS.md
```

The first prints `$NAME`; the second prints `# AGENTS.md`.

## Step 7. Install dependencies

```sh
cd "$TARGET"
pnpm install --frozen-lockfile
```

This downloads packages from the npm registry and runs the install script of `@ast-grep/cli`, the only one allowed in `pnpm-workspace.yaml`. Re-running is safe.

Check: the command exits 0 and `test -d node_modules` succeeds.

## Step 8. Run the gate

```sh
cd "$TARGET"
pnpm check
```

Check: exit code 0. This is the definition of done.

If it fails:

- At the Prettier step only: run `pnpm format`, then `pnpm check` again.
- Anything else: do not edit `rules/`, `tests/` or the tool configs to make it pass, and do not delete or weaken a test. Stop and show the human the failing step and its output.

## Step 9. Report to the human

Send a short message, in the human's language, with these lines filled in. Translate the labels (`project name`, `pnpm check`, `git`, `CI`, `license`, `examples`, `needs you`) and the sentences, not the commands, file names, URLs or variable names:

```text
Mimeograph installed in <TARGET>.
- project name: <NAME>
- pnpm check: green (exit 0)
- git: initialized on main, nothing staged, nothing committed, nothing pushed, no remote
- CI: .github/workflows/ci.yml copied unchanged. It runs on ubuntu-latest (https://github.com/seatrunk/mimeograph/blob/main/README.md#ci-runner)
- license: LICENSE kept as copied (MIT, copyright 2026 seatrunk); decide if your project needs a different one
- examples: src/features/example-a and example-b and docs/features/example-flow.md kept; delete them when you have your first real feature
- needs you: create your own .github/CODEOWNERS and protect main, first commit, remote, push
```

Add any step you skipped and why. Then stop.

## Path B. Existing repository

Adoption mode: the ast-grep rules of the cage apply in full to new and changed files, the violations that already exist are recorded in a committed `adoption/baseline.json`, and that baseline can only shrink. Design: `docs/adoption.md` in the template. It does not install the template's Prettier, Oxlint, tsconfig, knip or Vitest setup; the repository keeps its own tooling. Each pack's ast-grep rules and suppression check run on its examined files across the repository, with the file scopes documented in `docs/adoption.md`; `sourceRoot` limits only the boundary and symlink checks.

These rules are added to the hard rules above, for path B only:

- Never edit, reformat or "fix" a source file that already exists, and never delete one. The baseline is there so that you do not have to.
- Never edit `adoption/baseline.json` by hand. Only `pnpm adoption:init` creates it.
- Never add a suppression comment (`ast-grep-ignore` in TS/JS; `ast-grep-ignore`, `noqa`, `type: ignore` or `pyright:` in Python; `ast-grep-ignore`, `nolint` or `lint:ignore` in Go; `ast-grep-ignore`, `#[allow(...)]`, `#![allow(...)]`, `#[expect(...)]` or `#![expect(...)]` in Rust): `pnpm ast`, `pnpm adoption:init` and `pnpm adoption:update` refuse while one exists. Remove it (ask the human first when it already exists in source code) and fix the violation instead.
- Never commit, push, create a remote, or touch CI. Never set `ADOPTION_BASE` or any other variable to make a failing check pass.
- Everything you create is untracked or an unstaged edit on a new branch, so the human can read it as one diff.

### Step B1. Check the repository

Ask the human for the repository directory and set `TARGET` to it. Then:

```sh
: "${TARGET:?TARGET is not set: ask the human}"
test "$(git -C "$TARGET" rev-parse --show-toplevel 2>/dev/null)" = "$(cd "$TARGET" && pwd -P)" || echo not-a-repo-root
git -C "$TARGET" rev-parse --verify -q HEAD >/dev/null || echo no-commits
test -z "$(git -C "$TARGET" status --porcelain)" || echo dirty-tree
test -f "$TARGET/package.json" || echo no-package-json
test -z "$(git -C "$TARGET" ls-files -- pyproject.toml '*.py' '*.pyi' ':(exclude,glob)**/node_modules/**' ':(exclude,glob)**/.venv/**' 2>/dev/null)" || echo python-repo
test -z "$(git -C "$TARGET" ls-files -- go.mod '*.go' ':(exclude,glob)**/node_modules/**' 2>/dev/null)" || echo go-repo
test -z "$(git -C "$TARGET" ls-files -- Cargo.toml '*.rs' ':(exclude,glob)**/node_modules/**' ':(exclude,glob)target/**' 2>/dev/null)" || echo rust-repo
test -d "$TARGET/src" || echo no-src-root
for f in package-lock.json yarn.lock bun.lock bun.lockb; do test ! -e "$TARGET/$f" || echo "other-package-manager:$f"; done
for p in sgconfig.yml rules tools/adoption adoption pnpm-workspace.yaml; do test ! -e "$TARGET/$p" || echo "exists:$p"; done
echo b1-done
```

It must end with `b1-done`. Any other line:

- `not-a-repo-root`, `other-package-manager:...`: stop, change nothing, tell the human that this repository is not supported yet (path B needs a Node project with `package.json`, or a Python, Go or Rust project, pnpm, and the directory being the git root).
- `no-package-json`: allowed only when this is an existing Python repository (for example it has a tracked `pyproject.toml` or tracked Python source files), an existing Go repository (for example it has a tracked `go.mod` at the root or tracked Go source files) or an existing Rust repository (for example it has a tracked `Cargo.toml` at the root or tracked Rust source files). Continue with path B: on a Python repository step B3a makes `mimeograph.json` mandatory with `"packs": ["python"]` and step B3b creates a minimal `package.json` after asking the human; on a Go repository step B3a makes `mimeograph.json` mandatory with `"packs": ["go"]` and step B3b creates the same minimal `package.json` after asking the human; on a Rust repository step B3a makes `mimeograph.json` mandatory with `"packs": ["rust"]` and step B3b creates the same minimal `package.json` after asking the human. If it is none of those, stop, change nothing and tell the human that the repository is not supported yet (path B needs a Node project with `package.json`, or a Python, Go or Rust project, pnpm, and the directory being the git root).
- `python-repo`: the repository has a tracked `pyproject.toml` at the root or tracked Python source files (`.py` or `.pyi`) outside `node_modules/` and `.venv/` at any level; untracked and ignored files are not counted. It is an existing Python repository even if it also has `package.json`: continue with path B, step B3a is mandatory and includes the `python` pack, and step B6 uses the Python probe.
- `go-repo`: the repository has a tracked `go.mod` at the root or tracked Go source files (`.go`) outside `node_modules/` at any level; untracked and ignored files are not counted. It is an existing Go repository even if it also has `package.json` or Python files: continue with path B, step B3a is mandatory and includes the `go` pack, and step B6 uses the Go probe. The `go` pack reads the module path from `go.mod` at the repository root; if `go.mod` or its `module` line is missing, `pnpm ast` fails with a configuration error.
- `rust-repo`: the repository has a tracked `Cargo.toml` at the root or tracked Rust source files (`.rs`) outside `node_modules/` at any level and outside `target/` at the root; untracked and ignored files are not counted. It is an existing Rust repository even if it also has `package.json`, Python or Go files: continue with path B, step B3a is mandatory and includes the `rust` pack, and step B6 uses the Rust probe. `Cargo.toml` at the repository root must declare a single `[package]` with a non-empty `name` and no workspace; if it is missing or invalid, `pnpm ast` fails with a `Cargo.toml:` configuration error.
- `no-commits`: this is a new project, not an existing one. Tell the human and go back to step 1 with path A.
- `dirty-tree`: stop and ask the human to commit or stash their work. Do not do it for them.
- `no-src-root`: explain to the human that `$TARGET/src` is not a directory: the catch, boundary, import, escape and `useEffect` rules apply under the source root, which defaults to `src/` at the repository root. Ask the human "Em que pasta fica o código-fonte?"; if the answer is another existing directory, do not move files and continue to B3a. On a Go repository, the answer is the folder that contains `features/` and `shared/` (for example `internal`). If the human moves the code into `src/` and commits, run step B1 again; do not move files for them.
- `exists:pnpm-workspace.yaml`: allowed, step B4 handles it.
- `exists:` of `sgconfig.yml`, `rules`, `tools/adoption` or `adoption`: if `sgconfig.yml`, `rules/core/no-comments.yml`, `tools/adoption/cli.mts` all exist, this is a previous run of this guide: skip B3 and continue at B4 (each later step has a **Skip if**). Otherwise those names belong to the repository: stop and ask the human.

### Step B2. Create a branch

**Skip if** `git -C "$TARGET" branch --show-current` already prints `chore/mimeograph-adoption`.

```sh
: "${TARGET:?TARGET is not set: ask the human}" \
  && if [ -e "$TARGET/mimeograph.json" ]; then echo "refused: $TARGET/mimeograph.json already exists: ask the human before touching it" >&2; false; fi \
  && git -C "$TARGET" switch -c chore/mimeograph-adoption
```

If it prints `refused: ... already exists`, stop and ask the human: a `mimeograph.json` from before the adoption is not overwritten. If the branch name is taken, stop and ask the human for another name.

Check: `git -C "$TARGET" branch --show-current` prints the new branch name.

### Step B3. Copy the cage, and only the cage

**Skip if** step B1 found a previous run.

```sh
git -C "$TARGET" fetch --depth 1 https://github.com/seatrunk/mimeograph.git HEAD
git -C "$TARGET" archive FETCH_HEAD sgconfig.yml rules tools/adoption | tar -x -C "$TARGET"
```

Use the branch or tag the human names in place of `HEAD`; otherwise take the default branch. `git archive` with paths unpacks only those paths, so nothing else from the template is copied and nothing of the repository is overwritten (step B1 confirmed these paths did not exist). The copy keeps the complete `rules/` tree, including `rules/rust/sgconfig.yml`, the Rust rules and every other pack, plus the complete `tools/adoption/` with the `rust` pack; pure Rust and mixed repositories use the same copy and must not copy only `rules/rust/`. If `git fetch` fails because the repository is private or you have no access, stop and tell the human; do not ask for tokens (hard rule 3).

Check:

```sh
test -f "$TARGET/sgconfig.yml" && test -f "$TARGET/rules/core/no-comments.yml" && test -f "$TARGET/tools/adoption/cli.mts" && test -z "$(git -C "$TARGET" diff --cached --name-only)" && echo ok
test -z "$(git -C "$TARGET" status --porcelain | grep -v -e '^?? sgconfig.yml$' -e '^?? rules/$' -e '^?? tools/$' -e '^?? tools/adoption/$')" && echo only-new-paths
```

The first prints `ok`. The second prints `only-new-paths` and exits 0: the only changes are the new paths. If it prints nothing, something else changed: stop and tell the human.

### Step B3a. Configure `mimeograph.json`

**Skip if** `$TARGET/mimeograph.json` already exists, or the repository is not a Python, Go or Rust repository and the code lives in `$TARGET/src` and `$TARGET/package.json` exists. When step B1 printed `no-package-json`, `python-repo`, `go-repo` or `rust-repo` (a Python, Go or Rust repository), `mimeograph.json` is mandatory even when the code lives in `src/` and `package.json` already exists, and it must select `"packs": ["python"]` on a Python repository, `"packs": ["go"]` on a Go repository or `"packs": ["rust"]` on a Rust repository; you must not skip this step on a Python, Go or Rust repository.

Only do this step when step B1 printed `no-src-root`, `no-package-json`, `python-repo`, `go-repo` or `rust-repo`, or the human says the code is not under `src/`. If the code is not under `src/`, ask the human: "Em que pasta fica o código-fonte?" Use the folder they name as `SOURCE_ROOT`, or `src` when the code is already under `src`: a single relative POSIX path that exists as a directory at the repository root, without `..`, a leading or trailing slash, and not a symlink. Create `$TARGET/mimeograph.json` with that folder as `sourceRoot`:

```json
{
  "version": 1,
  "sourceRoot": "lib",
  "packs": ["typescript"]
}
```

Replace `lib` with the answer. Every Python repository must keep `"python"` in `packs`: replace `["typescript"]` with `["python"]` for a Python-only repository, or use `"packs": ["typescript", "python"]` when the repository also has TypeScript code (`tsconfig.json` or `.ts`/`.tsx` files); `"packs": ["python"]` is mandatory, not optional, even when `package.json` exists. Every Go repository must keep `"go"` in `packs`: use `"packs": ["go"]` for a Go-only repository, or include `"go"` with the other packs the repository needs (for example `["typescript", "go"]` or `["python", "go"]`); `"packs": ["go"]` is mandatory, not optional, even when `package.json` exists. On a Go repository, `sourceRoot` is the folder that contains `features/` and `shared/` (for example `internal` for `internal/features/...` and `internal/shared/...`); it limits only the boundary and symlink checks. The Go ast-grep rules and suppression check still run on the examined `.go` files across the repository (for example `cmd/`), so those files remain subject to the ratchet; `go.mod` must exist at the repository root. Every Rust repository must keep `"rust"` in `packs`: use `"packs": ["rust"]` for a Rust-only repository, or include `"rust"` with the other packs the repository needs (for example `"packs": ["typescript", "rust"]` or `"packs": ["python", "rust"]`); `"packs": ["rust"]` is mandatory, not optional, even when the code lives in `src/` and `package.json` already exists. On a Rust repository, `Cargo.toml` must exist at the repository root with a single `[package]` and a non-empty `name`, and no workspace; `sourceRoot` delimits the feature boundary and symlink checks (default `src`, as in `src/lib.rs`, `src/main.rs`, `src/features/...` and `src/shared/...`). The Rust ast-grep rules and suppression checks scan `.rs` files across the repository excluding `node_modules/` at any level and `target/` at the root; in a git repository they read `git ls-files -co --exclude-standard`, which preserves tracked files even when they are listed in `.gitignore`. Do not change any other file in this step. If the repository uses `#features/*` or `#shared/*` imports, tell the human those aliases in `package.json` must point at the configured folder (for example `"#features/*": "./lib/features/*/index.ts"` and `"#shared/*": "./lib/shared/*"`); do not edit `package.json` for them without asking the human first.

### Step B3b. Create a minimal `package.json` for a Python, Go or Rust repository

**Skip if** `$TARGET/package.json` exists.

Ask the human exactly: "Posso criar um package.json só para a gaiola (Node 24, sem mudar o projeto Python)?" on a Python repository, "Posso criar um package.json só para a gaiola (Node 24, sem mudar o projeto Go)?" on a Go repository, or "Posso criar um package.json só para a gaiola (Node 24, sem mudar o projeto Rust)?" on a Rust repository. Only after a yes, create `$TARGET/package.json` with this content, without touching any Python, Go or Rust file:

```json
{
  "private": true,
  "packageManager": "pnpm@12.23.0",
  "scripts": {
    "ast": "node --disable-warning=ExperimentalWarning tools/adoption/cli.mts scan",
    "adoption:init": "node --disable-warning=ExperimentalWarning tools/adoption/cli.mts init",
    "adoption:update": "node --disable-warning=ExperimentalWarning tools/adoption/cli.mts update"
  },
  "devDependencies": {
    "@ast-grep/cli": "0.51.3"
  }
}
```

Step B4 creates `pnpm-workspace.yaml` with `allowBuilds` for `@ast-grep/cli` before installing, so pnpm allows the `@ast-grep/cli` build script. If the human says no, stop: path B for a Python, Go or Rust repository needs this minimal `package.json`.

Check:

```sh
cd "${TARGET:?TARGET is not set}" && node -p "const p = require('./package.json'); [p.private, p.packageManager, p.devDependencies['@ast-grep/cli'], Boolean(p.scripts.ast), Boolean(p.scripts['adoption:init']), Boolean(p.scripts['adoption:update'])].join('\n')"
```

It prints `true`, `pnpm@12.23.0`, `0.51.3`, and `true` three times.

### Step B4. Add the dependency and the scripts

This edits files that existed before you started (and the minimal `package.json` from step B3b on a Python or Go repository, or on a Rust repository), so ask the human first. Show them exactly this list and wait for a yes:

1. Create `pnpm-workspace.yaml` containing the two lines below. pnpm refuses to finish installing `@ast-grep/cli` without them (error `ERR_PNPM_IGNORED_BUILDS`), including the minimal Python or Go setup from step B3b; the same applies to the minimal Rust setup. If `pnpm-workspace.yaml` already exists, do not edit it: show it to the human and ask how to allow the build script of `@ast-grep/cli`.
2. Add `@ast-grep/cli` to `devDependencies` with `pnpm add -D`, which also updates `pnpm-lock.yaml`. If it is already in `devDependencies` or `dependencies` (the minimal `package.json` from step B3b), run `pnpm install` instead so pnpm installs it and creates `pnpm-lock.yaml`. When `mimeograph.json` selects the `rust` pack, require the exact version `0.51.3` resolved from `@ast-grep/cli`: the version guard block below checks the declared version and the installed package before any install or edit. If the project already declares or resolves another version, stop, tell the human that the project uses that version and that the `rust` pack requires exact `0.51.3`, and ask for authorization before changing dependencies; never replace it silently and never proceed with an unvalidated version.
3. Add the missing scripts from the block below to `package.json`, and nothing else in it. On the minimal `package.json` from step B3b, `ast`, `adoption:init` and `adoption:update` already match these values, so only `ast:test` is missing. If any of the names `ast`, `ast:test`, `adoption:init`, `adoption:update` already exists with a different value, stop and ask.
4. `check`: if there is no `check` script, add `"check": "pnpm ast && pnpm ast:test"`. If there is one, append ` && pnpm ast && pnpm ast:test` to its value.
5. On a Python or Go repository (with or without a previous `package.json`), if `.gitignore` does not contain `node_modules/`, ask the human whether you may create `$TARGET/.gitignore` or add `node_modules/` to the existing one, before running the install below, and do it only after a yes. Without it, `pnpm install` leaves `node_modules/` untracked and the check below lists it in `git status --porcelain`. If the human says no, stop. On a Rust repository (with or without a previous `package.json`), ask the same question before creating `$TARGET/.gitignore` or editing an existing one so it contains `node_modules/` and `target/`: create the file with both, or add the missing entries while keeping any existing `target/` line and other entries. Do it only after a yes and before running the install below. If the human says no, stop.

```yaml
allowBuilds:
  "@ast-grep/cli": true
```

```json
"ast": "node --disable-warning=ExperimentalWarning tools/adoption/cli.mts scan",
"ast:test": "ast-grep test",
"adoption:init": "node --disable-warning=ExperimentalWarning tools/adoption/cli.mts init",
"adoption:update": "node --disable-warning=ExperimentalWarning tools/adoption/cli.mts update"
```

On a repository whose `mimeograph.json` selects the `rust` pack, set `ast:test` to one of these exact values instead of plain `ast-grep test`:

- pure Rust repository: `"ast:test": "ast-grep test -c rules/rust/sgconfig.yml"`;
- mixed repository (for example `["typescript", "rust"]`, `["python", "rust"]`, or a Rust repository that also has non-Rust sources): `"ast:test": "ast-grep test && ast-grep test -c rules/rust/sgconfig.yml"`.

When `rust` is active, `pnpm ast:test` must run the Rust rule tests from `rules/rust/sgconfig.yml`; do not leave `ast:test` as plain `ast-grep test` on a Rust repository. Do not edit `package.json` for any other script in this step.

After the yes, create `pnpm-workspace.yaml` first. When `mimeograph.json` selects the `rust` pack, run the version guard below before editing any dependency:

```sh
cd "${TARGET:?TARGET is not set: ask the human}" \
  && node -e '
    const fs = require("node:fs");
    const config = fs.existsSync("mimeograph.json") ? JSON.parse(fs.readFileSync("mimeograph.json", "utf8")) : { packs: ["typescript"] };
    const rust = Array.isArray(config.packs) && config.packs.includes("rust");
    if (!rust) {
      process.exit(0);
    }
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
    const declared = pkg.devDependencies?.["@ast-grep/cli"] ?? pkg.dependencies?.["@ast-grep/cli"] ?? null;
    let resolved = null;
    try {
      resolved = require("./node_modules/@ast-grep/cli/package.json").version;
    } catch (error) {
      if (error?.code !== "MODULE_NOT_FOUND") {
        throw error;
      }
    }
    const required = "0.51.3";
    if ((declared !== null && declared !== required) || (resolved !== null && resolved !== required)) {
      const shown = declared !== null && resolved !== null && declared !== resolved ? declared + " (resolved " + resolved + ")" : (declared ?? resolved);
      console.error("divergence: @ast-grep/cli is " + shown + " but the rust pack requires exact " + required + "; inform the human and ask authorization before changing dependencies");
      process.exit(1);
    }
    console.log("ast-grep-version-ok " + (declared ?? resolved ?? "missing"));
  '
```

The guard prints `ast-grep-version-ok 0.51.3` (or `ast-grep-version-ok missing`) when the declared and resolved versions allow proceeding. If it prints a `divergence:` line and exits non-zero, stop, show the line to the human, and wait for authorization before editing any dependency.

Then read the version range the template pins and install it; on a repository where the `rust` pack is active, replace the range with the exact version `0.51.3` and save it without a caret:

```sh
: "${TARGET:?TARGET is not set: ask the human}"
RANGE="$(git -C "$TARGET" show FETCH_HEAD:package.json | node -p "JSON.parse(require('node:fs').readFileSync(0, 'utf8')).devDependencies['@ast-grep/cli']")"
RUST="$(cd "$TARGET" && node -p "const fs = require('node:fs'); const p = 'mimeograph.json'; const c = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : { packs: ['typescript'] }; Array.isArray(c.packs) && c.packs.includes('rust') ? '1' : '0'")"
if [ "$RUST" = "1" ]; then
  RANGE="0.51.3"
fi
echo "$RANGE"
cd "$TARGET"
if node -e "const p = require('./package.json'); process.exit((p.devDependencies?.['@ast-grep/cli'] ?? p.dependencies?.['@ast-grep/cli']) ? 0 : 1)"; then
  pnpm install
elif [ "$RUST" = "1" ]; then
  pnpm add -D --save-exact "@ast-grep/cli@$RANGE"
else
  pnpm add -D "@ast-grep/cli@$RANGE"
fi
```

`FETCH_HEAD` is the one from step B3. If this is a re-run and `FETCH_HEAD` is gone, fetch it again as in step B3 and do not copy. Then edit `package.json` by hand to add the missing scripts, keeping its existing formatting and key order, and touching no other line.

**Skip if** `@ast-grep/cli` is already in `devDependencies`, the four scripts exist with these values, and `check` contains `pnpm ast && pnpm ast:test`. Skip only the parts that are already done.

Check:

```sh
cd "${TARGET:?TARGET is not set}" && test -x node_modules/.bin/ast-grep && node -p "require('./node_modules/@ast-grep/cli/package.json').version" && node -p "const s = require('./package.json').scripts; ['ast', 'ast:test', 'adoption:init', 'adoption:update', 'check'].map((k) => k + ' = ' + s[k]).join('\n')"
git -C "$TARGET" status --porcelain
```

The first prints `0.51.3` on a Rust repository (the exact required `@ast-grep/cli` version) and the five scripts. The second lists only: `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` (new or edited), `.gitignore` (if created or edited on a Python, Go or Rust repository), `sgconfig.yml`, `rules/`, `tools/adoption/`, and `mimeograph.json` if step B3a created it. Anything else, stop and tell the human.

### Step B5. Record the baseline

**Skip if** `$TARGET/adoption/baseline.json` exists.

```sh
cd "$TARGET" && pnpm adoption:init
```

It prints `wrote adoption/baseline.json: N violation(s) in K file(s)`. Do not edit or "improve" the result, and do not fix any of the listed violations. If it refuses because a file has a suppression comment such as `ast-grep-ignore`, remove that comment and fix the violation, then run step B5 again; suppressions are never recorded in the baseline. On a Rust repository, `pnpm adoption:init` also refuses without writing `adoption/baseline.json` while an existing `.rs` file has a suppression such as `ast-grep-ignore`, `#[allow(...)]` or `#[expect(...)]` (including `#![allow(...)]`, `#![expect(...)]` and nested attributes). The refusal message inherited from the core says `remove the ast-grep-ignore comment and fix the rule violation.` even when the trigger is a Rust attribute such as `#[allow(...)]` or `#[expect(...)]`; that wording is inherited from the core and still cites `ast-grep-ignore`. Do not edit the source file to remove the suppression: stop, show the human the file and the message, and ask for authorization before changing source code; never remove or add a suppression without the human's OK. `adoption:init` writes no baseline while a suppression exists.

Check:

```sh
cd "${TARGET:?TARGET is not set}" && pnpm ast && pnpm ast:test
```

`pnpm ast` must print `adoption: ok` and exit 0, and `pnpm ast:test` must exit 0. If `pnpm ast` fails with a message that names `ADOPTION_BASE`, the default branch of this repository is not `main`, `master` or `origin/HEAD`: ask the human which branch the changes will merge into, run `ADOPTION_BASE=<that branch> pnpm ast` for this run only, remember the branch the human gave you for steps B6 and B7, and put the variable in your report (CI will need it too). For any other failure, stop and show the human the command and its output.

### Step B6. Prove that the cage is on

A new file with a comment must fail, and the repository's old violations must not. If step B5 needed `ADOPTION_BASE=<branch>`, put the same `ADOPTION_BASE=<branch>` in front of every `pnpm ast` below; without it the commands fail with exit 2 because the base is unknown. Use only the branch the human gave you in step B5.

If `mimeograph.json` selects the `go` pack (a Go repository, with or without `package.json`), use the Go probe:

```sh
cd "${TARGET:?TARGET is not set}" && printf 'package probe\n\n// probe\n' > mimeograph-probe.go && pnpm ast; echo "exit=$?"
```

It must print a line starting `STRICT mimeograph-probe.go: go-no-comments x1` and `exit=1`. Then remove the probe, which you created a moment ago, and confirm the gate is green again:

```sh
cd "${TARGET:?TARGET is not set}" && rm -f mimeograph-probe.go && test ! -e mimeograph-probe.go && pnpm ast
```

If `mimeograph.json` selects the `python` pack (any Python repository, with or without `package.json`), use the Python probe:

```sh
cd "${TARGET:?TARGET is not set}" && printf '# probe\nx = 1\n' > mimeograph-probe.py && pnpm ast; echo "exit=$?"
```

It must print a line starting `STRICT mimeograph-probe.py: py-no-comments x1` and `exit=1`. Then remove the probe, which you created a moment ago, and confirm the gate is green again:

```sh
cd "${TARGET:?TARGET is not set}" && rm -f mimeograph-probe.py && test ! -e mimeograph-probe.py && pnpm ast
```

If `mimeograph.json` selects the `rust` pack (any Rust repository, with or without `package.json`; this includes a mixed repository such as `["typescript", "rust"]`), use the Rust probe. The Rust pack scans `.rs` files across the repository excluding `node_modules/` at any level and `target/` at the root; `sourceRoot` delimits feature boundaries and symlinks; in Git, `git ls-files -co --exclude-standard` preserves tracked files even when they are listed in `.gitignore`. First refuse if `mimeograph-probe.rs` already exists or is ignored by `.gitignore`; do not overwrite an existing file or write a probe the scan ignores:

```sh
cd "${TARGET:?TARGET is not set}" \
  && if [ -e mimeograph-probe.rs ] || git check-ignore -q -- mimeograph-probe.rs; then echo "refused: mimeograph-probe.rs already exists or is ignored by .gitignore: ask the human" >&2; false; fi \
  && echo probe-path-ok
```

It must print `probe-path-ok`. Then write the probe and run the scan:

```sh
cd "${TARGET:?TARGET is not set}" && printf 'pub fn probe() {}\n// probe\n' > mimeograph-probe.rs && pnpm ast; echo "exit=$?"
```

It must print a line starting `STRICT mimeograph-probe.rs: rs-no-comments x1` and `exit=1`. Then remove the probe, which you created a moment ago, and confirm the gate is green again:

```sh
cd "${TARGET:?TARGET is not set}" && rm -f mimeograph-probe.rs && test ! -e mimeograph-probe.rs && pnpm ast
```

For any other repository, use the TypeScript probe:

```sh
cd "${TARGET:?TARGET is not set}" && printf '// probe\nexport const probe = 1;\n' > mimeograph-probe.ts && pnpm ast; echo "exit=$?"
```

It must print a line starting `STRICT mimeograph-probe.ts: no-comments x1` and `exit=1`. Then remove the probe, which you created a moment ago, and confirm the gate is green again:

```sh
cd "${TARGET:?TARGET is not set}" && rm -f mimeograph-probe.ts && test ! -e mimeograph-probe.ts && pnpm ast
```

In all cases the second `pnpm ast` must print `adoption: ok`. If the probe did not fail, stop and show the human the output; do not continue.

### Step B7. Run the repository's own checks and report

If the repository had a `check` script before step B4, it still runs the repository's own checks first. Run it and report the result, without fixing anything:

```sh
cd "${TARGET:?TARGET is not set}" && pnpm check
```

If step B5 needed `ADOPTION_BASE=<branch>`, run it as `ADOPTION_BASE=<branch> pnpm check`, with the branch the human gave you in step B5.

If it fails, say whether the failing step is one of the repository's own (it was probably failing before) or complains about the files you copied (`rules/`, `tools/adoption/`, `sgconfig.yml`): in the second case the repository's formatter or type checker is picking them up, and the human decides how to exclude them. Do not edit the repository's tool configuration.

Then get the numbers for the report:

```sh
cd "${TARGET:?TARGET is not set}" && node -p "const v = require('./adoption/baseline.json').violations; const t = {}; for (const f of Object.values(v)) for (const [r, n] of Object.entries(f)) t[r] = (t[r] || 0) + n; Object.entries(t).map(([r, n]) => r + ': ' + n).join('\n')"
```

Send a short message, in the human's language, with these lines filled in. Translate the labels and the sentences, not the commands, file names, URLs or variable names:

```text
Mimeograph adopted in <TARGET> on branch chore/mimeograph-adoption.
- baseline: <N> existing violations in <K> files recorded in adoption/baseline.json (<per-rule counts>). They are allowed only in files you do not touch, and the baseline can only shrink
- strict: any new or changed file must pass every rule; pnpm ast fails it otherwise
- pnpm ast: ok (exit 0); the probe with a comment in a new file failed as STRICT and was removed
- your own checks: <pnpm check result, or "no check script before">
- git: nothing staged, nothing committed, nothing pushed, no remote
- changed: new sgconfig.yml, rules/, tools/adoption/, adoption/baseline.json, pnpm-workspace.yaml (if created), .gitignore (if created or edited), mimeograph.json (if step B3a created it); edited package.json, pnpm-lock.yaml
- CI: not touched. It needs Node 24 or newer, actions/checkout with fetch-depth: 0, and pnpm check (or pnpm ast && pnpm ast:test)
- needs you: review the diff, commit on the branch, open the PR, change CI, protect rules/, sgconfig.yml, tools/adoption/ and adoption/ with CODEOWNERS and branch protection
```

Add any step you skipped and why. Then stop. To clean a legacy file later: fix it, run `pnpm adoption:update`, commit both.

## Path C. New Python project

Assembles a new Python project from `templates/python/` plus `tools/adoption/` and `rules/python/` from the same Mimeograph commit. Prerequisites: git, Node 24 or newer, pnpm and uv. Rules, the Python pack and the adoption core are never duplicated inside `templates/python/`: they are copied to `rules/python/` and `tools/adoption/` in the new project. The project lives under `src/`, the default source root.

The hard rules above apply. Before overwriting or deleting any file that existed before you started, ask the human "May I overwrite <path>?" Before touching `.github/workflows/ci.yml`, adding files under `.github/` or changing any CI setting, ask the human "May I touch CI?" Before running `git push` or creating a remote repository, ask the human "May I push?". Without a yes to any of them, stop and change nothing. Do not add CI files for the new project unless the human asks.

### Step C1. Check the tools and choose the directory

Run step 2 with the extra `uv --version` check: path C requires git, Node 24 or newer, pnpm and uv. If anything is missing, stop and ask the human how they want it installed (hard rule 2).

Then run only step 3 to choose the project name (`NAME`) and target directory (`TARGET`), with the same empty-target check; ignore its `continue with step 4` lines and continue at step C2. If the target is not empty, accept it only when step 3 recognizes a previous run of this guide (`$TARGET/sgconfig.yml` exists and its `node` command prints `$NAME`), in which case continue with step C2, whose **Skip if** skips the copy, and then step C3. Otherwise stop and ask the human before overwriting anything.

Check: step 2 prints versions for `git`, `pnpm` and `uv` and `true` from `node`; step 3 ends with `ok-empty`, `ok-git-only`, or with `not-empty` plus the project name from the `node` command for a previous run.

### Step C2. Copy the Python template and the cage

**Skip if** `$TARGET/pyproject.toml`, `$TARGET/sgconfig.yml`, `$TARGET/rules/python` and `$TARGET/tools/adoption` already exist from a previous run of this step.

This copies only the contents of `templates/python/` to the root of the new project, plus `tools/adoption/` and `rules/python/`. It does not copy `templates/`, `rules/core/`, `rules/second-error/` or any other example into the new project.

```sh
: "${TARGET:?TARGET is not set: ask the human}" "${NAME:?NAME is not set: ask the human}" \
  && if [ -e "$TARGET" ] && [ -n "$(ls -A "$TARGET")" ] && [ "$(ls -A "$TARGET")" != ".git" ]; then echo "refused: $TARGET is not empty: ask the human before overwriting files" >&2; false; fi \
  && mkdir -p "$TARGET" \
  && if ! git -C "$TARGET" rev-parse --show-toplevel >/dev/null 2>&1; then git init -b main "$TARGET"; fi \
  && test "$(git -C "$TARGET" rev-parse --show-toplevel)" = "$(cd "$TARGET" && pwd -P)" \
  && git -C "$TARGET" fetch --depth 1 https://github.com/seatrunk/mimeograph.git HEAD \
  && STAGE="$(mktemp -d)" \
  && git -C "$TARGET" archive FETCH_HEAD templates/python tools/adoption rules/python | tar -x -C "$STAGE" \
  && cp -R "$STAGE/templates/python/." "$TARGET/" \
  && node -e "const fs = require('node:fs'); const p = process.argv[1]; const pkg = JSON.parse(fs.readFileSync(p, 'utf8')); pkg.name = process.argv[2]; fs.writeFileSync(p, JSON.stringify(pkg, null, 2) + '\n');" "$TARGET/package.json" "$NAME" \
  && mkdir -p "$TARGET/tools" "$TARGET/rules" \
  && cp -R "$STAGE/tools/adoption" "$TARGET/tools/adoption" \
  && cp -R "$STAGE/rules/python" "$TARGET/rules/python" \
  && rm -rf "$STAGE" \
  && echo copy-ok
```

Use the branch or tag the human names in place of `HEAD`; otherwise take the default branch. If `git fetch` fails because the repository is private or you have no access, stop and tell the human; do not ask for tokens (hard rule 3). If the target already belongs to a different repository root, stop and ask the human. After copying, the script writes `$NAME` into the `"name"` field of `$TARGET/package.json`. Do not rename `pyproject.toml`, `uv.lock` or `src/app`: their Python package name stays `app`.

Check:

```sh
test -f "$TARGET/pyproject.toml" && test -f "$TARGET/sgconfig.yml" && test -f "$TARGET/rules/python/py-no-comments.yml" && test -f "$TARGET/tools/adoption/cli.mts" && test -f "$TARGET/tools/adoption/packs/python/index.mts" && test ! -e "$TARGET/templates" && test ! -e "$TARGET/rules/core" && test -z "$(git -C "$TARGET" diff --cached --name-only)" && echo ok
node -p "JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8')).name" "$TARGET/package.json"
```

It must print `ok`: the template files are at the root, the cage is in `rules/python/` and `tools/adoption/`, and nothing is staged. The second command prints `$NAME`.

### Step C3. Install dependencies and run the gate

```sh
cd "${TARGET:?TARGET is not set}"
uv sync --frozen
pnpm install
pnpm check
```

`uv sync --frozen` installs Python 3.13 and the dev tools from `uv.lock` into `.venv`; `pnpm install` installs `@ast-grep/cli` and `pyright` using the `allowBuilds` entry in `pnpm-workspace.yaml` that allows the `@ast-grep/cli` build script, and writes `pnpm-lock.yaml`. `pnpm check` runs Ruff lint, Ruff format check, the adoption scan, Pyright strict, ast-grep rule tests and pytest. Re-running is safe.

Check: all three commands exit 0. This is the definition of done. If the gate fails only at the Ruff format check, run `pnpm format`, then `pnpm check` again. For any other failure, stop and show the human the failing step and its output; do not weaken a rule or a test.

### Step C4. Report to the human

Send a short message, in the human's language, with these lines filled in:

```text
Mimeograph Python project installed in <TARGET>.
- project name: <NAME>
- pnpm check: green (exit 0)
- git: initialized on main, nothing staged, nothing committed, nothing pushed, no remote
- CI: not created or touched
- examples: src/app/features/example_a, example_b and tests/test_example_a.py, test_example_b.py kept; replace them when you have your first real feature
- needs you: license, first commit, remote, CI, push
```

Add any step you skipped and why. Then stop.

## Path D. New Go project

Assembles a new Go project from `templates/go/` plus `tools/adoption/` and `rules/go/` from the same Mimeograph commit. Prerequisites: git, Node 24 or newer, pnpm and Go 1.27 or newer. Rules, the Go pack and the adoption core are never duplicated inside `templates/go/`: they are copied to `rules/go/` and `tools/adoption/` in the new project. The code lives under `internal/`, the source root.

The hard rules above apply. Before overwriting or deleting any file that existed before you started, ask the human "May I overwrite <path>?" Before touching `.github/workflows/ci.yml`, adding files under `.github/` or changing any CI setting, ask the human "May I touch CI?" Before running `git push` or creating a remote repository, ask the human "May I push?". Without a yes to any of them, stop and change nothing. Do not add CI files for the new project unless the human asks.

### Step D1. Check the tools and choose the directory

Run step 2 with the extra `go version` check: path D requires git, Node 24 or newer, pnpm and Go 1.27 or newer. If anything is missing or older, stop and ask the human how they want it installed (hard rule 2).

Then run only step 3 to choose the project name (`NAME`) and target directory (`TARGET`), with the same empty-target check; ignore its `continue with step 4` lines and continue at step D2. If the target is not empty, accept it only when step 3 recognizes a previous run of this guide (`$TARGET/sgconfig.yml` exists and its `node` command prints `$NAME`), in which case continue with step D2, whose **Skip if** skips the copy, and then step D3. Otherwise stop and ask the human before overwriting anything.

Check: step 2 prints versions for `git` and `pnpm`, `go version` reports Go 1.27 or newer, and `node` prints `true`; step 3 ends with `ok-empty`, `ok-git-only`, or with `not-empty` plus the project name from the `node` command for a previous run.

### Step D2. Copy the Go template and the cage

**Skip if** `$TARGET/go.mod`, `$TARGET/sgconfig.yml`, `$TARGET/rules/go` and `$TARGET/tools/adoption` already exist from a previous run of this step.

This copies only the contents of `templates/go/` to the root of the new project, plus `tools/adoption/` and `rules/go/`. It does not copy `templates/`, `rules/core/`, `rules/second-error/` or any other example into the new project.

```sh
: "${TARGET:?TARGET is not set: ask the human}" "${NAME:?NAME is not set: ask the human}" \
  && if [ -e "$TARGET" ] && [ -n "$(ls -A "$TARGET")" ] && [ "$(ls -A "$TARGET")" != ".git" ]; then echo "refused: $TARGET is not empty: ask the human before overwriting files" >&2; false; fi \
  && mkdir -p "$TARGET" \
  && if ! git -C "$TARGET" rev-parse --show-toplevel >/dev/null 2>&1; then git init -b main "$TARGET"; fi \
  && test "$(git -C "$TARGET" rev-parse --show-toplevel)" = "$(cd "$TARGET" && pwd -P)" \
  && git -C "$TARGET" fetch --depth 1 https://github.com/seatrunk/mimeograph.git HEAD \
  && STAGE="$(mktemp -d)" \
  && git -C "$TARGET" archive FETCH_HEAD templates/go tools/adoption rules/go | tar -x -C "$STAGE" \
  && cp -R "$STAGE/templates/go/." "$TARGET/" \
  && node -e "const fs = require('node:fs'); const p = process.argv[1]; const pkg = JSON.parse(fs.readFileSync(p, 'utf8')); pkg.name = process.argv[2]; fs.writeFileSync(p, JSON.stringify(pkg, null, 2) + '\n');" "$TARGET/package.json" "$NAME" \
  && mkdir -p "$TARGET/tools" "$TARGET/rules" \
  && cp -R "$STAGE/tools/adoption" "$TARGET/tools/adoption" \
  && cp -R "$STAGE/rules/go" "$TARGET/rules/go" \
  && rm -rf "$STAGE" \
  && echo copy-ok
```

Use the branch or tag the human names in place of `HEAD`; otherwise take the default branch. If `git fetch` fails because the repository is private or you have no access, stop and tell the human; do not ask for tokens (hard rule 3). If the target already belongs to a different repository root, stop and ask the human. After copying, the script writes `$NAME` into the `"name"` field of `$TARGET/package.json`. Do not rename `go.mod` or the `app` module: the module path stays `app`.

Check:

```sh
test -f "$TARGET/go.mod" && test -f "$TARGET/sgconfig.yml" && test -f "$TARGET/rules/go/go-no-comments.yml" && test -f "$TARGET/tools/adoption/cli.mts" && test -f "$TARGET/tools/adoption/packs/go/index.mts" && test ! -e "$TARGET/templates" && test ! -e "$TARGET/rules/core" && test -z "$(git -C "$TARGET" diff --cached --name-only)" && echo ok
node -p "JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8')).name" "$TARGET/package.json"
```

It must print `ok`: the template files are at the root, the cage is in `rules/go/` and `tools/adoption/`, and nothing is staged. The second command prints `$NAME`.

### Step D3. Install dependencies and run the gate

```sh
cd "${TARGET:?TARGET is not set}"
go mod download
pnpm install
pnpm check
```

`go mod download` downloads the Go modules pinned in `go.mod` and `go.sum`, including the `golangci-lint` tool; `pnpm install` installs `@ast-grep/cli` using the `allowBuilds` entry in `pnpm-workspace.yaml` that allows the `@ast-grep/cli` build script, and writes `pnpm-lock.yaml`. `pnpm check` runs gofmt format check, `go vet`, golangci-lint, the adoption scan, ast-grep rule tests and `go test -race`. Re-running is safe.

Check: all three commands exit 0. This is the definition of done. If the gate fails only at the gofmt format check, run `pnpm format`, then `pnpm check` again. For any other failure, stop and show the human the failing step and its output; do not weaken a rule or a test.

### Step D4. Report to the human

Send a short message, in the human's language, with these lines filled in:

```text
Mimeograph Go project installed in <TARGET>.
- project name: <NAME>
- pnpm check: green (exit 0)
- git: initialized on main, nothing staged, nothing committed, nothing pushed, no remote
- CI: not created or touched
- examples: internal/features/examplea, exampleb and internal/shared/text kept; replace them when you have your first real feature
- needs you: license, first commit, remote, CI, push
```

Add any step you skipped and why. Then stop.

## Path E. New Rust project

Assembles a new Rust project from `templates/rust/` plus `tools/adoption/` and `rules/rust/` from the same Mimeograph commit. Prerequisites: git, Node 24 or newer, pnpm, and `rustup` with Rust `1.99.1` including `rustfmt` and `clippy`. Rules, the Rust pack and the adoption core are never duplicated inside `templates/rust/`: they are copied to `rules/rust/` and `tools/adoption/` in the new project. The code lives under `src/`, the default source root. Unlike the other paths, path E does not copy or require a root `sgconfig.yml`: it uses `rules/rust/sgconfig.yml`, and `Cargo.toml` and `rules/rust/sgconfig.yml` are the markers for a previous run.

The hard rules above apply. Before overwriting or deleting any file that existed before you started, ask the human "May I overwrite <path>?" Before touching `.github/workflows/ci.yml`, adding files under `.github/` or changing any CI setting, ask the human "May I touch CI?" Before running `git push` or creating a remote repository, ask the human "May I push?". Without a yes to any of them, stop and change nothing. Do not add CI files for the new project unless the human asks.

### Step E1. Check the tools and choose the directory

Run step 2 with the extra `rustup --version`, `rustc --version`, `cargo fmt --version` and `cargo clippy --version` checks: path E requires git, Node 24 or newer, pnpm, and `rustup` with Rust `1.99.1` including `rustfmt` and `clippy`. If anything is missing or a version differs, stop and ask the human how they want it installed (hard rule 2).

Then run only step 3 to choose the project name (`NAME`) and target directory (`TARGET`), with the same empty-target check; ignore its `continue with step 4` lines and continue at step E2. If the target is not empty, accept it only when it is a previous run of this guide: `$TARGET/Cargo.toml`, `$TARGET/rules/rust/sgconfig.yml` and `$TARGET/package.json` exist, the `node` command from step 3 prints `$NAME` from `package.json`, and `$TARGET` has no commits; then continue with step E2, whose **Skip if** skips the copy, and then step E3. Otherwise stop and ask the human before overwriting anything. Do not use `$TARGET/sgconfig.yml` as a resume marker on path E: it is not part of this project.

Check: step 2 prints versions for `git`, `pnpm`, `rustup`, `rustc`, `cargo fmt` and `cargo clippy`, `rustc` reports `1.99.1`, and `node` prints `true`; step 3 ends with `ok-empty`, `ok-git-only`, or with `not-empty` plus the project name from the `node` command for a previous run recognized by the path E markers.

### Step E2. Copy the Rust template and the cage

**Skip if** `$TARGET/Cargo.toml`, `$TARGET/rules/rust/sgconfig.yml` and `$TARGET/tools/adoption` already exist from a previous run of this step.

This copies only the contents of `templates/rust/` to the root of the new project, plus `tools/adoption/` and `rules/rust/`. It does not copy `templates/`, `rules/core/`, `rules/second-error/`, any other language pack or the root `sgconfig.yml` into the new project.

```sh
: "${TARGET:?TARGET is not set: ask the human}" "${NAME:?NAME is not set: ask the human}" \
  && if [ -e "$TARGET/.git" ] && git -C "$TARGET" rev-parse --verify -q HEAD >/dev/null 2>&1; then echo "refused: $TARGET already has commits: ask the human before overwriting files" >&2; false; fi \
  && if [ -e "$TARGET/rules/rust/sgconfig.yml" ] || [ -e "$TARGET/Cargo.toml" ]; then echo "refused: $TARGET already has rules/rust/sgconfig.yml or Cargo.toml: ask the human before overwriting files" >&2; false; fi \
  && if [ -e "$TARGET" ] && [ -n "$(ls -A "$TARGET")" ] && [ "$(ls -A "$TARGET")" != ".git" ]; then echo "refused: $TARGET is not empty: ask the human before overwriting files" >&2; false; fi \
  && mkdir -p "$TARGET" \
  && if ! git -C "$TARGET" rev-parse --show-toplevel >/dev/null 2>&1; then git init -b main "$TARGET"; fi \
  && test "$(git -C "$TARGET" rev-parse --show-toplevel)" = "$(cd "$TARGET" && pwd -P)" \
  && git -C "$TARGET" fetch --depth 1 https://github.com/seatrunk/mimeograph.git HEAD \
  && STAGE="$(mktemp -d)" \
  && git -C "$TARGET" archive FETCH_HEAD templates/rust tools/adoption rules/rust | tar -x -C "$STAGE" \
  && cp -R "$STAGE/templates/rust/." "$TARGET/" \
  && node -e "const fs = require('node:fs'); const p = process.argv[1]; const pkg = JSON.parse(fs.readFileSync(p, 'utf8')); pkg.name = process.argv[2]; fs.writeFileSync(p, JSON.stringify(pkg, null, 2) + '\n');" "$TARGET/package.json" "$NAME" \
  && mkdir -p "$TARGET/tools" "$TARGET/rules" \
  && cp -R "$STAGE/tools/adoption" "$TARGET/tools/adoption" \
  && cp -R "$STAGE/rules/rust" "$TARGET/rules/rust" \
  && rm -rf "$STAGE" \
  && echo copy-ok
```

Use the branch or tag the human names in place of `HEAD`; otherwise take the default branch. If `git fetch` fails because the repository is private or you have no access, stop and tell the human; do not ask for tokens (hard rule 3). If the target already belongs to a different repository root, stop and ask the human. After copying, the script writes `$NAME` into the `"name"` field of `$TARGET/package.json`. Do not rename `Cargo.toml`, `Cargo.lock`, `src/main.rs` or `tests/app.rs`: their Cargo package name stays `app` so the copied `Cargo.lock` stays valid with `--locked` on the first `pnpm check`. To rename the Cargo package later, change `name = "app"` in `Cargo.toml`, update the crate references that use `app` (for example `app::run()` in `src/main.rs` and `tests/app.rs`), and regenerate `Cargo.lock` with `cargo generate-lockfile` before running the gate again.

Check:

```sh
test -f "$TARGET/Cargo.toml" && test -f "$TARGET/rules/rust/sgconfig.yml" && test -f "$TARGET/tools/adoption/cli.mts" && test -f "$TARGET/tools/adoption/packs/rust/index.mts" && test ! -e "$TARGET/templates" && test ! -e "$TARGET/rules/core" && test ! -e "$TARGET/sgconfig.yml" && test -z "$(git -C "$TARGET" diff --cached --name-only)" && echo ok
node -p "JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8')).name" "$TARGET/package.json"
```

It must print `ok`: the template files are at the root, the cage is in `rules/rust/` and `tools/adoption/`, the root `sgconfig.yml` is absent, and nothing is staged. The second command prints `$NAME`.

### Step E3. Verify the toolchain and run the gate

Run the following checks in order, mirroring the `rust-template` job of `.github/workflows/ci.yml`. Do not skip or reorder a block: first the Rust toolchain version, then the locked Cargo metadata of the template, then dependency installation and the full gate (`pnpm install && pnpm check`).

```sh
cd "${TARGET:?TARGET is not set}"
version="$(rustc --version)"
if ! printf '%s\n' "$version" | grep -Eq '^rustc 1\.99\.1 '; then
  echo "unexpected rustc version (expected 1.99.1): $version" >&2
  exit 1
fi
```

Check: `rustc --version` matches `^rustc 1\.99\.1 ` and the command exits 0. If it exits non-zero, stop and ask the human how they want Rust `1.99.1` installed (hard rule 2).

```sh
cd "${TARGET:?TARGET is not set}"
cargo metadata --offline --locked --format-version 1 | node --input-type=module -e '
  import { readFileSync } from "node:fs";
  import { resolve } from "node:path";
  const metadata = JSON.parse(readFileSync(0, "utf8"));
  if (metadata.packages.length !== 1) {
    throw new Error("expected exactly one package");
  }
  const pkg = metadata.packages[0];
  if (
    pkg.name !== "app" ||
    pkg.edition !== "2024" ||
    pkg.rust_version !== "1.99.1"
  ) {
    throw new Error("unexpected package metadata");
  }
  if (pkg.dependencies.length !== 0) {
    throw new Error("expected zero dependencies");
  }
  const hasTarget = (kind, relativePath) =>
    pkg.targets.some(
      (target) =>
        target.kind.includes(kind) &&
        typeof target.src_path === "string" &&
        resolve(target.src_path) === resolve(process.cwd(), relativePath),
    );
  if (
    !hasTarget("lib", "src/lib.rs") ||
    !hasTarget("bin", "src/main.rs") ||
    !hasTarget("test", "tests/app.rs")
  ) {
    throw new Error("missing expected Cargo targets");
  }
'
```

Check: the metadata command exits 0 and validates one package named `app`, edition `2024`, `rust_version` `1.99.1`, zero dependencies, and the exact absolute target paths for `src/lib.rs`, `src/main.rs` and `tests/app.rs`. If it fails, stop and show the human the output.

```sh
cd "${TARGET:?TARGET is not set}"
pnpm install
pnpm check
```

`pnpm install` installs `@ast-grep/cli` using the `allowBuilds` entry in `pnpm-workspace.yaml` that allows the `@ast-grep/cli` build script, and writes `pnpm-lock.yaml`. `pnpm check` runs rustfmt format check, strict Clippy, the adoption scan, ast-grep rule tests and `cargo test --all-targets --locked`. Re-running is safe.

Check: all commands exit 0. This is the definition of done. If the gate fails only at the rustfmt format check, run `pnpm format`, then `pnpm check` again. For any other failure, stop and show the human the failing step and its output; do not weaken a rule or a test. Do not edit `.github/workflows/ci.yml`.

### Step E4. Report to the human

Send a short message, in the human's language, with these lines filled in:

```text
Mimeograph Rust project installed in <TARGET>.
- project name: <NAME>
- pnpm check: green (exit 0)
- git: initialized on main, nothing staged, nothing committed, nothing pushed, no remote
- CI: not created or touched
- examples: src/features/example_a, src/features/example_b and tests/app.rs kept; replace them when you have your first real feature
- needs you: license, first commit, remote, CI, push
```

Add any step you skipped and why. Then stop.

## Safety note for humans

What the agent will do:

- ask you for the project name and directory, and which path you want;
- download this repository with `git fetch` and nothing else from the network except the npm packages in the lockfile;
- create files only inside the directory you chose, run `git init` there, run `pnpm install --frozen-lockfile` and `pnpm check`;
- tell you exactly what it did and what is left for you.

What the agent will not do:

- install anything globally, pipe a download into a shell, or ask for or touch tokens, passwords and `.env` files;
- write into a directory that already has files, or overwrite or delete anything that was there;
- change CI, set repository variables or settings, create a remote repository, commit or push;
- on an existing repository (path B), edit, reformat or delete any source file, commit, push, or touch CI; it only adds the paths listed in step B3, edits `package.json`, `pnpm-lock.yaml` and `pnpm-workspace.yaml` after you approve the exact list in step B4, and works on a new branch;
- weaken a rule or a test to get `pnpm check` green.

If an agent does any of the second list, stop it.
