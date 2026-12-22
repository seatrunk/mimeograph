# Security Policy

## Supported versions

The latest release in the `0.x` series receives security fixes.

## Reporting a vulnerability

Please report security issues privately through GitHub Private Vulnerability Reporting:

https://github.com/seatrunk/mimeograph/security/advisories/new

Do not open a public issue for suspected vulnerabilities. Include a description of the issue, steps to reproduce, affected versions, and any relevant command, repository layout, configuration or command output.

## Security scope

Mimeograph is a local CLI with no network access. Security-relevant areas include:

- **Untrusted code and configuration:** safe reading of untrusted source code, `mimeograph.json` and `adoption/baseline.json`, including path validation, symlink handling, resource limits, and rejection of malformed input without panics or path traversal.
- **Baseline integrity:** the one-way ratchet in `adoption/baseline.json`, including that counts cannot grow or be migrated silently, and that malformed or tampered baseline files fail closed.
- **Release integrity:** deterministic release archives, `SHA256SUMS.txt`, build provenance attestations, pinned GitHub Actions, and version validation between the release tag, `package.json` and `cli/Cargo.toml`.

Behavior explicitly listed in [docs/limits.md](./docs/limits.md) is a known limit, not a vulnerability.

## Response expectations

We aim to acknowledge reports within a few business days and to provide an initial assessment within seven days. We will keep you informed while a fix is developed and coordinate disclosure with you.
