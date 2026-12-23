# INSTALL.md

This guide is written for a coding agent. A human told you: "go to the Mimeograph repository and follow INSTALL.md". Follow it literally, in order. Mimeograph source: `https://github.com/seatrunk/mimeograph.git`.

## Hard rules

These apply to every step. If a step would break one, stop and ask the human.

1. No `curl | sh`, no piping a download into a shell, no running a script you have not read.
2. No global installs (`npm -g`, `corepack enable`, `brew`, `apt`, version managers, and similar) without asking first.
3. No secrets. Never ask for, read, print or write tokens, passwords or `.env` files. If git needs credentials you do not have, stop and tell the human.
4. Ask the human before: overwriting or deleting any file that existed before you started; changing `.github/workflows/ci.yml` after step 5, adding other files under `.github/`, or touching any CI setting or repository variable; running any `git push` or creating a remote repository.
5. Touch only the target directory. Nothing else.
6. If a safety tool or hook blocks a command, do not reword or split it to get around the block. Tell the human and ask.

## Verifying release downloads

GitHub Releases attach four prebuilt binaries, a source tarball and a `SHA256SUMS.txt` checksum file:

- `mimeograph-<version>-x86_64-unknown-linux-gnu.tar.gz`: Linux x86_64 binary and `LICENSE`.
- `mimeograph-<version>-aarch64-unknown-linux-gnu.tar.gz`: Linux arm64 binary and `LICENSE`.
- `mimeograph-<version>-aarch64-apple-darwin.tar.gz`: macOS arm64 binary and `LICENSE`.
- `mimeograph-<version>-x86_64-pc-windows-msvc.zip`: Windows x86_64 `mimeograph.exe` and `LICENSE`.
- `mimeograph-<version>-source.tar.gz`: the complete tracked repository tree.

Download the archives you need and `SHA256SUMS.txt` into the same directory, then verify them before extracting:

```sh
sha256sum -c SHA256SUMS.txt
```

Every line for a downloaded file must end in `OK`. If you downloaded only some of the archives, use `sha256sum -c SHA256SUMS.txt --ignore-missing` or check only the lines for the downloaded files. If any line fails, stop and do not extract or run the files.

Extract the archive for your platform and put the `mimeograph` binary (`mimeograph.exe` on Windows) on your `PATH`; ask the human before any global install (hard rule 2). To build the binary from source instead, with Rust `1.99.1`, run `cargo build --release --locked` inside `cli/` and use `cli/target/release/mimeograph`. Check: `mimeograph --version` prints `mimeograph <version>`.

A file you copied into the target during this run is not a "file that existed before you started". Anything already in the target before step 4 is. Step 4 copies the template unchanged and step 5 replaces `.github/workflows/ci.yml` with the new project's CI workflow; those copies are part of the template and need no question.

Steps that change something have a **Skip if** (already done) and every step ends with a **Check**. If the check fails after you ran the step, stop and show the human the command and its output. Shell variables and the current directory do not survive between commands in some tools, so set the variables again and `cd` again in each command.

Talk to the human in the human's language, including the final report in step 9 or B7: translate its labels too. Commands, file names, URLs and variable names stay as written.

## Step 1. Choose the path

Ask the human which one they want:

- **A. New TypeScript project**: create a new directory from the root TypeScript template. Needs `git`, the `mimeograph` binary on `PATH`, Node 24 or newer and `pnpm`. Continue with step 2, then steps 3 to 9.
- **B. Existing repository**: add the cage to a repository that already has files or history. Needs `git` and the `mimeograph` binary on `PATH`; Node 24 or newer and `pnpm` are required only when the repository is a TypeScript project. Continue with step 2, then follow **Path B** (after step 9).
- **C. New Python project**: create a new directory from the Python template. Needs `git`, the `mimeograph` binary on `PATH` and `uv` (Python 3.13); it does not need Node or `pnpm`. Continue with step 2, then follow **Path C** (after Path B).
- **D. New Go project**: create a new directory from the Go template. Needs `git`, the `mimeograph` binary on `PATH` and Go 1.27 or newer; it does not need Node or `pnpm`. Continue with step 2, then follow **Path D** (after Path C).
- **E. New Rust project**: create a new directory from the Rust template. Needs `git`, the `mimeograph` binary on `PATH`, `python3` and `rustup` with Rust `1.99.1` including `rustfmt` and `clippy`; it does not need Node or `pnpm`. Continue with step 2, then follow **Path E** (after Path D).

If the answer is **B**: do step 2, then follow **Path B** (steps B1 to B7). Do not use steps 3 to 9: they copy the whole template and delete files, which is only right for a new project.

If the answer is **C**: do step 2 with the extra `uv --version` check, then follow **Path C**. Do not use steps 4 to 9: they copy and strip the TypeScript template, not the Python one.

If the answer is **D**: do step 2 with the extra `go version` check, then follow **Path D**. Do not use steps 4 to 9: they copy and strip the TypeScript template, not the Go one.

If the answer is **E**: do step 2 with the extra `rustup`, `rustc`, `cargo fmt`, `cargo clippy` and `python3` checks for Rust `1.99.1`, then follow **Path E**. Do not use steps 4 to 9: they copy and strip the TypeScript template, not the Rust one.

If the human only says "install it" and the current directory already has files or a `.git`, ask; do not assume.

## Step 2. Check the tools

Every path needs `git` and the `mimeograph` binary on `PATH`:

```sh
git --version
mimeograph --version
```

Check: both print a version and `mimeograph --version` starts with `mimeograph`. If either is missing, stop and tell the human what is missing. Do not install it yourself (hard rule 2); ask how they want it installed.

Path A, and Path B when the target repository is a TypeScript project, also needs Node 24 or newer and `pnpm`. Paths C (Python), D (Go), E (Rust) and Path B in a Python, Go or Rust repository do not need Node or `pnpm`. When the answer to step 1 was **A**, or when it was **B** and the repository has a `package.json` with TypeScript or JavaScript sources and does not select only a non-TypeScript pack, also run:

```sh
node -p "process.versions.node.split('.')[0] >= 24"
pnpm --version
```

Check: `pnpm` prints a version and the `node` line prints `true`. If something is missing or Node is older than 24, stop and tell the human what is missing. Do not install it yourself (hard rule 2); ask how they want it installed.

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

Path E also requires `python3` and `rustup` with Rust `1.99.1` and the `rustfmt` and `clippy` components. When the answer to step 1 was **E**, also run:

```sh
python3 --version
rustup --version
rustup toolchain list
rustc --version
cargo fmt --version
cargo clippy --version
```

Check: `python3 --version` prints Python 3, `rustup --version` prints a version, `rustup toolchain list` lists `1.99.1`, `rustc --version` contains `1.99.1`, and `cargo fmt --version` and `cargo clippy --version` print versions. If `python3`, `rustup`, Rust `1.99.1`, `rustfmt` or `clippy` is missing or the version is different, stop and ask the human how they want it installed (hard rule 2).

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
- `not-empty` and it already holds a previous run of this guide (`$TARGET/package.json` exists and the command below prints `$NAME` or `mimeograph`): skip step 4 and continue with step 5.

```sh
node -p "JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8')).name" "$TARGET/package.json"
```

