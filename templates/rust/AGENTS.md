# AGENTS.md (App)

## Commands

- `cargo fmt --all -- --check && cargo clippy --all-targets --all-features --locked -- -D warnings && mimeograph scan && cargo test --all-targets --locked`: full gate (rustfmt check, strict Clippy, Mimeograph scan, `cargo test --all-targets --locked`). Fails on the first error.
- `mimeograph scan`: run the Mimeograph gate. `mimeograph init`: record the current violations in the adoption baseline. `mimeograph update`: shrink the adoption baseline after fixing violations. `cargo fmt --all`: format Rust code. `cargo clippy --all-targets --all-features --locked -- -D warnings`: strict Clippy. `cargo test --all-targets --locked`: tests.

## Adoption mode

With `adoption/baseline.json`, `mimeograph scan` accepts only the old violations already recorded in files you have not touched. A new or changed file is strict. The baseline only shrinks: run `mimeograph update` after cleaning up a file, never edit the JSON by hand.

## Hard rules

- Zero comments in any Rust file. No line comments, block comments, doc comments or `#[doc = ...]` attributes are accepted. Remove every comment, including `ast-grep-ignore`.
- Do not panic or swallow fallible results: never call or reference `unwrap`, `expect`, `unwrap_unchecked`, `unwrap_err`, `expect_err` or `unwrap_err_unchecked`; never invoke `panic!`, `todo!`, `unimplemented!`, `unreachable!` or `dbg!`; never leave an `Err(...)` match or `if let` arm empty; never discard a call, macro or `await` with `let _ = ...;` or `_ = ...;`. Propagate errors with `?` or return them. Assertions are allowed.
- Do not use `unsafe`: no `unsafe` blocks, functions, traits, impls or function pointer types, no `#[unsafe(...)]` attributes, no `extern` blocks and no `transmute` or `transmute_copy`. Declare FFI functions as safe `pub extern "C" fn` and use safe function pointer types such as `extern "C" fn()`.
- Do not suppress lints: no `#[allow(...)]`, `#![allow(...)]`, `#[expect(...)]` or `#![expect(...)]`, including qualified paths, raw identifiers and nested `cfg_attr`. Ordinary attributes such as `#[derive(...)]`, `#[must_use]`, `#[cfg(...)]` and `#[test]` are allowed.
- In interpreted string literals accept only `\\`, `\"`, `\n`, `\r` and `\t`; in character literals accept only `\\`, `\'`, `\n`, `\r` and `\t`. Raw literals are not checked for escapes.
- Do not shadow the prelude in declarations, imports, parameters, generic parameters or bindings: never introduce `Result`, `Ok`, `Err`, `Option`, `Some` or `None`, and never redefine the macros `panic`, `todo`, `unimplemented`, `unreachable`, `dbg`, `assert`, `assert_eq`, `assert_ne`, `debug_assert`, `debug_assert_eq` or `debug_assert_ne` with `macro_rules!`. Uses of the prelude variants in patterns are allowed.
- No weakened tests (do not delete or relax an assert to make it pass).
- No merge and no push to `main`. No secrets in the repo.

## Feature boundaries

- Code lives under `src/`, with `Cargo.toml` as a single package and no workspace.
- Each feature in `src/features/<name>/` exposes its public API from `src/features/<name>/mod.rs`.
- Another feature only through its root module `crate::features::<name>`, never through one of its submodules from outside the feature.
- Modules inside a feature stay private and use a separate file (`mod name;`); inline `mod` bodies are allowed only under `#[cfg(test)]`.
- Files under `src/shared/` cannot reference `features` or anything below them.
- Remove `#[path = ...]` attributes, `include!(...)`, glob imports of features and any other path that hides where code lives.
- Symbolic links inside `src/` are forbidden.
