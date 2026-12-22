# App

Rust 1.99.1 project with rustfmt, strict Clippy, `cargo test` and the Mimeograph gate.

## Setup

```sh
cargo fetch --locked
```

## Commands

- `cargo fmt --all -- --check && cargo clippy --all-targets --all-features --locked -- -D warnings && mimeograph scan && cargo test --all-targets --locked`: full gate (rustfmt check, strict Clippy, Mimeograph scan, `cargo test --all-targets --locked`), stopping at the first error.
- `mimeograph scan`: run the Mimeograph gate.
- `mimeograph init`: record the current violations in the adoption baseline.
- `mimeograph update`: shrink the adoption baseline after fixing violations.
- `cargo fmt --all`: format Rust code with rustfmt.
- `cargo clippy --all-targets --all-features --locked -- -D warnings`: run strict Clippy.
- `cargo test --all-targets --locked`: run the test suite.
