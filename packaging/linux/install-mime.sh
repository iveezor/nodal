#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

XDG_DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
MIME_DIR="${XDG_DATA_HOME}/mime"
MIME_PKG_DIR="${MIME_DIR}/packages"
APP_DIR="${XDG_DATA_HOME}/applications"
ICON_DIR="${XDG_DATA_HOME}/icons/hicolor/scalable/mimetypes"
APP_ICON_DIR="${XDG_DATA_HOME}/icons/hicolor/scalable/apps"

if [[ "${1:-}" == "--uninstall" ]]; then
  echo "Removing Nodal MIME type and desktop registration..."
  rm -f "${MIME_PKG_DIR}/x-nodal-canvas.xml"
  rm -f "${APP_DIR}/nodal.desktop"
  rm -f "${ICON_DIR}/application-x-nodal-canvas.svg"
  rm -f "${APP_ICON_DIR}/nodal.svg"
  command -v update-mime-database >/dev/null 2>&1 && update-mime-database "${MIME_DIR}" || true
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "${APP_DIR}" || true
  echo "Done."
  exit 0
fi

mkdir -p "${MIME_PKG_DIR}" "${APP_DIR}" "${ICON_DIR}" "${APP_ICON_DIR}"

cp "${SCRIPT_DIR}/x-nodal-canvas.xml" "${MIME_PKG_DIR}/x-nodal-canvas.xml"
cp "${SCRIPT_DIR}/nodal.desktop" "${APP_DIR}/nodal.desktop"

if [[ -f "${REPO_ROOT}/public/nodal-icon.svg" ]]; then
  cp "${REPO_ROOT}/public/nodal-icon.svg" "${ICON_DIR}/application-x-nodal-canvas.svg"
  cp "${REPO_ROOT}/public/nodal-icon.svg" "${APP_ICON_DIR}/nodal.svg"
fi

if command -v update-mime-database >/dev/null 2>&1; then
  update-mime-database "${MIME_DIR}"
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "${APP_DIR}"
fi

if command -v xdg-mime >/dev/null 2>&1; then
  xdg-mime default nodal.desktop application/x-nodal-canvas || true
fi

if command -v gtk-update-icon-cache >/dev/null 2>&1 && [[ -d "${XDG_DATA_HOME}/icons/hicolor" ]]; then
  gtk-update-icon-cache -f -t "${XDG_DATA_HOME}/icons/hicolor" >/dev/null 2>&1 || true
fi

echo "Registered .nodal MIME type (application/x-nodal-canvas) and Nodal desktop entry."
