# App

Python 3.13 project with `uv`, Ruff, Pyright strict, pytest and the Mimeograph adoption gate.

## Setup

```sh
uv sync
pnpm install
```

## Commands

- `pnpm check`: full gate (Ruff lint, Ruff format check, adoption scan, Pyright strict, ast-grep rule tests, pytest).
- `pnpm ast`: adoption ratchet with the Python pack.
- `pnpm typecheck`: Pyright in strict mode.
- `pnpm test`: run pytest.
- `pnpm format`: format Python code with Ruff.
