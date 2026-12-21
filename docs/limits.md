# Limits

What the cage declaredly does not catch. Source: [AGENTS.md](../AGENTS.md), the messages in `rules/` and the bypass probes in `tests/gate.test.ts`.

## Rules are syntactic

- The ast-grep rules read syntax trees, not types or data flow. The import boundary rules see only the text of the import specifier. That is why computed `import()` / `require()` specifiers, `createRequire`, `import.meta.resolve()` and hex/unicode escapes are banned: they would hide the text. Any other way to load code that is not on that list is not seen. Both modes of the boundary check reject import specifiers in TS/JS files under `src/`, excluding `node_modules` and `.git`, that contain a backslash (`backslash-in-specifier`), start with `/` (`absolute-specifier`), use a scheme other than `node:` (`url-specifier`), or are relative and resolve outside `src/` (`relative-outside-src`), and reject symlinks under `src/` (including inside `node_modules`) with `symlink-in-src`. In a git repository the rule scan and suppression check also take paths from `git ls-files -co --exclude-standard`, so untracked ignored files and `node_modules` are not examined by them; outside a git repository they walk the working tree. This path selection for the boundary check differs: strict mode walks the working tree and rejects every such diagnostic; adoption mode takes paths from `git ls-files -co --exclude-standard` (tracked and untracked non-ignored files), so untracked gitignored paths under `src/` are not examined, and rejects diagnostics in new or changed files and above the baseline in untouched files, while accepting untouched files at their recorded baseline count.
- `catch` is judged by the shape of its last statement: it must `throw` or `return` something that carries the error. The rule does not check that the caller handles it, and conditional fallbacks before that last statement are allowed.
- `useEffect` is matched by name. Code inside `src/shared/effects/**` is allowed to use it freely; nothing checks what those effects do.
- In the `typescript` pack, the rules that guard native error names and `Promise` trust those names are not shadowed, and the shadowing check only runs on `src/**`. In the `python` pack, `py-no-shadow-builtin-exception` runs on the whole repository, not only `src/**`.

## Coverage

- For the `typescript` pack, the ast-grep rules run on `src/**`, except `no-comments`, which runs on every TS/JS file in the repository. By design, `tools/` and `tests/` are outside the catch, boundary and import rules; only `no-comments` applies there. In the `python` pack, `py-import-literal`, `py-no-comments`, `py-no-docstrings`, `py-no-shadow-builtin-exception`, `py-no-swallowed-except` and `py-string-escape` run on `.py` and `.pyi` files across the repository, while `py-feature-boundaries` and `py-shared-boundaries` only run under `src/**` (or the configured `sourceRoot`). In the `go` pack, `go-feature-boundaries` (relative imports), `go-import-allow`, `go-no-comments`, `go-no-shadow-predeclared`, `go-no-swallowed-err` and `go-string-escape` run on `.go` files across the repository, while the module-import checks of `go-feature-boundaries` and `go-symlink-in-src` only run under `src/**` (or the configured `sourceRoot`).
- In the `typescript` pack, only TS/JS comments are blocked. In the `python` pack, `py-no-comments` blocks comments in `.py` and `.pyi` files (only a `#!` shebang on line 1 and the exact `# -*- coding: utf-8 -*-` line on line 1 or 2 are allowed). In the `go` pack, `go-no-comments` blocks comments in `.go` files except `//go:build`, `//go:embed` and `//go:generate` directives in their allowed positions. Comments in YAML, JSON, Markdown and other files are not.
- Prettier checks the file types it supports; other files (for example SVG) are not formatted or checked.

## Python

The Python rules are in `rules/python/` and are run by the `python` pack in `tools/adoption/packs/python/`. What they declaredly do not catch:

