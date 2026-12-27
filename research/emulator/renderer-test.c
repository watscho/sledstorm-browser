/* Copyright (c) 2026 Vacho Aivazov. SPDX-License-Identifier: AGPL-3.0-only
 * Runs the pinned GPU layer with both of its renderers. Synthetic packets, no disc. */
#undef NDEBUG
#include "plugins/gpulib/gpu.h"
#include "libpcsxcore/gpu.h"
#include "frontend/plugin_lib.h"
#include "frontend/sled-view.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { WIDTH = 1024, VRAM = WIDTH * 512 * 2 };
int sled_view_transaction, sled_loading_checkpoint;
extern void sled_renderer_set_vram(void *pointer);
static unsigned recorded;
static uint32_t recorded_area;
void sled_view_record(const uint32_t *words, unsigned count) {
  const unsigned command = words[0] >> 24;
  if (command < 0x20 || command >= 0x80) return;
  assert(count == 1u + cmd_lengths[command]);
  ++recorded;
  recorded_area = gpu.ex_regs[4];
}
int vout_init(void) { return 0; }
int vout_finish(void) { return 0; }
int vout_update(void) { return 1; }
void vout_blank(void) {}
void vout_set_config(const struct rearmed_cbs *cbs) { (void)cbs; }
static void *map(unsigned size) { return calloc(1, size); }
static void unmap(void *pointer, unsigned size) { (void)pointer; (void)size; }
static uint32_t frame_count, hcnt;
static struct rearmed_cbs callbacks = {
  .mmap = map, .munmap = unmap, .dithering = 1, .gpu_hcnt = &hcnt, .gpu_frame_count = &frame_count,
};

static uint32_t seed;
static uint32_t pick(uint32_t limit) { seed = seed * 1103515245u + 12345u; return (seed >> 8) % limit; }
static uint32_t color(void) { return pick(1 << 24); }
static uint32_t point(void) { return pick(560) | pick(300) << 16; }
static void send(uint32_t *words, int count) {
  GPUwriteDataMem(words, count);
}
static void area(uint32_t left, uint32_t top, uint32_t right, uint32_t bottom) {
  uint32_t words[] = {0xe3000000u | top << 10 | left, 0xe4000000u | bottom << 10 | right, 0xe5000000u, 0xe6000000u};
  send(words, 4);
}
/* One random packet. Textures and their colors lie to the right of the picture.
 * With moves, some packets change the textures or draw over them. */
