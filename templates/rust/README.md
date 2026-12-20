# App

Rust 1.99.1 project with rustfmt, strict Clippy and the Mimeograph adoption gate.

## Setup

```sh
pnpm install
cargo fetch --locked
```

## Commands

- `pnpm check`: full gate (rustfmt check, strict Clippy, adoption scan, ast-grep rule tests, `cargo test --all-targets --locked`), stopping at the first error.
- `pnpm ast`: adoption ratchet with the Rust pack.
- `pnpm lint`: run strict Clippy.
- `pnpm test`: run `cargo test --all-targets --locked`.
- `pnpm format`: format Rust code with rustfmt.
