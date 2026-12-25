#!/usr/bin/env python3
"""Exercise the generated PCSX loops against instrumented instruction handlers."""
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
subprocess.run([sys.executable, root / 'tools/prepare-emulator-native.py'], check=True)
source = (root / '.cache/pcsx-sources/libpcsxcore/psxinterpreter.c').read_text()
table = re.search(r'\*psxBSC\[64\]\)\([^;]+?\) = \{([^}]+)\}', source)
handlers = re.findall(r'\b(?:psx|gte)\w+', table[1])
assert len(handlers) == 64
instruction = source[source.index('static const u32 sled_view_hook_words'):source.index('static inline void execIbp(', source.index('static const u32 sled_view_hook_words'))]
assert 'case 0: if (psxBSC[0] == psxSPECIAL)' in instruction, 'common instructions still use indirect dispatch'
loops = ''.join(source[source.index(f'static void {name}('):source.index(f'static void {name}Bp(')]
                for name in ('intExecute', 'intExecuteBlock'))
stubs = '\n'.join(f'HANDLER({name}, {n})' for n, name in enumerate(sorted(set(handlers)), 1))
fixture = r"""
#include <assert.h>
#include <stdint.h>
typedef uint32_t u32;
typedef uint8_t u8;
typedef struct { u32 pc, code, branchSeen, stop, cycles, loads, result; } psxRegisters;
enum blockExecCaller { OTHER };
static u32 opcode, hits;
static u8 **psxMemRLUT;
static void addCycle(psxRegisters *r) { ++r->cycles; }
static void dloadStep(psxRegisters *r) { ++r->loads; }
static int sled_view_pc(psxRegisters *r) { ++hits; r->pc += 64; return 1; }
#define SLED_VSYNC_WAIT 0x8008044cu
static u32 waits;
static void sled_skip_vsync_wait(psxRegisters *r) { ++waits; }
static u32 fetchNoCache(psxRegisters *r, u8 **lut, u32 pc) { return (opcode << 26) | 3; }
static u32 fetchICache(psxRegisters *r, u8 **lut, u32 pc) { return (opcode << 26) | 5; }
static u32 (*fetch)(psxRegisters *, u8 **, u32);
#define HANDLER(name, id) static void name(psxRegisters *r, u32 code) { \
    r->result = (id * 256) + (code & 255); r->branchSeen = r->stop = (r->cycles == 2); }
HANDLER(remapped, 99)
""" + stubs + """
static void (*psxBSC[64])(psxRegisters *, u32) = {""" + table[1] + '};\n' + instruction + loops + r"""
static void run(psxRegisters *r, int block) { if (block) intExecuteBlock(r, OTHER); else intExecute(r); }
int main(void) {
  for (int mode = 0; mode < 2; ++mode) {
    fetch = mode ? fetchICache : fetchNoCache;
    for (opcode = 0; opcode < 64; ++opcode) {
      void (*original)(psxRegisters *, u32) = psxBSC[opcode];
      for (int override = 0; override < 2; ++override) {
        if (override) psxBSC[opcode] = remapped;
        psxRegisters want = {0};
        psxBSC[opcode](&want, fetch(&want, 0, 0));
        for (int block = 0; block < 2; ++block) {
          psxRegisters r = { .pc = 0x80014e88, .branchSeen = 1 };
          hits = waits = 0;
          run(&r, block);
          assert(hits == 1 && !waits && r.pc == 0x80014ed0 && r.cycles == 2 && r.loads == 2);
          assert(r.result == want.result && r.code == ((opcode << 26) | (mode ? 5 : 3)));
          /* The wait's first instruction still runs after the passes it skips. */
          r = (psxRegisters){ .pc = 0x8008044c, .branchSeen = 1 };
          hits = waits = 0;
          run(&r, block);
          assert(waits == 1 && !hits && r.pc == 0x80080454 && r.cycles == 2 && r.result == want.result);
        }
      }
      psxBSC[opcode] = original;
    }
  }
}
"""

