#!/usr/bin/env bash
# Prepares this machine: packages, .env, database. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"

(cd web && pnpm install --frozen-lockfile)
cargo build --manifest-path server/Cargo.toml

if [ ! -f .env ]; then
  zone=$(readlink /etc/localtime | sed 's|.*zoneinfo/||')
  (umask 077; sed -e "s|__DB_PASSWORD__|$(openssl rand -hex 24)|" -e "s|__VAPID__|$(server/target/debug/setpoint new-vapid-key)|" \
    -e "s|__TIMEZONE__|${zone:-UTC}|" .env.example > .env)
  echo "Created .env"
fi
docker compose up -d --wait
grep -q "^SITE_PASSWORD_HASH=." .env || echo "Next: bash scripts/set-password.sh"
