#!/usr/bin/env python3
"""Build the pinned emulator with real console-frame hooks. No game data used."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
LOCK = json.loads((ROOT / 'emulator.lock.json').read_text())
CORE = {key: LOCK['core_source'][key] for key in ('url', 'commit')}
CORE['path'] = '.cache/pcsx-sources'
FRONTEND = {**LOCK['frontend_source'], 'path': '.cache/emulator-retroarch'}


def run(args, cwd=ROOT):
    print('+ ' + ' '.join(map(str, args)), flush=True)
    subprocess.run(list(map(str, args)), cwd=cwd, check=True)


def checkout(spec, check=False):
    target = ROOT / spec['path']
    initialized = (target / '.git').exists()
    if initialized:
        origin = subprocess.check_output(['git', 'remote', 'get-url', 'origin'], cwd=target, text=True).strip()
        if origin.removesuffix('.git') != spec['url'].removesuffix('.git'):
            raise RuntimeError(f'{target}: unexpected origin; use a fresh clone, not a reset.')
        result = subprocess.run(['git', 'rev-parse', '--verify', 'HEAD'], cwd=target,
                                text=True, capture_output=True)
        if result.returncode == 0:
            head = result.stdout.strip()
            if head != spec['commit']:
                raise RuntimeError(f'{target}: unexpected commit; use a fresh clone, not a reset.')
            print(f"Pinned checkout OK: {spec['path']} @ {head}")
            return
        # A network failure may leave a newly initialized checkout without HEAD.
        if any(p.name != '.git' for p in target.iterdir()):
            raise RuntimeError(f'{target}: unfinished checkout contains files; refusing to overwrite.')
    if not initialized and target.exists() and any(target.iterdir()):
        raise RuntimeError(f'{target}: existing non-Git snapshot; pin cannot be verified. '
                           'Keep it intact and run bootstrap in a fresh clone.')
    if check:
        raise RuntimeError(f"Missing pinned checkout: {spec['path']}")
    target.mkdir(parents=True, exist_ok=True)
    if not initialized:
        run(['git', 'init', str(target)])
        run(['git', 'remote', 'add', 'origin', spec['url']], target)
    run(['git', 'fetch', '--depth', '1', 'origin', spec['commit']], target)
    run(['git', 'checkout', '--detach', 'FETCH_HEAD'], target)
    checkout(spec, check=True)


def functions(nm, objects):
    """Return the functions that object files define and the symbols they need from others."""
    lines = [line.split() for line in subprocess.check_output([nm, *objects], text=True).splitlines()]
    defined = {fields[2] for fields in lines if len(fields) == 3 and fields[1] in 'Tt'}
    return defined, {fields[1] for fields in lines if len(fields) == 2 and fields[0] == 'U'} - defined


def check_pauses(script, console, needed, frontend):
    """The console's functions cannot be paused, so nothing they call may pause."""
    pausing = set(re.findall(r'(\w+)\.isAsync *= *true', script))
    if pausing != {'_emscripten_sleep', '___syscall_poll'}:
        raise RuntimeError('Review which imports can pause the emulator: ' + ', '.join(sorted(pausing)))
    if (console | needed) & frontend:
        raise RuntimeError('The console must not share functions with RetroArch: '
                           + ', '.join(sorted((console | needed) & frontend)))


def main():
    if sys.version_info < (3, 10):
        version = sys.version.split()[0]
        raise SystemExit(f'Building the emulator requires Python 3.10 or newer. Found {version} at {sys.executable}.')
    for tool in ('git', 'bash', 'make', 'node', 'npm'):
        if not shutil.which(tool):
            raise RuntimeError('Required tool is missing: ' + tool)
    run(['npm', 'ci', '--prefix', 'research/network'])
    sdk = LOCK['emsdk']
    for spec in (CORE, FRONTEND, sdk):
        checkout(spec)
    sdk_path = ROOT / sdk['path']
    run([sys.executable, 'emsdk.py', 'install', sdk['version']], sdk_path)
    run([sys.executable, 'emsdk.py', 'activate', sdk['version']], sdk_path)
    run([sys.executable, ROOT / 'tools/prepare-emulator-native.py'])

    def run_sdk(tool, *arguments):
        # SDK activation can clear an inherited EMSDK_PYTHON.
        script = ('export EMSDK_PYTHON="$2"\n'
                  'source "$1/emsdk_env.sh" >/dev/null 2>&1 || exit\n'
                  'export EMSDK_PYTHON="$2"\n'
                  'shift 2\n'
                  'exec "$@"')
        subprocess.run(['bash', '-c', script, 'emulator-build', str(sdk_path), sys.executable,
                        str(sdk_path / 'upstream/emscripten' / tool), *arguments], cwd=ROOT, check=True)

    # The core includes zlib.h before RetroArch links the zlib port.
    run_sdk('embuilder', 'build', 'zlib')
    run_sdk('emmake', 'make', '-C', str(ROOT / CORE['path']), '-f', 'Makefile.libretro',
            'platform=emscripten', 'HAVE_CHD=0', '-j4')
    frontend = ROOT / FRONTEND['path']
    nm = sdk_path / 'upstream/bin/llvm-nm'
    # Only libretro.c calls RetroArch, which may pause. The console itself does not.
    console, needed = functions(nm, [path for path in (ROOT / CORE['path']).rglob('*.o') if path.name != 'libretro.o'])
    (frontend / 'console-functions.txt').write_text('\n'.join(sorted(console)) + '\n')
    shutil.copyfile(ROOT / CORE['path'] / 'pcsx_rearmed_libretro_emscripten.bc', frontend / 'libretro_emscripten.bc')
    run_sdk('emmake', 'make', '-C', str(frontend), '-f', 'Makefile.emulatorjs',
            'HAVE_7ZIP=0', 'HAVE_CHD=0', 'HAVE_THREADS=0', 'ASYNC=1', 'HAVE_OPENGLES3=1',
            'STACK_SIZE=4194304', 'INITIAL_HEAP=536870912', 'HAVE_AL=1', 'HAVE_RWEBAUDIO=1',
            'TARGET=pcsx_rearmed_libretro.js', '-j4')
    check_pauses((frontend / 'pcsx_rearmed_libretro.js').read_text(), console, needed,
                 functions(nm, frontend.glob('obj-emscripten/**/*.o'))[0])
    files = {name: hashlib.sha256((frontend / name).read_bytes()).hexdigest()
             for name in ('pcsx_rearmed_libretro.js', 'pcsx_rearmed_libretro.wasm')}
    (ROOT / '.cache/emulator-native-build.json').write_text(json.dumps({'core': CORE, 'frontend': FRONTEND,
        'sdk': sdk, 'files': files, 'patches': {str(path.relative_to(ROOT)): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in [ROOT / 'tools/prepare-emulator-native.py', ROOT / 'research/emulator/sled-enhanced.c',
                         *sorted((ROOT / 'research/emulator').glob('sled-view.*'))]}}, indent=2) + '\n')
    print('Built native frame hooks. Run python3 server.py.')


if __name__ == '__main__':
    main()
