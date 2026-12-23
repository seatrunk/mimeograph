# Changelog

## [Unreleased]

### Added

- GitHub build provenance attestations for the source archive, the four binary archives and `SHA256SUMS.txt`, verifiable with `gh attestation verify` for releases after `0.2.0`.
- The TypeScript template project now includes `.github/workflows/ci.yml`, which downloads and verifies the pinned Mimeograph release binary with `SHA256SUMS.txt` and runs `pnpm check`; Path A installs this workflow as the new project's CI.
- Contributor and security governance documentation: `CONTRIBUTING.md`, `SECURITY.md` and `.github/PULL_REQUEST_TEMPLATE.md`.

### Changed

- The `typescript` pack no longer follows symbolic links outside `sourceRoot` in ast-grep rules, suppression checks or violation descriptions, matching the Python, Go and Rust packs. Tracked symlinks outside the source root are ignored, and an existing `adoption/baseline.json` entry recorded through such a link becomes `STALE` (exit `1`) until `mimeograph update` shrinks it.
- The `pnpm check` gate diagram now shows the six stages in order: `lint`, `ast`, `typecheck`, `knip`, `format:check` and `test`.
- `INSTALL.md` Step 5 now distinguishes refusals that change nothing from failures after the first change that can leave partial changes, including how to recover when `docs/assets` is not empty.

## [0.2.0] - 2026-12-22

Mimeograph 0.2.0 ships the native Rust binary, removes the legacy TypeScript implementation and prepares multi-OS release packaging.

### Added

- Native multi-OS Rust binary `mimeograph` with embedded ast-grep rules (`ast-grep-core 0.51.4`) and `scan`, `init`, `update`, `--version` and `--help` subcommands.
- Native installation documentation and multi-OS release packaging and workflow for `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu`, `aarch64-apple-darwin` and `x86_64-pc-windows-msvc` with `SHA256SUMS.txt`.
- Suppression blocking for `# ty:` and `# ty: ignore` comments in the Python pack.

### Removed

- Legacy TypeScript implementation in `tools/adoption/`, `sgconfig.yml` and the `@ast-grep/cli` dependency.

### Changed

- Python template uses `ty 1.5.0` via `uv` and removes Pyright.
- Python, Go and Rust templates no longer require Node, `pnpm`, `package.json` or `sgconfig.yml`.

## [0.1.0] - 2026-12-21

Initial release of Mimeograph. The package remains private and publishes source and adoption archives with checksums through GitHub Releases.

### Added

- Mechanical adoption core with strict and adoption modes, a one-way baseline ratchet in `adoption/baseline.json`, and optional `mimeograph.json` configuration for `sourceRoot` and `packs`.
- Built-in `typescript`, `python`, `go` and `rust` language packs with ast-grep rules, suppression checks, boundary and symlink checks.
- Standalone templates in `templates/python`, `templates/go` and `templates/rust`, alongside the root TypeScript template.
- Agent-ready installation protocol in [INSTALL.md](./INSTALL.md) covering paths A through E.
- Deterministic release packaging through `pnpm release:pack`, producing `mimeograph-<version>-source.tar.gz`, `mimeograph-<version>-adoption.tar.gz` and `SHA256SUMS.txt`.
- GitHub Release workflow that validates the tag against `package.json`, runs `pnpm check`, verifies `SHA256SUMS.txt` and publishes the archives and checksums only for version tags.