- `not-empty` otherwise: stop and ask the human for another directory. Do not copy over it.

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
test -f "$TARGET/package.json" && test -f "$TARGET/AGENTS.md" && test -d "$TARGET/src" && test -z "$(git -C "$TARGET" diff --cached --name-only)" && echo ok
git -C "$TARGET" rev-parse --show-toplevel
```

The first prints `ok`; the second prints the resolved `$TARGET`.

## Step 5. Strip the template-only files

These belong to Mimeograph itself, not to the new project. Before its first change, this step refuses and changes nothing when `TARGET` or `NAME` is not set, when `$TARGET` is not the copied template, when `$TARGET` already has commits, or when `$TARGET` lacks `templates/typescript/.github/workflows/ci.yml` (the replacement workflow). The chain below stops at the first link that fails. Once the step has started changing files, a failure can leave partial changes. If it does not print `step5-ok`, do not run anything else in this step, including the `README.md` replacement, and tell the human why.

```sh
: "${TARGET:?TARGET is not set: do not run this step, ask the human}" "${NAME:?NAME is not set: do not run this step, ask the human}" \
  && test -f "$TARGET/package.json" \
  && grep -q '"name": "mimeograph"' "$TARGET/package.json" \
  && if git -C "$TARGET" rev-parse --verify -q HEAD >/dev/null 2>&1; then echo "refused: $TARGET already has commits, so nothing was deleted: ask the human" >&2; false; fi \
  && cd "$TARGET" \
  && cp templates/typescript/.github/workflows/ci.yml .github/workflows/ci.yml \
  && rm -f INSTALL.md docs/assets/logo-mark.svg docs/assets/logo-wordmark.svg docs/assets/orchestration-stack.svg docs/assets/gate-pipeline.svg docs/assets/adoption-ratchet.svg .github/CODEOWNERS \
  && if [ -d docs/assets ]; then rmdir docs/assets; fi \
  && rm -f .github/workflows/release.yml CHANGELOG.md CONTRIBUTING.md SECURITY.md .github/PULL_REQUEST_TEMPLATE.md \
  && rm -rf cli templates rules tools \
  && rm -f *.yml \
  && rm -rf tests/adoption-* tests/fixtures \
  && rm -f tests/docs-consistency.test.ts tests/go-predeclared.test.ts tests/go-template.test.ts tests/install-doc.test.ts tests/prova-vermelho.test.ts tests/python-template.test.ts tests/release-pack.test.ts tests/rust-docs.test.ts tests/rust-template.test.ts \
  && echo step5-ok
```

It must print `step5-ok`. If it does not, stop and tell the human what the output says; do not run anything else in this step, including the `README.md` replacement. Before the first change, an error message names the missing variable, a `refused: ... already has commits` message means `$TARGET` has commits and the human must choose another directory, a `cp` error naming `templates/typescript/.github/workflows/ci.yml` means that copy does not have the replacement workflow (for example an older tag or branch), and no output at all means `$TARGET/package.json` is missing or is not the Mimeograph root template. After the first change, an error leaves the target partially changed. If `rmdir docs/assets` fails because the folder is not empty, show the extra files to the human, move them out of `$TARGET/docs/assets` without deleting them, and run the same block again in the same `$TARGET`.

The new project keeps `LICENSE`, `.github/workflows/`, `AGENTS.md`, `docs/features/`, `docs/limits.md`, `docs/adoption.md`, the example features and the cage probes under `tests/`. Step 5 replaces `.github/workflows/ci.yml` with the new project's workflow and removes Mimeograph's `.github/workflows/release.yml`, `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md` and `.github/PULL_REQUEST_TEMPLATE.md`. The `mimeograph` binary comes from `PATH`; nothing from the Mimeograph implementation (`cli/`, `rules/`, `tools/`, `templates/`) is copied into the new project. `.github/CODEOWNERS` is template-only because it names Mimeograph's maintainer; create your own for the new project. Do not edit `.github/workflows/ci.yml` after step 5 (hard rule 4).

Then replace `$TARGET/README.md` with this text (use `$NAME`):

```md
# <name>

Built on the Mimeograph cage. Run `pnpm check` before every commit; CI runs the same command. Rules for agents are in [AGENTS.md](./AGENTS.md).
```

**Skip replacing `README.md` if** its first line is already `# $NAME`.

Check:

```sh
cd "${TARGET:?TARGET is not set}" && test ! -e INSTALL.md && test ! -e .github/CODEOWNERS && test ! -e .github/workflows/release.yml && test ! -e CHANGELOG.md && test ! -e CONTRIBUTING.md && test ! -e SECURITY.md && test ! -e .github/PULL_REQUEST_TEMPLATE.md && test ! -d docs/assets && test ! -e cli && test ! -e templates && test ! -e rules && test ! -e tools && test -z "$(find . -maxdepth 1 -name '*.yml' -print -quit)" && test -f .github/workflows/ci.yml && grep -q 'mimeograph-0.2.0-x86_64-unknown-linux-gnu.tar.gz' .github/workflows/ci.yml && ! grep -q 'cli/' .github/workflows/ci.yml && head -1 README.md
```

The last command must print `# ` followed by the project name.

## Step 6. Rename the project

This step refuses to run when `TARGET` or `NAME` is not set, when `$TARGET` is not the copied template, or when `$TARGET` already has commits, so that no file is edited in the wrong folder. Run the guard first:

