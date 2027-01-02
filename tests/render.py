"""Verify actual Compose interpolation without creating containers."""
import json
import os
import subprocess
from pathlib import Path


def check(script, filename, source):
    body = script.split(f"cat >{filename} <<'HAPPY_FILE'\n", 1)[1].split('\nHAPPY_FILE\n', 1)[0]
    expected = Path(source).read_text().rstrip()
    # Compose config re-escapes literal dollar signs for another parse on some releases.
    assert body in (expected, expected.replace("$", "$$")), source


for variant in ('happy-prebuilt.yaml', 'happy-portainer.yaml'):
    command = ['docker', 'compose', '-f', variant, '-f', 'operations.yaml', '-f', 'telemetry.yaml',
               'config', '--format', 'json']
    config = json.loads(subprocess.check_output(command, env={**os.environ, 'HAPPY_DOMAIN': 'example.org',
                                                             'JOB_PROJECT': 'example/demo', 'OVERFLOW_PROJECT': ''}))
    services = config['services']
    assert len(services) == 10
    for service in services.values():
        assert service['logging']['driver'] == 'local'
        assert 'docker.sock' not in str(service.get('volumes', []))
    jobs, dashboard = services['jobs'], services['dashboard']
    assert dashboard['logging']['options'] == {'max-file': '3', 'max-size': '10m'}
    assert dashboard['environment']['OVERFLOW_PROJECT'] == ''
    assert 'ports' not in jobs
    assert [v['source'] for v in jobs['volumes'] if v['type'] == 'volume'] == ['joblink']
    assert all(m['read_only'] for m in dashboard['volumes'] if m.get('source') == 'joblink')
    assert {s['source'] for s in dashboard['secrets']} == {'github-read', 'telemetry-read'}
    for location, name, prefix in [('dashboard', dashboard, ''), ('worker', jobs, '/opt/')]:
        script = name['command'][0]
        subprocess.run(['sh', '-n'], input=script, text=True, check=True)
        for source in Path(location).iterdir():
            if source.is_file() and source.suffix in ['.js', '.mjs', '.css', '.html']:
                check(script, prefix + source.name, source)
    if variant == 'happy-portainer.yaml':
        check(services['hub']['command'][0], '/opt/bridge.mjs', 'agent/bridge.mjs')