wait = source[source.index('#define SLED_VSYNC_WAIT'):source.index('static const u32 sled_view_hook_words')]
wait_fixture = r"""
#include <assert.h>
#include <stdint.h>
#include <string.h>
typedef uint32_t u32;
typedef uint64_t u64;
typedef int32_t s32;
typedef uint8_t u8;
typedef struct {
  union { struct { u32 v0, v1, a0, sp; } n; } GPR;
  u32 dloadReg[2], cycle, subCycle, subCycleStep, psxNextsCounter, psxNextCounter, interrupt, event_cycles[8];
} psxRegisters;
static u32 ram[0x200000 / 4], scratch[0x400 / 4], irq[2];
#define psxM ((u8 *)ram)
#define psxH ((u8 *)scratch)
#define psxHu32(address) irq[((address) - 0x1070) / 4]
""" + wait + r"""
static u32 seed = 1;
static u32 pick(u32 limit) { seed = seed * 1103515245u + 12345u; return (seed >> 8) % limit; }
static u32 *word(u32 address) { return (address & 0x1ffffc00) == 0x1f800000 ? &scratch[(address & 0x3ff) / 4] : &ram[(address & 0x1fffff) / 4]; }
static s32 until(const psxRegisters *r) {
  s32 left = r->psxNextsCounter + r->psxNextCounter - r->cycle;
  for (int i = 0; i < 8; i++)
    if ((r->interrupt >> i & 1) && (s32)(r->event_cycles[i] - r->cycle) < left) left = r->event_cycles[i] - r->cycle;
  return left;
}
/* One pass as the console executes it, 14 instructions at a time. */
static void pass(psxRegisters *r) {
  for (int i = 0; i < 14; i++) {
    r->subCycle += r->subCycleStep;
    r->cycle += r->subCycle >> 16;
    r->subCycle &= 0xffff;
  }
  --*word(r->GPR.n.sp + 16);
  r->GPR.n.v0 = 1;
}
static psxRegisters start(void) {
  static const u32 loop[] = {
    0x8fa20010, 0, 0x2442ffff, 0xafa20010, 0x8fa20010, 0, 0x1443000b, 0, 0x3c048001, 0x0c022063, 0x2484280c, 0x0c02012f,
    0x00002021, 0x24040003, 0x0c020133, 0x00002821, 0x0802012b, 0, 0x3c02800b, 0x8c429560, 0, 0x0044102a, 0x1440ffe9, 0,
  };
  psxRegisters r = {0};
  memcpy(&ram[0x8044c / 4], loop, sizeof(loop));
  irq[0] = 0x3f0; irq[1] = 0x00d;
  r.GPR.n.v0 = pick(2); r.GPR.n.v1 = 0xffffffff; r.GPR.n.a0 = 1000 + pick(50);
  *word(0x800a9560) = r.GPR.n.a0 - 1 - pick(3);
  static const u32 stacks[] = {0x1f80037c, 0x801ffd00, 0x1f800100, 0x80012340};
  r.GPR.n.sp = stacks[pick(4)];
  *word(r.GPR.n.sp + 16) = 2 + pick(2) * 0x8000 + pick(4000);
  r.cycle = pick(2) ? 0xffffff00u + pick(256) : pick(1 << 20);
  r.subCycle = pick(0x10000); r.subCycleStep = 0x4000 + pick(0x18000);
  r.psxNextCounter = 1 + pick(3000);
  r.psxNextsCounter = r.cycle - pick(r.psxNextCounter);
  r.interrupt = pick(256);
  for (int i = 0; i < 8; i++) r.event_cycles[i] = r.cycle + pick(4000);
  return r;
}
int main(void) {
  unsigned skipped = 0;
  for (int round = 0; round < 20000; round++) {
    psxRegisters r = start(), want = r;
    const u32 timeout = *word(r.GPR.n.sp + 16);
    sled_skip_vsync_wait(&r);
    const u32 passes = timeout - *word(r.GPR.n.sp + 16);
    *word(r.GPR.n.sp + 16) = timeout;
    for (u32 i = 0; i < passes; i++) {
      pass(&want);
      /* No event may become due while a skipped pass runs. */
      assert(until(&want) > 0);
    }
    assert(timeout - *word(r.GPR.n.sp + 16) == passes && !memcmp(&r, &want, sizeof(r)));
    if (timeout - passes > 1) { pass(&want); assert(until(&want) <= 0 || !passes); }
    assert(!passes || timeout - passes >= 1);
    skipped += passes;
  }
  assert(skipped > 20000);
  /* Everything that the loop could notice has to run instruction by instruction. */
  for (int reason = 0; reason < 9; reason++) {
    psxRegisters r = start();
    r.interrupt = 0; r.psxNextsCounter = r.cycle; r.psxNextCounter = 3000;
    *word(r.GPR.n.sp + 16) = 5000;
    if (reason == 0) irq[1] |= 0x10;
    if (reason == 1) r.GPR.n.v1 = 0;
    if (reason == 2) r.dloadReg[0] = 2;
    if (reason == 3) r.dloadReg[1] = 2;
    if (reason == 4) *word(0x800a9560) = r.GPR.n.a0;
    if (reason == 5) ram[0x8044c / 4 + 19] ^= 1;
    if (reason == 6) { r.GPR.n.sp = 0x1f801060; }
    if (reason == 7) *word(r.GPR.n.sp + 16) = 1;
    if (reason == 8) r.subCycleStep = 0;
    psxRegisters want = r;
    const u32 before = reason == 6 ? 0 : *word(r.GPR.n.sp + 16);
    sled_skip_vsync_wait(&r);
    assert(!memcmp(&r, &want, sizeof(r)) && (reason == 6 || *word(r.GPR.n.sp + 16) == before));
  }
}
"""
with tempfile.TemporaryDirectory() as tmp:
    for name, code in (('dispatch', fixture), ('wait', wait_fixture)):
        exe = Path(tmp) / name
        subprocess.run([shutil.which('clang') or 'cc', '-std=c11', '-O2', '-x', 'c', '-', '-o', exe],
                       input=code, text=True, check=True)
        subprocess.run([exe], check=True, timeout=10)
