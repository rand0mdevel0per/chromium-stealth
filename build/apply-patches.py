#!/usr/bin/env python3
"""Canonical, pinned, fail-closed patch application. Never run from downloaded sources."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import tempfile


def digest(data):
    return hashlib.sha256(data).hexdigest()


def inside(root, relative):
    candidate = root / relative
    if not candidate.resolve().is_relative_to(root.resolve()):
        raise ValueError(f"Path escapes source root: {relative}")
    return candidate


def atomic_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix='.schauto-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def apply(src, repo, check=False):
    src, repo = Path(src).resolve(), Path(repo).resolve()
    config = json.loads((repo / 'chromium-version.json').read_text())
    ops_data = (repo / 'build/patches158.json').read_bytes()
    bases_data = (repo / 'build/patch-bases.json').read_bytes()
    ops, bases = json.loads(ops_data), json.loads(bases_data)
    copies = {f'third_party/blink/renderer/core/privacy/{name}': (repo / 'chromium-patches' / name).read_bytes()
              for name in ['fingerprint_toolkit.h', 'fingerprint_toolkit.cc']}
    patch_digest = digest(ops_data + bases_data + b''.join(copies.values()))
    version = dict(line.split('=', 1) for line in (src / 'chrome/VERSION').read_text().splitlines() if '=' in line)
    actual = '.'.join(version[key] for key in ['MAJOR', 'MINOR', 'BUILD', 'PATCH'])
    if actual != config['version']:
        raise ValueError(f"Expected Chromium {config['version']}, found {actual}; existing source was not changed")
    state_path = src / '.schauto-patch-state.json'
    if state_path.exists():
        state = json.loads(state_path.read_text())
        if state.get('patchDigest') != patch_digest or state.get('sourceCommit') != config['sourceCommit']:
            raise ValueError('Different patch set already present; use a separate clean checkout')
        if any(digest(inside(src, name).read_bytes()) != sha for name, sha in state['files'].items()):
            raise ValueError('Applied files were subsequently modified; refusing to overwrite them')
        print('Already applied: all patched file hashes verified')
        return state
    before = {}
    for name, expected in bases.items():
        data = inside(src, name).read_bytes()
        # Windows checkouts may use CRLF; hash the canonical source text.
        canonical = data.replace(b'\r\n', b'\n')
        if digest(canonical) != expected:
            raise ValueError(f'Upstream source hash mismatch: {name}; no changes made')
        before[name] = data
    after = {name: data.decode('utf8').replace('\r\n', '\n') for name, data in before.items()}
    for op in ops:
        text = after[op['path']]
        if text.count(op['before']) != 1:
            raise ValueError(f"Missing or ambiguous patch anchor: {op['path']}; no changes made")
        after[op['path']] = text.replace(op['before'], op['after'], 1)
    output = {name: text.encode('utf8') for name, text in after.items()}
    for name, data in copies.items():
        path = inside(src, name)
        if path.exists():
            raise ValueError(f'Untracked toolkit already exists: {name}; use a clean checkout')
        before[name] = None
        output[name] = data
    state = dict(schemaVersion=1, version=config['version'], sourceCommit=config['sourceCommit'],
                 patchSet=config['patchSet'], patchDigest=patch_digest,
                 wiredCapabilities=['canvas-readback', 'webgl'],
                 files={name: digest(data) for name, data in output.items()})
    if check:
        print(f'Preflight passed: {len(output)} files; no changes made')
        return state
    written = []
    try:
        for name, data in output.items():
            atomic_write(inside(src, name), data)
            written.append(name)
        atomic_write(state_path, (json.dumps(state, indent=2) + '\n').encode())
    except BaseException:
        for name in reversed(written):
            path = inside(src, name)
            if before[name] is None:
                path.unlink(missing_ok=True)
            else:
                atomic_write(path, before[name])
        raise
    print(f'Applied {config["patchSet"]}; compilation and native behavioral verification are still required')
    return state


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--chromium-src', type=Path, required=True)
    parser.add_argument('--schauto-root', type=Path, default=Path(__file__).resolve().parent.parent)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    try:
        apply(args.chromium_src.resolve(), args.schauto_root.resolve(), args.check)
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f'Patch application failed: {error}\n')


if __name__ == '__main__':
    main()
