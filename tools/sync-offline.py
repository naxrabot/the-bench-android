#!/usr/bin/env python3
"""Copy the game into the offline app.

    python3 tools/sync-offline.py <the-bench/public folder> <three.js package folder>

Copies the game's files to app/src/offline/assets/game, adds three.js next to them (the online game loads it
from a CDN), and marks the page as the offline build. After running it, raise offline-version.txt and push.
"""
import re, shutil, sys
from pathlib import Path
src, three = Path(sys.argv[1]), Path(sys.argv[2])
out = Path(__file__).resolve().parent.parent / 'app/src/offline/assets/game'
if out.exists(): shutil.rmtree(out)
shutil.copytree(src, out, ignore=shutil.ignore_patterns('lab2', '*.map', '.DS_Store'))
v = out / 'vendor/three'
# three.js itself goes in "core", not "build": the repo's .gitignore skips every folder called build
for rel, to in [('build/three.module.min.js', 'core/three.module.min.js'), ('examples/jsm/loaders/GLTFLoader.js',) * 2, ('examples/jsm/utils/BufferGeometryUtils.js',) * 2, ('LICENSE',) * 2]:
    (v / to).parent.mkdir(parents=True, exist_ok=True); shutil.copy(three / rel, v / to)
page = out / 'index.html'; html = page.read_text(encoding='utf-8')
html, n = re.subn(r'<script type="importmap">.*?</script>',
    '<script>window.BENCH_OFFLINE=true</script>\n<script type="importmap">{"imports":{"three":"/vendor/three/core/three.module.min.js","three/addons/":"/vendor/three/examples/jsm/"}}</script>',
    html, count=1, flags=re.S)
assert n == 1, 'importmap not found in index.html'
page.write_text(html, encoding='utf-8')
files = [p for p in out.rglob('*') if p.is_file()]
import subprocess
ignored = subprocess.run(['git', 'check-ignore', *map(str, files)], capture_output=True, text=True, cwd=out).stdout.split()
assert not ignored, f'these files are git-ignored and would be missing from the app: {ignored}'
print(f'{len(files)} files, {sum(p.stat().st_size for p in files)/1048576:.1f} MB -> {out}')
