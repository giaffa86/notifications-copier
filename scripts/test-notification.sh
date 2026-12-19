#!/usr/bin/env bash
# Sends a sample verification notification
# Usage: ./scripts/test-notification.sh [token]
set -euo pipefail

TOKEN="${1:-$((100000 + (RANDOM * 32768 + RANDOM) % 900000))}"
TITLE="Verification code"
SCHEMA_ID="org.gnome.shell.extensions.notifications-copier"
SCHEMA_DIR="${XDG_DATA_HOME:-${HOME}/.local/share}/gnome-shell/extensions/notifications-copier@giaffa86/schemas"
BODY="OTP: ${TOKEN}"

if [[ -f "${SCHEMA_DIR}/gschemas.compiled" ]]; then
  if request=$(gsettings --schemadir "${SCHEMA_DIR}" get "${SCHEMA_ID}" forget-token-request 2>/dev/null); then
    gsettings --schemadir "${SCHEMA_DIR}" set "${SCHEMA_ID}" forget-token-request "$(( (${request##* } + 1) & 0xFFFFFFFF ))"
  else
    gsettings --schemadir "${SCHEMA_DIR}" reset "${SCHEMA_ID}" last-copied-token
  fi
fi

gdbus call --session \
  --dest org.freedesktop.Notifications \
  --object-path /org/freedesktop/Notifications \
  --method org.freedesktop.Notifications.Notify \
  "Notifications Copier Test" \
  0 \
  "" \
  "${TITLE}" \
  "${BODY}" \
  "[]" \
  "{}" \
  5000
