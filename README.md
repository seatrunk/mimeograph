<p align="center"><img src="docs/assets/logo-wordmark.svg" alt="Mimeograph" width="520"></p>

> Copy the cage, not the mistakes.

Mimeograph is a repository template: strict TypeScript on Node, no UI framework, and a mechanical cage that fails the build when a rule is broken. You copy the cage into a new project once, and every later change, human or coding agent, runs through the same gate.

## What the cage blocks

`pnpm check` runs, in order, and stops at the first failure:

- **Oxlint** (correctness, `no-explicit-any`, no shadowing, no import cycles).
- **ast-grep rules** in `rules/`:
  - any comment in TS/JS (except `/// <reference types|lib="..." />`);
  - a `catch` that swallows the error instead of rethrowing or returning it;
  - `useEffect` and friends outside `src/shared/effects/**`;
  - feature boundaries: imports through `#features/<name>` only, no `..` inside a feature, `src/shared` never imports a feature;
  - computed `import()` / `require()` specifiers, hex/unicode string escapes, and shadowing native error names, all of which hide text from the rules above;
  - the boundary and suppression checks: import specifiers under the source root cannot escape it, start with `/`, use a scheme other than `node:`, or contain a backslash; symlinks under the source root are rejected; suppression comments are rejected in TS/JS, Python and Go files.
- **ast-grep rule tests**, `tsc --noEmit` (strict), **knip** (orphan exports, files and dependencies), **Prettier** (format only) and **Vitest**, which includes attack probes that try to bypass the rules.

The rules and the docs that explain them are in [AGENTS.md](./AGENTS.md) and [docs/features](./docs/features/README.md).

## Quick start

With a coding agent: tell it _"go to https://github.com/seatrunk/mimeograph and follow INSTALL.md"_. The guide for agents is [INSTALL.md](./INSTALL.md); it asks before overwriting files, changing CI or pushing.

By hand (Node >= 24 and pnpm; the pnpm version is pinned in `packageManager`):

```sh
git clone https://github.com/seatrunk/mimeograph.git
cd mimeograph
pnpm install --frozen-lockfile
pnpm check
```

Delete `src/features/example-a`, `src/features/example-b` and `docs/features/example-flow.md` when you have your first real feature. Run `pnpm check` before every commit; CI runs the same command.

For a new Python project, use the template in [templates/python](./templates/python) and follow path C in [INSTALL.md](./INSTALL.md).

For a new Go project, use the template in [templates/go](./templates/go) and follow path D in [INSTALL.md](./INSTALL.md).

For a new Rust project, use the template in [templates/rust](./templates/rust) and follow Path E in [INSTALL.md](./INSTALL.md).

## Existing repositories

Adoption mode puts the ast-grep rules on a repository that already has code: new and changed files are held to the full rules, the violations already there are recorded in a committed `adoption/baseline.json`, and that baseline can only shrink. Tell the agent the same sentence and pick path B in [INSTALL.md](./INSTALL.md). The design is in [docs/adoption.md](./docs/adoption.md).

Language packs live in `tools/adoption/packs/` (the built-in packs are `typescript`, `python`, `go` and `rust`), and an optional `mimeograph.json` selects the source root and active packs.

## CI runner

`.github/workflows/ci.yml` runs on pushes to `main` and on pull requests, with read-only repository permissions. A new run on the same ref cancels the one in progress. It has one job, `check`, on `ubuntu-latest` with a 10-minute timeout. The job checks out the full history (`fetch-depth: 0`), installs the pnpm version from `packageManager`, sets up Node from `.nvmrc`, runs `pnpm install --frozen-lockfile` and then `pnpm check`.

## Limits

The cage is syntactic and covers what it lists, nothing more. See [docs/limits.md](./docs/limits.md) for what the rules declaredly do not catch.

## License

[MIT](./LICENSE), copyright 2026 seatrunk.
