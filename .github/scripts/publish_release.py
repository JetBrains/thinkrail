import json
import subprocess
import sys
from pathlib import Path

from desktop_updates import DEFAULT_REPOSITORY, command_error, run_command, sha256


def release(*args):
    return ['gh', 'release', *args, '--repo', DEFAULT_REPOSITORY]


def view(tag):
    result = run_command(release('view', tag, '--json', 'isDraft,isPrerelease,tagName,assets'))
    if result.returncode:
        if command_error(result) == 'release not found':
            return None
        raise RuntimeError(command_error(result))
    return json.loads(result.stdout)


def pending(release_data, tag, nightly, expected):
    if release_data['tagName'] != tag or release_data['isPrerelease'] is not nightly:
        raise ValueError(f'wrong release for {tag}')
    missing = set(expected)
    for asset in release_data['assets']:
        name = asset['name']
        if name not in missing:
            raise ValueError(f'unexpected release asset: {name}')
        if release_data['isDraft'] and asset['state'] == 'starter':
            continue
        if asset['state'] != 'uploaded' or (asset['size'], asset.get('digest')) != expected[name]:
            raise ValueError(f'conflicting release asset: {name}')
        missing.remove(name)
    return sorted(missing)


def publish(directory, channel, version, previous):
    tag = f'v{version}'
    nightly = channel == 'nightly'
    expected = {p.name: (p.stat().st_size, f'sha256:{sha256(p)}') for p in directory.iterdir()}
    current = view(tag)
    if current is None:
        title = f'Nightly {version}' if nightly else tag
        args = ['create', tag, '--draft', '--verify-tag', '--generate-notes', '--title', title]
        if nightly:
            args.append('--prerelease')
        if previous:
            args.extend(['--notes-start-tag', previous])
        subprocess.run(release(*args), check=True)
        current = view(tag)
    missing = pending(current, tag, nightly, expected)
    if current['isDraft']:
        if missing:
            for asset in current['assets']:
                if asset['state'] == 'starter':
                    subprocess.run(release('delete-asset', tag, asset['name'], '--yes'), check=True)
            subprocess.run(release('upload', tag, *(str(directory / name) for name in missing)), check=True)
            current = view(tag)
            if pending(current, tag, nightly, expected):
                raise ValueError(f'incomplete draft for {tag}')
        subprocess.run(release('edit', tag, '--draft=false'), check=True)
        current = view(tag)
    if current['isDraft'] or pending(current, tag, nightly, expected):
        raise ValueError(f'incomplete public release for {tag}')


if __name__ == '__main__':
    publish(Path(sys.argv[1]), *sys.argv[2:])
