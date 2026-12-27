#!/usr/bin/env python3
"""Check the console's SIMD renderer against the personal view's renderer. No game data used."""
from pathlib import Path
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
CORE = ROOT / '.cache/pcsx-sources'
SDK = ROOT / '.cache/emulator-emsdk'
node = shutil.which('node')
if not node or not CORE.is_dir() or not (SDK / 'upstream/emscripten/emcc').is_file():
    sys.exit('Install Node.js and run tools/build-emulator.py first.')
subprocess.run([sys.executable, str(ROOT / 'tools/prepare-emulator-native.py')], check=True)
flags = ['-O2', '-msimd128', '-mssse3', '-ffast-math', '-DHAVE_LIBRETRO', '-DNO_FRONTEND', '-DGPU_PEOPS',
         '-DSIMD_BUILD', '-DNEON_BUILD', '-DTEXTURE_CACHE_4BPP', '-DTEXTURE_CACHE_8BPP', '-w',
         *['-I' + str(CORE / path) for path in ('', 'include', 'deps/libretro-common/include')]]
sources = ['plugins/gpulib/gpu.c', 'plugins/gpulib/prim.c', 'plugins/dfxvideo/gpulib_if.c', 'frontend/sled-enhanced.c',
           'plugins/gpu_neon/psx_gpu/psx_gpu_simd.c']
with tempfile.TemporaryDirectory() as work:
    output = Path(work) / 'renderer-test.js'
    subprocess.run([sys.executable, str(SDK / 'upstream/emscripten/emcc.py'), *flags,
                    *[str(CORE / path) for path in sources], str(ROOT / 'research/emulator/renderer-test.c'),
                    '-sINITIAL_MEMORY=134217728', '-sENVIRONMENT=node', '-o', str(output)],
                   env={**os.environ, 'EM_CONFIG': str(SDK / '.emscripten')}, check=True)
    subprocess.run([node, str(output)], check=True, timeout=60)