print('1,024 dispatch cases passed, including fetch modes, remaps, view hooks and waits.')
print('Skipped vertical blank waits match 20,000 executed ones and stop before events.')

# A step must hand its sound over only after the interpreter has returned.
# The audio driver may pause there, and the console's functions keep no
# record that would let them continue.
core = (root / '.cache/pcsx-sources/frontend/libretro.c').read_text()
assert 'sled_flush_audio' in core, 'the audio driver can still pause inside a console step'
step = core[core.index('void retro_run(void)'):]
assert step.index('psxCpu->Execute(&psxRegs);') < step.index('sled_flush_audio();') < step.index('video_cb(')
assert core.count('audio_batch_cb(') == 1
sound = core[core.index('static int16_t sled_audio['):core.index('void out_register_libretro(')]
audio_fixture = r"""
#include <assert.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
static size_t (*audio_batch_cb)(const int16_t *, size_t);
""" + sound + r"""
static int16_t heard[1 << 20];
static size_t total, batches;
static size_t play(const int16_t *samples, size_t frames) {
  memcpy(heard + 2 * total, samples, frames * 4);
  total += frames;
  ++batches;
  return frames;
}
int main(void) {
  static int16_t chunk[2 * 3000];
  int16_t next = 0;
  snd_feed(chunk, 40);
  sled_flush_audio();
  audio_batch_cb = play;
  sled_flush_audio();
  assert(!batches);
  for (int step = 0; step < 100; ++step) {
    size_t frames = 0;
    for (int part = 0; part < step % 4; ++part) {
      const size_t size = 1 + (step * 37 + part * 811) % 1500;
      for (size_t i = 0; i < 2 * size; ++i) chunk[i] = next++;
      snd_feed(chunk, (int)size * 4);
      frames += size;
    }
    const size_t before = total, calls = batches;
    sled_flush_audio();
    assert(total == before + frames && batches == calls + (frames != 0));
  }
  for (size_t i = 0; i < 2 * total; ++i) assert(heard[i] == (int16_t)i);
  /* Sound that nobody collects must not grow past the buffer. */
  for (int i = 0; i < 100; ++i) snd_feed(chunk, sizeof(chunk));
  assert(sled_audio_frames * 4 <= sizeof(sled_audio));
  sled_flush_audio();
  assert(!sled_audio_frames);
  return 0;
}
"""
with tempfile.TemporaryDirectory() as work:
    binary = Path(work) / 'audio-test'
    subprocess.run([shutil.which('clang') or 'cc', '-std=c11', '-Wall', '-Werror', '-x', 'c', '-', '-o', binary],
                   input=audio_fixture, text=True, check=True)
    subprocess.run([binary], check=True)
print('A step hands over its sound once, in order, after the interpreter returns.')
