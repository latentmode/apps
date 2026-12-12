#!/bin/bash
# Build independent Apple Silicon disk images with the same signing flow as Flint.
set -euo pipefail
cd "$(dirname "$0")/.."
repo="$PWD"
case "${1:-}" in
  ""|--no-install) ;;
  *) echo "Usage: bun run release:mac [--no-install]" >&2; exit 2 ;;
esac
: "${LATENT_SIGN_IDENTITY:?Set the Developer ID Application identity}"
: "${LATENT_NOTARY_PROFILE:?Set the notarytool keychain profile}"
[[ "$LATENT_SIGN_IDENTITY" != "-" && "$(uname -m)" == arm64 ]] || exit 1

bun test tests
bash scripts/package-mac.sh
version="$(bun -p 'require("./package.json").version')"
out="$PWD/build/release/$version"
mkdir -p "$out"
stage="$(mktemp -d "$PWD/build/release/stage.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT

images=()
for app in Chat Scenes Agent; do
  name="Latent $app"
  image="Latent${app}-$version-arm64.dmg"
  images+=("$image")
  python3 scripts/check-bundle.py "build/$name.app"
  mkdir "$stage/$app"
  ditto "build/$name.app" "$stage/$app/$name.app"
  ln -s /Applications "$stage/$app/Applications"
  hdiutil create -volname "$name $version" -srcfolder "$stage/$app" -ov \
    -format UDZO -imagekey zlib-level=9 "$out/$image"
  codesign --force --timestamp --sign "$LATENT_SIGN_IDENTITY" "$out/$image"
done

cd "$out"
# Queue all three before waiting so a slow review doesn't hold up the other apps.
for image in "${images[@]}"; do
  xcrun notarytool submit "$image" --keychain-profile "$LATENT_NOTARY_PROFILE" \
    --output-format json > "$image.json"
  plutil -extract id raw "$image.json" > "$image.id"
done
for image in "${images[@]}"; do
  xcrun notarytool wait "$(cat "$image.id")" --keychain-profile "$LATENT_NOTARY_PROFILE" \
    --output-format json > "$image.result"
  if [[ "$(plutil -extract status raw "$image.result")" != Accepted ]]; then
    cat "$image.result" >&2
    exit 1
  fi
  xcrun stapler staple "$image"
  xcrun stapler validate "$image"
  codesign --verify --strict "$image"
  spctl -a -t open --context context:primary-signature -vv "$image"
done
shasum -a 256 "${images[@]}" | tee SHA256SUMS

if [[ "${1:-}" != "--no-install" ]]; then
  cd "$repo"
  bash scripts/install-mac.sh --update-existing "$stage"
fi
