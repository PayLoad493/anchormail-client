#!/bin/sh

set -eu

APP_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$APP_DIR"

if [ ! -f ./anchor-mail ]; then
  printf '%s\n' "AnchorMail executable was not found at: $APP_DIR/anchor-mail" >&2
  exit 1
fi

chmod +x ./anchor-mail

if [ -f ./chrome-sandbox ]; then
  if [ "$(id -u)" -eq 0 ]; then
    chown root:root ./chrome-sandbox
    chmod 4755 ./chrome-sandbox
  elif command -v sudo >/dev/null 2>&1; then
    printf '%s\n' 'AnchorMail needs administrator permission to secure chrome-sandbox.'
    sudo chown root:root ./chrome-sandbox
    sudo chmod 4755 ./chrome-sandbox
  else
    printf '%s\n' 'sudo is required to set chrome-sandbox ownership and permissions.' >&2
    printf '%s\n' "Run as root: chown root:root '$APP_DIR/chrome-sandbox' && chmod 4755 '$APP_DIR/chrome-sandbox'" >&2
    exit 1
  fi
fi

exec ./anchor-mail "$@"