```sh
: "${TARGET:?TARGET is not set: do not run this step, ask the human}" "${NAME:?NAME is not set: do not run this step, ask the human}" \
  && test -f "$TARGET/package.json" \
  && grep -q '"name": "mimeograph"' "$TARGET/package.json" \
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

This downloads the project's npm packages and does not install Mimeograph itself: the `mimeograph` binary is already on `PATH`. Re-running is safe.

Check: the command exits 0 and `test -d node_modules` succeeds.

## Step 8. Run the gate

```sh
cd "$TARGET"
pnpm check
```

Check: exit code 0. This is the definition of done. `pnpm ast` runs `mimeograph scan` with the `typescript` pack.

If it fails:

- At the Prettier step only: run `pnpm format`, then `pnpm check` again.
- Anything else: do not edit `rules/`, `tests/` or the tool configs to make it pass, and do not delete or weaken a test. Stop and show the human the failing step and its output.

## Step 9. Report to the human

Send a short message, in the human's language, with these lines filled in. Translate the labels (`project name`, `pnpm check`, `mimeograph`, `git`, `CI`, `license`, `examples`, `needs you`) and the sentences, not the commands, file names, URLs or variable names:

```text
Mimeograph installed in <TARGET>.
- project name: <NAME>
- mimeograph: <version> on PATH
- pnpm check: green (exit 0)
- git: initialized on main, nothing staged, nothing committed, nothing pushed, no remote
- CI: .github/workflows/ci.yml replaced with the new project workflow. It runs on ubuntu-latest for pushes to main and pull requests, verifies and installs the Mimeograph 0.2.0 Linux binary from the v0.2.0 release, then runs `pnpm check`
- license: LICENSE kept as copied (MIT, copyright 2026 seatrunk); decide if your project needs a different one
- examples: src/features/example-a and example-b and docs/features/example-flow.md kept; delete them when you have your first real feature
- needs you: create your own .github/CODEOWNERS and protect main, first commit, remote, push
```

Add any step you skipped and why. Then stop.

## Path B. Existing repository

Adoption mode uses the native `mimeograph` binary: the rules and suppression checks embedded in the binary apply in full to new and changed files, the violations that already exist are recorded in a committed `adoption/baseline.json`, and that baseline can only shrink. Design: `docs/adoption.md` in this repository. It does not install the template's Prettier, Oxlint, tsconfig, knip or Vitest setup; the repository keeps its own tooling. Each pack's rules and suppression check run on its examined files across the repository, with the file scopes documented in `docs/adoption.md`; `sourceRoot` limits only the boundary and symlink checks. Do not copy the cage into the repository: there is no rule directory, tool directory or external rule configuration to add, and Python, Go and Rust repositories do not get a `package.json`.

These rules are added to the hard rules above, for path B only:

- Never edit, reformat or "fix" a source file that already exists, and never delete one. The baseline is there so that you do not have to.
- Never edit `adoption/baseline.json` by hand. Only `mimeograph init` creates it (or `pnpm adoption:init` on a TypeScript repository whose `package.json` has the script).
- Never add a suppression comment (`ast-grep-ignore` in TS/JS; `ast-grep-ignore`, `noqa`, `type: ignore`, `pyright:` or `# ty:` / `# ty: ignore` in Python; `ast-grep-ignore`, `nolint` or `lint:ignore` in Go; `ast-grep-ignore`, `#[allow(...)]`, `#![allow(...)]`, `#[expect(...)]` or `#![expect(...)]` in Rust): `mimeograph scan`, `mimeograph init` and `mimeograph update` refuse while one exists. Remove it (ask the human first when it already exists in source code) and fix the violation instead.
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
for p in adoption; do test ! -e "$TARGET/$p" || echo "exists:$p"; done
echo b1-done
```

It must end with `b1-done`. Any other line:

- `not-a-repo-root`: stop, change nothing, and tell the human that path B needs the directory to be the git repository root.
- `no-package-json`: allowed only when this is an existing Python repository (for example it has a tracked `pyproject.toml` or tracked Python source files), an existing Go repository (for example it has a tracked `go.mod` at the root or tracked Go source files) or an existing Rust repository (for example it has a tracked `Cargo.toml` at the root or tracked Rust source files). Continue with path B: on a Python repository step B3 makes `mimeograph.json` mandatory with `"packs": ["python"]`; on a Go repository step B3 makes it mandatory with `"packs": ["go"]`; on a Rust repository step B3 makes it mandatory with `"packs": ["rust"]`. Do not create a `package.json` for any of them. If it is none of those, stop, change nothing and tell the human that the repository is not supported yet (path B needs a Node project with `package.json`, or a Python, Go or Rust project, and the directory being the git root).
- `python-repo`: the repository has a tracked `pyproject.toml` at the root or tracked Python source files (`.py` or `.pyi`) outside `node_modules/` and `.venv/` at any level; untracked and ignored files are not counted. It is an existing Python repository even if it also has `package.json`: continue with path B, step B3 is mandatory and includes the `python` pack, and step B6 uses the Python probe.
- `go-repo`: the repository has a tracked `go.mod` at the root or tracked Go source files (`.go`) outside `node_modules/` at any level; untracked and ignored files are not counted. It is an existing Go repository even if it also has `package.json` or Python files: continue with path B, step B3 is mandatory and includes the `go` pack, and step B6 uses the Go probe. The `go` pack reads the module path from `go.mod` at the repository root; if `go.mod` or its `module` line is missing, `mimeograph scan` fails with a configuration error.
- `rust-repo`: the repository has a tracked `Cargo.toml` at the root or tracked Rust source files (`.rs`) outside `node_modules/` at any level and outside `target/` at the root; untracked and ignored files are not counted. It is an existing Rust repository even if it also has `package.json`, Python or Go files: continue with path B, step B3 is mandatory and includes the `rust` pack, and step B6 uses the Rust probe. `Cargo.toml` at the repository root must declare a single `[package]` with a non-empty `name` and no workspace; if it is missing or invalid, `mimeograph scan` fails with a `Cargo.toml:` configuration error.
- `no-commits`: this is a new project, not an existing one. Tell the human and go back to step 1 with path A.
- `dirty-tree`: stop and ask the human to commit or stash their work. Do not do it for them.
- `no-src-root`: explain to the human that `$TARGET/src` is not a directory: the catch, boundary, import, escape and `useEffect` rules apply under the source root, which defaults to `src/` at the repository root. Ask the human "Em que pasta fica o código-fonte?"; if the answer is another existing directory, do not move files and continue to B3. On a Go repository, the answer is the folder that contains `features/` and `shared/` (for example `internal`). If the human moves the code into `src/` and commits, run step B1 again; do not move files for them.
- `exists:adoption`: if `adoption/baseline.json` and `mimeograph.json` both exist, this is a previous run of this guide: skip B3 and continue at B4 (each later step has a **Skip if**). Otherwise `adoption/` belongs to the repository: stop and ask the human.

### Step B2. Create a branch

**Skip if** `git -C "$TARGET" branch --show-current` already prints `chore/mimeograph-adoption`.

```sh
: "${TARGET:?TARGET is not set: ask the human}" \
  && if [ -e "$TARGET/mimeograph.json" ]; then echo "refused: $TARGET/mimeograph.json already exists: ask the human before touching it" >&2; false; fi \
  && git -C "$TARGET" switch -c chore/mimeograph-adoption
