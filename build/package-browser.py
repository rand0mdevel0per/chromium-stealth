#!/usr/bin/env python3
"""Package GN runtime dependencies, never a guessed library list."""
import argparse
import hashlib
import json
from pathlib import Path
import platform
import stat
import zipfile

ROOT = Path(__file__).resolve().parent.parent

def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

def package(src, out, dependencies, verification, destination, target):
    src, out, destination = Path(src).resolve(), Path(out).resolve(), Path(destination).resolve()
    config = json.loads((ROOT / 'chromium-version.json').read_text())
    spec = config['platforms'][target]
    proof = json.loads(verification.read_text())
    patch_state = json.loads((src / '.schauto-patch-state.json').read_text())
    binary = out / spec['executable']
    for key in ['version', 'sourceCommit', 'patchSet']:
        if proof[key] != config[key] or patch_state[key] != config[key]:
            raise ValueError(f'Verification/build identity mismatch: {key}')
    if proof['executableSha256'] != sha(binary) or sorted(proof['capabilities']) != ['canvas-readback', 'webgl']:
        raise ValueError('Native verification does not match this binary/capability set')
    engine = out / ('chrome.dll' if target.startswith('win32') else spec['executable'])
    if proof.get('engineSha256') != sha(engine):
        raise ValueError('Native proof does not match the engine binary')
    for name, expected in patch_state['files'].items():
        if sha(src / name) != expected:
            raise ValueError(f'Patched source changed after application: {name}')
    files = {}
    for line in dependencies.read_text(encoding='utf-8-sig').splitlines():
        entry = line.strip()
        if not entry:
            continue
        normalized = entry[2:] if entry.startswith('./') else entry
        # gn runtime_deps for //chrome:chrome includes test-only gen/ and pyproto/ trees.
        if normalized.startswith(('gen/', 'pyproto/')) or normalized.endswith('.info'):
            continue
        path = (src / entry[2:]) if entry.startswith('//') else (out / entry)
        path = path.resolve()
        if not path.is_relative_to(out):
            raise ValueError(f'Runtime dependency outside output directory requires an explicit packaging rule: {entry}')
        if not path.exists():
            raise ValueError(f'Missing runtime dependency: {entry}')
        for child in (path.rglob('*') if path.is_dir() else [path]):
            if child.is_file():
                resolved = child.resolve()
                if not resolved.is_relative_to(out):
                    raise ValueError(f'Runtime symlink escapes output: {child}')
                files[resolved.relative_to(out).as_posix()] = resolved
    if spec['executable'] not in files:
        raise ValueError('GN runtime dependency list omitted the browser executable')
    if not any(name.endswith('.pak') for name in files):
        raise ValueError('No runtime resource packs in dependency list')
    files['LICENSE.chromium'] = src / 'LICENSE'
    destination.mkdir(parents=True, exist_ok=True)
    archive = destination / spec['archive']
    if archive.exists() or archive.with_suffix(archive.suffix + '.json').exists():
        raise ValueError('Refusing to overwrite an existing distribution; use a fresh destination')
    with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for name, path in sorted(files.items()):
            z.write(path, name)
    os_name, arch = target.split('-')
    manifest = dict(schemaVersion=1, version=config['version'], sourceCommit=config['sourceCommit'], patchSet=config['patchSet'],
                    platform=os_name, arch=arch, executable=spec['executable'], executableSha256=sha(binary),
                    archive=spec['archive'], archiveSha256=sha(archive), capabilities=proof['capabilities'],
                    files={name: sha(path) for name, path in files.items()})
    archive.with_suffix(archive.suffix + '.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print(archive)

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--chromium-src', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--runtime-deps', type=Path, required=True)
    parser.add_argument('--verification', type=Path, required=True)
    parser.add_argument('--destination', type=Path, required=True)
    parser.add_argument('--target', choices=['linux-x64', 'win32-x64'], required=True)
    args = parser.parse_args()
    package(args.chromium_src.resolve(), args.out.resolve(), args.runtime_deps, args.verification, args.destination.resolve(), args.target)
