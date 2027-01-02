#!/usr/bin/env python3
"""Cold backup and isolated restore for the local happy-codex installer stack."""
import argparse
import fcntl
import json
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import tempfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

PROJECT = 'happy-codex'
SERVICES = {'caddy', 'dashboard', 'happy', 'hub', 'codex1', 'codex2', 'codex3',
            'runner-build', 'runner-test'}
VOLUMES = ['certs', 'caddyconfig', 'relaydata', 'admin', 'buildjoin', 'testjoin',
           *(f'{group}{i}' for group in ('home', 'work') for i in range(6)),
           *(f'link{i}' for i in range(4))]
CONFIG = ['compose.yaml', '.env', 'happy']
ARCHIVE = re.compile(r'happy-codex-\d{8}T\d{12}Z\.tar\.gpg')


def require(condition, message):
    if not condition:
        raise ValueError(message)


def private(path, directory=True):
    info = path.lstat()
    kind = stat.S_ISDIR if directory else stat.S_ISREG
    require(kind(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o077,
            'Eigentümer, Dateityp oder private Zugriffsrechte prüfen.')
    return path.resolve(strict=True)


def docker(*args):
    # Use only the host socket, never an inherited remote context.
    return subprocess.run(['docker', '--host', 'unix:///var/run/docker.sock', *args],  # noqa: S603, S607
                          check=True, capture_output=True, text=True, timeout=180,
                          env={'PATH': os.environ['PATH'], 'HOME': os.environ.get('HOME', '/root')}).stdout.strip()


def sources(stack):
    names = [f'{PROJECT}_{name}' for name in VOLUMES]
    items = json.loads(docker('volume', 'inspect', *names))
    paths = {}
    for item in items:
        labels = item['Labels'] or {}
        name = labels.get('com.docker.compose.volume')
        path = Path(item['Mountpoint'])
        require(item['Driver'] == 'local' and not item['Options'] and name in VOLUMES
                and labels.get('com.docker.compose.project') == PROJECT
                and item['Name'] == f'{PROJECT}_{name}' and path.is_absolute()
                and path.is_dir() and path == path.resolve() and path.name == '_data'
                and path.parent.name == item['Name'], 'Unerwartetes Docker-Volume.')
        paths[name] = path
    require(set(paths) == set(VOLUMES), 'Unvollständiger Volume-Satz.')
    return {'config': stack, **paths}


def check_contents(paths):
    for file in [*(paths['config'] / name for name in CONFIG), paths['admin'] / 'admin.key',
                 paths['relaydata'] / 'master.key']:
        require(stat.S_ISREG(file.lstat().st_mode) and file.stat().st_size,
                'Konfiguration oder Schlüssel fehlt.')
    database = paths['relaydata'] / 'pglite'
    require(not database.is_symlink() and database.is_dir() and any(database.iterdir()),
            'PGlite-Daten fehlen.')


def check_stopped():
    for name in VOLUMES:
        require(not docker('ps', '-q', '--filter', f'volume={PROJECT}_{name}'),
                'Ein Container verwendet noch ein Projektvolume.')


@contextmanager
def stopped():
    rows = docker('ps', '-a', '--no-trunc', '--filter', f'label=com.docker.compose.project={PROJECT}',
                  '--format', '{{.ID}} {{.Label "com.docker.compose.service"}} {{.State}}')
    seen = set()
    running = []
    for row in rows.splitlines():
        cid, service, state = row.split()
        require(service in (SERVICES | {'jobs'}) - seen and state in ('running', 'exited', 'created'),
                'Unerwarteter Dienst oder Containerzustand.')
        seen.add(service)
        if state == 'running':
            running.append(cid)
    require(SERVICES <= seen, 'Unvollständiger Stack.')
    try:
        if running:
            docker('stop', '--time', '60', *running)
            codes = docker('inspect', '--format', '{{.State.ExitCode}}', *running).splitlines()
            require(len(codes) == len(running) and all(c in ('0', '143') for c in codes),
                    'Unsauberer Container-Stopp. Protokolle prüfen.')
        check_stopped()
        yield
        check_stopped()
    finally:
        if running:
            try:
                docker('start', *running)
            except (OSError, subprocess.SubprocessError) as exc:
                raise RuntimeError('Wiederanlauf fehlgeschlagen! Stack sofort prüfen.') from exc


def archive_member(member):
    require(member.isfile() or member.isdir() or member.islnk() or member.issym(),
            'Nicht unterstützte Spezialdatei im Volume.')
    return member


def encrypt(paths, output, gpg, key):
    with subprocess.Popen([*gpg, '--cipher-algo', 'AES256', '--force-mdc', '--symmetric'],  # noqa: S603
                          stdin=subprocess.PIPE, stdout=output, stderr=subprocess.DEVNULL,
                          pass_fds=(key.fileno(),)) as process:
        with process.stdin, tarfile.open(fileobj=process.stdin, mode='w|') as archive:
            archive.add(paths['config'], 'config', recursive=False)
            for name in CONFIG:
                archive.add(paths['config'] / name, f'config/{name}')
            for name in VOLUMES:
                archive.inodes.clear()  # No hardlink across two separate volumes.
                archive.add(paths[name], name, filter=archive_member)
        require(process.wait() == 0, 'Verschlüsselung fehlgeschlagen.')
    output.flush()
    os.fsync(output.fileno())


def safe_member(member, destination):
    # Reject paths outside one volume even for otherwise valid tar links.
    root = member.name.split('/')[0]
    require(root in [*VOLUMES, 'config'] and '..' not in Path(member.name).parts,
            'Ungültiger Archivpfad.')
    if member.name == root:
        require(member.isdir(), 'Volume-Verzeichnis erwartet.')
    if member.issym() or member.islnk():
        base = Path(destination)
        if member.issym():
            base = (base / member.name).parent
        require((base / member.linkname).resolve().is_relative_to(Path(destination) / root),
                'Verweis außerhalb des Volumes.')
    tarfile.data_filter(member, destination)
    return archive_member(member).replace(mode=member.mode & 0o777, uname=None, gname=None)


def restore(source, scratch, gpg, key, target=None):
    key.seek(0)
    with tempfile.TemporaryFile(dir=scratch) as plain, tempfile.TemporaryDirectory(dir=scratch) as tmp:
        result = subprocess.run([*gpg, '--status-fd', '2', '--decrypt'], stdin=source,  # noqa: S603
                                stdout=plain, stderr=subprocess.PIPE, pass_fds=(key.fileno(),))
        require(result.returncode == 0 and b'[GNUPG:] GOODMDC' in result.stderr.splitlines(),
                'Entschlüsselung oder Integritätsprüfung fehlgeschlagen.')
        plain.seek(0)
        with tarfile.open(fileobj=plain, mode='r:') as archive:
            archive.extractall(tmp, numeric_owner=True, filter=safe_member)  # noqa: S202
        paths = {name: Path(tmp) / name for name in [*VOLUMES, 'config']}
        require(all(p.is_dir() and not p.is_symlink() for p in paths.values()),
                'Unvollständige Wiederherstellung.')
        check_contents(paths)
        if target:
            require(not os.path.lexists(target), 'Ziel existiert bereits.')
            os.rename(tmp, target)


@contextmanager
def directory_lock(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield fd
    finally:
        os.close(fd)


def create(args, scratch, gpg, key):
    require(args.allow_stop and args.keep >= 1, 'Wartungsfenster freigeben und mindestens ein Archiv behalten.')
    store = private(args.store)
    stack = private(args.stack)
    with directory_lock(stack), directory_lock(store) as store_fd:
        paths = sources(stack)
        for path in paths.values():
            require(not any(p.is_relative_to(path) for p in (store, scratch, args.key.resolve())),
                    'Ziel, Arbeitsbereich und Schlüssel außerhalb des Stacks ablegen.')
        check_contents(paths)
        name = datetime.now(timezone.utc).strftime('happy-codex-%Y%m%dT%H%M%S%fZ.tar.gpg')
        previous = sorted(p for p in store.iterdir() if ARCHIVE.fullmatch(p.name)
                          and p.is_file() and not p.is_symlink())
        require(not previous or previous[-1].name < name, 'UTC-Uhrzeit oder Archivnamen prüfen.')
        with tempfile.NamedTemporaryFile(dir=store, suffix='.part') as output:
            with stopped():
                check_contents(paths)
                encrypt(paths, output, gpg, key)
            output.seek(0)
            restore(output, scratch, gpg, key)
            os.link(output.name, store / name)
            os.fsync(store_fd)
            for old in previous[:max(0, len(previous) + 1 - args.keep)]:
                old.unlink()
        print('Sicherung und isolierter Rücklesetest erfolgreich.', name)


def interrupt(*_):
    raise InterruptedError('Unterbrochen')


def main():
    os.umask(0o077)
    signal.signal(signal.SIGTERM, interrupt)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--key', type=Path, required=True)
    parser.add_argument('--scratch', type=Path, required=True)
    commands = parser.add_subparsers(required=True, dest='command')
    backup = commands.add_parser('create')
    backup.add_argument('--allow-stop', action='store_true')
    backup.add_argument('--stack', type=Path, default=Path('/opt/happy-codex'))
    backup.add_argument('--store', type=Path, required=True)
    backup.add_argument('--keep', type=int, default=7)
    for command in ('test', 'restore'):
        sub = commands.add_parser(command)
        sub.add_argument('archive', type=Path)
        if command == 'restore':
            sub.add_argument('--target', type=Path, required=True)
    args = parser.parse_args()
    require(hasattr(tarfile, 'data_filter'), 'Gepatchtes Python mit tarfile.data_filter erforderlich.')
    require(shutil.which('gpg'), 'GnuPG fehlt.')
    scratch = private(args.scratch)
    with private(args.key, False).open('rb', buffering=0) as key, tempfile.TemporaryDirectory() as home:
        require(re.fullmatch(rb'[0-9a-fA-F]{64}\n?', key.read(66)), '64 Hex-Zeichen als Schlüssel erforderlich.')
        key.seek(0)
        gpg = ['gpg', '--no-options', '--homedir', home, '--batch', '--no-symkey-cache',
               '--pinentry-mode', 'loopback', '--passphrase-fd', str(key.fileno())]
        if args.command == 'create':
            create(args, scratch, gpg, key)
        else:
            target = None
            if args.command == 'restore':
                target = private(args.target.parent) / args.target.name
                require(target.parent == scratch and not os.path.lexists(target),
                        'Neues Ziel direkt im Arbeitsbereich wählen.')
            with args.archive.open('rb') as source:
                restore(source, scratch, gpg, key, target)
            print('Wiederherstellung geprüft.')


if __name__ == '__main__':
    try:
        main()
    except (Exception, KeyboardInterrupt) as error:
        detail = str(error) if type(error) in (ValueError, RuntimeError) else type(error).__name__
        sys.exit(f'Backup abgebrochen. {detail}')
