#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export HAPPY_DOMAIN=happy.example.org
before=$(sha256sum install.sh happy-*.yaml operations.yaml)
python3 scripts/render.py
python3 tests/render.py
[[ $before == "$(sha256sum install.sh happy-*.yaml operations.yaml)" ]]
for f in install.sh publish.sh; do bash -n "$f"; done
node --check desktop.mjs
bash tests/portainer.sh
node --test tests/{variant-d,accounts,combined,connections,broker,jobs,overflow,operations,review,triage-ui,cycle,discover,publish,source}.mjs
for f in worker/*.mjs agent/*.mjs dashboard/*.mjs dashboard/*.js; do node --check "$f"; done
for f in happy-*.yaml garm-portainer.yaml; do docker compose -f "$f" config -q; done
for f in happy-*.yaml; do
  JOB_PROJECT=example/demo docker compose -f "$f" -f operations.yaml -f telemetry.yaml config -q
  grep -q 'max-size: "10m", max-file: "3"' "$f"
done
! grep -q docker.sock happy-*.yaml operations.yaml telemetry.yaml publish.yaml || exit 1
./install.sh --check "$HAPPY_DOMAIN"
if ./install.sh --check 'bad.example.org/path'; then exit 1; fi
tmp=$(mktemp -d)
printf '%040d' 1 > "$tmp/observer"
TELEMETRY_FILE=$tmp/observer STATE_DIR=$tmp SOCKET_ROOT=$tmp BIND=127.0.0.1 PORT=19379 node dashboard/server.mjs &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; rm -f "$tmp/admin.key" "$tmp/observer"; rmdir "$tmp"' EXIT
url=http://127.0.0.1:19379/control/
for _ in {1..50}; do [[ -s $tmp/admin.key ]] && break; sleep 0.05; done
curl --noproxy '*' --retry 4 --retry-connrefused -fsS "$url" | grep Leitstand >/dev/null
api() { curl --noproxy '*' -sS -H "Authorization: Bearer $1" -H 'Content-Type: application/json' -d "$2" -w '%{http_code}' -o /dev/null "${url}api"; }
key=$(cat "$tmp/admin.key")
[[ $(api wrong '{"action":"state"}') == 401 ]]
[[ $(api "$key" '{"action":"state"}') == 200 ]]
[[ $(api "$key" '{"action":"shell","node":"hub"}') == 400 ]]
[[ $(api "$key" '{"action":"pair","node":"../"}') == 400 ]]
[[ $(api wrong '{"action":"operations","op":"status"}') == 401 ]]
[[ $(api "$key" '{"action":"operations","op":"status"}') == 200 ]]
[[ $(api "$key" '{"action":"operations","op":"issue","repo":"example/demo","issue":1}') == 400 ]]
observer=$(cat "$tmp/observer")
[[ $(api "$observer" '{"action":"operations","op":"status"}') == 401 ]]
[[ $(curl --noproxy '*' -sS -o /dev/null -w '%{http_code}' "${url}telemetry") == 401 ]]
curl --noproxy '*' -fsS -H "Authorization: Bearer $observer" "${url}telemetry" | node -e '
const data=JSON.parse(require("node:fs").readFileSync(0,"utf8"))
require("node:assert/strict").deepEqual(Object.keys(data).sort(),["lastTick","links","metrics","pressure","running","waiting"])
'
echo "Tests bestanden"