```

If it prints `refused: ... already exists`, stop and ask the human: a `mimeograph.json` from before the adoption is not overwritten. If the branch name is taken, stop and ask the human for another name.

Check: `git -C "$TARGET" branch --show-current` prints the new branch name.

### Step B3. Configure `mimeograph.json`

**Skip if** `$TARGET/mimeograph.json` already exists, or the repository is not a Python, Go or Rust repository and the code lives in `$TARGET/src` and `$TARGET/package.json` exists. When step B1 printed `no-package-json`, `python-repo`, `go-repo` or `rust-repo` (a Python, Go or Rust repository), `mimeograph.json` is mandatory even when the code lives in `src/` and `package.json` already exists, and it must select `"packs": ["python"]` on a Python repository, `"packs": ["go"]` on a Go repository or `"packs": ["rust"]` on a Rust repository; you must not skip this step on a Python, Go or Rust repository.

Only do this step when step B1 printed `no-src-root`, `no-package-json`, `python-repo`, `go-repo` or `rust-repo`, or the human says the code is not under `src/`. If the code is not under `src/`, ask the human: "Em que pasta fica o código-fonte?" Use the folder they name as `SOURCE_ROOT`, or `src` when the code is already under `src`: a single relative POSIX path that exists as a directory at the repository root, without `..`, a leading or trailing slash, and not a symlink. Create `$TARGET/mimeograph.json` with that folder as `sourceRoot`:

```json
{
  "version": 1,
  "sourceRoot": "lib",
  "packs": ["typescript"]
}
```

Replace `lib` with the answer. Every Python repository must keep `"python"` in `packs`: replace `["typescript"]` with `["python"]` for a Python-only repository, or use `"packs": ["typescript", "python"]` when the repository also has TypeScript code (`tsconfig.json` or `.ts`/`.tsx` files); `"packs": ["python"]` is mandatory, not optional, even when `package.json` exists. Every Go repository must keep `"go"` in `packs`: use `"packs": ["go"]` for a Go-only repository, or include `"go"` with the other packs the repository needs (for example `["typescript", "go"]` or `["python", "go"]`); `"packs": ["go"]` is mandatory, not optional, even when `package.json` exists. On a Go repository, `sourceRoot` is the folder that contains `features/` and `shared/` (for example `internal` for `internal/features/...` and `internal/shared/...`); it limits only the boundary and symlink checks. The Go YAML rules and suppression check still run on the examined `.go` files across the repository (for example `cmd/`), so those files remain subject to the ratchet; `go.mod` must exist at the repository root. Every Rust repository must keep `"rust"` in `packs`: use `"packs": ["rust"]` for a Rust-only repository, or include `"rust"` with the other packs the repository needs (for example `"packs": ["typescript", "rust"]` or `"packs": ["python", "rust"]`); `"packs": ["rust"]` is mandatory, not optional, even when the code lives in `src/` and `package.json` already exists. On a Rust repository, `Cargo.toml` must exist at the repository root with a single `[package]` and a non-empty `name`, and no workspace; `sourceRoot` delimits the feature boundary and symlink checks (default `src`, as in `src/lib.rs`, `src/main.rs`, `src/features/...` and `src/shared/...`). The Rust YAML rules and suppression checks scan `.rs` files across the repository excluding `node_modules/` at any level and `target/` at the root; in a git repository they read `git ls-files -co --exclude-standard`, which preserves tracked files even when they are listed in `.gitignore`. Do not change any other file in this step. If the repository uses `#features/*` or `#shared/*` imports, tell the human those aliases in `package.json` must point at the configured folder (for example `"#features/*": "./lib/features/*/index.ts"` and `"#shared/*": "./lib/shared/*"`); do not edit `package.json` for them without asking the human first.

Check:

```sh
cd "${TARGET:?TARGET is not set}" && if [ ! -f mimeograph.json ]; then echo defaults; elif command -v node >/dev/null 2>&1; then node -p "const c = JSON.parse(require('node:fs').readFileSync('mimeograph.json', 'utf8')); [c.version, c.sourceRoot, c.packs.join(',')].join('\n')"; elif command -v python3 >/dev/null 2>&1; then python3 -c "import json; c = json.load(open('mimeograph.json', encoding='utf-8')); print('\n'.join([str(c['version']), c['sourceRoot'], ','.join(c['packs'])]))"; else cat mimeograph.json; fi
```

On a repository with no `mimeograph.json` it prints `defaults`. On a Python, Go or Rust repository it prints `1`, the configured source root and the pack list with the required pack. Without `node` or `python3` the check prints the raw `mimeograph.json`; confirm that `version` is `1`, `sourceRoot` is the configured folder and `packs` includes the required pack.

### Step B4. Add the scripts to `package.json` on TypeScript repositories

**Skip if** there is no `$TARGET/package.json`, or `ast`, `adoption:init` and `adoption:update` already have these values and `check`, when present, contains `pnpm ast`.

Only do this step when the repository has a `package.json` (a TypeScript or JavaScript project). Do not create or edit `package.json` in a Python, Go or Rust repository; on those repositories use `mimeograph scan`, `mimeograph init` and `mimeograph update` directly. No dependency is added, no lockfile is changed and no external rule configuration is needed: the `mimeograph` binary is already on `PATH`.

This edits a file that existed before you started, so ask the human first. Show them exactly this list and wait for a yes:

1. Add the missing scripts from the block below to `package.json`, and nothing else in it. If any of the names `ast`, `adoption:init` or `adoption:update` already exists with a different value, stop and ask.
2. `check`: if there is no `check` script, add `"check": "pnpm ast"`. If there is one, append ` && pnpm ast` to its value. Do not add a rule-test script: the rule suites run in `cargo test` in the Mimeograph repository, not in this project.

```json
"ast": "mimeograph scan",
"adoption:init": "mimeograph init",
"adoption:update": "mimeograph update"
```

Then edit `package.json` by hand to add the missing scripts and the `check` change, keeping its existing formatting and key order, and touching no other line.

Check:

```sh
cd "${TARGET:?TARGET is not set}" && if [ ! -f package.json ]; then echo no-package-json; else node -p "const s = require('./package.json').scripts; ['ast', 'adoption:init', 'adoption:update', 'check'].map((k) => k + ' = ' + s[k]).join('\n')"; fi
git -C "$TARGET" status --porcelain
```

On a Python, Go or Rust repository the first prints `no-package-json`. On a TypeScript repository the four scripts print and the second lists only `mimeograph.json` (if step B3 created it) and `package.json` (if edited). Anything else, stop and tell the human.

### Step B5. Record the baseline

**Skip if** `$TARGET/adoption/baseline.json` exists.

```sh
cd "$TARGET" && mimeograph init
```

It prints `wrote adoption/baseline.json: N violation(s) in K file(s)`. Do not edit or "improve" the result, and do not fix any of the listed violations. If it refuses because a file has a suppression comment such as `ast-grep-ignore`, `# ty: ignore` in Python or a Rust attribute such as `#[allow(...)]` or `#[expect(...)]`, remove that suppression and fix the violation, then run step B5 again; suppressions are never recorded in the baseline. On a Rust repository, `mimeograph init` also refuses without writing `adoption/baseline.json` while an existing `.rs` file has a suppression such as `ast-grep-ignore`, `#[allow(...)]` or `#[expect(...)]` (including `#![allow(...)]`, `#![expect(...)]` and nested attributes). The refusal message inherited from the core says `remove the ast-grep-ignore comment and fix the rule violation.` even when the trigger is a Rust attribute such as `#[allow(...)]` or `#[expect(...)]` or a Python `# ty: ignore`; that wording is inherited from the core and still cites `ast-grep-ignore`. Do not edit the source file to remove the suppression: stop, show the human the file and the message, and ask for authorization before changing source code; never remove or add a suppression without the human's OK. `mimeograph init` writes no baseline while a suppression exists.

Check:

```sh
cd "${TARGET:?TARGET is not set}" && mimeograph scan
```

`mimeograph scan` must print `adoption: ok` and exit 0. If it fails with a message that names `ADOPTION_BASE`, the default branch of this repository is not `main`, `master` or `origin/HEAD`: ask the human which branch the changes will merge into, run `ADOPTION_BASE=<that branch> mimeograph scan` for this run only, remember the branch the human gave you for steps B6 and B7, and put the variable in your report (CI will need it too). For any other failure, stop and show the human the command and its output.

### Step B6. Prove that the cage is on

A new file with a comment must fail, and the repository's old violations must not. If step B5 needed `ADOPTION_BASE=<branch>`, put the same `ADOPTION_BASE=<branch>` in front of every `mimeograph scan` below; without it the commands fail with exit 2 because the base is unknown. Use only the branch the human gave you in step B5.

