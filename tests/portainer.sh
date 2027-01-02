#!/usr/bin/env bash
# Exercise the generated control script with a closed command path. Never call Docker.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
mkdir "$root/bin"
for program in grep sed; do ln -s "$(command -v "$program")" "$root/bin/$program"; done
sed -n "/^cat >happy <<'CONTROL'$/,/^CONTROL$/p" install.sh | sed '1d;$d;s|^cd /opt/happy-codex$|cd "$HOME"|' >"$root/happy"
printf 'HAPPY_DOMAIN=stack.example.org\n' >"$root/.env"
cat >"$root/bin/docker" <<'MOCK'
#!/bin/bash
set -eu
printf '%s\n' "$*" >>"$HOME/events"
case "$*" in
  'port happy-portainer 9443/tcp') echo "${BINDING:-127.0.0.1:9443}";;
  'network inspect happy-codex_management --format '*) [[ -z ${ATTACHED:-} ]] || echo happy-portainer;;
  'network connect happy-codex_management happy-portainer') :;;
  'compose -p happy-codex -f compose.yaml ps') echo stack-status;;
  'compose -p happy-codex -f compose.yaml exec -T dashboard node /tmp/runners.mjs') echo runner-status;;
  'compose -p happy-codex -f compose.yaml exec -T caddy sh -ec '*)
    [[ $* == *'caddy validate --config /config/portainer/ui.new'*'mv /config/portainer/ui.new /config/portainer/ui.caddy'*'caddy reload --config /etc/caddy/Caddyfile'* ]]
    while IFS= read -r line; do printf '%s\n' "$line"; done >"$HOME/site";;
  'compose -p happy-codex -f compose.yaml exec -T caddy rm -f /config/portainer/ui.caddy') :;;
  'compose -p happy-codex -f compose.yaml exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile') :;;
  *) exit 2;;
esac
MOCK
chmod +x "$root/bin/docker"
control(){ HOME=$root PATH=$root/bin SSH_CONNECTION='192.0.2.11 1111 192.0.2.12 22' /bin/bash "$root/happy" "$@"; }
[[ $(control status) == stack-status && $(control runners) == runner-status ]]
if control portainer stack.example.org >/dev/null; then exit 1; fi
if control portainer admin.example.org 192.0.2.0/24 >/dev/null; then exit 1; fi
if BINDING=0.0.0.0:9443 control portainer admin.example.org >/dev/null; then exit 1; fi
[[ ! -e $root/site ]]
control portainer admin.example.org >/dev/null
grep -Fxq '  @admin remote_ip 192.0.2.11' "$root/site"
grep -Fxq '    reverse_proxy happy-portainer:9000' "$root/site"
grep -Fxq '  respond 403' "$root/site"
ATTACHED=yes control portainer admin.example.org 2001:db8::12 >/dev/null
grep -Fxq '  @admin remote_ip 2001:db8::12' "$root/site"
[[ $(grep -c '^network connect ' "$root/events") == 1 ]]
control portainer off
grep -q 'rm -f /config/portainer/ui.caddy' "$root/events"
grep -q 'caddy reload' < <(tail -1 "$root/events")
echo 'Portainer-Steuerung mit Docker-Dummy geprüft.'
