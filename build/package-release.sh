#!/bin/sh
# Builds everything a release needs, the same way locally and in CI:
#
#   build/package-release.sh <outdir>
#
# <outdir> gets the universal app zipped, latest.json (the signed file the app
# checks for updates) and NOTES.md. Upload the first two to the GitHub release
# v<version>, using NOTES.md as its description. The version comes from
# build/config.yml.
set -eu

out="${1:-}"
[ -n "$out" ] || { echo "usage: $0 <outdir>" >&2; exit 1; }
mkdir -p "$out"
out=$(cd "$out" && pwd)
cd "$(dirname "$0")/.."

v=$(sed -n 's/^  version: "\([^"]*\)".*/\1/p' build/config.yml)
[ -n "$v" ] || { echo "no version in build/config.yml" >&2; exit 1; }
zip="Diffscope-$v-macOS-universal.zip"
url="https://github.com/hdby99/diffscope/releases/download/v$v/$zip"

# Signing with a different key from the one built into the app would publish
# an update that every installed copy rejects.
want=$(sed -n 's/^var updatePublicKey = "\([^"]*\)".*/\1/p' main.go)
got=$(go run ./build/signrelease public)
[ "$want" = "$got" ] || { echo "the signing key doesn't match updatePublicKey in main.go" >&2; exit 1; }

# An old universal binary in bin/ stops `go build` from overwriting it.
rm -f bin/diffscope
wails3 task darwin:package:universal

rm -rf "$out/stage" "$out/check"
mkdir -p "$out/stage" "$out/check"
app="$out/stage/Diffscope.app"
cp -R bin/diffscope.app "$app"
lipo -archs "$app/Contents/MacOS/diffscope" | grep -q "x86_64 arm64" || { echo "the app isn't universal" >&2; exit 1; }
[ "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" = "$v" ] \
  || { echo "Info.plist doesn't say $v; run build/set-version.sh" >&2; exit 1; }

# No resource forks or extended attributes: they add a __MACOSX folder that
# the updater refuses.
ditto -c -k --norsrc --noextattr --keepParent "$app" "$out/$zip"
ditto -x -k "$out/$zip" "$out/check"
codesign --verify --deep --strict "$out/check/Diffscope.app"
rm -rf "$out/stage" "$out/check"

notes="docs/releases/$v.md"
go run ./build/signrelease manifest "$out/$zip" "$v" "$url" "$notes" > "$out/latest.json"

sum=$(shasum -a 256 "$out/$zip" | awk '{print $1}')
{
  if [ -f "$notes" ]; then cat "$notes"; else echo "## What's new"; fi
  cat <<NOTES

## Install

1. Download **$zip** below and double-click it to unzip.
2. Drag **Diffscope.app** into **Applications** (replace the old version if you have one; your workspaces are kept).
3. **First launch:** this build isn't signed by a registered Apple developer, so macOS will block it once. Right-click **Diffscope** → **Open** → **Open**. If macOS only offers *Move to Trash*, go to **System Settings → Privacy & Security** and click **Open Anyway**.

From 0.6.0 on, the app tells you when there's a new version and can update itself.

**Requirements:** macOS 12 or later, Apple Silicon or Intel. Needs \`git\` (\`xcode-select --install\`). For faster search: \`brew install ripgrep\`.

**Checksum (SHA-256):** \`$sum\`
NOTES
} > "$out/NOTES.md"
echo "ready in $out: $zip latest.json NOTES.md"