If `mimeograph.json` selects the `go` pack (a Go repository, with or without `package.json`), use the Go probe:

```sh
cd "${TARGET:?TARGET is not set}" && printf 'package probe\n\n// probe\n' > mimeograph-probe.go && mimeograph scan; echo "exit=$?"
```

It must print a line starting `STRICT mimeograph-probe.go: go-no-comments x1` and `exit=1`. Then remove the probe, which you created a moment ago, and confirm the gate is green again:

```sh
cd "${TARGET:?TARGET is not set}" && rm -f mimeograph-probe.go && test ! -e mimeograph-probe.go && mimeograph scan
```

If `mimeograph.json` selects the `python` pack (any Python repository, with or without `package.json`), use the Python probe:

```sh
cd "${TARGET:?TARGET is not set}" && printf '# probe\nx = 1\n' > mimeograph-probe.py && mimeograph scan; echo "exit=$?"
```

It must print a line starting `STRICT mimeograph-probe.py: py-no-comments x1` and `exit=1`. Then remove the probe, which you created a moment ago, and confirm the gate is green again:

```sh
cd "${TARGET:?TARGET is not set}" && rm -f mimeograph-probe.py && test ! -e mimeograph-probe.py && mimeograph scan
```

If `mimeograph.json` selects the `rust` pack (any Rust repository, with or without `package.json`; this includes a mixed repository such as `["typescript", "rust"]`), use the Rust probe. The Rust pack scans `.rs` files across the repository excluding `node_modules/` at any level and `target/` at the root; `sourceRoot` delimits feature boundaries and symlinks; in Git, `git ls-files -co --exclude-standard` preserves tracked files even when they are listed in `.gitignore`. First refuse if `mimeograph-probe.rs` already exists or is ignored by `.gitignore`; do not overwrite an existing file or write a probe the scan ignores:

```sh
cd "${TARGET:?TARGET is not set}" \
  && if [ -e mimeograph-probe.rs ] || git check-ignore -q -- mimeograph-probe.rs; then echo "refused: mimeograph-probe.rs already exists or is ignored by .gitignore: ask the human" >&2; false; fi \
  && echo probe-path-ok
```

It must print `probe-path-ok`. Then write the probe and run the scan:

```sh
cd "${TARGET:?TARGET is not set}" && printf 'pub fn probe() {}\n// probe\n' > mimeograph-probe.rs && mimeograph scan; echo "exit=$?"
```

It must print a line starting `STRICT mimeograph-probe.rs: rs-no-comments x1` and `exit=1`. Then remove the probe, which you created a moment ago, and confirm the gate is green again:

```sh
cd "${TARGET:?TARGET is not set}" && rm -f mimeograph-probe.rs && test ! -e mimeograph-probe.rs && mimeograph scan
```

For any other repository, use the TypeScript probe:

```sh
cd "${TARGET:?TARGET is not set}" && printf '// probe\nexport const probe = 1;\n' > mimeograph-probe.ts && mimeograph scan; echo "exit=$?"
```

It must print a line starting `STRICT mimeograph-probe.ts: no-comments x1` and `exit=1`. Then remove the probe, which you created a moment ago, and confirm the gate is green again:

```sh
cd "${TARGET:?TARGET is not set}" && rm -f mimeograph-probe.ts && test ! -e mimeograph-probe.ts && mimeograph scan
```

In all cases the second `mimeograph scan` must print `adoption: ok`. If the probe did not fail, stop and show the human the output; do not continue.

### Step B7. Run the repository's own checks and report

If the repository had a `check` script before step B4, it still runs the repository's own checks first. Run it and report the result, without fixing anything. On a TypeScript repository run:

```sh
cd "${TARGET:?TARGET is not set}" && pnpm check
```

If step B5 needed `ADOPTION_BASE=<branch>`, run it as `ADOPTION_BASE=<branch> pnpm check`, with the branch the human gave you in step B5. On a Python, Go or Rust repository run the repository's own native gate (for example Ruff and pytest, `go test`, or Cargo tests) instead; do not create a `package.json` or install `pnpm`.

If it fails, say whether the failing step is one of the repository's own (it was probably failing before) or complains about files added by this guide (`mimeograph.json` or `adoption/baseline.json`): in the second case the human decides how to handle it. Do not edit the repository's tool configuration.

Then get the numbers for the report:

```sh
cd "${TARGET:?TARGET is not set}" && node -p "const v = require('./adoption/baseline.json').violations; const t = {}; for (const f of Object.values(v)) for (const [r, n] of Object.entries(f)) t[r] = (t[r] || 0) + n; Object.entries(t).map(([r, n]) => r + ': ' + n).join('\n')"
```

On a Python, Go or Rust repository without Node, read `adoption/baseline.json` with `python3` instead and sum the same rule counts.

Send a short message, in the human's language, with these lines filled in. Translate the labels and the sentences, not the commands, file names, URLs or variable names:

```text
Mimeograph adopted in <TARGET> on branch chore/mimeograph-adoption.
- baseline: <N> existing violations in <K> files recorded in adoption/baseline.json (<per-rule counts>). They are allowed only in files you do not touch, and the baseline can only shrink
- strict: any new or changed file must pass every rule; mimeograph scan fails it otherwise
- mimeograph scan: ok (exit 0); the probe with a comment in a new file failed as STRICT and was removed
- your own checks: <repository gate result, or "no check script before">
- git: nothing staged, nothing committed, nothing pushed, no remote
- changed: new adoption/baseline.json, mimeograph.json (if step B3 created it); edited package.json (TypeScript only, if step B4 added scripts)
- CI: not touched. It needs actions/checkout with fetch-depth: 0, the mimeograph binary on PATH and mimeograph scan (or pnpm ast on a TypeScript repository)
- needs you: review the diff, commit on the branch, open the PR, change CI, protect mimeograph.json, adoption/baseline.json and the CI workflow with CODEOWNERS and branch protection
```

Add any step you skipped and why. Then stop. To clean a legacy file later: fix it, run `mimeograph update`, commit both.

## Path C. New Python project

Assembles a new Python project from `templates/python/` only. Prerequisites: `git`, the `mimeograph` binary on `PATH`, and `uv` with Python 3.13. Path C does not need Node, `pnpm` or `package.json`, and does not copy `rules/`, `tools/` or any external rule configuration. The Python template runs Ruff, `ty 1.5.0` via `uv`, pytest and `mimeograph scan`; the project lives under `src/`, the default source root. `pyproject.toml` and `mimeograph.json` are the markers for a previous run.

The hard rules above apply. Before overwriting or deleting any file that existed before you started, ask the human "May I overwrite <path>?" Before touching `.github/workflows/ci.yml`, adding files under `.github/` or changing any CI setting, ask the human "May I touch CI?" Before running `git push` or creating a remote repository, ask the human "May I push?". Without a yes to any of them, stop and change nothing. Do not add CI files for the new project unless the human asks.

### Step C1. Check the tools and choose the directory

Run `git --version`, `mimeograph --version` and `uv --version`. Path C does not use Node, `pnpm` or `package.json`: do not check or install them. If `git`, `mimeograph` or `uv` is missing, stop and ask the human how they want it installed (hard rule 2).

