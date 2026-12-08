"""Build the portable Windows x64 edition from the shared editor page and assets."""

import argparse
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[2]
SOURCE = Path(__file__).resolve().parent
SDK_FILES = {
    'Microsoft.Web.WebView2.Core.dll': 'lib/net462/Microsoft.Web.WebView2.Core.dll',
    'Microsoft.Web.WebView2.WinForms.dll': 'lib/net462/Microsoft.Web.WebView2.WinForms.dll',
    'WebView2Loader.dll': 'runtimes/win-x64/native/WebView2Loader.dll',
    'Microsoft-WebView2-LICENSE.txt': 'LICENSE.txt',
}
ASSETS = (
    'assets/css/studio.css', 'assets/css/icons.css',
    'assets/images/cactus.svg', 'assets/images/ui-icons.svg',
    'assets/js/sol-editor.mjs', 'assets/js/sol-format.mjs',
    'assets/js/sol-sort.mjs', 'assets/js/sol-scan.mjs',
)


def desktop_html():
    _, _, body = (ROOT / 'swf/sol-editor.html').read_text(encoding='utf-8').split('---', 2)
    icon = (ROOT / '_includes/studio/icon.html').read_text(encoding='utf-8').strip()
    body = re.sub(r"{% include studio/icon\.html name='([a-z-]+)' %}",
                  lambda match: icon.replace('{{ include.name }}', match[1]), body)
    body = re.sub(r"{{ '(/[^']*)' \| relative_url }}", r'\1', body)
    body = re.sub(r"\?v={{ site\.time \| date: '%s' }}", '', body)
    if '{{' in body or '{%' in body:
        raise ValueError('The desktop page contains unsupported Jekyll markup')
    return '''<!doctype html>
<html lang="zh-CN" class="sol-desktop">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'">
  <title>Flash 存档编辑器 · 本地版</title>
  <link rel="icon" href="/assets/images/cactus.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/assets/css/studio.css">
  <link rel="stylesheet" href="/assets/css/icons.css">
</head>
<body>''' + body + '\n</body>\n</html>\n'


def build(sdk, output):
    compiler = (Path(os.environ['WINDIR']) / 'Microsoft.NET' / 'Framework64'
                / 'v4.0.30319' / 'csc.exe')
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as directory:
        package = Path(directory)
        with ZipFile(sdk) as archive:
            for target, member in SDK_FILES.items():
                (package / target).write_bytes(archive.read(member))
        for asset in ASSETS:
            destination = package / 'app' / asset
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / asset, destination)
        (package / 'app/index.html').write_text(desktop_html(), encoding='utf-8')
        shutil.copyfile(SOURCE / 'README.txt', package / 'README.txt')
        shutil.copyfile(ROOT / 'LICENSE', package / 'LICENSE.txt')
        subprocess.run([
            str(compiler), '/nologo', '/target:winexe', '/platform:x64', '/optimize+',
            '/codepage:65001', '/out:WestCreeperSolEditor.exe',
            '/reference:System.Web.Extensions.dll',
            '/reference:Microsoft.Web.WebView2.Core.dll',
            '/reference:Microsoft.Web.WebView2.WinForms.dll',
            str(SOURCE / 'Program.cs'), str(SOURCE / 'SaveCatalog.cs'),
        ], cwd=package, check=True)

        temporary_zip = package / 'package.zip'
        with ZipFile(temporary_zip, 'w', ZIP_DEFLATED, compresslevel=9) as archive:
            for path in sorted(package.rglob('*')):
                if path.is_file() and path != temporary_zip:
                    archive.write(path, path.relative_to(package))
        # Keep the output directory's ACL when building with an elevated account.
        staged = output.with_suffix('.zip.tmp')
        shutil.copyfile(temporary_zip, staged)
        staged.replace(output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sdk', type=Path, required=True, help='Official Microsoft.Web.WebView2 1.0.3537.50 .nupkg file')
    parser.add_argument('--out', type=Path, default=ROOT / 'assets/downloads/sol-editor-windows-x64.zip')
    arguments = parser.parse_args()
    build(arguments.sdk.resolve(), arguments.out.resolve())