- `getattr` with a literal name: `py-import-literal` only rejects `getattr` and `setattr` when the first argument is `importlib` or `builtins` (or an attribute below them) and the second argument is not a plain string literal. `getattr` with a literal name, such as `getattr(importlib, "import_module")`, passes, and the rule does not inspect what the returned attribute does. Calls on other first arguments are not examined.
- `importlib.import_module` of a literal module that exists: a call with exactly one plain string literal argument is accepted. The rule does not resolve the module name, check that the module exists or apply the feature boundary rules to it, so the literal name of an existing module outside the allowed layout can be loaded with `importlib.import_module` without the boundary checks that apply to `import` statements.
- Code inside `.ipynb` notebooks and files without a `.py` or `.pyi` extension: the `python` pack declares only `.py` and `.pyi` in `extensions` and filters its file list to those extensions, and six Python rules declare `**/*.py` and `**/*.pyi` file globs, while `py-feature-boundaries` declares `src/**` and `py-shared-boundaries` declares `src/*/shared/**` with an ignore for `src/*/*/shared/**`. Those two boundary rules only apply under the configured `sourceRoot`: when it is not `src`, the pack rewrites `src/` in their `files`, `ignores` and `message` fields. `.ipynb` and other files are not examined by the Python rules or the suppression check. The symlink check (`py-symlink-in-src`) is separate and checks the source root regardless of extension: in strict mode it walks the source root, while in adoption mode (`adoptionLinks`) it only examines source-root paths listed by git (`git ls-files -co --exclude-standard`), so an untracked gitignored symlink is not seen.

## Go

The Go rules are in `rules/go/` and are run by the `go` pack in `tools/adoption/packs/go/`. What they declaredly do not catch:

- Errors checked only with `errors.Is` or `errors.As`, or returned under a different name: `go-no-swallowed-err` keys on an `if <name> != nil` block that returns or panics with an expression using `<name>`, plus discarded call results in `_` and `recover()`. An error tested only through `errors.Is` or `errors.As`, or an error propagated under another name, is not matched by that shape. A composite literal key `err` with a named type is accepted as an error use only when the type resolves to a map, array or slice through type declarations at package level in the same file: the rule reads only package-level `type` declarations, unwraps parenthesized types without counting them as hops, and follows alias and definition chains (`type N = M`, `type P = N`, `type D M`), including generic named types and instantiations such as `type M[K comparable, V any] map[K]V`, `type N = M[error, bool]` and `type N[V any] = M[error, V]`, for up to three alias or definition hops from the literal's named type (the literal type's declaration plus at most three declarations it refers to); generic arguments are followed through the named reference, not substituted. It fails closed whenever an enclosing local scope (a block, function or case statement list) declares a type with the same name as the literal's named type, regardless of whether that local declaration precedes or follows the literal. Named map, array and slice types declared locally in functions or blocks are not resolved in the AST and are a structural limit of the rule; named types declared in another file or package, chains deeper than three hops, and nested map literals with an elided key type such as `map[string]map[error]bool{"a": {err: true}}` are likewise not resolved, so an unresolved or shadowing declaration produces a diagnostic rather than being accepted.
- `os/exec` and `syscall`: `go-import-allow` rejects only `plugin`, `unsafe`, `reflect`, `"C"`, dot imports and blank imports other than `_ "embed"`; importing `os/exec` or `syscall` passes, and nothing checks what those packages execute or change. Relative imports are rejected separately by `go-feature-boundaries`.
- Code outside the `sourceRoot` (for example `cmd/` and `tools/`) and generated files outside it: the module-import checks of `go-feature-boundaries` and `go-symlink-in-src` only inspect the source root, so code and generated files outside it are outside those boundary and symlink checks. The other Go ast-grep rules still scan every `.go` file in the repository, generated or not, and relative imports are rejected across the repository.
- cgo: `import "C"` is rejected by `go-import-allow` because `"C"` is not in the accepted import list, rather than ignored.

## Rust

The Rust rules are in `rules/rust/` and are run by the `rust` pack in `tools/adoption/packs/rust/`. What they declaredly do not catch:

- Silent error conversion and aliasing: `rs-no-panic-or-swallowed-err` does not catch `.ok()`, `.unwrap_or(...)`, `.unwrap_or_else(...)` or `.unwrap_or_default()`, nor discarding a variable with `let _ = <variable>` (such as `let _ = value`) when the right-hand side is not a call, macro or `await`. Dynamic resolution through function pointers or trait objects is not followed, arbitrary function aliases are not tracked, and the rule matches only the shape of empty or unit `Err(...)` arms, not semantic equivalence: non-empty `Err` bodies such as `Err(_) => { let a = 1; }` or `Err(_) => log_err()`, and calls that return unit, are not distinguished as swallowed errors.
- Parse errors: `rs-parse-error` reflects the `ERROR` nodes of the `tree-sitter-rust` parser in `@ast-grep/cli 0.51.3`; it does not replace full syntax validation by the `rustc` compiler.
- External glob imports: prelude shadowing brought exclusively by an external glob import such as `use outro_crate::*;` is not seen, because `rs-no-shadow-prelude` has no external symbol table.
- Indirect panics: indexing such as `slice[i]`, division by zero and arithmetic overflow in debug mode are not caught by `rs-no-panic-or-swallowed-err`.
- Process and leak APIs: `std::process::Command`, `std::process::exit`, `std::process::abort` and `std::mem::forget` are not banned by any Rust rule.
- Compile-time generated code: code generated by `build.rs` or by procedural macros (`proc-macro`) at compile time is outside the `.rs` files examined by git and is not seen.
- Cargo workspaces: multi-package Cargo workspaces are not supported; only a single Cargo package at the repository root with `[package]` and no `workspace` is accepted.
- File scope: `target/` at the repository root and `node_modules/` at any level are excluded from the `.rs` scan. In a git repository, `core/git.mts` runs `statSync` over `git ls-files -co --exclude-standard` first (keeping tracked files even when they are listed in `.gitignore`), while the Rust pack does not open the targets of symbolic links to read their content. Code outside `sourceRoot` is outside the feature boundary and symlink checks, and untracked symbolic links ignored by `.gitignore` do not enter adoption mode (the same rule as the `python` and `go` packs).

## Process rules are not mechanical

AGENTS.md also says: no weakened tests, no merge or push to `main`, no secrets in the repository, keep the Feature Map in `docs/features/` up to date. The gate does not enforce any of these. Protect `main` with GitHub branch protection and review.

## What the gate does not do

- It does not require a test for every feature and does not judge test quality; it runs the tests that exist.
- It does not audit dependencies for vulnerabilities and does not check runtime behavior or security.
- It does not restrict what `package.json` declares: `"imports"` entries beyond `#features/*` and `#shared/*` are not rejected, and dependencies specified with `file:` or `link:` are seen only in review (knip still checks declared dependencies). An extra `#...` alias is still rejected when used under `src/`.

## Existing repositories

Adoption mode ([design](./adoption.md), procedure in INSTALL.md path B) adds the ast-grep cage to an existing repository. What it does not do:

- It baselines the ast-grep scan and boundary diagnostics. Suppression comments are prohibited in both modes and are never baselined. The template's Prettier, Oxlint, `tsconfig.json`, knip and Vitest probes are not imposed on the existing repository, and nothing baselines them.
- "Changed" means different from the base, so touching one line of a legacy file makes the whole file strict. That is the intended price of the ratchet, not a heuristic that can be tuned.
- The baseline cannot grow, including when a rule is added or tightened and starts matching untouched files. Such a change needs a human decision outside the gate: the gate will fail with GROWTH or NEW until the matches are fixed or the rule is relaxed in review.
- Like the rules themselves, the baseline is only as strong as review of `rules/`, `sgconfig.yml`, `tools/adoption/`, `adoption/baseline.json` and the CI workflow. A change that edits those files and the code together is judged by the edited versions. Protect them with branch protection and `CODEOWNERS`.
- The base must be resolvable. A shallow clone fails loudly; it does not fall back to a weaker check. Direct commits to the base branch are not judged strictly, because `HEAD` is the base; branch protection is what prevents them.
- The tool needs Node 24 or newer, and `pnpm`.
- Windows is not tested in adoption mode.