Ask the human for the **project name** (`NAME`, lowercase letters, digits and hyphens starting with a letter: `printf '%s' "$NAME" | grep -Eq '^[a-z][a-z0-9-]*$'`) and the target directory (`TARGET`, default `./$NAME`). Check it:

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

- `ok-empty` or `ok-git-only`: continue with step C2.
- `dotgit-not-a-directory` or `dotgit-empty`: stop, change nothing, tell the human what `.git` is and ask for another directory.
- `not-empty` and it is a previous run of this guide (`$TARGET/pyproject.toml` and `$TARGET/mimeograph.json` exist and `git -C "$TARGET" rev-parse --verify -q HEAD` fails): continue with step C2, whose **Skip if** skips the copy, and then step C3.
- `not-empty` otherwise: stop and ask the human before overwriting anything.

Check: `git`, `mimeograph` and `uv` print versions and the target check prints `ok-empty`, `ok-git-only`, or `not-empty` with the previous-run markers `$TARGET/pyproject.toml` and `$TARGET/mimeograph.json` and no commits.

### Step C2. Copy the Python template

**Skip if** `$TARGET/pyproject.toml` and `$TARGET/mimeograph.json` already exist from a previous run of this step.

This copies only the contents of `templates/python/` to the root of the new project. It does not copy `templates/`, `rules/`, `tools/` or any other example into the new project, and it does not create `package.json`, `pnpm-workspace.yaml` or any Node file.

```sh
: "${TARGET:?TARGET is not set: ask the human}" \
  && if [ -e "$TARGET/.git" ] && git -C "$TARGET" rev-parse --verify -q HEAD >/dev/null 2>&1; then echo "refused: $TARGET already has commits: ask the human before overwriting files" >&2; false; fi \
  && if [ -e "$TARGET/mimeograph.json" ] || [ -e "$TARGET/pyproject.toml" ]; then echo "refused: $TARGET already has mimeograph.json or pyproject.toml: ask the human before overwriting files" >&2; false; fi \
  && if [ -e "$TARGET" ] && [ -n "$(ls -A "$TARGET")" ] && [ "$(ls -A "$TARGET")" != ".git" ]; then echo "refused: $TARGET is not empty: ask the human before overwriting files" >&2; false; fi \
  && mkdir -p "$TARGET" \
  && if ! git -C "$TARGET" rev-parse --show-toplevel >/dev/null 2>&1; then git init -b main "$TARGET"; fi \
  && test "$(git -C "$TARGET" rev-parse --show-toplevel)" = "$(cd "$TARGET" && pwd -P)" \
  && git -C "$TARGET" fetch --depth 1 https://github.com/seatrunk/mimeograph.git HEAD \
  && STAGE="$(mktemp -d)" \
  && git -C "$TARGET" archive FETCH_HEAD templates/python | tar -x -C "$STAGE" \
  && cp -R "$STAGE/templates/python/." "$TARGET/" \
  && rm -rf "$STAGE" \
  && echo copy-ok
```

Use the branch or tag the human names in place of `HEAD`; otherwise take the default branch. If `git fetch` fails because the repository is private or you have no access, stop and tell the human; do not ask for tokens (hard rule 3). If the target already belongs to a different repository root, stop and ask the human. Do not rename `pyproject.toml`, `uv.lock` or `src/app`: their Python package name stays `app`. The template ships `ty==1.5.0` in its dev dependency group.

Check:

```sh
test -f "$TARGET/pyproject.toml" && test -f "$TARGET/mimeograph.json" && test ! -e "$TARGET/package.json" && test ! -e "$TARGET/pnpm-workspace.yaml" && test ! -e "$TARGET/templates" && test ! -e "$TARGET/rules" && test ! -e "$TARGET/tools" && test -z "$(git -C "$TARGET" diff --cached --name-only)" && echo ok
```

It must print `ok`: the template files are at the root with `pyproject.toml` and `mimeograph.json`, the Node and cage paths are absent, and nothing is staged.

### Step C3. Install dependencies and run the gate

```sh
cd "${TARGET:?TARGET is not set}"
uv sync --frozen
uv run ruff check && uv run ruff format --check && mimeograph scan && uv run ty check --error-on-warning && uv run pytest
```

`uv sync --frozen` installs Python 3.13 and the dev tools from `uv.lock` into `.venv`, including `ty 1.5.0` and pytest; it does not install Pyright or any Node package. The chained command runs Ruff lint, Ruff format check, the Mimeograph scan with the `python` pack, `ty check --error-on-warning`, and pytest. Re-running is safe.

Check: both commands exit 0. This is the definition of done. If the gate fails only at the Ruff format check, run `uv run ruff format`, then run the gate again. For any other failure, stop and show the human the failing step and its output; do not weaken a rule or a test.

### Step C4. Report to the human

Send a short message, in the human's language, with these lines filled in:

```text
Mimeograph Python project installed in <TARGET>.
- project name: <NAME>
- native gate: green (exit 0)
- git: initialized on main, nothing staged, nothing committed, nothing pushed, no remote
- CI: not created or touched
- examples: src/app/features/example_a, example_b and tests/test_example_a.py, test_example_b.py kept; replace them when you have your first real feature
- needs you: license, first commit, remote, CI, push
```

Add any step you skipped and why. Then stop.

## Path D. New Go project

Assembles a new Go project from `templates/go/` only. Prerequisites: `git`, the `mimeograph` binary on `PATH`, and Go 1.27 or newer. Path D does not need Node, `pnpm` or `package.json`, and does not copy `rules/`, `tools/` or any external rule configuration. The code lives under `internal/`, the source root. `go.mod` and `mimeograph.json` are the markers for a previous run.

The hard rules above apply. Before overwriting or deleting any file that existed before you started, ask the human "May I overwrite <path>?" Before touching `.github/workflows/ci.yml`, adding files under `.github/` or changing any CI setting, ask the human "May I touch CI?" Before running `git push` or creating a remote repository, ask the human "May I push?". Without a yes to any of them, stop and change nothing. Do not add CI files for the new project unless the human asks.

### Step D1. Check the tools and choose the directory

Run `git --version`, `mimeograph --version` and `go version`. Path D does not use Node, `pnpm` or `package.json`: do not check or install them. If `git`, `mimeograph` or Go 1.27 or newer is missing, stop and ask the human how they want it installed (hard rule 2).

Ask the human for the **project name** (`NAME`, lowercase letters, digits and hyphens starting with a letter: `printf '%s' "$NAME" | grep -Eq '^[a-z][a-z0-9-]*$'`) and the target directory (`TARGET`, default `./$NAME`). Check it:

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

- `ok-empty` or `ok-git-only`: continue with step D2.
- `dotgit-not-a-directory` or `dotgit-empty`: stop, change nothing, tell the human what `.git` is and ask for another directory.
- `not-empty` and it is a previous run of this guide (`$TARGET/go.mod` and `$TARGET/mimeograph.json` exist and `git -C "$TARGET" rev-parse --verify -q HEAD` fails): continue with step D2, whose **Skip if** skips the copy, and then step D3.
- `not-empty` otherwise: stop and ask the human before overwriting anything.

