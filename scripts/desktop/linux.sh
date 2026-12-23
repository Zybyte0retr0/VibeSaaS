#!/usr/bin/env bash
set -euo pipefail
version_js=$(dirname "$0")/version.mjs
name=TalkByte-$(node "$version_js" version)
deb_version=$(node "$version_js" debVersion)
mkdir -p deb/{DEBIAN,opt,usr/share/applications,usr/share/icons/hicolor/512x512/apps}
mv bundle/talkbyte bundle/TalkByte
cat >deb/DEBIAN/control <<CONTROL
Package: talkbyte-preview
Version: $deb_version
Architecture: amd64
Maintainer: TalkByte <maintainer@example.invalid>
Depends: libgtk-3-0, libnss3, libxss1, libxtst6, libgbm1, libasound2 | libasound2t64, libnotify4, libx11-xcb1
Description: TalkByte desktop preview
CONTROL
cat >deb/usr/share/applications/talkbyte.desktop <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=TalkByte
Exec=/opt/talkbyte-preview/TalkByte
Icon=talkbyte
Categories=Network;Chat;
Terminal=false
DESKTOP
cp apps/web/public/pwa/icon-512.png deb/usr/share/icons/hicolor/512x512/apps/talkbyte.png
cp -a bundle deb/opt/talkbyte-preview
chmod 4755 deb/opt/talkbyte-preview/chrome-sandbox
dpkg-deb --root-owner-group -Zxz -z2 --build deb "packages/$name-linux-amd64.deb"
dpkg-deb --info "packages/$name-linux-amd64.deb"
sed 's|^Exec=.*|Exec=TalkByte|' deb/usr/share/applications/talkbyte.desktop >bundle/talkbyte.desktop
cp apps/web/public/pwa/icon-512.png bundle/talkbyte.png
ln -s TalkByte bundle/AppRun
curl -fsSL --retry 2 https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage -o tool
echo 'e8c1169c4af66c3184d7ee110713d4be04befe671fa358e2c1591ee840553b03  tool' | sha256sum -c -
chmod +x tool
curl -fsSL --retry 2 https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64 -o runtime
echo '617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46  runtime' | sha256sum -c -
ARCH=x86_64 ./tool --appimage-extract-and-run --runtime-file runtime bundle "packages/$name-linux-x86_64.AppImage"