static int moves;
static int packet(uint32_t *out) {
  const uint32_t clut = (480 + pick(16)) << 22 | (32 + pick(16)) << 16;
  const uint32_t page = (8 + pick(4)) | pick(4) << 5 | pick(2) << 7;
  int n = 0;
  switch (pick(14)) {
    case 0:
      out[n++] = 0xe1000000u | page | pick(2) << 9;
      return n;
    case 1:
      out[n++] = 0xe6000000u | pick(8) / 7;
      return n;
    case 2: /* A flat or textured rectangle. */
      out[n++] = (pick(2) ? 0x64u : 0x60u) << 24 | pick(2) << 25 | color();
      out[n++] = point();
      if (out[0] >> 26 & 1) out[n++] = clut | pick(1 << 16);
      out[n++] = (1 + pick(96)) | (1 + pick(96)) << 16;
      return n;
    case 3: { /* An upright picture, which a renderer may draw as a rectangle. */
      const uint32_t shaded = pick(2), left = pick(400), top = pick(200), u = pick(128), v = pick(128);
      const uint32_t size = 1 + pick(100), tint = pick(2) ? 0x808080 : color();
      out[n++] = (0x2cu | shaded << 4 | pick(2) << 1) << 24 | tint;
      for (uint32_t i = 0; i < 4; ++i) {
        const uint32_t right = i & 1 ? size : 0, down = i & 2 ? size : 0;
        if (i && shaded) out[n++] = tint;
        out[n++] = (left + right) | (top + down) << 16;
        out[n++] = (u + right) | (v + down) << 8 | (i == 0 ? clut : i == 1 ? page << 16 : 0);
      }
      return n;
    }
    case 4: /* A small rectangle or a dot. */
      out[n++] = (0x68u + pick(3) * 8 + pick(8)) << 24 | color();
      if ((out[0] >> 24 & 0x1c) == 0x0c) out[0] ^= 4u << 24;
      out[n++] = point();
      if (out[0] >> 26 & 1) out[n++] = clut | pick(1 << 16);
      return n;
    case 5: { /* Lines, single or in a row. */
      const uint32_t shaded = pick(2), row = pick(2), points = 2 + (row ? pick(3) : 0);
      out[n++] = (0x40u | shaded << 4 | row << 3 | pick(2) << 1) << 24 | color();
      for (uint32_t i = 0; i < points; ++i) {
        if (i && shaded) out[n++] = color();
        out[n++] = point();
      }
      if (row) out[n++] = 0x55555555;
      return n;
    }
    case 6: /* Load, copy, clear and draw over textures that are in use. */
      if (!moves) return packet(out);
      out[n++] = 0xa0000000u;
      out[n++] = (512 + pick(500)) | pick(500) << 16;
      out[n++] = 4 | 2 << 16;
      while (n < 7) out[n++] = pick(1 << 24) * 257;
      return n;
    case 7:
      if (!moves) return packet(out);
      if (pick(2)) out[n++] = 0x80000000u, out[n++] = pick(1024) | pick(512) << 16;
      else out[n++] = 0x02000000u | color();
      out[n++] = (512 + pick(400)) | pick(480) << 16;
      out[n++] = (1 + pick(64)) | (1 + pick(64)) << 16;
      return n;
    case 8: {
      if (!moves) return packet(out);
      const uint32_t left = pick(3) * 256;
      out[n++] = 0xe3000000u | left;
      out[n++] = 0xe4000000u | 255 << 10 | (left + 511);
      return n;
    }
    default: { /* A triangle or quad of any kind. */
      const uint32_t shaded = pick(2), quad = pick(2), textured = pick(4) != 0;
      const uint32_t first = point();
      out[n++] = (0x20u | shaded << 4 | quad << 3 | textured << 2 | pick(2) << 1 | pick(2)) << 24 | color();
      for (uint32_t i = 0; i < 3 + quad; ++i) {
        if (i && shaded) out[n++] = color();
        const int x = (int)(first & 0xffff) + (i & 1 ? 1 + (int)pick(120) : 0);
        const int y = (int)(first >> 16) + (i & 2 ? 1 + (int)pick(120) : 0);
        out[n++] = (uint32_t)x | (uint32_t)y << 16;
        if (textured) out[n++] = pick(1 << 16) | (i == 0 ? clut : i == 1 ? page << 16 : 0);
      }
      return n;
    }
  }
}
static void draw(unsigned packets) {
  uint32_t words[16];
  while (packets--) send(words, packet(words));
}
static void start(uint32_t from) {
  seed = from;
  GPUwriteStatus(0);
  uint16_t *pixels = gpu.vram;
  for (int i = 0; i < WIDTH * 512; ++i) pixels[i] = pick(1 << 16);
  renderer_update_caches(0, 0, WIDTH, 512, 0);
  area(0, 0, 511, 255);
}
static GPUFreeze_t *save(void) {
  GPUFreeze_t *state = calloc(1, sizeof(*state));
  GPUfreeze(1, state);
  return state;
}
static int same(const GPUFreeze_t *a, const GPUFreeze_t *b) {
  return a->ulStatus == b->ulStatus && !memcmp(a->ulControl, b->ulControl, sizeof(a->ulControl)) &&
    !memcmp(a->psxVRam, b->psxVRam, VRAM);
}

/* What the personal camera does between two steps, down to the saved registers. */
static uint16_t private_vram[WIDTH * 512];
static void enter_view(struct psx_gpu *saved) {
  *saved = gpu;
  renderer_flush_queues();
  memcpy(private_vram, gpu.vram, VRAM);
  gpu.vram = private_vram;
  sled_renderer_set_vram(private_vram);
}
static void leave_view(const struct psx_gpu *saved) {
  gpu = *saved;
  sled_renderer_set_vram(gpu.vram);
  renderer_sync_ecmds(gpu.ex_regs);
}

