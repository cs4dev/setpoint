#!/usr/bin/env bash
# Builds and starts Setpoint on the address in .env.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
(cd web && pnpm build) & web=$!
cargo build --release --manifest-path server/Cargo.toml
wait $web
docker compose up -d --wait
exec server/target/release/setpoint
