#!/usr/bin/env python3
import argparse
from pathlib import Path
import shutil
import sys
import tempfile

parser = argparse.ArgumentParser(description='Fail before fetching Chromium when builder storage is insufficient')
parser.add_argument('workspace', type=Path)
parser.add_argument('--minimum-gib', type=int, default=120)
args = parser.parse_args()
existing = args.workspace.resolve()
while not existing.exists():
    existing = existing.parent
if ' ' in str(args.workspace.resolve()):
    parser.exit(1, 'Chromium source/toolchain paths must not contain spaces; choose another workspace.\n')
if sys.platform == 'linux':
    with tempfile.TemporaryDirectory(prefix='.schauto-fs-check-', dir=existing) as probe:
        (Path(probe) / 'CaseProbe').write_text('probe')
        if (Path(probe) / 'caseprobe').exists():
            parser.exit(1, 'Linux Chromium builds need a case-sensitive filesystem; use another workspace.\n')
free = shutil.disk_usage(existing).free / 1024**3
if free < args.minimum_gib:
    parser.exit(1, f'Chromium requires at least {args.minimum_gib} GiB free here; found {free:.1f} GiB. Configure a suitable builder; no cleanup was attempted.\n')
print(f'Disk preflight passed: {free:.1f} GiB free. Check RAM and job time limits separately.')
