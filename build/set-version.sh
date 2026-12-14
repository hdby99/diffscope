#!/bin/sh
# Sets the app version everywhere it's written down.
#
#   build/set-version.sh 0.4.0
#
# build/config.yml is the source of truth: the release workflow reads the
# version from there. Run this, commit, push, then start a release from the
# "CI" workflow on GitHub (Actions > CI > Run workflow > release).
set -eu

new="${1:-}"
case "$new" in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) echo "usage: $0 <major.minor.patch>" >&2; exit 1 ;;
esac

cd "$(dirname "$0")/.."
old=$(sed -n 's/^  version: "\([^"]*\)".*/\1/p' build/config.yml)
[ -n "$old" ] || { echo "can't find the current version in build/config.yml" >&2; exit 1; }
[ "$old" != "$new" ] || { echo "already $new"; exit 0; }

files="build/config.yml
build/darwin/Info.plist
build/darwin/Info.dev.plist
build/ios/Info.plist
build/ios/Info.dev.plist
build/linux/nfpm/nfpm.yaml
build/windows/info.json
build/windows/nsis/wails_tools.nsh
build/windows/wails.exe.manifest"

# Replace "old" only where it appears as a whole version number.
esc=$(printf '%s' "$old" | sed 's/\./\\./g')
for f in $files; do
  perl -pi -e "s/(?<![0-9.])$esc(?![0-9])/$new/g" "$f"
done

echo "$old -> $new"
grep -c "$new" $files
