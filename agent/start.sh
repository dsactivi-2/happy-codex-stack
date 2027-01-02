#!/bin/sh
set -eu
umask 077
export HOME=/home/node
cd /workspace
mkdir -p "$HOME/happy/config"
if [ ! -e "$HOME/happy/config/happy.toml" ]; then
  printf "%s\n" "[settings]" "happy_integration = true" "[harnesses.codex_cli]" > "$HOME/happy/config/happy.toml"
fi
exec node /opt/bridge.mjs
