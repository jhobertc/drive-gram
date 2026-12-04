#!/bin/bash
# Gera o Drive Gram para Android: dist/Drive Gram.apk (Android 10+).
# A tela e o motor são JavaScript (web/ + o código do desktop em app_src/src), empacotados com esbuild.
set -euo pipefail

BASE="$(cd "$(dirname "$0")/.." && pwd)"
AND="$BASE/android"
APPSRC="$BASE/app_src"
WWW="$AND/app/src/main/assets/www"
TOOLS="$BASE/.androidtools"
export PATH="$HOME/.local/node/bin:$PATH"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export JAVA_HOME="${JAVA_HOME:-/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home}"
GRADLE=$(ls -d "$HOME"/.gradle/wrapper/dists/gradle-8.11.1-bin/*/gradle-8.11.1/bin/gradle | head -n 1)

[ -x "$TOOLS/node_modules/.bin/esbuild" ] || (mkdir -p "$TOOLS" && cd "$TOOLS" && echo '{"name":"androidtools","private":true}' > package.json && npm i --no-audit --no-fund esbuild@0.25)

# chave da API do Telegram: a mesma embutida no desktop (ofuscada)
[ -f "$APPSRC/src/chave-api.dat" ] || { echo "Falta app_src/src/chave-api.dat (chave do Telegram): veja o README."; exit 1; }
CHAVE=$(tr -d '\n' < "$APPSRC/src/chave-api.dat")

rm -rf "$WWW" && mkdir -p "$WWW"
cd "$AND"
NODE_PATH="$APPSRC/node_modules" "$TOOLS/node_modules/.bin/esbuild" web/app.js \
  --bundle --minify --platform=browser --format=iife --target=chrome90 --outfile="$WWW/app.js" \
  --inject:web/inject.js \
  --alias:fs=./web/shim-fs.js --alias:os=./web/shim-node.js --alias:util=./web/shim-node.js --alias:crypto=./web/shim-crypto.js \
  --alias:path="$APPSRC/node_modules/path-browserify" \
  --alias:net=./web/shim-vazio.js --alias:socks=./web/shim-vazio.js --alias:node-localstorage=./web/shim-vazio.js \
  --define:__CHAVE__="\"$CHAVE\"" --define:__VERSAO__="\"$(date +%d/%m\ %H:%M)\"" --define:__VERSAO_APP__="\"$(node -p "require('$APPSRC/package.json').version")\"" --define:global=globalThis --log-level=warning
# envio em Web Workers (cifra fora da thread da tela); "window" falso para o GramJS se ver como navegador
NODE_PATH="$APPSRC/node_modules" "$TOOLS/node_modules/.bin/esbuild" web/envio-worker.js \
  --bundle --minify --platform=browser --format=iife --target=chrome90 --outfile="$WWW/envio.js" \
  --banner:js="self.window=self;" --inject:web/inject.js \
  --alias:fs=./web/shim-fs.js --alias:os=./web/shim-node.js --alias:util=./web/shim-node.js --alias:crypto=./web/shim-crypto.js \
  --alias:path="$APPSRC/node_modules/path-browserify" \
  --alias:net=./web/shim-vazio.js --alias:socks=./web/shim-vazio.js --alias:node-localstorage=./web/shim-vazio.js \
  --define:global=globalThis --log-level=warning
cp web/index.html web/style.css "$WWW/"
sips -z 192 192 "$APPSRC/assets/icon.png" --out "$WWW/icon.png" >/dev/null

# ícones do app
for d in mdpi:48 hdpi:72 xhdpi:96 xxhdpi:144 xxxhdpi:192; do
  mkdir -p "$AND/app/src/main/res/mipmap-${d%%:*}"
  sips -z "${d##*:}" "${d##*:}" "$APPSRC/assets/icon.png" --out "$AND/app/src/main/res/mipmap-${d%%:*}/ic_launcher.png" >/dev/null
done
# ícone adaptativo (Android 8+): frente sem a borda do quadrado, dentro da área segura; refeito só quando o icon.png muda
FRENTE="$BASE/.androidtools/frente.png"
if [ ! -f "$FRENTE" ] || [ "$APPSRC/assets/icon.png" -nt "$FRENTE" ]; then
  swift "$AND/icone.swift" "$APPSRC/assets/icon.png" "$FRENTE" >/dev/null
fi
for d in mdpi:108 hdpi:162 xhdpi:216 xxhdpi:324 xxxhdpi:432; do
  sips -z "${d##*:}" "${d##*:}" "$FRENTE" --out "$AND/app/src/main/res/mipmap-${d%%:*}/ic_launcher_frente.png" >/dev/null
done

"$GRADLE" -p "$AND" -q assembleRelease
mkdir -p "$BASE/dist"
cp "$AND/app/build/outputs/apk/release/app-release.apk" "$BASE/dist/Drive Gram.apk"
echo "Pronto: $BASE/dist/Drive Gram.apk"
