# App

Python 3.13 project with `uv`, Ruff, ty, pytest and the Mimeograph gate.

## Setup

```sh
uv sync
```

## Commands

- `uv run ruff check && uv run ruff format --check && mimeograph scan && uv run ty check --error-on-warning && uv run pytest`: full gate (Ruff lint, Ruff format check, Mimeograph scan, ty with warnings as errors, pytest). Fails on the first error.
- `mimeograph scan`: run the Mimeograph gate.
- `mimeograph init`: record the current violations in the adoption baseline.
- `mimeograph update`: shrink the adoption baseline after fixing violations.
- `uv run ruff format`: format Python code with Ruff.
- `uv run ty check --error-on-warning`: type-check with ty and fail on warnings.
- `uv run pytest`: run pytest.

## Suppressions

Do not suppress diagnostics: `# noqa`, `# type: ignore`, `# pyright:`, `# ty: ignore` (including `# ty: ignore[rule]`) and `ast-grep-ignore` comments are prohibited.
