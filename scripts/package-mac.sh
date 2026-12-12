#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
version="$(bun -p 'require("./package.json").version')"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
identity="${LATENT_SIGN_IDENTITY:--}"
sign=(--force --options runtime --sign "$identity")
if [[ "$identity" != "-" ]]; then sign+=(--timestamp); fi
bun run build
bun build apps/runner/main.ts --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
  --outfile build/LatentRunner
codesign "${sign[@]}" --entitlements native/runner.entitlements build/LatentRunner
swiftc -O -parse-as-library -swift-version 5 -target "$(uname -m)-apple-macosx14.0" native/*.swift -o build/Latent
for surface in chat scenes agent; do
  case "$surface" in
    chat) name="Latent Chat" ;;
    scenes) name="Latent Scenes" ;;
    agent) name="Latent Agent" ;;
  esac
  id="dev.latentmode.$surface"
  icon="build/$surface.iconset"
  mkdir -p "$icon"
  for px in 16 32 128 256 512; do
    sips -z "$px" "$px" "native/icons/$surface.png" --out "$icon/icon_${px}x$px.png" >/dev/null
    sips -z "$((2*px))" "$((2*px))" "native/icons/$surface.png" --out "$icon/icon_${px}x$px@2x.png" >/dev/null
  done
  bundle="build/$name.app"
  rm -rf "$bundle"
  root="$bundle/Contents"
  mkdir -p "$root/MacOS" "$root/Resources"
  iconutil -c icns "$icon" -o "$root/Resources/Latent.icns"
  cp build/Latent "$root/MacOS/$name"
  cp build/LatentRunner "$root/MacOS/"
  cp -R dist native/Bun-License.md "$root/Resources/"
  cat >"$root/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>$name</string>
  <key>CFBundleDisplayName</key><string>$name</string>
  <key>CFBundleExecutable</key><string>$name</string>
  <key>CFBundleIdentifier</key><string>$id</string>
  <key>CFBundleIconFile</key><string>Latent.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LatentSurface</key><string>$surface</string>
  <key>NSAppTransportSecurity</key><dict>
    <key>NSAllowsLocalNetworking</key><true/>
    <key>NSAllowsArbitraryLoadsInWebContent</key><true/>
  </dict>
</dict></plist>
PLIST
  dest="/Applications/$name.app"
  # An already open window can still request a lazy module by the previous hash.
  # Retain one generation of assets, then sign the complete new bundle.
  (cd dist/assets && ls -1 >../../build/current-assets.txt)
  cp build/current-assets.txt "$root/Resources/"
  if [[ "${1:-}" == "--install" && -e "$dest" ]]; then
    [[ "$(plutil -extract CFBundleIdentifier raw "$dest/Contents/Info.plist")" == "$id" ]] || exit 1
    old="$dest/Contents/Resources"
    # A runner-only update leaves the web assets unchanged. Retain the
    # previous generation for windows that have not reloaded yet.
    if [[ -f "$old/current-assets.txt" ]] && ! cmp -s "$old/current-assets.txt" build/current-assets.txt; then
      while IFS= read -r file; do
        if [[ "$file" =~ ^[a-zA-Z0-9_.-]+$ && -f "$old/dist/assets/$file" && ! -f "$root/Resources/dist/assets/$file" ]]; then
          cp "$old/dist/assets/$file" "$root/Resources/dist/assets/"
        fi
      done <"$old/current-assets.txt"
    else
      for asset in "$old/dist/assets/"*.js; do
        if [[ ! -f "$root/Resources/dist/assets/$(basename "$asset")" ]]; then
          cp "$asset" "$root/Resources/dist/assets/"
        fi
      done
    fi
  fi
  plutil -lint "$root/Info.plist"
  codesign "${sign[@]}" "$bundle"
  codesign --verify --deep --strict "$bundle"
  if [[ "${1:-}" == "--install" ]]; then
    if [[ -e "$dest" ]]; then
      backup="$(mktemp -d build/previous.XXXXXX)"
      swift scripts/exchange.swift "$bundle" "$dest"
      mv "$bundle" "$backup/$surface.old"
    else
      mv "$bundle" "$dest"
    fi
    echo "Installed $dest"
  fi
done
