#!/bin/bash
# Install only verified bundles, after the entire set has finished building.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  --install) ;;
  --update-existing) : "${2:?Expected release staging directory}" ;;
  *) echo "Usage: bash scripts/install-mac.sh --install|--update-existing STAGE" >&2; exit 2 ;;
esac

apps=()
for app in Chat Scenes Agent; do
  name="Latent $app.app"
  dest="/Applications/$name"
  if [[ "$1" == "--update-existing" && ! -e "$dest" ]]; then continue; fi
  source="build/$name"
  if [[ "$1" == "--update-existing" ]]; then source="$2/$app/$name"; fi
  id="dev.latentmode.$(echo "$app" | tr '[:upper:]' '[:lower:]')"
  for bundle in "$source" "$dest"; do
    if [[ "$bundle" == "$dest" && ! -e "$dest" && ! -L "$dest" ]]; then continue; fi
    if [[ -L "$bundle" || "$(plutil -extract CFBundleIdentifier raw "$bundle/Contents/Info.plist")" != "$id" ]]; then
      echo "Unexpected app at $bundle. Stopping before installation." >&2
      exit 1
    fi
  done
  codesign --verify --deep --strict "$source"
  apps+=("$source")
done

[[ -n "${apps[*]:-}" ]] || exit 0
backup="$(mktemp -d build/previous.XXXXXX)"
for bundle in "${apps[@]}"; do
  name="$(basename "$bundle")"
  dest="/Applications/$name"
  if [[ -e "$dest" ]]; then
    swift scripts/exchange.swift "$bundle" "$dest"
    mv "$bundle" "$backup/$name.old"
  else
    mv "$bundle" "$dest"
  fi
  echo "Installed $dest"
done
echo "Previous bundles: $backup"