Check: `git`, `mimeograph` and `go` print versions, `go version` reports Go 1.27 or newer, and the target check prints `ok-empty`, `ok-git-only`, or `not-empty` with the previous-run markers `$TARGET/go.mod` and `$TARGET/mimeograph.json` and no commits.

### Step D2. Copy the Go template

**Skip if** `$TARGET/go.mod` and `$TARGET/mimeograph.json` already exist from a previous run of this step.

This copies only the contents of `templates/go/` to the root of the new project. It does not copy `templates/`, `rules/`, `tools/` or any other example into the new project, and it does not create `package.json`, `pnpm-workspace.yaml` or any Node file.

```sh
: "${TARGET:?TARGET is not set: ask the human}" \
  && if [ -e "$TARGET/.git" ] && git -C "$TARGET" rev-parse --verify -q HEAD >/dev/null 2>&1; then echo "refused: $TARGET already has commits: ask the human before overwriting files" >&2; false; fi \
  && if [ -e "$TARGET/mimeograph.json" ] || [ -e "$TARGET/go.mod" ]; then echo "refused: $TARGET already has mimeograph.json or go.mod: ask the human before overwriting files" >&2; false; fi \
  && if [ -e "$TARGET" ] && [ -n "$(ls -A "$TARGET")" ] && [ "$(ls -A "$TARGET")" != ".git" ]; then echo "refused: $TARGET is not empty: ask the human before overwriting files" >&2; false; fi \
  && mkdir -p "$TARGET" \
  && if ! git -C "$TARGET" rev-parse --show-toplevel >/dev/null 2>&1; then git init -b main "$TARGET"; fi \
  && test "$(git -C "$TARGET" rev-parse --show-toplevel)" = "$(cd "$TARGET" && pwd -P)" \
  && git -C "$TARGET" fetch --depth 1 https://github.com/seatrunk/mimeograph.git HEAD \
  && STAGE="$(mktemp -d)" \
  && git -C "$TARGET" archive FETCH_HEAD templates/go | tar -x -C "$STAGE" \
  && cp -R "$STAGE/templates/go/." "$TARGET/" \
  && rm -rf "$STAGE" \
  && echo copy-ok
```

Use the branch or tag the human names in place of `HEAD`; otherwise take the default branch. If `git fetch` fails because the repository is private or you have no access, stop and tell the human; do not ask for tokens (hard rule 3). If the target already belongs to a different repository root, stop and ask the human. Do not rename `go.mod` or the `app` module: the module path stays `app`.

Check:

```sh
test -f "$TARGET/go.mod" && test -f "$TARGET/mimeograph.json" && test ! -e "$TARGET/package.json" && test ! -e "$TARGET/pnpm-workspace.yaml" && test ! -e "$TARGET/templates" && test ! -e "$TARGET/rules" && test ! -e "$TARGET/tools" && test -z "$(git -C "$TARGET" diff --cached --name-only)" && echo ok
```

It must print `ok`: the template files are at the root with `go.mod` and `mimeograph.json`, the Node and cage paths are absent, and nothing is staged.

### Step D3. Install dependencies and run the gate

```sh
cd "${TARGET:?TARGET is not set}"
go mod download
test -z "$(gofmt -l .)" && go vet ./... && go tool golangci-lint run && mimeograph scan && go test -race ./...
```

`go mod download` downloads the Go modules pinned in `go.mod` and `go.sum`, including the `golangci-lint` tool. The chained command runs the gofmt format check, `go vet`, golangci-lint, the Mimeograph scan with the `go` pack, and `go test -race`. Re-running is safe.

Check: both commands exit 0. This is the definition of done. If the gate fails only at the gofmt format check, run `gofmt -w .`, then run the gate again. For any other failure, stop and show the human the failing step and its output; do not weaken a rule or a test.

### Step D4. Report to the human

Send a short message, in the human's language, with these lines filled in:

```text
Mimeograph Go project installed in <TARGET>.
- project name: <NAME>
- native gate: green (exit 0)
- git: initialized on main, nothing staged, nothing committed, nothing pushed, no remote
- CI: not created or touched
- examples: internal/features/examplea, exampleb and internal/shared/text kept; replace them when you have your first real feature
- needs you: license, first commit, remote, CI, push
```

Add any step you skipped and why. Then stop.

## Path E. New Rust project

Assembles a new Rust project from `templates/rust/` only. Prerequisites: `git`, the `mimeograph` binary on `PATH`, `python3` to validate the `cargo metadata` JSON without Node, and `rustup` with Rust `1.99.1` including `rustfmt` and `clippy`. Path E does not need Node, `pnpm` or `package.json`, and does not copy `rules/`, `tools/` or any external rule configuration. The code lives under `src/`, the default source root. `mimeograph.json` selects the `rust` pack from the `mimeograph` binary. `Cargo.toml` and `mimeograph.json` are the markers for a previous run.

The hard rules above apply. Before overwriting or deleting any file that existed before you started, ask the human "May I overwrite <path>?" Before touching `.github/workflows/ci.yml`, adding files under `.github/` or changing any CI setting, ask the human "May I touch CI?" Before running `git push` or creating a remote repository, ask the human "May I push?". Without a yes to any of them, stop and change nothing. Do not add CI files for the new project unless the human asks.

### Step E1. Check the tools and choose the directory

Run these checks. Path E does not use Node, `pnpm` or `package.json`:

```sh
git --version
mimeograph --version
python3 --version
rustup --version
rustc --version
cargo fmt --version
cargo clippy --version
```

Check: every command prints a version, `python3 --version` prints Python 3, `rustc --version` contains `1.99.1`, and `mimeograph --version` prints a version. If anything is missing or a version differs, stop and ask the human how they want it installed (hard rule 2).

Then ask the human for the target directory (`TARGET`, default `./mimeograph-rust` under the current directory) and check it:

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

- `ok-empty`: continue with step E2.
- `ok-git-only`: `$TARGET` holds only a valid git repository with no commits, which is what a previous attempt leaves when `git init` worked and `git fetch` failed. Continue with step E2.
- `dotgit-not-a-directory`: `.git` is a regular file or a symlink, as in a linked worktree or a submodule checkout that points at another repository. This is not a leftover of this guide. Stop, change nothing, tell the human what `.git` is, and ask for another directory.
- `dotgit-empty`: `.git` is an empty directory. `git init` never leaves that, so it is not a leftover of this guide. Stop, change nothing, tell the human, and ask whether to use another directory. Do not delete it yourself (hard rule 4).
- `not-empty` and it is a previous run of this guide: `$TARGET/Cargo.toml` and `$TARGET/mimeograph.json` exist and `$TARGET` has no commits (`git -C "$TARGET" rev-parse --verify -q HEAD` fails). Then continue with step E2, whose **Skip if** skips the copy, and then step E3. Otherwise stop and ask the human before overwriting anything.

Do not require `NAME`, `package.json`, `rules/` or any external rule configuration on Path E.

Check: step E1 prints versions for `git`, `mimeograph`, `python3`, `rustup`, `rustc`, `cargo fmt` and `cargo clippy`, `rustc` reports `1.99.1`, and the target check prints `ok-empty`, `ok-git-only`, or `not-empty` with the previous-run markers `$TARGET/Cargo.toml` and `$TARGET/mimeograph.json` and no commits.

