#!/bin/bash
# Gera o Drive Gram para Windows (x64) a partir do Mac, sem Windows nem wine.
# Saída: dist/Drive Gram-Windows-<versão>.zip, dist/Drive Gram-Setup-<versão>.exe (precisa do Rosetta) e dist/win/Drive Gram.
# Runtime do Electron Windows, rclone.exe e winfsp.msi ficam em vendor/win.
set -euo pipefail

BASE="$(cd "$(dirname "$0")" && pwd)"
export PATH="$HOME/.local/node/bin:$PATH"
VER=$(node -p "require('$BASE/app_src/package.json').version")
OUT="$BASE/dist/win/Drive Gram"
TOOLS="$BASE/.wintools"

[ -d "$TOOLS/node_modules/electron-builder" ] || (mkdir -p "$TOOLS" && cd "$TOOLS" && npm init -y >/dev/null && npm i --no-audit --no-fund resedit@2 electron-builder@26)

rm -rf "$OUT" && mkdir -p "$(dirname "$OUT")"
cp -R "$BASE/vendor/win/electron" "$OUT"
mv "$OUT/electron.exe" "$OUT/Drive Gram.exe"
mkdir -p "$OUT/resources/app" "$OUT/resources/vendor"
cp -R "$BASE/app_src/." "$OUT/resources/app/"
cp "$BASE/vendor/win/rclone.exe" "$BASE/vendor/win/winfsp.msi" "$BASE/vendor/win/LICENSE-winfsp.txt" "$OUT/resources/vendor/"

# ícone .ico a partir do icon.png atual (entradas PNG, aceitas pelo Windows Vista+)
ICODIR=$(mktemp -d)
for sz in 16 24 32 48 64 128 256; do sips -s format png -z $sz $sz "$BASE/app_src/assets/icon.png" --out "$ICODIR/$sz.png" >/dev/null; done
python3 - "$ICODIR" "$BASE/app_src/assets/icon.ico" <<'PY'
import struct, sys, os
d, out = sys.argv[1], sys.argv[2]
sizes = [16, 24, 32, 48, 64, 128, 256]
datas = [open(os.path.join(d, f'{s}.png'), 'rb').read() for s in sizes]
head = struct.pack('<HHH', 0, 1, len(sizes))
off = 6 + 16 * len(sizes)
ents = b''
for s, b in zip(sizes, datas):
    ents += struct.pack('<BBBBHHII', s % 256, s % 256, 0, 0, 1, 32, len(b), off)
    off += len(b)
open(out, 'wb').write(head + ents + b''.join(datas))
PY
rm -rf "$ICODIR"
cp "$BASE/app_src/assets/icon.ico" "$OUT/resources/app/assets/icon.ico"

NODE_PATH="$TOOLS/node_modules" node "$BASE/helpers/win-exe.js" "$OUT/Drive Gram.exe" "$BASE/app_src/assets/icon.ico" "$VER"

# instalador NSIS (por usuário, sem pedir administrador; o WinFsp pede na 1ª vez que o app roda)
CFG=$(mktemp -d)
cat > "$CFG/package.json" <<JSON
{ "name": "drive-gram", "productName": "Drive Gram", "version": "$VER", "author": "Jhobert", "description": "Drive Gram" }
JSON
cat > "$CFG/builder.json" <<JSON
{
  "appId": "com.drivegram.app",
  "productName": "Drive Gram",
  "electronVersion": "45.5.0",
  "directories": { "output": "$BASE/dist/win-build" },
  "win": { "target": [{ "target": "nsis", "arch": ["x64"] }], "icon": "$BASE/app_src/assets/icon.ico", "signAndEditExecutable": false },
  "nsis": {
    "oneClick": false, "perMachine": false, "allowToChangeInstallationDirectory": true,
    "createDesktopShortcut": true, "createStartMenuShortcut": true, "shortcutName": "Drive Gram",
    "installerIcon": "$BASE/app_src/assets/icon.ico", "uninstallerIcon": "$BASE/app_src/assets/icon.ico",
    "artifactName": "Drive Gram-Setup-\${version}.exe"
  }
}
JSON
# zip: sempre (descompactar e abrir "Drive Gram.exe")
ZIP="$BASE/dist/Drive Gram-Windows-$VER.zip"
rm -f "$ZIP"; xattr -cr "$OUT"; ditto -c -k --norsrc --noextattr --noacl --keepParent "$OUT" "$ZIP"
echo "Pronto: $ZIP"
# instalador: o makensis do electron-builder é Intel, precisa do Rosetta (softwareupdate --install-rosetta)
if arch -x86_64 /usr/bin/true 2>/dev/null; then
  (cd "$CFG" && "$TOOLS/node_modules/.bin/electron-builder" --win --x64 --prepackaged "$OUT" --config builder.json)
  mv -f "$BASE/dist/win-build/Drive Gram-Setup-$VER.exe" "$BASE/dist/"
  echo "Pronto: $BASE/dist/Drive Gram-Setup-$VER.exe"
else
  echo "Instalador .exe pulado: falta o Rosetta."
fi
rm -rf "$BASE/dist/win-build" "$CFG"
