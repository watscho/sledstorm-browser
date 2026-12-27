#!/usr/bin/env python3
"""Patch pinned, ignored emulator sources with a true retro_run frame boundary."""
from pathlib import Path
import subprocess
import shutil

ROOT = Path(__file__).resolve().parent.parent
CORE = ROOT / '.cache/pcsx-sources'
FRONTEND = ROOT / '.cache/emulator-retroarch'


def once(text, before, after):
    if after in text:
        return text
    if text.count(before) != 1:
        raise RuntimeError('Pinned source anchor changed: ' + before[:60])
    return text.replace(before, after)


def original(path):
    """Regenerate our ignored patches from the verified immutable source."""
    directory = CORE if path.is_relative_to(CORE) else FRONTEND
    return subprocess.check_output(['git', 'show', 'HEAD:' + str(path.relative_to(directory))],
                                   cwd=directory, text=True)


def main():
    for directory, commit in [(CORE, 'f29871dde1742cafb0ab56ba33636a8600bbbd80'),
                              (FRONTEND, '6dd4353937ef48b6ec0bfbdbb15d1c5992d86927')]:
        actual = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=directory, text=True).strip()
        if actual != commit:
            raise RuntimeError(f'{directory}: expected pinned source {commit}')
    # Retire the old generated projection hooks when reusing a cached checkout.
    path = CORE / 'libpcsxcore/gte.c'
    text = original(path)
    if path.read_text() != text:
        path.write_text(text)
    path = CORE / 'frontend/libretro.c'
    text = original(path)
    text = text.replace('unsigned sled_frame_count(void) { return frame_counter; }',
                        'static unsigned sled_completed_frames;\nunsigned sled_frame_count(void) { return sled_completed_frames; }')
    old_after = '   EM_ASM({ if (Module.sledCoreAfter) Module.sledCoreAfter(); });'
    if old_after in text and '++sled_completed_frames;' not in text:
        text = text.replace(old_after, '   ++sled_completed_frames;\n' + old_after)
    text = once(text, 'void retro_run(void)\n{', '''
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
static unsigned sled_completed_frames;
unsigned sled_frame_count(void) { return sled_completed_frames; }
unsigned sled_ram_pointer(void) { return (unsigned)(uintptr_t)psxM; }
#endif

void retro_run(void)
{
#ifdef __EMSCRIPTEN__
   if (!EM_ASM_INT({ return Module.sledCoreBefore ? (Module.sledCoreBefore() ? 1 : 0) : 1; })) return;
#endif''')
    text = once(text, '   vout_fb_dirty = 0;\n\n#ifdef HAVE_CDROM', '''   vout_fb_dirty = 0;
#ifdef __EMSCRIPTEN__
   ++sled_completed_frames;
   EM_ASM({ if (Module.sledCoreAfter) Module.sledCoreAfter(); });
#endif

#ifdef HAVE_CDROM''')
    text = once(text, '#ifdef GPU_NEON\n#define VOUT_MAX_WIDTH  1024',
                '#ifdef __EMSCRIPTEN__\n#define VOUT_MAX_WIDTH  2048\n#elif defined(GPU_NEON)\n#define VOUT_MAX_WIDTH  1024')
    text = once(text, 'static enum retro_pixel_format current_fmt;', '''static enum retro_pixel_format current_fmt;
#ifdef __EMSCRIPTEN__
#include "sled-view.h"
static bool sled_wide_geometry;
#endif''')
    text = once(text, '   info->geometry.aspect_ratio   = 4.0 / 3.0;', '''   info->geometry.aspect_ratio   = 4.0 / 3.0;
#ifdef __EMSCRIPTEN__
   info->geometry.max_height = 2 * VOUT_MAX_HEIGHT;
   if (sled_wide_geometry) {
      info->geometry.base_width   = SLED_WIDE_WIDTH;
      info->geometry.base_height  = 256;
      info->geometry.aspect_ratio = 16.0 / 9.0;
   }
#endif''')
    text = once(text, '   psxRegs.stop = 0;\n   psxCpu->Execute(&psxRegs);',
                '   sled_view_begin();\n   psxRegs.stop = 0;\n   psxCpu->Execute(&psxRegs);\n   sled_view_present();\n   sled_flush_audio();')
    # The audio driver may pause until the browser has played enough. Hand a
    # step's sound over after the step, so that nothing inside it can pause.
    text = once(text, '''static void snd_feed(void *buf, int bytes)
{
   if (audio_batch_cb != NULL)
      audio_batch_cb(buf, bytes / 4);
}
''', '''static int16_t sled_audio[2 * 16384];
static size_t sled_audio_frames;

static void snd_feed(void *buf, int bytes)
{
   const size_t frames = bytes / 4;
   if ((sled_audio_frames + frames) * 4 > sizeof(sled_audio))
      return;
   memcpy(sled_audio + 2 * sled_audio_frames, buf, frames * 4);
   sled_audio_frames += frames;
}

static void sled_flush_audio(void)
{
   const size_t frames = sled_audio_frames;
   sled_audio_frames = 0;
   if (audio_batch_cb != NULL && frames)
      audio_batch_cb(sled_audio, frames);
}

''')
    text = once(text, '   video_cb((vout_fb_dirty || !vout_can_dupe) ? vout_buf_ptr : NULL,', '''#ifdef __EMSCRIPTEN__
   if (!sled_view_hold_frame()) {
   const uint16_t *wide = sled_view_wide_frame();
   const uint16_t *wide_enhanced = sled_view_wide_enhanced_frame();
   const uint16_t *enhanced = sled_view_enhanced_frame();
   const bool enhance = EM_ASM_INT({
     if (Module.sledWideGpuVisibility) Module.sledWideGpuVisibility(!!$0);
     return !$0 && !!Module.sledEnhancedGraphics;
   }, sled_wide_gpu_ready);
   static unsigned char *enhanced_output;
   static int wide_scale = 1;
   if ((wide || enhanced) && !enhanced_output)
      enhanced_output = malloc(SLED_WIDE_2X_WIDTH * 512 * 4);
   if (wide)
      wide_scale = wide_enhanced ? 2 : 1;
   const bool wide_geometry = enhanced_output &&
      (wide || (sled_wide_geometry && sled_view_wide_pending()));
   if (wide_geometry != sled_wide_geometry) {
      struct retro_system_av_info info;
      sled_wide_geometry = wide_geometry;
      retro_get_system_av_info(&info);
      environ_cb(RETRO_ENVIRONMENT_SET_GEOMETRY, &info.geometry);
   }
   if (wide_geometry || (enhanced && enhanced_output)) {
      const int width = wide_geometry ? SLED_WIDE_WIDTH * wide_scale : 1024;
      const int height = wide_geometry ? 256 * wide_scale : 512;
      const uint16_t *source = wide_geometry ? (wide_scale == 2 ? wide_enhanced : wide) : enhanced;
      const int stride = wide_enhanced ? SLED_WIDE_2X_WIDTH : 1024;
      const int xrgb = current_fmt == RETRO_PIXEL_FORMAT_XRGB8888;
      const int pitch = width * (xrgb ? 4 : 2);
      const bool reuse_scanout = sled_wide_gpu_ready && vout_can_dupe;
      bgr_to_fb_func *convert = xrgb ? bgr555_to_xrgb8888 : bgr555_to_rgb565;
      if (source && !reuse_scanout)
         for (int row = 0; row < height; row++)
            convert(enhanced_output + row * pitch, source + row * stride, width * 2);
      const void *scaled = enhance && wide_geometry && wide_scale == 1
         ? sled_scale_frame_2x(enhanced_output, width, height, pitch, xrgb ? 4 : 2) : NULL;
      if (scaled)
         video_cb(scaled, 2 * width, 2 * height, 2 * pitch);
      else if (!reuse_scanout)
         video_cb(enhanced_output, width, height, pitch);
   } else if (enhance && vout_width <= 1024 && vout_height <= 512) {
      const int bytes_pp = current_fmt == RETRO_PIXEL_FORMAT_XRGB8888 ? 4 : 2;
      const int pitch = 2 * vout_width * bytes_pp;
      if (!vout_fb_dirty && vout_can_dupe)
         video_cb(NULL, 2 * vout_width, 2 * vout_height, pitch);
      else {
         const void *scaled = sled_scale_frame_2x(vout_buf_ptr, vout_width, vout_height, vout_pitch_b, bytes_pp);
         if (scaled)
            video_cb(scaled, 2 * vout_width, 2 * vout_height, pitch);
         else
            video_cb(vout_buf_ptr, vout_width, vout_height, vout_pitch_b);
      }
   } else
#endif
   video_cb((vout_fb_dirty || !vout_can_dupe) ? vout_buf_ptr : NULL,''')
    text = once(text, '       vout_width, vout_height, vout_pitch_b);\n   vout_fb_dirty = 0;', '''       vout_width, vout_height, vout_pitch_b);
#ifdef __EMSCRIPTEN__
   }
#endif
   vout_fb_dirty = 0;''')
    text = once(text, '/* cheats */', """
#ifdef __EMSCRIPTEN__
extern int sled_loading_checkpoint;

bool sled_unserialize_checkpoint(const void *data, size_t size)
{
   sled_loading_checkpoint = 1;
   bool ok = retro_unserialize(data, size);
   sled_loading_checkpoint = 0;
   return ok;
}
#endif

/* cheats */""")
    if path.read_text() != text:
        path.write_text(text)
    path = CORE / 'libpcsxcore/psxinterpreter.c'
    text = original(path)
    # Each word covers 32 aligned MIPS instructions. The interpreter checks
    # this lookup for every instruction and calls the view hook at exact PCs.
    hook_pcs = (
        0x80014e88, 0x80014e90, 0x80014e98, 0x80053e68, 0x8004a41c,
        0x8004c700, 0x8004ac84, 0x80051e3c, 0x80051af0, 0x8004ede4,
        0x80039c34, 0x8003c45c, 0x8003c484, 0x8003c7f0, 0x8003d100,
        0x8005f344, 0x80064128, 0x800650fc, 0x80051520, 0x80051680,
        0x80051b38, 0x80051c20, 0x80061eb0, 0x80062948, 0x80062950,
        0x80060dec, 0x8006126c, 0x8006159c, 0x80061940, 0x80061d14,
        0x8007ec9c, 0x8007f2c0, 0x8007f8c4, 0x8007fe7c, 0x8008044c,
    )
    hook_base = min(hook_pcs) & ~127
    hook_words = {}
    for pc in hook_pcs:
        word, bit = divmod((pc - hook_base) // 4, 32)
        hook_words[word] = hook_words.get(word, 0) | (1 << bit)
    hook_table = '\n'.join(f'\t[{word}] = 0x{mask:08x}u,' for word, mask in sorted(hook_words.items()))
    text = once(text, 'static inline void execI_(u8 **memRLUT, psxRegisters *regs) {\n\tu32 pc = regs->pc;',
                '''#include "../frontend/sled-view.h"

/* VSync() at 0x80080424 spins here for two fifths of a race. Until the
 * next event a pass changes only its timeout and the clock. Take every
 * pass that ends before that event in one step, which leaves the console
 * in the state it would have reached anyway. */
#define SLED_VSYNC_WAIT 0x8008044cu
static void sled_skip_vsync_wait(psxRegisters *regs) {
\tstatic const u32 loop[] = {
\t\t0x8fa20010, 0x00000000, 0x2442ffff, 0xafa20010, 0x8fa20010, 0x00000000, 0x1443000b, 0x00000000,
\t\t0x3c048001, 0x0c022063, 0x2484280c, 0x0c02012f, 0x00002021, 0x24040003, 0x0c020133, 0x00002821,
\t\t0x0802012b, 0x00000000, 0x3c02800b, 0x8c429560, 0x00000000, 0x0044102a, 0x1440ffe9, 0x00000000,
\t};
\tenum { PASS = 14 };
\tconst u32 timeout_at = regs->GPR.n.sp + 16;
\tu8 *stack = (timeout_at & 0x1ffffc03u) == 0x1f800000u ? (u8 *)psxH + (timeout_at & 0x3ff) :
\t\t(timeout_at & 0x1fe00003u) == 0 ? (u8 *)psxM + (timeout_at & 0x1fffff) : NULL;
\tu32 timeout, vblanks, irqs;
\tint i;
\tif (!stack || !regs->subCycleStep || memcmp(psxM + (SLED_VSYNC_WAIT & 0x1fffff), loop, sizeof(loop)) ||
\t    regs->GPR.n.v1 != 0xffffffffu || regs->dloadReg[0] || regs->dloadReg[1] ||
\t    (psxHu32(0x1070) & psxHu32(0x1074)))
\t\treturn;
\tmemcpy(&vblanks, psxM + 0xa9560, 4);
\tif ((s32)vblanks >= (s32)regs->GPR.n.a0)
\t\treturn;
\ts32 left = regs->psxNextsCounter + regs->psxNextCounter - regs->cycle;
\tfor (i = 0, irqs = regs->interrupt; irqs; i++, irqs >>= 1)
\t\tif ((irqs & 1) && (s32)(regs->event_cycles[i] - regs->cycle) < left)
\t\t\tleft = regs->event_cycles[i] - regs->cycle;
\tif (left <= 1)
\t\treturn;
\tconst u64 step = (u64)PASS * regs->subCycleStep;
\tu64 passes = (((u64)(left - 1) << 16 | 0xffff) - regs->subCycle) / step;
\tmemcpy(&timeout, stack, 4);
\tif (!passes || (s32)timeout <= 1)
\t\treturn;
\tif (passes >= timeout)
\t\tpasses = timeout - 1;
\tconst u64 clock = regs->subCycle + passes * step;
\tregs->cycle += clock >> 16;
\tregs->subCycle = clock & 0xffff;
\ttimeout -= passes;
\tmemcpy(stack, &timeout, 4);
\tregs->GPR.n.v0 = 1;
}

''' + f'''static const u32 sled_view_hook_words[] = {{
{hook_table}
}};

static inline void execI_(u8 **memRLUT, psxRegisters *regs) {{
\tu32 pc = regs->pc;
\tconst u32 offset = pc - 0x{hook_base:08x}u;
\tconst u32 hook_word = offset >> 7;
\tif (hook_word < sizeof(sled_view_hook_words) / sizeof(sled_view_hook_words[0]) &&
\t    !(offset & 3) && (sled_view_hook_words[hook_word] & (1u << ((offset >> 2) & 31)))) {{
\t\tif (pc == SLED_VSYNC_WAIT)
\t\t\tsled_skip_vsync_wait(regs);
\t\telse if (sled_view_pc(regs))
\t\t\treturn;
\t}}''')
    # Keep one instruction body for PAL hooks, cycles and delayed loads.
    # Call the common handlers directly instead of through the Wasm table.
    # The current table wins if PCSX changed a handler at run time.
    hot = {0: 'psxSPECIAL', 4: 'psxBEQ', 5: 'psxBNE', 9: 'psxADDIU',
           12: 'psxANDI', 13: 'psxORI', 15: 'psxLUI', 33: 'psxLH',
           35: 'psxLW', 36: 'psxLBU', 37: 'psxLHU', 41: 'psxSH', 43: 'psxSW'}
    cases = '\n'.join(f'\tcase {op}: if (psxBSC[{op}] == {fn}) {{ {fn}(regs, regs->code); return; }} break;'
                      for op, fn in hot.items())
    text = once(text, '''\tregs->code = fetch(regs, memRLUT, pc);
\tpsxBSC[regs->code >> 26](regs, regs->code);
}

static inline void execIbp''', f'''\tif (fetch == fetchNoCache)
\t\tregs->code = fetchNoCache(regs, memRLUT, pc);
\telse if (fetch == fetchICache)
\t\tregs->code = fetchICache(regs, memRLUT, pc);
\telse
\t\tregs->code = fetch(regs, memRLUT, pc);
\tswitch (regs->code >> 26) {{
{cases}
\t}}
\tpsxBSC[regs->code >> 26](regs, regs->code);
}}

static inline void execIbp''')
    text = once(text, '} ICache[256];', '''} ICache[256];
static struct cache_entry sled_saved_icache[256];
void sled_view_cache_save(int restore) {
    if (restore) memcpy(ICache, sled_saved_icache, sizeof(ICache));
    else memcpy(sled_saved_icache, ICache, sizeof(ICache));
}''')
    if path.read_text() != text:
        path.write_text(text)
    path = CORE / 'libpcsxcore/r3000a.c'
    text = original(path)
    text = once(text, 'void psxBranchTest() {',
                '#include "../frontend/sled-view.h"\n\nvoid psxBranchTest() {\n\tif (sled_view_transaction) return;')
    if path.read_text() != text:
        path.write_text(text)
    path = CORE / 'libpcsxcore/psxhw.c'
    text = original(path)
    text = once(text, 'u8 psxHwRead8(u32 add) {',
                '#include "../frontend/sled-view.h"\n\nu8 psxHwRead8(u32 add) {')
    for bits in (8, 16, 32):
        read = f'u{bits} psxHwRead{bits}(u32 add) {{'
        write = f'void psxHwWrite{bits}(u32 add, u32 value) {{'
        text = once(text, read, read + '\n\tif (sled_view_transaction == 2) { sled_view_hardware_access = 1; return 0; }')
        text = once(text, write, write + '\n\tif (sled_view_transaction == 2) { sled_view_hardware_access = 1; return; }')
    if path.read_text() != text:
        path.write_text(text)
    for name in ('sled-view.c', 'sled-view.h', 'sled-enhanced.c'):
        source, target = ROOT / 'research/emulator' / name, CORE / 'frontend' / name
        if not target.exists() or source.read_bytes() != target.read_bytes():
            shutil.copyfile(source, target)
    path = CORE / 'Makefile'
    text = original(path)
    text = once(text, "sed -e 's/.*/#define REV \"\\0\"/'", "sed -e 's/.*/#define REV \"&\"/'")
    text = once(text, '$(TARGET): $(OBJS)', '''OBJS += frontend/sled-view.o
ifeq ($(platform),emscripten)
OBJS += frontend/sled-enhanced.o plugins/gpu_neon/psx_gpu/psx_gpu_simd.o
frontend/sled-enhanced.o: CFLAGS += -mssse3 -DNEON_BUILD -DSIMD_BUILD -DTEXTURE_CACHE_4BPP -DTEXTURE_CACHE_8BPP
frontend/sled-enhanced.o: plugins/gpu_neon/psx_gpu_if.c $(wildcard plugins/gpu_neon/psx_gpu/*.c)
plugins/gpu_neon/psx_gpu/psx_gpu_simd.o: CFLAGS += -mssse3 -DSIMD_BUILD
endif

$(TARGET): $(OBJS)''')
    if path.read_text() != text:
        path.write_text(text)
    path = CORE / 'plugins/gpu_neon/psx_gpu/psx_gpu_simd.c'
    text = once(original(path), '#include <x86intrin.h>', '''#ifdef __EMSCRIPTEN__
#include <tmmintrin.h>
#else
#include <x86intrin.h>
#endif''')
    # Keep textures inside the drawing area out of the cache, as explained below.
    text = once(text, 'psx_gpu->dirty_textures_4bpp_mask &= ~(psx_gpu->current_texture_mask);',
                'psx_gpu->dirty_textures_4bpp_mask &= ~(psx_gpu->current_texture_mask & ~psx_gpu->viewport_mask);')
    if path.read_text() != text:
        path.write_text(text)
    # The rasterizer keeps decoded copies of textures. It must never trust a copy
    # of memory that it is drawing to, or a player who loads a saved state gets
    # other pixels than a player who kept running.
    path = CORE / 'plugins/gpu_neon/psx_gpu/psx_gpu.c'
    text = once(original(path), 'psx_gpu->dirty_textures_8bpp_mask &= ~update_textures;',
                'psx_gpu->dirty_textures_8bpp_mask &= ~(update_textures & ~psx_gpu->viewport_mask);')
    if path.read_text() != text:
        path.write_text(text)
    # Split-screen replay needs every packet that the console draws.
    path = CORE / 'plugins/gpu_neon/psx_gpu/psx_gpu_parse.c'
    text = once(original(path), '''  u32 simplified_prim[4*4];

  u32 *list_start = list;
  u32 *list_end = list + (size / 4);

  for(; list < list_end; list += 1 + command_length)
  {
    s16 *list_s16 = (void *)list;
    current_command = *list >> 24;
    command_length = command_lengths[current_command];
    if (list + 1 + command_length > list_end) {
      current_command = (u32)-1;
      break;
    }
''', '''  u32 simplified_prim[4*4];

  u32 *list_start = list;
  u32 *list_end = list + (size / 4);

  for(; list < list_end; list += 1 + command_length)
  {
    s16 *list_s16 = (void *)list;
    current_command = *list >> 24;
    command_length = command_lengths[current_command];
    if (list + 1 + command_length > list_end) {
      current_command = (u32)-1;
      break;
    }
    sled_view_record(list, 1 + command_length);
''')
    # Charge a rectangle for its whole size, clipped or not. That is the time
    # peops charges, and it decides when the game sees an idle GPU.
    split = text.index('static void textured_sprite_enh(')
    text, enhanced = text[:split], text[split:]
    text = once(text, '  render_sprite(psx_gpu, x, y, u, v, &width, &height, list[0] >> 24, list[0]);\n'
                '  gput_sum(*cpu_cycles_sum, *cpu_cycles, gput_sprite(width, height));',
                '  gput_sum(*cpu_cycles_sum, *cpu_cycles, gput_sprite(width, height));\n'
                '  render_sprite(psx_gpu, x, y, u, v, &width, &height, list[0] >> 24, list[0]);')
    draw = '''        render_sprite(psx_gpu, x, y, 0, 0, &width, &height,
           current_command, list[0]);
'''
    charge = '        gput_sum(cpu_cycles_sum, cpu_cycles, gput_sprite(width, height));\n'
    if text.count(draw + charge) != 3:
        raise RuntimeError('Pinned source anchor changed: rectangles in psx_gpu_parse.c')
    text = text.replace(draw + charge, charge + draw)
    # The same goes for upright quads that it draws as rectangles.
    for kind in ('t', 'gt'):
        text = once(text, f'(simplified_count = prim_try_simplify_quad_{kind}(simplified_prim, list)))\n' + '''        {
          for (i = 0; i < simplified_count; i++) {
            const u32 *list_ = &simplified_prim[i * 4];
            textured_sprite(psx_gpu, list_, list_[3] & 0x3FF,
              (list_[3] >> 16) & 0x1FF, &cpu_cycles_sum, &cpu_cycles);
          }
''', f'(simplified_count = prim_try_simplify_quad_{kind}(simplified_prim, list)))\n' + '''        {
          u32 unused = 0;
          for (i = 0; i < simplified_count; i++) {
            const u32 *list_ = &simplified_prim[i * 4];
            textured_sprite(psx_gpu, list_, list_[3] & 0x3FF,
              (list_[3] >> 16) & 0x1FF, &unused, &unused);
          }
          gput_sum(cpu_cycles_sum, cpu_cycles, gput_quad_base_%s());
''' % kind)
    for register, edge in ((3, 'start'), (4, 'end')):
        text = once(text, f'        psx_gpu->viewport_{edge}_x = viewport_{edge}_x;\n',
                    f'        flush_render_block_buffer(psx_gpu);\n        psx_gpu->viewport_{edge}_x = viewport_{edge}_x;\n')
        text = once(text, f'''#endif
        SET_Ex({register}, list[0]);''', f'''        invalidate_drawing_area(psx_gpu);
#endif
        SET_Ex({register}, list[0]);''')
    text = once(text, 'u32 gpu_parse(', '''static void invalidate_drawing_area(psx_gpu_struct *psx_gpu)
{
  psx_gpu->dirty_textures_4bpp_mask |= psx_gpu->viewport_mask;
  psx_gpu->dirty_textures_8bpp_mask |= psx_gpu->viewport_mask;
  psx_gpu->dirty_textures_8bpp_alternate_mask |= psx_gpu->viewport_mask;
}

u32 gpu_parse(''')
    text += enhanced
    if path.read_text() != text:
        path.write_text(text)
    # The SIMD rasterizer draws the console's own picture. Peops keeps the
    # personal views, whose widescreen and texture hooks follow below.
    path = CORE / 'plugins/dfxvideo/gpulib_if.c'
    text = original(path)
    text = once(text, '#include "soft.c"', '''/* The widened private framebuffer can overlap texture pages in PSX VRAM. */
static const unsigned short *sled_texture_words;
static const unsigned char *sled_texture_bytes;
static unsigned sled_wide_draw;
void sled_renderer_set_widescreen(const void *texture_vram)
{
  sled_texture_words = texture_vram ? texture_vram : psxVuw;
  sled_texture_bytes = texture_vram ? texture_vram : psxVub;
  sled_wide_draw = texture_vram != NULL;
}
#define SLED_TEXTURE_WORDS sled_texture_words
#define SLED_TEXTURE_BYTES sled_texture_bytes
#ifdef __EMSCRIPTEN__
static int sled_wide_edges;
void sled_renderer_set_wide_edges(int enabled) { sled_wide_edges = enabled; }
#define SLED_WIDE_DRAW_END(x) (sled_wide_draw && (x) == 511 ? SLED_WIDE_WIDTH - 1 : (x))
#define SLED_WIDE_DRAW_OFFSET(x) (sled_wide_draw && (x) == 0 ? SLED_WIDE_MARGIN : (x))
#endif
#include "soft.c"''')
    text = once(text, ' psxVuw=(unsigned short *)psxVub;',
                ' psxVuw=(unsigned short *)psxVub;\n sled_renderer_set_widescreen(NULL);')
    text = once(text, '#include "../gpulib/gpu.h"', '#include "../gpulib/gpu.h"\n#include "../../frontend/sled-view.h"')
    text = once(text, 'int renderer_init(void)\n{\n set_vram(gpu.vram);', '''/* Personal views draw into their own memory with this renderer. */
static int sled_private_view;
void sled_renderer_set_vram(void *vram)
{
#ifdef __EMSCRIPTEN__
  sled_private_view = vram != sled_console_memory;
#endif
  set_vram(vram);
  /* The console's commands went to the other renderer. */
  renderer_sync_ecmds(gpu.ex_regs);
}

int renderer_init(void)
{
 set_vram(gpu.vram);
#ifdef __EMSCRIPTEN__
 sled_console_memory = gpu.vram;
 sled_console_set_vram(gpu.vram, gpu.ex_regs);
#endif''')
    text = once(text, 'static void set_vram(void *vram)\n{', '''#ifdef __EMSCRIPTEN__
static void *sled_console_memory;
#endif

static void set_vram(void *vram)
{''')
    text = once(text, 'void renderer_finish(void)\n{', '''void renderer_finish(void)
{
#ifdef __EMSCRIPTEN__
 sled_console_memory = NULL;
 sled_console_set_vram(NULL, NULL);
#endif''')
    entry = 'int do_cmd_list(uint32_t *list, int list_len,\n int *cycles_sum_out, int *cycles_last, int *last_cmd)\n{'
    text = once(text, entry, entry + '''
#ifdef __EMSCRIPTEN__
  if (!sled_private_view)
    return sled_console_commands(gpu.ex_regs, list, list_len, cycles_sum_out, cycles_last, last_cmd);
  uint32_t sled_capture_env[8];
  const int sled_capture = sled_view_transaction == 2 && sled_wide_gpu_capture;
  if (sled_capture)
    memcpy(sled_capture_env, gpu.ex_regs, sizeof(sled_capture_env));
  else if (sled_view_transaction == 2)
    sled_enhanced_draw(list, list_len, gpu.ex_regs);
#endif''')
    text = once(text, 'breakloop:\n  gpu.ex_regs[1] &= ~0x1ff;', '''breakloop:
#ifdef __EMSCRIPTEN__
  if (sled_capture && list > list_start)
    sled_enhanced_draw(list_start, list - list_start, sled_capture_env);
#endif
  gpu.ex_regs[1] &= ~0x1ff;''')
    text = once(text, '    primTableJ[cmd]((void *)list);', '''    sled_view_record(list, 1 + len);
#ifdef __EMSCRIPTEN__
    if (sled_wide_edges && cmd >= 0x20 && cmd < 0x80) {
      const int x = drawX, end = drawW;
      if (x < SLED_WIDE_MARGIN) {
        drawW = end < SLED_WIDE_MARGIN ? end : SLED_WIDE_MARGIN - 1;
        if (drawW >= x) primTableJ[cmd]((void *)list);
        drawW = end;
      }
      if (end >= SLED_WIDE_MARGIN + 512) {
        drawX = x > SLED_WIDE_MARGIN + 512 ? x : SLED_WIDE_MARGIN + 512;
        if (end >= drawX) primTableJ[cmd]((void *)list);
        drawX = x;
      }
    } else
#endif
      primTableJ[cmd]((void *)list);''')
    text = once(text, 'void renderer_sync_ecmds(uint32_t *ecmds_)\n{', '''void renderer_sync_ecmds(uint32_t *ecmds_)
{
#ifdef __EMSCRIPTEN__
  if (!sled_private_view)
    sled_console_sync(ecmds_);
#endif''')
    text = once(text, 'void renderer_update_caches(int x, int y, int w, int h, int state_changed)\n{', '''void renderer_update_caches(int x, int y, int w, int h, int state_changed)
{
#ifdef __EMSCRIPTEN__
  if (!sled_private_view)
    sled_console_update_caches(x, y, w, h);
#endif''')
    # Anybody who reads or saves the console's memory calls one of these first.
    for name in ('renderer_flush_queues', 'renderer_sync'):
        text = once(text, f'void {name}(void)\n{{', f'''void {name}(void)
{{
#ifdef __EMSCRIPTEN__
  sled_console_flush();
#endif''')
    text = once(text, ' iUseDither = cbs->dithering;', ''' iUseDither = cbs->dithering;
#ifdef __EMSCRIPTEN__
 sled_console_memory = gpu.vram;
 sled_console_set_vram(gpu.vram, gpu.ex_regs);
 sled_console_set_dithering(cbs->dithering);
#endif''')
    if path.read_text() != text:
        path.write_text(text)
    path = CORE / 'plugins/dfxvideo/prim.c'
    text = once(original(path), ' drawW  = gdata & 0x3ff;', '''#ifdef SLED_WIDE_DRAW_END
 drawW  = SLED_WIDE_DRAW_END(gdata & 0x3ff);
#else
 drawW  = gdata & 0x3ff;
#endif''')
    text = once(text, ' PSXDisplay.DrawOffset.x = (short)(gdata & 0x7ff);', '''#ifdef SLED_WIDE_DRAW_OFFSET
 PSXDisplay.DrawOffset.x = (short)SLED_WIDE_DRAW_OFFSET(gdata & 0x7ff);
#else
 PSXDisplay.DrawOffset.x = (short)(gdata & 0x7ff);
#endif''')
    if path.read_text() != text:
        path.write_text(text)
    path = CORE / 'plugins/dfxvideo/soft.c'
    text = original(path)
    text = once(text, '// switches for painting textured quads', '''#ifndef SLED_TEXTURE_WORDS
#define SLED_TEXTURE_WORDS psxVuw
#define SLED_TEXTURE_BYTES psxVub
#endif

// switches for painting textured quads''')
    # Only texture and CLUT reads use the separate pointer. Framebuffer
    # writes and blend destination reads stay on the original pointer.
    for before, after in (
        ('psxVub[', 'SLED_TEXTURE_BYTES['),
        ('GETLE16(&psxVuw[', 'GETLE16(&SLED_TEXTURE_WORDS['),
        ('psxVuw[clutP+tC]);', 'SLED_TEXTURE_WORDS[clutP+tC]);'),
        ('unsigned char * pV;', 'const unsigned char *pV;'),
    ):
        if before not in text:
            raise RuntimeError('Pinned Peops texture read changed: ' + before)
        text = text.replace(before, after)
    if path.read_text() != text:
        path.write_text(text)
    # Ordinary savestates retain upstream compatibility fixups. A network
    # checkpoint comes from this same core and must retain the saved timing.
    path = CORE / 'plugins/dfsound/freeze.c'
    text = once(original(path), 'static void save_channel(SPUCHAN_orig *d, const SPUCHAN *s, int ch)', '''unsigned sled_voice_starts(void)
{
 unsigned mask = 0;
 for (int ch = 0; ch < MAXCHAN; ++ch)
  mask |= (unsigned)spu.s_chan[ch].bStarting << ch;
 return mask;
}

void sled_restore_voice_starts(unsigned mask)
{
 for (int ch = 0; ch < MAXCHAN; ++ch)
  spu.s_chan[ch].bStarting = (mask >> ch) & 1;
}

/* FeedXA restored the queue from a temporary SPU freeze buffer. For the
 * next save, point at the long-lived decoder used during normal playback. */
void sled_restore_xa_source(const xa_decode_t *current)
{
 extern int sled_loading_checkpoint;
 if (sled_loading_checkpoint)
  spu.xapGlobal = spu.XAPlay != spu.XAFeed ? current : NULL;
}

static void save_channel(SPUCHAN_orig *d, const SPUCHAN *s, int ch)''')
    if path.read_text() != text:
        path.write_text(text)
    path = CORE / 'libpcsxcore/misc.c'
    text = original(path)
    text = once(text, 'static u32 save_counter;', 'static u32 save_counter;\nint sled_loading_checkpoint;')
    # Use the tail of the former screenshot padding. No offsets or size
    # change, and an untagged state keeps the old restore behaviour.
    text = once(text, 'int SaveState(const char *file) {', '''struct sled_checkpoint {
    u32 tag, phase, voices;
};
#define SLED_CHECKPOINT_V1 0x31444c53u
extern unsigned sled_voice_starts(void);
extern void sled_restore_voice_starts(unsigned mask);

static void sled_checkpoint_save(u8 *buf)
{
    struct sled_checkpoint checkpoint = {
        SLED_CHECKPOINT_V1, psxRegs.subCycle, sled_voice_starts()
    };
    memcpy(buf + EX_SCREENPIC_SIZE - sizeof(checkpoint), &checkpoint, sizeof(checkpoint));
}

static void sled_checkpoint_restore(const struct sled_checkpoint *checkpoint)
{
    if (!sled_loading_checkpoint || checkpoint->tag != SLED_CHECKPOINT_V1)
        return;
    psxRegs.subCycle = checkpoint->phase & 0xffffu;
    sled_restore_voice_starts(checkpoint->voices);
}

int SaveState(const char *file) {''')
    text = once(text, 'memcpy(buf + 3, &oi, sizeof(oi));',
                'memcpy(buf + 3, &oi, sizeof(oi));\n\tsled_checkpoint_save(buf);')
    text = once(text, 'int LoadState(const char *file) {',
                'int LoadState(const char *file) {\n\tstruct sled_checkpoint checkpoint = {0};')
    text = once(text, 'SaveFuncs.seek(f, EX_SCREENPIC_SIZE, SEEK_CUR);',
                'SaveFuncs.seek(f, EX_SCREENPIC_SIZE - sizeof(checkpoint), SEEK_CUR);\n'
                '\tSaveFuncs.read(f, &checkpoint, sizeof(checkpoint));')
    notify = 'psxCpu->Notify(R3000ACPU_NOTIFY_AFTER_LOAD, NULL);'
    text = once(text, notify + '\n\n\tresult = 0;', notify + '\n\tsled_checkpoint_restore(&checkpoint);\n\n\tresult = 0;')
    text = once(text, '\tgpuSyncPluginSR();', '\tif (!sled_loading_checkpoint)\n\t\tgpuSyncPluginSR();')
    text = once(text, '\tevents_restore();\n\tif (Config.HLE)',
                '\tif (!sled_loading_checkpoint)\n\t\tevents_restore();\n\tif (Config.HLE && !sled_loading_checkpoint)')
    if path.read_text() != text:
        path.write_text(text)
    path = CORE / 'libpcsxcore/psxcounters.c'
    text = original(path)
    text = once(text, 's32 psxRcntFreeze( void *f, s32 Mode )',
                'extern int sled_loading_checkpoint;\n\ns32 psxRcntFreeze( void *f, s32 Mode )')
    text = once(text, '    if (Mode == 0)\n    {\n        rcnts[3].rate = 1;',
                '    if (Mode == 0 && !sled_loading_checkpoint)\n    {\n        rcnts[3].rate = 1;')
    if path.read_text() != text:
        path.write_text(text)
    path = CORE / 'libpcsxcore/cdrom.c'
    text = original(path)
    text = once(text, 'int cdrFreeze(void *f, int Mode) {',
                'extern int sled_loading_checkpoint;\n'
                'extern void sled_restore_xa_source(const xa_decode_t *current);\n\n'
                'int cdrFreeze(void *f, int Mode) {')
    text = once(text, 'gzfreeze(&cdr, sizeof(cdr));',
                'gzfreeze(&cdr, sizeof(cdr));\n\tif (Mode == 0)\n\t\tsled_restore_xa_source(&cdr.Xa);')
    text = once(text, '\t\tcdr.FifoSize = (cdr.Mode & MODE_SIZE_2340) ? 2340 : 2048 + 12;',
                '\t\tif (!sled_loading_checkpoint)\n\t\t\tcdr.FifoSize = (cdr.Mode & MODE_SIZE_2340) ? 2340 : 2048 + 12;')
    if path.read_text() != text:
        path.write_text(text)
    path = CORE / 'plugins/gpulib/gpu.c'
    text = original(path)
    text = once(text, 'long GPUfreeze(uint32_t type, GPUFreeze_t *freeze)',
                'extern int sled_loading_checkpoint;\n\nlong GPUfreeze(uint32_t type, GPUFreeze_t *freeze)')
    text = once(text, '        GPUwriteStatus((i << 24) | freeze->ulControl[i]);',
                """        GPUwriteStatus((i << 24) | freeze->ulControl[i]);
      if (sled_loading_checkpoint) {
        memcpy(gpu.regs, freeze->ulControl, sizeof(gpu.regs));
        gpu.status = freeze->ulStatus;
      }""")
    if path.read_text() != text:
        path.write_text(text)
    path = FRONTEND / 'network/netplay/netplay_private.h'
    text = once(original(path), '   bool force_rewind;', '''   bool force_rewind;
   bool sled_received_state;
#ifdef __EMSCRIPTEN__
   bool sled_targeted_savestate;
   bool sled_hold_last_pad;
   bool sled_replay_pending;
   bool sled_between_steps;
   bool sled_replay_stalled;
   /* Sent in the unused upper half of the next pad's client word. */
   uint32_t sled_input_note;
   /* When the room committed its latest steps. */
   retro_time_t sled_commit_at[SLED_PADS];
#endif''')
    text = once(text, '   bool have_local;\n', '''   bool have_local;
#ifdef __EMSCRIPTEN__
   /* Play the local pad in this step before the room confirms it. */
   bool sled_own_pad;
#endif
''')
    text = once(text, '/* Each connection gets a connection struct */\n', '''#ifdef __EMSCRIPTEN__
/* A pad that a guest sent ahead of the room. "step" is one past the step it
 * belongs to, so that an empty entry matches none. */
#define SLED_PADS 64
struct sled_pad
{
   retro_time_t at;
   uint32_t step;
   uint32_t pad;
};
#endif

/* Each connection gets a connection struct */
''')
    text = once(text, '   retro_time_t ping_timer;', '''   retro_time_t ping_timer;
#ifdef __EMSCRIPTEN__
   retro_time_t sled_last_input_at;
   retro_time_t sled_sync_grace_until;
   uint32_t sled_recovery_steering;
   uint32_t sled_steering_pulse;
   uint32_t sled_next_steering;
   uint8_t sled_capture_steering;
   uint8_t sled_received_steering;
   bool sled_needs_savestate;
   bool sled_shared_input_gap;
   uint32_t sled_late_step;
   retro_time_t sled_late_at;
   struct sled_pad sled_pads[SLED_PADS];
#endif''')
    text = once(text, 'bool netplay_send_cur_input(netplay_t *netplay,\n   struct netplay_connection *connection);',
                'bool netplay_send_cur_input(netplay_t *netplay,\n   struct netplay_connection *connection, bool defer_flush);')
    if path.read_text() != text:
        path.write_text(text)
    path = FRONTEND / 'network/netplay/netplay_frontend.c'
    text = once(original(path), 'static net_driver_state_t networking_driver_st = {0};', """#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#endif

static net_driver_state_t networking_driver_st = {0};
#ifdef __EMSCRIPTEN__
static unsigned sled_replay_generation;

/* A slave can disconnect between receipt and netplay_handle_slaves().
 * read_frame_count advances only after the dedicated host sends the pad.
 * Earlier frames remain valid for rollback even after the player leaves. */
static bool sled_uncommitted_departure(const netplay_t *netplay, uint32_t client, uint32_t frame)
{
   return netplay->is_server && client > 0 && client < MAX_CLIENTS &&
      !(netplay->connected_players & (UINT32_C(1) << client)) &&
      netplay->read_frame_count[client] == frame &&
      EM_ASM_INT({ return !!Module.sledDedicatedHost; });
}

enum {
   PAD_GAP_US = 130000, PAD_RELEASE_US = 150000, PAD_SHARED_RELEASE_US = 340000,
   PAD_TAP_RECOVERY_US = 400000,
   STEER_LEFT = 1 << RETRO_DEVICE_ID_JOYPAD_LEFT,
   STEER_RIGHT = 1 << RETRO_DEVICE_ID_JOYPAD_RIGHT,
   STEER_MASK = STEER_LEFT | STEER_RIGHT
};

/* A guest that runs ahead marks a pad that belongs to the step it names.
 * The room answers with how many milliseconds that pad arrived before the
 * step, and with how many steps ago the step was when it came too late. */
enum {
   NOTE_STEP = 0x8000, NOTE_LATE_SHIFT = 10, NOTE_LATE_MAX = 31, NOTE_MARGIN_MASK = 1023
};

static uint32_t sled_timing_note(uint32_t late_steps, retro_time_t margin)
{
   if (late_steps > NOTE_LATE_MAX)
      return 0;
   margin = MIN(MAX(margin + 512000, 0) / 1000, NOTE_MARGIN_MASK);
   return NOTE_STEP | late_steps << NOTE_LATE_SHIFT | (uint32_t)margin;
}

/* The first step for which this player has not read a pad yet. */
static uint32_t sled_next_pad(const netplay_t *netplay, size_t *ptr)
{
   uint32_t step = netplay->self_frame_count;
   *ptr = netplay->self_ptr;
   while (netplay->buffer[*ptr].used && netplay->buffer[*ptr].have_local && netplay->buffer[*ptr].frame == step)
   {
      *ptr = NEXT_PTR(*ptr);
      step++;
   }
   return step;
}

unsigned sled_netplay_status(unsigned field)
{
   netplay_t *netplay = networking_driver_st.data;
   if (!netplay)
      return 0;
   if (field == 1)
      return (unsigned)__builtin_popcount(netplay->connected_players);
   if (field == 2)
      return netplay->run_frame_count;
   if (field == 3)
      return netplay->is_replay;
   if (field == 4)
      return netplay->stall == NETPLAY_STALL_RUNNING_FAST || netplay->remote_paused;
   if (field == 5)
      return !netplay->is_server && netplay->self_mode == NETPLAY_CONNECTION_SLAVE &&
         netplay->sled_received_state && netplay->server_frame_count > netplay->run_frame_count
         ? netplay->server_frame_count - netplay->run_frame_count : 0;
   if (field == 6)
      return netplay->unread_frame_count;
   if (field == 7)
      return netplay->is_replay ? netplay->replay_frame_count : netplay->run_frame_count;
   if (field == 8)
   {
      size_t ptr;
      return sled_next_pad(netplay, &ptr);
   }
   if ((netplay->self_mode != NETPLAY_CONNECTION_PLAYING &&
        netplay->self_mode != NETPLAY_CONNECTION_SLAVE) ||
       (!netplay->is_server && (!netplay->sled_received_state || netplay->force_rewind)))
      return 0;
   return netplay->self_devices;
}
#endif""")
    anchor = '''         if (!simstate->used || simstate->size != dsize)
            continue;
         clients |= 1 << simstate->client_num;'''
    text = once(text, anchor, '''         if (!simstate->used || simstate->size != dsize)
            continue;
#ifdef __EMSCRIPTEN__
         if (sled_uncommitted_departure(netplay, simstate->client_num, simframe->frame))
         {
            /* Shared-device merging also walks the real input list. */
            simstate->used = false;
            continue;
         }
#endif
         clients |= 1 << simstate->client_num;''')
    # Preserve the RetroArch special-state flag and notification on both
    # raw and NETPLAY1 loads. Ordinary menu saves bypass these two calls.
    text = once(text, 'if (!core_unserialize_special(&serial_info))',
                'if (!sled_restore_netplay(&serial_info))')
    text = once(text, 'return core_unserialize_special(serial_info);',
                'return sled_restore_netplay(serial_info);')
    anchor = 'static bool netplay_process_savestate1(retro_ctx_serialize_info_t* serial_info)'
    text = once(text, anchor, '''static bool sled_restore_netplay(retro_ctx_serialize_info_t *info)
{
#ifdef __EMSCRIPTEN__
   extern int sled_loading_checkpoint;
   int previous = sled_loading_checkpoint;
   sled_loading_checkpoint = 1;
   bool ok = core_unserialize_special(info);
   sled_loading_checkpoint = previous;
   return ok;
#else
   return core_unserialize_special(info);
#endif
}

''' + anchor)
    text = once(text, '''   if (!ctrans->compression_stream)
      ctrans->compression_stream   = ctrans->compression_backend->stream_new();''', '''   if (!ctrans->compression_stream)
   {
      ctrans->compression_stream = ctrans->compression_backend->stream_new();
#if defined(__EMSCRIPTEN__) && defined(HAVE_ZLIB)
      /* Snapshot compression runs on the room's emulation thread. */
      if (ctrans->compression_stream && ret == NETPLAY_COMPRESSION_ZLIB &&
          netplay->is_server && EM_ASM_INT({ return !!Module.sledDedicatedHost; }))
         ctrans->compression_backend->define(ctrans->compression_stream, "level", 3);
#endif
   }''')
    text = once(text, '''            if (resim && (dtype == RETRO_DEVICE_JOYPAD || dtype == RETRO_DEVICE_ANALOG))''',
                '''            /* Dedicated clients predict the entire pad from committed input.
             * Keep that prediction during replay so a held direction does not
             * trigger a new rewind each time the next frame is confirmed. */
            if (resim
#ifdef __EMSCRIPTEN__
                  && !netplay->sled_hold_last_pad
#endif
                  && (dtype == RETRO_DEVICE_JOYPAD || dtype == RETRO_DEVICE_ANALOG))''')
    text = once(text, '''            pstate = netplay_input_state_for(&pframe->real_input[device], client, dsize, false, true);
            if (!pstate)
               continue;
''', '''            pstate = netplay_input_state_for(&pframe->real_input[device], client, dsize, false, true);
#ifdef __EMSCRIPTEN__
            /* A guest that runs ahead does not predict its own pad. */
            const bool own_pad = client == netplay->self_client_num &&
               simframe->have_local && simframe->sled_own_pad;
            if (own_pad)
               pstate = netplay_input_state_for(&simframe->real_input[device], MAX_CLIENTS, dsize, false, true);
#endif
            if (!pstate)
               continue;
''')
    text = once(text, 'static bool netplay_sync_pre_frame(netplay_t *netplay)\n{', '''#ifdef __EMSCRIPTEN__
static void netplay_sync_input_post_frame(netplay_t *netplay, bool stalled);
/* Milliseconds until a replay lets the page read pads and draw. 0 keeps
 * RetroArch's order: one whole replay after the next step. */
static int sled_replay_slice(void)
{
   return EM_ASM_INT({ return Module.sledReplaySlice?.() ?? 0; });
}
/* The room's pads for steps that this guest has already run are here. */
static bool sled_can_correct(const netplay_t *netplay)
{
   return netplay->modus == NETPLAY_MODUS_INPUT_FRAME_SYNC &&
      !netplay->is_server && netplay->self_mode == NETPLAY_CONNECTION_SLAVE &&
      !netplay->stall && !netplay->remote_paused && !netplay->force_reset && !netplay->force_rewind &&
      netplay->other_frame_count < netplay->unread_frame_count &&
      netplay->other_frame_count < netplay->run_frame_count && sled_replay_slice();
}
#endif
static bool netplay_sync_pre_frame(netplay_t *netplay)
{''')
    text = once(text, 'process:\n   input_poll_net(netplay);\n\n   return ret;', '''process:
   input_poll_net(netplay);
#ifdef __EMSCRIPTEN__
   if (ret && sled_can_correct(netplay))
   {
      /* Reconcile confirmed input before drawing another frame from the old
       * prediction. Keep the forward frame number and input cursor in place. */
      const unsigned generation = sled_replay_generation;
      netplay_sync_input_post_frame(netplay, true);
      if (generation != sled_replay_generation && !netplay->sled_replay_pending)
      {
         /* The pre-frame snapshot was taken before polling. Replace it with
          * the corrected state at the same frame boundary. */
         retro_ctx_serialize_info_t corrected = {0};
         corrected.data = netplay->buffer[netplay->run_ptr].state;
         ret = netplay_build_savestate(netplay, &corrected, false);
      }
   }
#endif
   return ret;''')
    text = once(text, '''      /* Replay frames. */
      netplay->is_replay = true;''', '''      /* Replay frames. */
#ifdef __EMSCRIPTEN__
      ++sled_replay_generation;
#endif
      netplay->is_replay = true;''')
    text = once(text, '''   if (netplay->is_server)
   {
      settings_t *settings = config_get_ptr();

/* Vita''', '''#ifdef __EMSCRIPTEN__
   if (netplay->sled_replay_pending)
      return false;
#endif
   if (netplay->is_server)
   {
      settings_t *settings = config_get_ptr();

/* Vita''')
    text = once(text, '''   /* Unless we're stalling, we've just finished running a frame */''', '''#ifdef __EMSCRIPTEN__
   if (netplay->sled_replay_pending)
   {
      stalled = netplay->sled_replay_stalled;
      goto resume_replay;
   }
#endif

   /* Unless we're stalling, we've just finished running a frame */''')
    text = once(text, '''      while (netplay->replay_frame_count < netplay->run_frame_count)
      {
         retro_time_t start, tm;''', '''#ifdef __EMSCRIPTEN__
resume_replay: ;
      int slice = 0;
      if (!netplay->is_server && netplay->self_mode == NETPLAY_CONNECTION_SLAVE && !netplay->force_rewind)
         slice = sled_replay_slice();
      /* A replay that has started in slices also ends that way. */
      if (!slice && netplay->sled_replay_pending)
         slice = 18;
      const retro_time_t slice_end = slice ? cpu_features_get_time_usec() + slice * 1000 : 0;
#endif
      while (netplay->replay_frame_count < netplay->run_frame_count)
      {
         retro_time_t start, tm;''')
    text = once(text, '''            netplay->frame_run_time_ptr = 0;
      }

      /* Average our time */''', '''            netplay->frame_run_time_ptr = 0;
#ifdef __EMSCRIPTEN__
         /* Let the browser service queued work without advancing the live
          * timeline or displaying a partially replayed state. */
         if (slice_end && netplay->replay_frame_count < netplay->run_frame_count &&
             cpu_features_get_time_usec() >= slice_end)
         {
            netplay->sled_replay_pending = true;
            netplay->sled_replay_stalled = stalled;
            EM_ASM({ Module.sledReplayPending = true; });
            return;
         }
#endif
      }

#ifdef __EMSCRIPTEN__
      if (netplay->sled_replay_pending)
      {
         netplay->sled_replay_pending = false;
         EM_ASM({ Module.sledReplayPending = false; });
      }
#endif
      /* Average our time */''')
    text = once(text, '''#if 0
#define DEBUG_NETPLAY_STEPS 1''', '''#ifdef __EMSCRIPTEN__
void sled_netplay_resume_replay(void)
{
   netplay_t *netplay = networking_driver_st.data;
   if (netplay && netplay->sled_replay_pending)
      /* Keep RetroArch's reentrancy guard active during core_run(). */
      netplay_driver_ctl(RARCH_NETPLAY_CTL_POST_FRAME, NULL);
   else
      EM_ASM({ Module.sledReplayPending = false; });
}

/* Correct past steps as soon as the room's pads arrive, while the next step
 * waits for its time. */
void sled_netplay_reconcile(void)
{
   netplay_t *netplay = networking_driver_st.data;
   if (!netplay || netplay->is_server || netplay->self_mode != NETPLAY_CONNECTION_SLAVE ||
       netplay->sled_replay_pending || (netplay->quirks & NETPLAY_QUIRK_INITIALIZATION))
      return;
   netplay->sled_between_steps = true;
   netplay_driver_ctl(RARCH_NETPLAY_CTL_POST_FRAME, NULL);
}
#endif

#if 0
#define DEBUG_NETPLAY_STEPS 1''')
    text = once(text, '                  connection->mode = NETPLAY_CONNECTION_SLAVE;', '''                  connection->mode = NETPLAY_CONNECTION_SLAVE;
#ifdef __EMSCRIPTEN__
                  connection->sled_last_input_at = cpu_features_get_time_usec();
                  connection->sled_sync_grace_until = connection->sled_last_input_at + 5000000;
                  connection->sled_shared_input_gap = false;
                  connection->sled_recovery_steering = 0;
                  connection->sled_steering_pulse = 0;
                  connection->sled_next_steering = 0;
                  connection->sled_capture_steering = 0;
                  connection->sled_received_steering = 0;
                  memset(connection->sled_pads, 0, sizeof(connection->sled_pads));
#endif''')
    text = once(text, '            uint32_t frame_num, client_num, input_size, devices, device;',
                '''            uint32_t frame_num, client_num, input_size, devices, device;
#ifdef __EMSCRIPTEN__
            uint32_t steering = 0, note;
#endif''')
    text = once(text, '''static bool netplay_get_cmd(netplay_t *netplay,
   struct netplay_connection *connection, bool *had_input)
{''', '''#ifdef __EMSCRIPTEN__
/* The browser queues a message until the next poll. Leave that wait out. */
static retro_time_t sled_pad_arrival(struct netplay_connection *connection, retro_time_t now)
{
   return now - EM_ASM_INT({ return (Module.sledPadAge?.($0, $1) ?? 0) * 1000; },
         connection->fd, (int)buf_unread(&connection->recv_packet_buffer));
}

/* Keep a pad for the step that it names. */
static void sled_keep_pad(struct netplay_connection *connection, uint32_t step, uint32_t pad)
{
   struct sled_pad *kept = &connection->sled_pads[step % SLED_PADS];
   const retro_time_t now = cpu_features_get_time_usec();
   kept->at = sled_pad_arrival(connection, now);
   kept->step = step + 1;
   kept->pad = pad;
   connection->sled_received_steering = pad & STEER_MASK;
   connection->sled_last_input_at = now;
   connection->sled_shared_input_gap = false;
}
#endif

static bool netplay_get_cmd(netplay_t *netplay,
   struct netplay_connection *connection, bool *had_input)
{''')
    text = once(text, '''            client_num = ntohl(client_num);
            client_num &= 0xFFFF;''', '''            client_num = ntohl(client_num);
#ifdef __EMSCRIPTEN__
            note = client_num >> 16;
#endif
            client_num &= 0xFFFF;''')
    text = once(text, "            /* The data's good! */\n", '''#ifdef __EMSCRIPTEN__
            /* A pad for a past or an implausible step counts at once. */
            if (connection->mode == NETPLAY_CONNECTION_SLAVE && (note & NOTE_STEP) && input_size == 1 &&
                frame_num - netplay->read_frame_count[client_num] < SLED_PADS)
            {
               uint32_t pad;
               RECV(&pad, sizeof(pad))
                  return false;
               sled_keep_pad(connection, frame_num, ntohl(pad));
               break;
            }
#endif

            /* The data's good! */
''')
    text = once(text, '            /* If this was server data, advance our server pointer too */\n', '''#ifdef __EMSCRIPTEN__
            if (!netplay->is_server && client_num == netplay->self_client_num && (note & NOTE_STEP))
               EM_ASM({ Module.sledPadReport?.($0, $1); },
                     frame_num - (note >> NOTE_LATE_SHIFT & NOTE_LATE_MAX),
                     (int)(note & NOTE_MARGIN_MASK) - 512);
#endif

            /* If this was server data, advance our server pointer too */
''')
    text = once(text, '''               for (di = 0; di < dsize; di++)
                  istate->data[di] = ntohl(istate->data[di]);
            }
            dframe->have_real[client_num] = true;''', '''               for (di = 0; di < dsize; di++)
                  istate->data[di] = ntohl(istate->data[di]);
#ifdef __EMSCRIPTEN__
               if (input_size == 1 && dsize == 1 &&
                   (netplay->config_devices[device] & RETRO_DEVICE_MASK) == RETRO_DEVICE_JOYPAD)
                  steering = istate->data[0] & STEER_MASK;
#endif
            }
#ifdef __EMSCRIPTEN__
            if (connection->mode == NETPLAY_CONNECTION_SLAVE)
            {
               const retro_time_t now = cpu_features_get_time_usec();
               const retro_time_t age = now - connection->sled_last_input_at;
               if (!dframe->have_real[client_num])
               {
                  connection->sled_recovery_steering = 0;
                  connection->sled_capture_steering = 0;
                  if (age < PAD_TAP_RECOVERY_US)
                  {
                     /* A held button isn't a fresh tap. An opposite turn in
                      * the same burst as its release is a new press. */
                     if (EM_ASM_INT({ return !!Module.sledCanBufferSteering?.(); }))
                        connection->sled_capture_steering = STEER_MASK & ~connection->sled_received_steering;
                     else if (!connection->sled_received_steering && age >= PAD_GAP_US &&
                              EM_ASM_INT({ return !!Module.sledCanRetainSteering?.(); }))
                        connection->sled_capture_steering = STEER_MASK;
                  }
               }
               if (steering)
                  connection->sled_recovery_steering = steering != STEER_MASK &&
                     (steering & connection->sled_capture_steering) ? steering : 0;
               connection->sled_received_steering = steering;
               connection->sled_last_input_at = now;
               connection->sled_shared_input_gap = false;
               if ((note & NOTE_STEP) && frame_num < netplay->read_frame_count[client_num])
               {
                  connection->sled_late_step = frame_num + 1;
                  connection->sled_late_at = sled_pad_arrival(connection, now);
               }
            }
#endif
            dframe->have_real[client_num] = true;''')
    text = once(text, '   buffer[3]        = htonl(client_num);', '''#ifdef __EMSCRIPTEN__
   buffer[3]        = htonl(client_num | netplay->sled_input_note << 16);
#else
   buffer[3]        = htonl(client_num);
#endif''')
    # A tap released between polls is already over. Submit both ordinary
    # input commands in one send so a late next poll cannot leave it held.
    anchor = '   buffer[1] = htonl((bufused - 2) * sizeof(uint32_t));'
    text = once(text, anchor, anchor + '''
#ifdef __EMSCRIPTEN__
   if (slave && !netplay->sled_input_note && bufused == 5 && devices && !(devices & (devices - 1)) &&
       (netplay->config_devices[__builtin_ctz(devices)] & RETRO_DEVICE_MASK) == RETRO_DEVICE_JOYPAD)
   {
      const uint32_t buttons = ntohl(buffer[4]);
      const uint32_t tap = EM_ASM_INT({ return Module.sledReadSteering?.($0) || 0; }, buttons) & STEER_MASK;
      if (tap && !(buttons & STEER_MASK))
      {
         memcpy(buffer + bufused, buffer, bufused * sizeof(uint32_t));
         buffer[4] = htonl(buttons | tap);
         bufused *= 2;
      }
   }
#endif''')
    anchor = '/**\n * netplay_handle_slaves\n'
    text = once(text, anchor, '''#ifdef __EMSCRIPTEN__
/* A press and release can arrive together or one PAL step apart.
 * The worker resolves this once before broadcasting the same pad to all.
 * Synthetic directions are cleared by the next missing-input copy. */
static void sled_commit_steering(struct netplay_connection *connection,
      uint32_t *pad, uint32_t previous, bool buffer)
{
   const uint32_t current = *pad & STEER_MASK;
   uint32_t extra = 0;
   if (!current)
   {
      if (!(previous & STEER_MASK) || (buffer && connection->sled_recovery_steering &&
            !(previous & connection->sled_recovery_steering)))
         extra = connection->sled_recovery_steering;
      else if (buffer)
         extra = connection->sled_next_steering;
   }
   connection->sled_steering_pulse = extra;
   *pad |= extra;
   const uint32_t direction = *pad & STEER_MASK;
   connection->sled_next_steering = buffer && direction != (previous & STEER_MASK) &&
      (direction == STEER_LEFT || direction == STEER_RIGHT) ? direction : 0;
}

/* Use the pad that a guest sent for this step in place of a late one.
 * Returns what to tell the guest about its timing. */
static uint32_t sled_take_pad(netplay_t *netplay, struct netplay_connection *connection,
      struct delta_frame *frame, uint32_t client_num, retro_time_t now)
{
   const uint32_t step = netplay->self_frame_count;
   const uint32_t late = connection->sled_late_step;
   struct sled_pad *kept = &connection->sled_pads[step % SLED_PADS];

   netplay->sled_commit_at[step % SLED_PADS] = now;
   connection->sled_late_step = 0;
   if (kept->step == step + 1)
   {
      const unsigned device = __builtin_ctz(netplay->client_devices[client_num]);
      netplay_input_state_t pad = netplay_input_state_for(&frame->real_input[device], client_num, 1, false, true);
      if (!pad)
         pad = netplay_input_state_for(&frame->real_input[device], client_num, 1, false, false);
      if (pad)
      {
         pad->data[0] = kept->pad;
         frame->have_real[client_num] = true;
         return sled_timing_note(0, now - kept->at);
      }
   }
   return late ? sled_timing_note(step + 1 - late,
         netplay->sled_commit_at[(late - 1) % SLED_PADS] - connection->sled_late_at) : 0;
}

/* A guest that runs ahead plays its own pad at once. Shape a short tap by
 * the room's rules first, so that the room commits the pad that was played.
 * Returns the note to send with the pad. */
static uint32_t sled_sample_pad(netplay_t *netplay, struct delta_frame *frame, unsigned device)
{
   struct netplay_connection *connection = &netplay->connections[0];
   struct delta_frame *previous = &netplay->buffer[PREV_PTR(netplay->self_ptr)];
   netplay_input_state_t pad = netplay_input_state_for(&frame->real_input[device], MAX_CLIENTS, 1, false, true);
   netplay_input_state_t old = previous->have_local ?
      netplay_input_state_for(&previous->real_input[device], MAX_CLIENTS, 1, false, true) : NULL;
   /* 0 follows the room, 1 only measures the route, 2 plays the pad now. */
   const int lead = pad ? EM_ASM_INT({ return Module.sledPadSampled?.($0) ?? 0; }, frame->frame) : 0;

   frame->sled_own_pad = lead == 2;
   if (!lead)
   {
      connection->sled_next_steering = 0;
      return 0;
   }
   connection->sled_recovery_steering = STEER_MASK &
      EM_ASM_INT({ return Module.sledReadSteering?.($0) || 0; }, pad->data[0]);
   sled_commit_steering(connection, pad->data, old ? old->data[0] : 0,
         EM_ASM_INT({ return !!Module.sledCanBufferSteering?.(); }));
   return NOTE_STEP;
}
#endif

''' + anchor)
    text = once(text, '''         if (netplay->read_frame_count[client_num] > netplay->self_frame_count)
            continue;
''', '''         if (netplay->read_frame_count[client_num] > netplay->self_frame_count)
            continue;
#ifdef __EMSCRIPTEN__
         const uint32_t note = sled_take_pad(netplay, connection, frame, client_num, now);
#endif
''')
    text = once(text, '   ptr->have_local = true;\n', '''   ptr->have_local = true;
#ifdef __EMSCRIPTEN__
   ptr->sled_own_pad = false;
   if (netplay->self_mode == NETPLAY_CONNECTION_SLAVE && netplay->sled_received_state &&
       devices && !(devices & (devices - 1)))
      netplay->sled_input_note = sled_sample_pad(netplay, ptr, __builtin_ctz(devices));
#endif
''')
    text = once(text, '   /* Handle any delayed state changes */\n', '''#ifdef __EMSCRIPTEN__
   netplay->sled_input_note = 0;
#endif

   /* Handle any delayed state changes */
''')
    text = once(text, 'static void netplay_handle_slaves(netplay_t *netplay)\n{\n   struct delta_frame *frame = &netplay->buffer[netplay->self_ptr];\n   size_t i;', '''static void netplay_handle_slaves(netplay_t *netplay)
{
   struct delta_frame *frame = &netplay->buffer[netplay->self_ptr];
   size_t i;
#ifdef __EMSCRIPTEN__
   const bool dedicated = EM_ASM_INT({ return !!Module.sledDedicatedHost; });
   const bool buffer = dedicated && EM_ASM_INT({ return !!Module.sledCanBufferSteering?.(); });
   const retro_time_t now = dedicated ? cpu_features_get_time_usec() : 0;
   unsigned stalled_pads = 0;
   if (dedicated)
      for (i = 0; i < netplay->connections_size && stalled_pads < 2; i++)
      {
         const struct netplay_connection *connection = &netplay->connections[i];
         if (!(connection->flags & NETPLAY_CONN_FLAG_ACTIVE) ||
             connection->mode != NETPLAY_CONNECTION_SLAVE)
            continue;
         const retro_time_t age = now - connection->sled_last_input_at;
         if (age >= PAD_GAP_US && age < PAD_SHARED_RELEASE_US)
            stalled_pads++;
      }
#endif''')
    text = once(text, '         /* This is a slave connection. First, should we do anything at all? If', '''#ifdef __EMSCRIPTEN__
         /* A common delivery gap is different from one suspended browser.
          * Keep the held pad through that short gap, even if another pad
          * resumes first. A fresh command clears the grace immediately. */
         const retro_time_t age = dedicated ? now - connection->sled_last_input_at : 0;
         if (stalled_pads >= 2 && age >= PAD_GAP_US && age < PAD_SHARED_RELEASE_US)
            connection->sled_shared_input_gap = true;
         const retro_time_t release_after = connection->sled_shared_input_gap
            ? PAD_SHARED_RELEASE_US : PAD_RELEASE_US;
         if (dedicated && age >= 8000000 && now >= connection->sled_sync_grace_until)
         {
            netplay_hangup(netplay, connection);
            continue;
         }
#endif

         /* This is a slave connection. First, should we do anything at all? If''')
    # clear_input retires ring entries without clearing their owner or data.
    text = once(text, 'while (istate_in && istate_in->client_num != client_num)',
                'while (istate_in && (!istate_in->used || istate_in->client_num != client_num))')
    text = once(text, '               /* Start with blank input */\n               if (!istate_in)', '''               /* Start with blank input, or release a stale browser pad. */
               if (!istate_in
#ifdef __EMSCRIPTEN__
                     || (dedicated && age >= release_after)
#endif
                  )''')
    text = once(text, '''                  memcpy(istate_out->data, istate_in->data,
                        istate_in->size * sizeof(uint32_t));''', '''                  memcpy(istate_out->data, istate_in->data,
                        istate_in->size * sizeof(uint32_t));
#ifdef __EMSCRIPTEN__
                  if (connection->sled_steering_pulse && istate_out->size == 1 &&
                      (netplay->config_devices[device] & RETRO_DEVICE_MASK) == RETRO_DEVICE_JOYPAD)
                     istate_out->data[0] &= ~connection->sled_steering_pulse;
#endif''')
    text = once(text, '''         /* Send it along */
         send_input_frame(netplay, frame, NULL, NULL, client_num, false);''', '''#ifdef __EMSCRIPTEN__
         connection->sled_steering_pulse = 0;
         if (buffer || connection->sled_recovery_steering)
         {
            const uint32_t devices = netplay->client_devices[client_num];
            if (devices && !(devices & (devices - 1)) &&
                (netplay->config_devices[__builtin_ctz(devices)] & RETRO_DEVICE_MASK) == RETRO_DEVICE_JOYPAD)
            {
               const unsigned device = __builtin_ctz(devices);
               struct delta_frame *previous = &netplay->buffer[PREV_PTR(netplay->self_ptr)];
               netplay_input_state_t pad = netplay_input_state_for(&frame->real_input[device], client_num, 1, false, true);
               netplay_input_state_t old = netplay_input_state_for(&previous->real_input[device], client_num, 1, false, true);
               if (pad)
                  sled_commit_steering(connection, pad->data, old ? old->data[0] : 0,
                        buffer && age < release_after);
            }
         }
         if (!buffer)
            connection->sled_next_steering = 0;
         connection->sled_recovery_steering = 0;
         connection->sled_capture_steering = 0;
         netplay->sled_input_note = note;
#endif
         /* Send it along */
         send_input_frame(netplay, frame, NULL, NULL, client_num, false);
#ifdef __EMSCRIPTEN__
         netplay->sled_input_note = 0;
#endif''')
    text = once(text, '!netplay_send_cur_input(netplay, connection))',
                '!netplay_send_cur_input(netplay, connection, false))')
    text = once(text, 'bool netplay_send_cur_input(netplay_t *netplay,\n   struct netplay_connection *connection)',
                'bool netplay_send_cur_input(netplay_t *netplay,\n   struct netplay_connection *connection, bool defer_flush)')
    text = once(text, '''   if (!netplay_send_flush(&connection->send_packet_buffer, connection->fd,
         false))''', '''   if (!defer_flush && !netplay_send_flush(&connection->send_packet_buffer,
         connection->fd, false))''')
    text = once(text, '      bool block_libretro_input,\n      netplay_t *netplay)\n{',
                '      bool block_libretro_input,\n      netplay_t *netplay, bool dedicated)\n{')
    text = once(text, '         netplay_send_cur_input(netplay, &netplay->connections[i]);',
                '''         netplay_send_cur_input(netplay, connection,
               dedicated && connection->mode == NETPLAY_CONNECTION_SLAVE);''')
    text = once(text, '   if (!get_self_input_state(block_libretro_input, netplay))', '''   bool dedicated = false;
#ifdef __EMSCRIPTEN__
   dedicated = netplay->is_server && EM_ASM_INT({ return !!Module.sledDedicatedHost; });
#endif
   if (!get_self_input_state(block_libretro_input, netplay, dedicated))''')
    text = once(text, '''   /* Resolve and/or simulate the input if we don't have real input. */
   netplay_resolve_input(netplay, netplay->run_ptr, false);

   /* Handle slaves. */
   if (netplay->is_server && netplay->connected_slaves)
      netplay_handle_slaves(netplay);
''', '''   if (!dedicated)
      netplay_resolve_input(netplay, netplay->run_ptr, false);

   if (netplay->is_server && netplay->connected_slaves)
      netplay_handle_slaves(netplay);

   /* Resolve against the exact inputs committed and sent by this server. */
   if (dedicated)
   {
      netplay_resolve_input(netplay, netplay->run_ptr, false);
      /* Flush the server marker and committed pads together before retro_run.
       * The marker alone does not make a dedicated client ready to advance. */
      for (i = 0; i < netplay->connections_size; i++)
      {
         struct netplay_connection *connection = &netplay->connections[i];
         if ((connection->flags & NETPLAY_CONN_FLAG_ACTIVE) &&
             connection->mode == NETPLAY_CONNECTION_SLAVE &&
             !netplay_send_flush(&connection->send_packet_buffer, connection->fd, false))
            netplay_hangup(netplay, connection);
      }
   }
''')
    text = once(text, '''      /* Send them the savestate */
      netplay->force_send_savestate = true;''', '''      /* Send them the savestate */
#ifdef __EMSCRIPTEN__
      connection->sled_needs_savestate = true;
#endif
      netplay->force_send_savestate = true;''')
    text = once(text, '''         /* Delay until next frame so we don't send the savestate after the
          * input */
         netplay->force_send_savestate = true;''', '''         /* Delay until next frame so we don't send the savestate after the
          * input */
#ifdef __EMSCRIPTEN__
         connection->sled_needs_savestate = true;
#endif
         netplay->force_send_savestate = true;''')
    text = once(text, '''               /* Send this along to the other side. */
               netplay_load_savestate(netplay, &serial_info, false);''', '''               /* Dedicated peers follow the server frame stream. Loading
                * a new peer must not reload the game for existing peers. */
#ifdef __EMSCRIPTEN__
               netplay->sled_targeted_savestate = EM_ASM_INT({ return !!Module.sledDedicatedHost; });
#endif
               netplay_load_savestate(netplay, &serial_info, false);
#ifdef __EMSCRIPTEN__
               netplay->sled_targeted_savestate = false;
#endif''')
    text = once(text, '''      /* Catastrophe! */
      for (i = 0; i < netplay->connections_size; i++)
         netplay_hangup(netplay, &netplay->connections[i]);''', '''      /* Catastrophe! */
      for (i = 0; i < netplay->connections_size; i++)
      {
#ifdef __EMSCRIPTEN__
         if (netplay->sled_targeted_savestate && !netplay->connections[i].sled_needs_savestate)
            continue;
#endif
         netplay_hangup(netplay, &netplay->connections[i]);
      }''')
    text = once(text, '''            ||  (connection->compression_supported != cx))
            continue;

         if (  !netplay_send''', '''            ||  (connection->compression_supported != cx))
            continue;
#ifdef __EMSCRIPTEN__
         if (netplay->sled_targeted_savestate && !connection->sled_needs_savestate)
            continue;
#endif

         if (  !netplay_send''')
    text = once(text, '''                 connection->fd, netplay->zbuffer, wn))
            netplay_hangup(netplay, connection);''', '''                 connection->fd, netplay->zbuffer, wn))
            netplay_hangup(netplay, connection);
#ifdef __EMSCRIPTEN__
         else
         {
            connection->sled_needs_savestate = false;
            if (connection->mode == NETPLAY_CONNECTION_SLAVE)
               /* Keep slow clients connected while applying the snapshot.
                * Stale buttons are still released. */
               connection->sled_sync_grace_until = cpu_features_get_time_usec() + 5000000;
         }
#endif''')
    text = once(text, '            /* Force a rewind to the relevant frame. */',
                '            netplay->sled_received_state = true;\n            /* Force a rewind to the relevant frame. */')
    text = once(text, '   /* If we\'re stalled, consider unstalling. */', '''   bool waiting_for_input = netplay->unread_frame_count <= netplay->self_frame_count;
#ifdef __EMSCRIPTEN__
   /* Briefly reuse the last confirmed pads in a live race. Netplay's normal
    * replay corrects the speculative steps when the committed input arrives. */
   if (waiting_for_input && !netplay->is_server && netplay->self_mode == NETPLAY_CONNECTION_SLAVE &&
       netplay->sled_received_state && !netplay->force_rewind && !netplay->remote_paused &&
       !(netplay->quirks & NETPLAY_QUIRK_INITIALIZATION))
   {
      const unsigned prediction_limit = EM_ASM_INT({
         return Module.sledPredictionLimit?.($0) ?? 0;
      }, netplay->unread_frame_count);
      if (netplay->self_frame_count - netplay->unread_frame_count < prediction_limit)
      {
         netplay->sled_hold_last_pad = true;
         waiting_for_input = false;
      }
   }
#endif

   /* If we're stalled, consider unstalling. */''')
    text = once(text, '''         if (netplay->self_mode == NETPLAY_CONNECTION_PLAYING ||
               netplay->unread_frame_count > netplay->self_frame_count)''',
                '''         if (netplay->self_mode == NETPLAY_CONNECTION_PLAYING || !waiting_for_input)''')
    text = once(text, '''            if (!netplay->is_server &&
                  netplay->unread_frame_count <= netplay->self_frame_count)''',
                '''            if (!netplay->is_server && waiting_for_input)''')
    text = once(text, """/**
 * netplay_poll:
""", """#ifdef __EMSCRIPTEN__
/* Read the pad for the first step that has none and send it to the room. A
 * step that starts late then still uses the pad of its own time. */
void sled_netplay_read_pad(void)
{
   netplay_t *netplay = networking_driver_st.data;
   if (!netplay || netplay->is_server || netplay->self_mode != NETPLAY_CONNECTION_SLAVE ||
       !netplay->sled_received_state || netplay->force_rewind || netplay->remote_paused)
      return;
   const size_t self_ptr = netplay->self_ptr;
   const uint32_t self_frame_count = netplay->self_frame_count;
   netplay->self_frame_count = sled_next_pad(netplay, &netplay->self_ptr);
   get_self_input_state((input_state_get_ptr()->flags & INP_FLAG_BLOCK_LIBRETRO_INPUT) != 0, netplay, false);
   netplay->self_ptr = self_ptr;
   netplay->self_frame_count = self_frame_count;
}
#endif

/**
 * netplay_poll:
""")
    text = once(text, """      netplay_update_unread_ptr(netplay);
      netplay_sync_input_post_frame(netplay, false);
""", """      bool stalled = false;
#ifdef __EMSCRIPTEN__
      if (netplay->sled_between_steps)
      {
         netplay->sled_between_steps = false;
         stalled = true;
         netplay_poll_net_input(netplay);
      }
#endif
      netplay_update_unread_ptr(netplay);
#ifdef __EMSCRIPTEN__
      if (!stalled || netplay->force_rewind || netplay->force_reset || sled_can_correct(netplay))
#endif
         netplay_sync_input_post_frame(netplay, stalled);
""")
    text = once(text, '      if (!netplay->remote_paused)\n      {\n         retro_time_t delta',
                '''#ifdef __EMSCRIPTEN__
      /* The browser may suspend a live peer's frame loop. The WebSocket
       * transport detects a dead peer independently of frame delivery. */
      if (EM_ASM_INT({ return Module.sledNetplayActive && !Module.sledDedicatedHost; }) &&
          (netplay->is_server || netplay->sled_received_state))
         netplay->stall_time = now;
      else
#endif
      if (!netplay->remote_paused)
      {
         retro_time_t delta''')
    if path.read_text() != text:
        path.write_text(text)
    path = FRONTEND / 'frontend/drivers/platform_emulatorjs.c'
    text = once(original(path),
                '   return (emscripten_platform_data->gl_context_lost || (emscripten_platform_data->window_hidden && emscripten_platform_data->raf_interval));',
                '''   return emscripten_platform_data->gl_context_lost ||
      (emscripten_platform_data->window_hidden && emscripten_platform_data->raf_interval &&
       !EM_ASM_INT({ return !!Module.sledNetplayActive; }));''')
    text = once(text, 'unsigned platform_emscripten_get_min_sleep_ms(void)', '''enum platform_emscripten_browser platform_emscripten_get_browser(void)
{
   return emscripten_platform_data->browser;
}

unsigned platform_emscripten_get_min_sleep_ms(void)''')
    if path.read_text() != text:
        path.write_text(text)
    path = FRONTEND / 'libretro-common/net/net_socket.c'
    text = original(path)
    # Browser WebSocket callbacks cannot run while WASM spins in a blocking
    # POSIX shim. Fail the affected socket operation on backpressure.
    for name in ('socket_receive_all_blocking', 'socket_send_all_blocking'):
        start = text.index('bool ' + name + '(')
        end = text.index('\nbool ' + name + '_with_timeout(', start)
        function = text[start:end]
        function = once(function, '         if (!isagain((int)ret))',
                        '#if defined(__EMSCRIPTEN__)\n         return false;\n#endif\n         if (!isagain((int)ret))')
        if name == 'socket_send_all_blocking':
            function = once(function, '      if (!ret)\n         continue;',
                            '#if defined(__EMSCRIPTEN__)\n      if (!ret)\n         return false;\n#else\n      if (!ret)\n         continue;\n#endif')
        text = text[:start] + function + text[end:]
    if path.read_text() != text:
        path.write_text(text)
    path = FRONTEND / 'audio/audio_driver.c'
    text = once(original(path), '#include <retro_assert.h>', '''#if defined(__EMSCRIPTEN__) && defined(HAVE_RWEBAUDIO)
#include <emscripten/emscripten.h>
#endif
#include <retro_assert.h>''')
    text = once(text, '''         int delta_mid               = avail - half_size;
         double direction            = (double)delta_mid / half_size;
         double adjust               = 1.0 + audio_st->rate_control_delta * direction;''', '''         int free_target             = half_size;
#if defined(__EMSCRIPTEN__) && defined(HAVE_RWEBAUDIO)
         /* Keep more queued audio through a burst of Netplay replay steps. */
         bool keep_reserve = audio_st->current_audio == &audio_rwebaudio &&
             EM_ASM_INT({ return !!Module.sledNetplayAudioReserve; });
         if (keep_reserve)
            free_target = half_size / 2;
#endif
         double direction            = (double)(avail - free_target) / half_size;
         double adjust               = 1.0 + audio_st->rate_control_delta * direction;
#if defined(__EMSCRIPTEN__) && defined(HAVE_RWEBAUDIO)
         /* Refill a depleted queue promptly, with a bounded resampling change. */
         if (keep_reserve && direction > 0.0)
            adjust += MIN(direction * 0.02, 0.015);
#endif''')
    if path.read_text() != text:
        path.write_text(text)
    # A guest that runs ahead of the room keeps its own time. Skip sound that
    # would play too late instead of waiting for the queue to drain.
    path = FRONTEND / 'audio/drivers/rwebaudio.c'
    text = once(original(path), '#include <boolean.h>\n', '#include <boolean.h>\n#include <emscripten/emscripten.h>\n')
    text = once(text, '''   if (rwebaudio->nonblock)
      return written;
''', '''   if (rwebaudio->nonblock || EM_ASM_INT({ return Module.sledStepDelay?.() !== undefined; }))
      return written;
''')
    if path.read_text() != text:
        path.write_text(text)
    path = FRONTEND / 'emscripten/library_rwebaudio.js'
    text = once(original(path), '''      if (RWA.nonblock && _RWebAudioWriteAvailFrames() < num_frames) return 0;
''', '''      if (RWA.nonblock && _RWebAudioWriteAvailFrames() < num_frames) return 0;
      if (Module.sledStepDelay?.() !== undefined &&
          RWA.endTime - RWebAudioGetCurrentTime() > RWA.latency / 1000 + 0.02) return 0;
''')
    if path.read_text() != text:
        path.write_text(text)
    path = FRONTEND / 'Makefile.emulatorjs'
    text = original(path)
    # Only sleep() and poll() can pause the module. Neither runs inside a
    # console step, whose functions then need no code to stop and continue.
    # tools/build-emulator.py lists them and checks these assumptions.
    text = once(text, '''   LDFLAGS += -s ASYNCIFY=1 -s ASYNCIFY_STACK_SIZE=8192
   ifeq ($(DEBUG), 1)
      #LDFLAGS''', '''   LDFLAGS += -s ASYNCIFY=1 -s ASYNCIFY_STACK_SIZE=8192 -s ASYNCIFY_REMOVE=@console-functions.txt
   ifeq ($(DEBUG), 1)
      #LDFLAGS''')
    # Reuse RetroArch's existing audio pacing between loop iterations.
    text = once(text, '   DEFINES += -DHAVE_RWEBAUDIO', '''   DEFINES += -DHAVE_RWEBAUDIO -DEMSCRIPTEN_AUDIO_EXTERNAL_BLOCK
   DEFINES += -DEMSCRIPTEN_AUDIO_EXTERNAL_WRITE_BLOCK -DEMSCRIPTEN_AUDIO_FAKE_BLOCK
   OBJ += audio/drivers/rwebaudio.o''')
    text += '\n$(addprefix $(OBJDIR)/,configuration.o retroarch.o audio/audio_driver.o audio/drivers/rwebaudio.o): Makefile.emulatorjs\n'
    if '_sled_frame_count,' not in text:
        text = once(text, 'EXPORTED_FUNCTIONS = _main,_malloc,_free,_load_state,',
                    'EXPORTED_FUNCTIONS = _sled_frame_count,_sled_ram_pointer,_retro_unserialize,_main,_malloc,_free,_load_state,')
    text = once(text, 'EXPORTED_FUNCTIONS = _sled_frame_count,',
                'EXPORTED_FUNCTIONS = _sled_netplay_status,_sled_netplay_read_pad,_sled_netplay_reconcile,_sled_netplay_resume_replay,_sled_unserialize_checkpoint,_sled_view_configure,_sled_view_status,_sled_frame_count,')
    if path.read_text() != text:
        path.write_text(text)
    print('Prepared pinned emulator source hooks.')


if __name__ == '__main__':
    main()
