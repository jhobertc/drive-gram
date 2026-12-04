#!/bin/bash
set -euo pipefail

BASE="$(cd "$(dirname "$0")" && pwd)"
DIST="$BASE/dist"
APP="$DIST/Drive Gram.app"
ELECTRON_ZIP=$(ls "$HOME"/Library/Caches/electron/*/electron-v*-darwin-arm64.zip | head -n 1)

echo "Using Electron zip: $ELECTRON_ZIP"
rm -rf "$APP"
mkdir -p "$DIST"

# Extract Electron.app preserving symlinks/permissions using ditto
ditto -xk "$ELECTRON_ZIP" "$DIST/tmp_electron"
mv "$DIST/tmp_electron/Electron.app" "$APP"
rm -rf "$DIST/tmp_electron"

# Copy app source (already includes native modules)
mkdir -p "$APP/Contents/Resources/app"
cp -R "$BASE/app_src/." "$APP/Contents/Resources/app/"

# Copy rclone macOS arm64 binary
mkdir -p "$APP/Contents/Resources/vendor"
cp "$BASE/vendor/rclone" "$APP/Contents/Resources/vendor/rclone"
chmod +x "$APP/Contents/Resources/vendor/rclone"
cp "$BASE/helpers/sidebar" "$APP/Contents/Resources/vendor/sidebar"
chmod +x "$APP/Contents/Resources/vendor/sidebar"

# Build icon.icns from icon.png (using sips + pure Python ICNS writer)
ICONSET="$DIST/icon.iconset"
rm -rf "$ICONSET"
mkdir -p "$ICONSET"
SRC_PNG="$BASE/app_src/assets/icon.png"
for sz in 16 32 64 128 256 512 1024; do
  sips -s format png -z $sz $sz "$SRC_PNG" --out "$ICONSET/icon_${sz}.png" >/dev/null
done
python3 - "$ICONSET" "$APP/Contents/Resources/icon.icns" <<'PY'
import os, struct, sys
iconset, out_path = sys.argv[1], sys.argv[2]
types = [
    (b"icp4", "icon_16.png"),
    (b"icp5", "icon_32.png"),
    (b"icp6", "icon_64.png"),
    (b"ic07", "icon_128.png"),
    (b"ic08", "icon_256.png"),
    (b"ic09", "icon_512.png"),
    (b"ic10", "icon_1024.png"),
]
chunks = bytearray()
for ostype, fname in types:
    data = open(os.path.join(iconset, fname), "rb").read()
    chunks += ostype + struct.pack(">I", len(data) + 8) + data
with open(out_path, "wb") as f:
    f.write(b"icns" + struct.pack(">I", len(chunks) + 8) + chunks)
PY
rm -rf "$ICONSET"

# Rename executable & update Info.plist
mv "$APP/Contents/MacOS/Electron" "$APP/Contents/MacOS/Drive Gram"
PLIST="$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleExecutable Drive Gram" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleName Drive Gram" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName Drive Gram" "$PLIST" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string Drive Gram" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.drivegram.app" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion 0.9.2" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString 0.9.2" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleIconFile icon.icns" "$PLIST"

# Remove Electron default_app.asar if present
rm -f "$APP/Contents/Resources/default_app.asar"

# Strip quarantine & ad-hoc sign
xattr -cr "$APP" 2>/dev/null || true
codesign --force --deep --sign - "$APP"

echo "Built: $APP"

# bash build_mac_app.sh --instalar  -> copia para /Applications (feche o app antes)
if [ "${1:-}" = "--instalar" ]; then
  rm -rf "/Applications/Drive Gram.app"
  ditto "$APP" "/Applications/Drive Gram.app"
  echo "Instalado: /Applications/Drive Gram.app"
fi
