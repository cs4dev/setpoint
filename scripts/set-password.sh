#!/usr/bin/env bash
# Sets the shared site password. Only its hash is stored. Everyone has to sign in again.
# Asks for the password, or reads it from a file: scripts/set-password.sh <file>
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
if [ $# -gt 0 ]; then
  hash=$(server/target/debug/setpoint hash-password < "$1")
else
  read -rsp "New site password (at least 10 characters): " pw; echo
  read -rsp "Again: " again; echo
  [ "$pw" = "$again" ] || { echo "They do not match. Nothing changed."; exit 1; }
  hash=$(printf %s "$pw" | server/target/debug/setpoint hash-password)
fi
grep -v '^SITE_PASSWORD_HASH=' .env > .env.tmp
printf "SITE_PASSWORD_HASH='%s'\n" "$hash" >> .env.tmp
chmod 600 .env.tmp && mv .env.tmp .env
echo "Password set. Restart the server."
