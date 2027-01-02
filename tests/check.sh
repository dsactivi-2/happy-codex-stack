#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export HAPPY_DOMAIN=happy.example.org
before=$(sha256sum install.sh happy-*.yaml)
python3 scripts/render.py
[[ $before == "$(sha256sum install.sh happy-*.yaml)" ]]
for f in install.sh publish.sh; do bash -n "$f"; done
node --check desktop.mjs
node --test tests/variant-d.mjs tests/accounts.mjs
for f in agent/*.mjs dashboard/*.mjs dashboard/*.js; do node --check "$f"; done
for f in happy-*.yaml garm-portainer.yaml; do docker compose -f "$f" config -q; done
! grep -q docker.sock happy-*.yaml || exit 1
./install.sh --check "$HAPPY_DOMAIN"
if ./install.sh --check 'bad.example.org/path'; then exit 1; fi
tmp=$(mktemp -d)
STATE_DIR=$tmp SOCKET_ROOT=$tmp BIND=127.0.0.1 PORT=19379 node dashboard/server.mjs &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; rm -f "$tmp/admin.key"; rmdir "$tmp"' EXIT
url=http://127.0.0.1:19379/control/
for _ in {1..50}; do [[ -s $tmp/admin.key ]] && break; sleep 0.05; done
curl --noproxy '*' --retry 4 --retry-connrefused -fsS "$url" | grep Leitstand >/dev/null
api() { curl --noproxy '*' -sS -H "Authorization: Bearer $1" -H 'Content-Type: application/json' -d "$2" -w '%{http_code}' -o /dev/null "${url}api"; }
key=$(cat "$tmp/admin.key")
[[ $(api wrong '{"action":"state"}') == 401 ]]
[[ $(api "$key" '{"action":"state"}') == 200 ]]
[[ $(api "$key" '{"action":"shell","node":"hub"}') == 400 ]]
[[ $(api "$key" '{"action":"pair","node":"../"}') == 400 ]]
echo "Tests bestanden"
