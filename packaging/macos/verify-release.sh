#!/usr/bin/env bash
# Run on a native Mac after Tauri uploads the draft artifacts.
set -euo pipefail
: "${GITHUB_REPOSITORY:?}" "${RELEASE_ID:?}" "${VERSION:?}" "${MAC_ARCH:?}"
case "$MAC_ARCH" in
  aarch64) native=arm64 ;;
  x64) native=x86_64 ;;
  *) echo "Unexpected macOS target $MAC_ARCH" >&2; exit 1 ;;
esac
test "$(uname -m)" = "$native"
work=$(mktemp -d)
mount="$work/volume"
pid=''
mounted=false
cleanup() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  if [[ "$mounted" == true ]]; then
    hdiutil detach "$mount" -quiet || return 1
  fi
  rm -rf "$work"
}
trap cleanup EXIT
mkdir "$mount" "$work/archive" "$work/home"

# Verify the actual downloads, including the archive offered alongside the DMG.
gh api "repos/$GITHUB_REPOSITORY/releases/$RELEASE_ID/assets?per_page=100" > "$work/assets.json"
fetch_asset() {
  local name="$1" id digest
  id=$(jq -er --arg name "$name" '.[] | select(.name == $name and .state == "uploaded") | .id' "$work/assets.json")
  digest=$(jq -er --arg name "$name" '.[] | select(.name == $name) | .digest' "$work/assets.json")
  gh api -H 'Accept: application/octet-stream' "repos/$GITHUB_REPOSITORY/releases/assets/$id" > "$work/$name"
  test "$digest" = "sha256:$(shasum -a 256 "$work/$name" | awk '{print $1}')"
  echo "Verified download $name"
}
dmg="Nodal_${VERSION}_${MAC_ARCH}.dmg"
archive="Nodal_${MAC_ARCH}.app.tar.gz"
fetch_asset "$dmg"
fetch_asset "$archive"
unset GH_TOKEN GITHUB_TOKEN
hdiutil verify "$work/$dmg"
hdiutil attach "$work/$dmg" -mountpoint "$mount" -readonly -nobrowse -quiet
mounted=true
tar -xzf "$work/$archive" -C "$work/archive"

verify_app() {
  local app="$1" bin
  test -s "$app/Contents/_CodeSignature/CodeResources"
  test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")" = "$VERSION"
  codesign --verify --deep --strict --verbose=2 "$app"
  for bin in "$app/Contents/MacOS/nodal" "$app/Contents/MacOS/nodal-mcp"; do
    test -x "$bin"
    lipo "$bin" -verify_arch "$native"
    codesign --verify --strict --verbose=2 "$bin"
  done
}
verify_app "$mount/Nodal.app"
verify_app "$work/archive/Nodal.app"
ditto "$mount/Nodal.app" "$work/Nodal.app"
verify_app "$work/Nodal.app"

# Exercise the installed copy with isolated data. Signature integrity and
# startup are distinct from Apple's Developer ID and notarization checks.
export HOME="$work/home"
bin="$work/Nodal.app/Contents/MacOS"
"$bin/nodal-mcp" --version 2>&1 | grep -Fx "nodal-mcp $VERSION"
"$bin/nodal" > "$work/nodal.log" 2>&1 &
pid=$!
sleep 8
if ! kill -0 "$pid" 2>/dev/null; then
  cat "$work/nodal.log" >&2
  echo "Nodal exited during startup" >&2
  exit 1
fi
echo "Verified Nodal $VERSION and its MCP helper on $native"
