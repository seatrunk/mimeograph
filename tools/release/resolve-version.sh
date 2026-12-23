set -euo pipefail

VERSION="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' package.json | head -n 1)"
CARGO_VERSION="$(sed -n '/^\[package\]/,/^\[/p' cli/Cargo.toml | sed -n 's/^version[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
if ! printf '%s\n' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "package.json version is not SemVer: $VERSION" >&2
  exit 1
fi
if [ "$VERSION" != "$CARGO_VERSION" ]; then
  echo "package.json version $VERSION does not match cli/Cargo.toml version $CARGO_VERSION" >&2
  exit 1
fi
if [[ "${GITHUB_REF:-}" == refs/tags/* ]]; then
  TAG_NAME="${GITHUB_REF_NAME:-${GITHUB_REF#refs/tags/}}"
  if [ "$TAG_NAME" != "v$VERSION" ]; then
    echo "tag $TAG_NAME does not match v$VERSION from package.json" >&2
    exit 1
  fi
fi
if [ -z "${GITHUB_ENV:-}" ]; then
  echo "GITHUB_ENV is not set or is empty" >&2
  exit 1
fi
echo "VERSION=$VERSION" >> "$GITHUB_ENV"
echo "$VERSION"
