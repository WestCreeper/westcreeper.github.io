"""Package a locked Rust release build as a portable Windows x64 ZIP."""

import argparse
import json
import os
from pathlib import Path
import subprocess
from zipfile import ZIP_DEFLATED, ZipFile


SOURCE = Path(__file__).resolve().parent
ROOT = SOURCE.parents[1]


def package(executable, output, cargo, rustc, target):
    data = executable.read_bytes()
    pe = int.from_bytes(data[60:64], 'little')
    if data[:2] != b'MZ' or data[pe:pe + 6] != b'PE\x00\x00\x64\x86':
        raise ValueError('Expected a Windows x64 Rust executable')

    metadata = json.loads(subprocess.check_output([
        cargo, 'metadata', '--format-version', '1', '--locked', '--offline',
        '--filter-platform', target, '--manifest-path', str(SOURCE / 'Cargo.toml'),
    ], text=True, encoding='utf-8'))
    sysroot = subprocess.check_output([rustc, '--print', 'sysroot'], text=True, encoding='utf-8').strip()
    rust_docs = Path(sysroot) / 'share/doc/rust'
    output.parent.mkdir(parents=True, exist_ok=True)
    staged = output.with_suffix('.zip.tmp')
    try:
        with ZipFile(staged, 'w', ZIP_DEFLATED, compresslevel=9, strict_timestamps=False) as archive:
            archive.writestr('WestCreeperSolEditor.exe', data)
            archive.write(SOURCE / 'README.txt', 'README.txt')
            archive.write(ROOT / 'LICENSE', 'LICENSE.txt')
            archive.write(SOURCE / 'licenses/native-windows-gui.txt', 'licenses/native-windows-gui.txt')
            notices = []
            for dep in sorted(metadata['packages'], key=lambda dep: dep['name']):
                if not dep['source']:
                    continue
                identifier = f"{dep['name']}-{dep['version']}"
                notices.append(f"{identifier} ({dep['license'] or 'see license file'}) {dep['repository'] or ''}")
                directory = Path(dep['manifest_path']).parent
                for notice in sorted(directory.iterdir()):
                    if notice.is_file() and notice.name.upper().startswith(('LICENSE', 'COPYING', 'NOTICE', 'UNLICENSE')):
                        archive.write(notice, f'licenses/{identifier}/{notice.name}')
            archive.writestr('licenses/dependencies.txt', '\n'.join(notices) + '\n')
            archive.write(rust_docs / 'COPYRIGHT-library.html', 'licenses/rust/COPYRIGHT-library.html')
            for notice in sorted((rust_docs / 'licenses').glob('*.txt')):
                archive.write(notice, f'licenses/rust/licenses/{notice.name}')
        staged.replace(output)
    finally:
        if staged.exists():
            staged.unlink()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe', type=Path, required=True, help='Executable from cargo build --release --locked')
    parser.add_argument('--out', type=Path, default=ROOT / 'assets/downloads/sol-editor-windows-x64.zip')
    parser.add_argument('--target', default='x86_64-pc-windows-gnu')
    parser.add_argument('--cargo', default='cargo')
    parser.add_argument('--rustc', default=os.environ.get('RUSTC', 'rustc'))
    args = parser.parse_args()
    package(args.exe, args.out, args.cargo, args.rustc, args.target)
