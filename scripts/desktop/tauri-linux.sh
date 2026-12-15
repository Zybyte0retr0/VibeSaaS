#!/usr/bin/env bash
# Empacota a versão Tauri (TalkByte Ultra Leve) no Linux x64: .deb e AppImage em packages-tauri/.
# Uso: node scripts/desktop/stage-tauri.mjs && bash scripts/desktop/tauri-linux.sh /caminho/do/node-v24-oficial
# Pré-requisitos: apps/desktop-tauri compilado (cargo build --release) e npm run build feito. Nada aqui é versionado.
set -euo pipefail
node_bin=${1:?Informe o node oficial do Node 24 (linux-x64) já verificado contra SHASUMS256.txt}
[[ "$("$node_bin" --version)" == v24.* ]] || { echo 'Node 24 requerido'; exit 1; }
exe=apps/desktop-tauri/target/release/talkbyte-ultra
test -x "$exe" && test -d bundle-tauri/app || { echo 'Compile o app e rode stage-tauri.mjs antes'; exit 1; }
name=TalkByteUltra-0.1.0-preview.7
rm -rf deb-tauri
mkdir -p deb-tauri/{DEBIAN,opt/talkbyte-ultra,usr/share/applications,usr/share/icons/hicolor/512x512/apps} packages-tauri
cp "$exe" deb-tauri/opt/talkbyte-ultra/talkbyte-ultra
cp "$node_bin" deb-tauri/opt/talkbyte-ultra/node
cp -a bundle-tauri/app deb-tauri/opt/talkbyte-ultra/app
chmod 755 deb-tauri/opt/talkbyte-ultra/talkbyte-ultra deb-tauri/opt/talkbyte-ultra/node
cat >deb-tauri/DEBIAN/control <<'CONTROL'
Package: talkbyte-ultra
Version: 0.1.0~preview.7
Architecture: amd64
Maintainer: TalkByte <maintainer@example.invalid>
Depends: libwebkit2gtk-4.1-0, libgtk-3-0
Description: TalkByte desktop preview (Tauri, ultra leve)
CONTROL
cat >deb-tauri/usr/share/applications/talkbyte-ultra.desktop <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=TalkByte Ultra Leve
Exec=/opt/talkbyte-ultra/talkbyte-ultra
Icon=talkbyte-ultra
Categories=Network;Chat;
Terminal=false
DESKTOP
cp apps/desktop-tauri/icons/icon.png deb-tauri/usr/share/icons/hicolor/512x512/apps/talkbyte-ultra.png
dpkg-deb --root-owner-group -Zxz -z2 --build deb-tauri "packages-tauri/$name-linux-amd64.deb"
dpkg-deb --info "packages-tauri/$name-linux-amd64.deb"
# AppImage: mesmo appimagetool/runtime do Electron (hashes fixos). Usa o WebKitGTK do sistema (não embute).
appdir=bundle-tauri/appdir
rm -rf "$appdir"
cp -a deb-tauri/opt/talkbyte-ultra "$appdir"
sed 's|^Exec=.*|Exec=talkbyte-ultra|' deb-tauri/usr/share/applications/talkbyte-ultra.desktop >"$appdir/talkbyte-ultra.desktop"
cp apps/desktop-tauri/icons/icon.png "$appdir/talkbyte-ultra.png"
ln -sf talkbyte-ultra "$appdir/AppRun"
tools=${TALKBYTE_TOOLS:-bundle-tauri/tools}
mkdir -p "$tools"
if [ ! -x "$tools/tool" ]; then
  curl -fsSL --retry 2 https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage -o "$tools/tool"
  echo "e8c1169c4af66c3184d7ee110713d4be04befe671fa358e2c1591ee840553b03  $tools/tool" | sha256sum -c -
  chmod +x "$tools/tool"
fi
if [ ! -f "$tools/runtime" ]; then
  curl -fsSL --retry 2 https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64 -o "$tools/runtime"
  echo "617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46  $tools/runtime" | sha256sum -c -
fi
ARCH=x86_64 "$tools/tool" --appimage-extract-and-run --runtime-file "$tools/runtime" "$appdir" "packages-tauri/$name-linux-x86_64.AppImage"