int main(void) {
  assert(!GPUinit());
  GPUrearmedCallbacks(&callbacks);
  const uint16_t *pixels = gpu.vram;

  /* The console's own picture comes from the SIMD renderer. It collects
   * textured pixels, which have to be complete before anybody reads them. */
  for (int reader = 0; reader < 2; ++reader) {
    start(1);
    uint16_t *texture = (uint16_t *)pixels + 512;
    texture[0] = 0x1234;
    renderer_update_caches(512, 0, 1, 1, 0);
    const uint16_t before = pixels[16 * WIDTH + 16];
    send((uint32_t[]){0x25808080, 0x00100010, 0, 0x00100018, 0x01080008, 0x00180010, 0x0800}, 7);
    assert(before != 0x1234 && pixels[16 * WIDTH + 16] == before);
    if (reader) {
      GPUFreeze_t *state = save();
      assert(((uint16_t *)state->psxVRam)[16 * WIDTH + 16] == 0x1234);
      free(state);
    } else {
      renderer_flush_queues();
      assert(pixels[16 * WIDTH + 16] == 0x1234);
    }
  }

  /* Both renderers charge the console the same time and agree on flat areas. */
  for (uint32_t round = 0; round < 4000; ++round) {
    uint32_t words[16], copy[16];
    int sum[2] = {0}, last[2] = {0}, command[2] = {0}, used[2];
    start(round + 2);
    const int count = packet(words);
    memcpy(copy, words, sizeof(copy));
    used[0] = do_cmd_list(words, count, &sum[0], &last[0], &command[0]);
    const uint32_t mode = gpu.ex_regs[1];
    renderer_flush_queues();
    start(round + 2);
    struct psx_gpu saved;
    enter_view(&saved);
    used[1] = do_cmd_list(copy, count, &sum[1], &last[1], &command[1]);
    assert(used[0] == used[1] && sum[0] == sum[1] && last[0] == last[1] && command[0] == command[1]);
    assert(gpu.ex_regs[1] == mode);
    leave_view(&saved);
  }
  start(3);
  struct psx_gpu saved;
  uint32_t flat[] = {0x60abcdefu, 0x00200020, 0x00400040, 0x02654321u, 0x00800080, 0x00100040};
  uint32_t flat_copy[6];
  memcpy(flat_copy, flat, sizeof(flat));
  enter_view(&saved);
  send(flat_copy, 6);
  leave_view(&saved);
  send(flat, 6);
  renderer_flush_queues();
  assert(!memcmp(private_vram, gpu.vram, VRAM));

  /* Both dither when the game asks for it, so the views look alike. */
  for (uint32_t dither = 0; dither < 2; ++dither) {
    start(5);
    uint32_t shade[] = {0xe1000000u | dither << 9, 0x38434343, 0x00200020, 0x434343, 0x00200060, 0x434343, 0x00600020, 0x434343, 0x00600060};
    uint32_t shade_copy[9];
    memcpy(shade_copy, shade, sizeof(shade));
    enter_view(&saved);
    send(shade_copy, 9);
    leave_view(&saved);
    send(shade, 9);
    renderer_flush_queues();
    const uint16_t *pictures[] = {pixels, private_vram};
    for (int i = 0; i < 2; ++i) {
      int other = 0;
      for (int y = 40; y < 80; ++y)
        for (int x = 40; x < 80; ++x) other += pictures[i][y * WIDTH + x] != 0x2108;
      assert(!!other == dither);
    }
  }

  moves = 1;

  /* A personal view may not change what the console draws or saves. */
  for (uint32_t round = 0; round < 40; ++round) {
    start(round + 500);
    draw(300);
    GPUFreeze_t *alone = save();
    start(round + 500);
    for (int part = 0; part < 10; ++part) {
      draw(30);
      const uint32_t resume = seed;
      enter_view(&saved);
      area(0, 0, 683, 255);
      draw(20);
      leave_view(&saved);
      seed = resume;
    }
    GPUFreeze_t *watched = save();
    assert(same(alone, watched));
    free(alone);
    free(watched);
  }

  /* A player who joins from a saved state draws the same as everybody else,
   * even if the game draws over textures that the renderer has cached. */
  for (uint32_t round = 0; round < 400; ++round) {
    start(round + 900);
    draw(200);
    GPUFreeze_t *joined = save();
    const uint32_t resume = seed;
    draw(200);
    GPUFreeze_t *stayed = save();
    start(round + 7000);
    draw(50);
    sled_loading_checkpoint = 1;
    GPUfreeze(0, joined);
    sled_loading_checkpoint = 0;
    seed = resume;
    draw(200);
    GPUFreeze_t *caught_up = save();
    assert(same(stayed, caught_up));
    free(joined);
    free(stayed);
    free(caught_up);
  }

  /* The split-screen fallback replays each of the console's packets once. */
  start(4);
  recorded = 0;
  area(0, 0, 255, 127);
  send((uint32_t[]){0x20123456, 0x00100010, 0x00100018, 0x00180010, 0xe1000000u, 0x60123456, 0, 0x00080008}, 8);
  assert(recorded == 2 && recorded_area == (0xe4000000u | 127 << 10 | 255));
  puts("The console's renderer keeps time, saves and personal views intact.");
  return 0;
}
