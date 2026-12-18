# AGENTS.md (App)

## Commands

- `pnpm check`: full gate (Ruff lint, Ruff format check, adoption scan, Pyright strict, ast-grep rule tests, pytest). Fails on the first error.
- `pnpm ast`: adoption ratchet with the Python pack. `pnpm format`: applies Ruff formatting. `pnpm test`: pytest. `pnpm typecheck`: Pyright.

## Adoption mode

With `adoption/baseline.json`, `pnpm ast` accepts only the old violations already recorded in files you have not touched. A new or changed file is strict. The baseline only shrinks: run `pnpm adoption:update` after cleaning up a file, never edit the JSON by hand.

## Hard rules

- Zero comments in any Python file. Only a `#!` shebang on line 1 and the exact `# -*- coding: utf-8 -*-` on line 1 or 2 are accepted.
- Zero docstrings and no loose string statements; use a test or a clear name to document the behavior.
- No swallowed exceptions: catch a specific exception and propagate it with `raise` or `return e`. No bare `except:` and no `contextlib.suppress`.
- Dynamic loading only accepts `import importlib` without an alias and `importlib.import_module("name")` with one plain string literal. No `import runpy`, `import builtins`, `from importlib ...`, aliases, computed names, `__import__`, `exec`, `eval`, `compile`, or computed `getattr`/`setattr` on `importlib` or `builtins`.
- No `Any` in type annotations; use a concrete type or `object` and narrow it.
- Never bind a name that shadows a Python 3.13 built-in exception class.
- In non-raw strings accept only `\\`, `\'`, `\"`, `\n`, `\r`, `\t` and a line continuation; replace any other escape.
- No weakened tests (do not delete or relax an assert to make it pass).
- No merge and no push to `main`. No secrets in the repo.

## Feature boundaries

- Packages live under `src/app/`; each feature in `src/app/features/<name>/` exposes its public API from `__init__.py`.
- Another feature only through its root module `app.features.<name>`, never an internal module below it.
- Inside a feature use relative imports with one dot only (`from .x import y`); two or more dots are forbidden in every file.
- Modules in `src/app/shared/` cannot import `features` or anything below it.
- Symbolic links inside `src/` are forbidden.
