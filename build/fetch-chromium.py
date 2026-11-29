#!/usr/bin/env python3
"""Prepare a separate pinned checkout. Never reset an existing dirty checkout."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent

def run(args, cwd, capture=False):
    return subprocess.run(args, cwd=cwd, check=True, text=True, stdout=subprocess.PIPE if capture else None).stdout

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--workspace', type=Path, default=ROOT / 'chromium-158')
    parser.add_argument('--skip-hooks', action='store_true')
    args = parser.parse_args()
    config = json.loads((ROOT / 'chromium-version.json').read_text())
    workspace = args.workspace.resolve()
    src = workspace / 'src'
    if not shutil.which('gclient'):
        parser.error('Install depot_tools separately and put it on PATH first')
    if src.exists():
        if not (src / '.git').exists():
            parser.error('Existing source directory is not a git checkout')
        if run(['git', 'status', '--porcelain', '--untracked-files=no'], src, True).strip() or (src / '.schauto-patch-state.json').exists():
            parser.error('Existing source is modified/patched; use another workspace. No files were reset.')
    workspace.mkdir(parents=True, exist_ok=True)
    gclient = workspace / '.gclient'
    content = 'solutions = [{"name": "src", "url": "https://chromium.googlesource.com/chromium/src.git", "managed": False, "custom_vars": {"checkout_android": False, "checkout_ios": False}}]\n'
    if gclient.exists() and gclient.read_text() != content:
        parser.error('An existing .gclient has different settings; use a new workspace')
    if not gclient.exists():
        gclient.write_text(content)
    if not src.exists():
        run(['git', 'clone', '--depth=1', '--branch', config['version'], 'https://chromium.googlesource.com/chromium/src.git', str(src)], workspace)
    run(['git', 'fetch', '--depth=1', 'origin', config['sourceRef']], src)
    run(['git', 'checkout', '--detach', config['sourceCommit']], src)
    if run(['git', 'rev-parse', 'HEAD'], src, True).strip() != config['sourceCommit']:
        raise RuntimeError('Source pin mismatch')
    if sys.platform == 'win32':
        os.environ['DEPOT_TOOLS_WIN_TOOLCHAIN'] = '0'
    gclient_cmd = shutil.which('gclient')
    run([gclient_cmd, 'sync', '--nohooks', '--no-history', '--revision', 'src@' + config['sourceCommit']], workspace)
    if not args.skip_hooks:
        run([gclient_cmd, 'runhooks'], workspace)
    print(f'Prepared {config["version"]}: {src}')

if __name__ == '__main__':
    main()
