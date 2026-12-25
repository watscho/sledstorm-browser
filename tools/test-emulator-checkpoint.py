#!/usr/bin/env python3
"""Exercise the generated Netplay checkpoint path without a disc or network."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
CORE = ROOT / '.cache/pcsx-sources'
FRONTEND = ROOT / '.cache/emulator-retroarch'
cc = shutil.which('clang') or shutil.which('cc')
if not cc or not CORE.is_dir() or not FRONTEND.is_dir():
    sys.exit('Install a C compiler and run tools/build-emulator.py first.')
subprocess.run([sys.executable, ROOT / 'tools/prepare-emulator-native.py'], check=True)
net = (FRONTEND / 'network/netplay/netplay_frontend.c').read_text()
misc = (CORE / 'libpcsxcore/misc.c').read_text()
sound = (CORE / 'plugins/dfsound/freeze.c').read_text()
cdrom = (CORE / 'libpcsxcore/cdrom.c').read_text()


def section(source, start, end):
    return source[source.index(start):source.index(end, source.index(start))]


# Compile the generated code with just the affected fields and a recording
# RetroArch callback. Exercise the original raw and NETPLAY1 entry paths.
route = section(net, 'static bool netplay_process_savestate1(', '\nstatic bool netplay_build_savestate(')
assert 'sled_restore_netplay(' in route, 'Netplay still takes the ordinary savestate route'
assert route.count('sled_restore_netplay(') == 2 and 'core_unserialize_special(' not in route
assert misc.index('sled_checkpoint_save(buf') < misc.index('SaveFuncs.write(f, buf, EX_SCREENPIC_SIZE)')
load = section(misc, 'int LoadState(', '\nint CheckState(')
assert load.index('R3000ACPU_NOTIFY_AFTER_LOAD') < load.index('sled_checkpoint_restore(&checkpoint)')
assert 'SaveFuncs.seek(f, EX_SCREENPIC_SIZE - sizeof(checkpoint), SEEK_CUR);' in load
assert 'SaveFuncs.read(f, &checkpoint, sizeof(checkpoint));' in load
assert load.index('SPU_freeze(0,') < load.index('cdrFreeze(f, 0)')
assert 'sled_restore_xa_source(&cdr.Xa)' in cdrom, 'missing persistent XA source after restore'
resolve = section(net, 'static bool netplay_resolve_input(', '/* Resolve this client-device */')
assert 'sled_uncommitted_departure(netplay, simstate->client_num, simframe->frame)' in resolve, \
    'dedicated host still resolves unsent input after a disconnect'

fixture = r'''
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#define __EMSCRIPTEN__ 1
#define MAXCHAN 24
#define EX_SCREENPIC_SIZE (128 * 96 * 3)
#define NETPLAY_ASSERT_MODUS(x) ((void)0)
#define CONTENT_ALIGN_SIZE(x) (((x) + 7) & ~7)
#define NETPLAYSTATE_MEM_BLOCK "MEM "
typedef uint32_t u32;
typedef uint8_t u8;
typedef struct { unsigned bStarting:1, bReverb:1; } voice;
typedef struct { int freq; } xa_decode_t;
static struct {
    voice s_chan[MAXCHAN];
    unsigned *XAPlay, *XAFeed;
    const xa_decode_t *xapGlobal;
} spu;
static struct { u32 subCycle; } psxRegs;
typedef struct { const void *data_const; size_t size; } retro_ctx_serialize_info_t;
#define MAX_CLIENTS 8
static bool dedicated;
#define EM_ASM_INT(...) dedicated
typedef struct {
    size_t coremem_size;
    bool is_server;
    uint32_t connected_players, read_frame_count[MAX_CLIENTS];
} netplay_t;
int sled_loading_checkpoint;
static int calls;
static bool result;
static bool core_unserialize_special(retro_ctx_serialize_info_t *info) {
    ++calls;
    assert(sled_loading_checkpoint && info->size == 8);
    assert(memcmp(info->data_const, "testcore", 8) == 0);
    return result;
}
'''
fixture += section(sound, 'unsigned sled_voice_starts(void)', 'static void save_channel(')
fixture += section(misc, 'struct sled_checkpoint {', 'int SaveState(')
fixture += section(net, 'static bool sled_uncommitted_departure(', 'enum {')
fixture += section(net, 'static bool sled_restore_netplay(', 'static bool netplay_process_savestate1(')
fixture += route
fixture += r'''
int main(void) {
    xa_decode_t source = {37800};
    unsigned samples[2];
    spu.XAPlay = samples;
    spu.XAFeed = samples + 1;
    sled_loading_checkpoint = 0;
    sled_restore_xa_source(&source);
    assert(!spu.xapGlobal);
    sled_loading_checkpoint = 1;
    sled_restore_xa_source(&source);
    assert(spu.xapGlobal == &source);
    spu.XAFeed = spu.XAPlay;
    sled_restore_xa_source(&source);
    assert(!spu.xapGlobal);
    netplay_t session = {.coremem_size = 8, .is_server = true};
    session.read_frame_count[4] = 6951;
    assert(!sled_uncommitted_departure(&session, 4, 6951));
    dedicated = true;
    assert(sled_uncommitted_departure(&session, 4, 6951));
    assert(!sled_uncommitted_departure(&session, 4, 6950));
    assert(!sled_uncommitted_departure(&session, 0, 6951));
    assert(!sled_uncommitted_departure(&session, MAX_CLIENTS, 6951));
    session.connected_players = 1u << 4;
    assert(!sled_uncommitted_departure(&session, 4, 6951));
    session.connected_players = 0;
    session.is_server = false;
    assert(!sled_uncommitted_departure(&session, 4, 6951));
    const char block[] = "NETPLAY\1MEM \10\0\0\0testcore";
    for (int raw = 0; raw < 2; ++raw)
        for (int ok = 0; ok < 2; ++ok)
            for (int outer = 0; outer < 2; ++outer) {
                retro_ctx_serialize_info_t info = {block + (raw ? 16 : 0), raw ? 8 : 24};
                sled_loading_checkpoint = outer;
                result = ok;
                assert(netplay_process_savestate(&session, &info) == result);
                assert(sled_loading_checkpoint == outer);
            }
    assert(calls == 8);
    unsigned char buf[EX_SCREENPIC_SIZE] = {0};
    struct sled_checkpoint checkpoint = {0};
    assert(sizeof(checkpoint) == 12);
    sled_loading_checkpoint = 1;
    psxRegs.subCycle = 123;
    sled_checkpoint_restore(&checkpoint);
    assert(psxRegs.subCycle == 123);  /* legacy, no tag */
    for (int ch = 0; ch < MAXCHAN; ++ch) {
        psxRegs.subCycle = (ch % 4) * 16384;
        memset(&spu, 0, sizeof(spu));
        spu.s_chan[ch].bStarting = 1;
        sled_checkpoint_save(buf);
        memcpy(&checkpoint, buf + sizeof(buf) - sizeof(checkpoint), sizeof(checkpoint));
        psxRegs.subCycle = 0;
        memset(&spu, 0, sizeof(spu));
        spu.s_chan[0].bReverb = 1;
        sled_loading_checkpoint = 0;
        sled_checkpoint_restore(&checkpoint);
        assert(!psxRegs.subCycle && !sled_voice_starts());
        sled_loading_checkpoint = 1;
        sled_checkpoint_restore(&checkpoint);
        assert(psxRegs.subCycle == (ch % 4) * 16384u);
        assert(sled_voice_starts() == (1u << ch) && spu.s_chan[0].bReverb);
    }
    return 0;
}
'''
with tempfile.TemporaryDirectory() as work:
    binary = Path(work) / 'checkpoint-test'
    subprocess.run([cc, '-std=c11', '-Wall', '-Werror', '-x', 'c', '-', '-o', binary],
                   input=fixture, text=True, check=True)
    subprocess.run([binary], check=True)
print('Netplay routing, cleanup, disconnect, legacy snapshots, CPU phase, XA source and 24 voices passed.')
