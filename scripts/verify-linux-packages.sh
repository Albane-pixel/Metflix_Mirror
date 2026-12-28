#!/usr/bin/env bash
set -euo pipefail

RELEASE_DIR="${1:-release}"

echo "Checking mpv availability..."
if ! command -v mpv >/dev/null 2>&1; then
  echo "WARNING: mpv binary not found in PATH. Install mpv before testing media playback on Ubuntu."
else
  mpv --version | head -n 1
fi

echo "Checking built Linux packages in '$RELEASE_DIR'..."
shopt -s nullglob
deb_files=("$RELEASE_DIR"/*.deb)
appimage_files=("$RELEASE_DIR"/*.AppImage)

if [ "${#deb_files[@]}" -eq 0 ] && [ "${#appimage_files[@]}" -eq 0 ]; then
  echo "No .deb or .AppImage artifacts found in '$RELEASE_DIR' yet (expected before desktop build is wired)."
  exit 0
fi

for deb in "${deb_files[@]}"; do
  echo "Inspecting Debian package: $deb"
  dpkg-deb --info "$deb"
done

for appimage in "${appimage_files[@]}"; do
  echo "Making AppImage executable: $appimage"
  chmod +x "$appimage"
done

echo "Linux package verification script completed."
