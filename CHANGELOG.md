# Changelog

## [0.1.0] - 2026-12-21

Initial release of Mimeograph. The package remains private and publishes source and adoption archives with checksums through GitHub Releases.

### Added

- Mechanical adoption core with strict and adoption modes, a one-way baseline ratchet in `adoption/baseline.json`, and optional `mimeograph.json` configuration for `sourceRoot` and `packs`.
- Built-in `typescript`, `python`, `go` and `rust` language packs with ast-grep rules, suppression checks, boundary and symlink checks.
- Standalone templates in `templates/python`, `templates/go` and `templates/rust`, alongside the root TypeScript template.
- Agent-ready installation protocol in [INSTALL.md](./INSTALL.md) covering paths A through E.
- Deterministic release packaging through `pnpm release:pack`, producing `mimeograph-<version>-source.tar.gz`, `mimeograph-<version>-adoption.tar.gz` and `SHA256SUMS.txt`.
- GitHub Release workflow that validates the tag against `package.json`, runs `pnpm check`, verifies `SHA256SUMS.txt` and publishes the archives and checksums only for version tags.
