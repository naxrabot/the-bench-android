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
for rel in ['build/three.module.min.js', 'examples/jsm/loaders/GLTFLoader.js', 'examples/jsm/utils/BufferGeometryUtils.js', 'LICENSE']:
    (v / rel).parent.mkdir(parents=True, exist_ok=True); shutil.copy(three / rel, v / rel)
page = out / 'index.html'; html = page.read_text(encoding='utf-8')
html, n = re.subn(r'<script type="importmap">.*?</script>',
    '<script>window.BENCH_OFFLINE=true</script>\n<script type="importmap">{"imports":{"three":"/vendor/three/build/three.module.min.js","three/addons/":"/vendor/three/examples/jsm/"}}</script>',
    html, count=1, flags=re.S)
assert n == 1, 'importmap not found in index.html'
page.write_text(html, encoding='utf-8')
files = [p for p in out.rglob('*') if p.is_file()]
print(f'{len(files)} files, {sum(p.stat().st_size for p in files)/1048576:.1f} MB -> {out}')
