#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
export HOME=$fixture
mkdir "$fixture"/{bin,stack,store,scratch}
# No Docker fallback, even when run on a host with a real daemon.
ln -s "$(command -v gpg)" "$fixture/bin/gpg"
cat > "$fixture/bin/docker" <<'MOCK'
#!/usr/bin/python3
import json, os, sys
from pathlib import Path
root = Path(os.environ['HOME'])
assert sys.argv[1:3] == ['--host', 'unix:///var/run/docker.sock']
command, *args = sys.argv[3:]
if command == 'volume':
    print(json.dumps([dict(Driver='local', Options=None, Name=n,
        Labels={'com.docker.compose.project':'happy-codex','com.docker.compose.volume':n.split('_')[1]},
        Mountpoint=str(root/n/'_data')) for n in args[1:]]))
elif command == 'ps' and '-a' in args:
    for name in 'happy hub caddy dashboard codex1 codex2 codex3 runner-build runner-test'.split():
        print('id-'+name, name, 'exited' if name == 'codex2' else 'running')
elif command == 'ps':
    if (root/'busy').exists(): print('other')
elif command == 'inspect':
    for _ in args[2:]: print('0')
elif command in ('stop','start'):
    assert 'id-codex2' not in args
    assert len(args) == (10 if command == 'stop' else 8)
    with (root/'events').open('a') as log: print(command, file=log)
    if command == 'stop' and (root/'fail').exists(): sys.exit(1)
else: sys.exit(1)
MOCK
chmod +x "$fixture/bin/docker"
for vol in certs caddyconfig relaydata admin buildjoin testjoin home{0..5} work{0..5} link{0..3}; do
  mkdir -p "$fixture/happy-codex_$vol/_data"
done
for file in stack/{compose.yaml,.env,happy} happy-codex_relaydata/_data/master.key happy-codex_admin/_data/{admin.key,boat.json} happy-codex_work5/_data/project; do
  printf 'synthetic-%s\n' "$file" > "$fixture/$file"
done
mkdir "$fixture/happy-codex_caddyconfig/_data/portainer"
for item in home0/.happy-gateways.json caddyconfig/portainer/ui.caddy admin/project-run.json admin/operations.json; do
  printf 'synthetic-%s\n' "$item" > "$fixture/happy-codex_${item%%/*}/_data/${item#*/}"
done
mkdir "$fixture/happy-codex_relaydata/_data/pglite"
echo fixture > "$fixture/happy-codex_relaydata/_data/pglite/db"
ln -s project "$fixture/happy-codex_work5/_data/link"
printf '%064d\n' 0 > "$fixture/key"
python=$(command -v python3)
run_backup() { PATH="$fixture/bin" "$python" -I backup/backup.py --key "$fixture/key" --scratch "$fixture/scratch" "$@"; }
create_backup() { run_backup create --stack "$fixture/stack" --store "$fixture/store" "$@"; }
reject() { if "$@" > "$fixture/out" 2>&1; then echo 'Fehler erwartet' >&2; exit 1; fi; }
reject create_backup
reject create_backup --allow-stop --keep 0
chmod 644 "$fixture/key"
reject create_backup --allow-stop
chmod 600 "$fixture/key"
[[ ! -e $fixture/events ]]
create_backup --allow-stop
[[ $(cat "$fixture/events") == $'stop\nstart' ]]
archives=("$fixture/store/"*.tar.gpg)
first=${archives[0]}
[[ $(stat -c %a "$first") == 600 ]]
reject grep -aq synthetic "$first"
run_backup test "$first"
result=$fixture/scratch/restored
run_backup restore "$first" --target "$result"
for item in home0/.happy-gateways.json caddyconfig/portainer/ui.caddy admin/project-run.json admin/operations.json; do
  cmp "$result/$item" "$fixture/happy-codex_${item%%/*}/_data/${item#*/}"
done
cmp "$result/config/.env" "$fixture/stack/.env"
cmp "$result/admin/boat.json" "$fixture/happy-codex_admin/_data/boat.json"
cmp "$result/relaydata/pglite/db" "$fixture/happy-codex_relaydata/_data/pglite/db"
cmp "$result/work5/link" "$fixture/happy-codex_work5/_data/project"
reject run_backup restore "$first" --target "$result"
reject run_backup restore "$first" --target "$fixture/outside"
printf '%064d\n' 1 > "$fixture/key"
reject run_backup test "$first"
printf '%064d\n' 0 > "$fixture/key"
head -c 50 "$first" > "$fixture/broken"
reject run_backup test "$fixture/broken"
exec 9<"$fixture/stack"
flock -n 9
reject create_backup --allow-stop
flock -u 9
for flag in busy fail; do
  : > "$fixture/events"
  touch "$fixture/$flag"
  reject create_backup --allow-stop --keep 1
  [[ $(tail -n 2 "$fixture/events") == $'stop\nstart' && -f $first ]]
  rm "$fixture/$flag"
done
ln -s ../../outside "$fixture/happy-codex_work5/_data/bad"
reject create_backup --allow-stop --keep 1
[[ -f $first && ! -e $fixture/outside ]]
rm "$fixture/happy-codex_work5/_data/bad"
touch "$fixture/store/other.tar.gpg"
create_backup --allow-stop --keep 1
[[ ! -e $first && -f $fixture/store/other.tar.gpg ]]
[[ $(find "$fixture/store" -type f | wc -l) -eq 2 ]]
[[ $(find "$fixture/scratch" -mindepth 1 -maxdepth 1 | wc -l) -eq 1 ]]
echo 'Backup-Tests erfolgreich.'