### Step E2. Copy the Rust template

**Skip if** `$TARGET/Cargo.toml` and `$TARGET/mimeograph.json` already exist from a previous run of this step.

This copies only the contents of `templates/rust/` to the root of the new project. It does not copy `templates/`, `rules/`, `tools/`, `package.json` or `pnpm-workspace.yaml` into the new project, and it does not run Node.

```sh
: "${TARGET:?TARGET is not set: ask the human}" \
  && if [ -e "$TARGET/.git" ] && git -C "$TARGET" rev-parse --verify -q HEAD >/dev/null 2>&1; then echo "refused: $TARGET already has commits: ask the human before overwriting files" >&2; false; fi \
  && if [ -e "$TARGET/mimeograph.json" ] || [ -e "$TARGET/Cargo.toml" ]; then echo "refused: $TARGET already has mimeograph.json or Cargo.toml: ask the human before overwriting files" >&2; false; fi \
  && if [ -e "$TARGET" ] && [ -n "$(ls -A "$TARGET")" ] && [ "$(ls -A "$TARGET")" != ".git" ]; then echo "refused: $TARGET is not empty: ask the human before overwriting files" >&2; false; fi \
  && mkdir -p "$TARGET" \
  && if ! git -C "$TARGET" rev-parse --show-toplevel >/dev/null 2>&1; then git init -b main "$TARGET"; fi \
  && test "$(git -C "$TARGET" rev-parse --show-toplevel)" = "$(cd "$TARGET" && pwd -P)" \
  && git -C "$TARGET" fetch --depth 1 https://github.com/seatrunk/mimeograph.git HEAD \
  && STAGE="$(mktemp -d)" \
  && git -C "$TARGET" archive FETCH_HEAD templates/rust | tar -x -C "$STAGE" \
  && cp -R "$STAGE/templates/rust/." "$TARGET/" \
  && rm -rf "$STAGE" \
  && echo copy-ok
```

Use the branch or tag the human names in place of `HEAD`; otherwise take the default branch. If `git fetch` fails because the repository is private or you have no access, stop and tell the human; do not ask for tokens (hard rule 3). If the target already belongs to a different repository root, stop and ask the human. Do not rename `Cargo.toml`, `Cargo.lock`, `src/main.rs` or `tests/app.rs`: their Cargo package name stays `app` so the copied `Cargo.lock` stays valid with `--locked` on the first native gate. To rename the Cargo package later, change `name = "app"` in `Cargo.toml`, update the crate references that use `app` (for example `app::run()` in `src/main.rs` and `tests/app.rs`), and regenerate `Cargo.lock` with `cargo generate-lockfile` before running the gate again.

Check:

```sh
test -f "$TARGET/Cargo.toml" && test -f "$TARGET/mimeograph.json" && test ! -e "$TARGET/package.json" && test ! -e "$TARGET/pnpm-workspace.yaml" && test ! -e "$TARGET/templates" && test ! -e "$TARGET/rules" && test ! -e "$TARGET/tools" && test -z "$(git -C "$TARGET" diff --cached --name-only)" && echo ok
```

It must print `ok`: the template files are at the root with `Cargo.toml` and `mimeograph.json`, the Node and cage paths are absent, and nothing is staged.

### Step E3. Verify the metadata and run the native gate

Run the following checks in order, mirroring the `rust-template` job of `.github/workflows/ci.yml`. Do not skip or reorder a block: first the Rust toolchain version, then the locked Cargo metadata validated with `python3` without Node, then the full native gate without `pnpm`.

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
cargo metadata --offline --locked --format-version 1 | python3 -c '
import json
import os
import sys
metadata = json.load(sys.stdin)
if len(metadata["packages"]) != 1:
    raise SystemExit("expected exactly one package")
pkg = metadata["packages"][0]
if (
    pkg["name"] != "app"
    or pkg["edition"] != "2024"
    or pkg["rust_version"] != "1.99.1"
):
    raise SystemExit("unexpected package metadata")
if len(pkg["dependencies"]) != 0:
    raise SystemExit("expected zero dependencies")
def has_target(kind, relative_path):
    expected = os.path.abspath(os.path.join(os.getcwd(), relative_path))
    return any(
        kind in target["kind"]
        and isinstance(target.get("src_path"), str)
        and os.path.abspath(target["src_path"]) == expected
        for target in pkg["targets"]
    )
if (
    not has_target("lib", "src/lib.rs")
    or not has_target("bin", "src/main.rs")
    or not has_target("test", "tests/app.rs")
):
    raise SystemExit("missing Cargo targets")
'
```

Check: the metadata command exits 0 and validates one package named `app`, edition `2024`, `rust_version` `1.99.1`, zero dependencies, and the exact absolute target paths for `src/lib.rs`, `src/main.rs` and `tests/app.rs`. If it fails, stop and show the human the output.

```sh
cd "${TARGET:?TARGET is not set}"
cargo fmt --all -- --check && cargo clippy --all-targets --all-features --locked -- -D warnings && mimeograph scan && cargo test --all-targets --locked
```

`cargo fmt --all -- --check` checks formatting, `cargo clippy --all-targets --all-features --locked -- -D warnings` runs strict Clippy, `mimeograph scan` scans with the `rust` pack, and `cargo test --all-targets --locked` runs the test suite. Re-running is safe.

Check: all commands exit 0. This is the definition of done. If the gate fails only at the rustfmt format check, run `cargo fmt --all`, then run the gate again. For any other failure, stop and show the human the failing step and its output; do not weaken a rule or a test. Do not edit `.github/workflows/ci.yml`.

### Step E4. Report to the human

Send a short message, in the human's language, with these lines filled in:

```text
Mimeograph Rust project installed in <TARGET>.
- native gate: green (exit 0)
- git: initialized on main, nothing staged, nothing committed, nothing pushed, no remote
- CI: not created or touched
- examples: src/features/example_a, src/features/example_b and tests/app.rs kept; replace them when you have your first real feature
- needs you: license, first commit, remote, CI, push
```

Add any step you skipped and why. Then stop.

## Safety note for humans

What the agent will do:

- ask you for the project name and directory, and which path you want;
- download the Mimeograph repository with `git fetch`, use the verified release `mimeograph` binary or build it with Cargo from source, and for Path A install npm packages from the lockfile;
- create files only inside the directory you chose, run `git init` there, run the native language gate with `mimeograph scan` (or `pnpm check` on Path A and a TypeScript repository in Path B);
- tell you exactly what it did and what is left for you.

What the agent will not do:

- install anything globally, pipe a download into a shell, or ask for or touch tokens, passwords and `.env` files;
- write into a directory that already has files, or overwrite or delete anything that was there;
- change CI, set repository variables or settings, create a remote repository, commit or push;
- on an existing repository (path B), edit, reformat or delete any source file, commit, push, or touch CI; it only creates `mimeograph.json` and `adoption/baseline.json`, and edits `package.json` on a TypeScript repository after you approve the exact list in step B4, on a new branch;
- on Path C, Path D or Path E, create a `package.json`, install Node or `pnpm`, or copy rules and tooling into the new project;
- weaken a rule or a test to get the gate green.

If an agent does any of the second list, stop it.
