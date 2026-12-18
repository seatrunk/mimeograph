# Limits

What the cage declaredly does not catch. Source: [AGENTS.md](../AGENTS.md), the messages in `rules/` and the bypass probes in `tests/gate.test.ts`.

## Rules are syntactic

- The ast-grep rules read syntax trees, not types or data flow. The import boundary rules see only the text of the import specifier. That is why computed `import()` / `require()` specifiers, `createRequire`, `import.meta.resolve()` and hex/unicode escapes are banned: they would hide the text. Any other way to load code that is not on that list is not seen. Both modes of the boundary check reject import specifiers in TS/JS files under `src/`, excluding `node_modules`, that contain a backslash (`backslash-in-specifier`), start with `/` (`absolute-specifier`), use a scheme other than `node:` (`url-specifier`), or are relative and resolve outside `src/` (`relative-outside-src`), and reject symlinks under `src/` (including inside `node_modules`) with `symlink-in-src`. This path selection applies to the boundary check only: strict mode walks the working tree and rejects every such diagnostic; adoption mode takes paths from `git ls-files -co --exclude-standard` (tracked and untracked non-ignored files), so untracked gitignored paths under `src/` are not examined, and rejects diagnostics in new or changed files and above the baseline in untouched files, while accepting untouched files at their recorded baseline count.
- `catch` is judged by the shape of its last statement: it must `throw` or `return` something that carries the error. The rule does not check that the caller handles it, and conditional fallbacks before that last statement are allowed.
- `useEffect` is matched by name. Code inside `src/shared/effects/**` is allowed to use it freely; nothing checks what those effects do.
- In the `typescript` pack, the rules that guard native error names and `Promise` trust those names are not shadowed, and the shadowing check only runs on `src/**`. In the `python` pack, `py-no-shadow-builtin-exception` runs on the whole repository, not only `src/**`.

## Coverage

- For the `typescript` pack, the ast-grep rules run on `src/**`, except `no-comments`, which runs on every TS/JS file in the repository. By design, `tools/` and `tests/` are outside the catch, boundary and import rules; only `no-comments` applies there. In the `python` pack, `py-import-literal`, `py-no-comments`, `py-no-docstrings`, `py-no-shadow-builtin-exception`, `py-no-swallowed-except` and `py-string-escape` run on `.py` and `.pyi` files across the repository, while `py-feature-boundaries` and `py-shared-boundaries` only run under `src/**` (or the configured `sourceRoot`).
- In the `typescript` pack, only TS/JS comments are blocked. In the `python` pack, `py-no-comments` blocks comments in `.py` and `.pyi` files (only a `#!` shebang on line 1 and the exact `# -*- coding: utf-8 -*-` line on line 1 or 2 are allowed). Comments in YAML, JSON, Markdown and other files are not.
- Prettier checks the file types it supports; other files (for example SVG) are not formatted or checked.

## Python

The Python rules are in `rules/python/` and are run by the `python` pack in `tools/adoption/packs/python/`. What they declaredly do not catch:

- `getattr` with a literal name: `py-import-literal` only rejects `getattr` and `setattr` when the first argument is `importlib` or `builtins` (or an attribute below them) and the second argument is not a plain string literal. `getattr` with a literal name, such as `getattr(importlib, "import_module")`, passes, and the rule does not inspect what the returned attribute does. Calls on other first arguments are not examined.
- `importlib.import_module` of a literal module that exists: a call with exactly one plain string literal argument is accepted. The rule does not resolve the module name, check that the module exists or apply the feature boundary rules to it, so the literal name of an existing module outside the allowed layout can be loaded with `importlib.import_module` without the boundary checks that apply to `import` statements.
- Code inside `.ipynb` notebooks and files without a `.py` or `.pyi` extension: the `python` pack declares only `.py` and `.pyi` in `extensions` and filters its file list to those extensions, and six Python rules declare `**/*.py` and `**/*.pyi` file globs, while `py-feature-boundaries` declares `src/**` and `py-shared-boundaries` declares `src/*/shared/**` with an ignore for `src/*/*/shared/**`. Those two boundary rules only apply under the configured `sourceRoot`: when it is not `src`, the pack rewrites `src/` in their `files`, `ignores` and `message` fields. `.ipynb` and other files are not examined by the Python rules or the suppression check. The symlink check (`py-symlink-in-src`) is separate and checks the source root regardless of extension: in strict mode it walks the source root, while in adoption mode (`adoptionLinks`) it only examines source-root paths listed by git (`git ls-files -co --exclude-standard`), so an untracked gitignored symlink is not seen.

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
