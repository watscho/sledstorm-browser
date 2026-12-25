#!/usr/bin/env python3
"""Exercise the dedicated server's generated steering decision without a disc."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parent.parent
frontend = root / '.cache/emulator-retroarch/network/netplay'
compiler = shutil.which('clang') or shutil.which('cc')
if not compiler or not frontend.is_dir():
    sys.exit('Install a C compiler and run tools/build-emulator.py first.')
subprocess.run([sys.executable, root / 'tools/prepare-emulator-native.py'], check=True)
source = (frontend / 'netplay_frontend.c').read_text()
assert 'sled_commit_steering(' in source, 'one-step presses can fall between PAL polls'
start = source.index('static void sled_commit_steering(')
end = source.index('\n}', start) + 2
handle = source[source.index('static void netplay_handle_slaves('):]
assert handle.index('sled_commit_steering(') < handle.index('send_input_frame(')
assert 'connection->sled_next_steering = 0;' in source[:start]
assert 'Module.sledReadSteering' in source
capture_start = source.index('if (!dframe->have_real[client_num])', source.index('uint32_t steering = 0'))
capture_end = source.index('connection->sled_last_input_at = now;', capture_start)
search = handle[handle.index('while (istate_in &&'):handle.index('/* Start with blank input')]
send = source[source.index('static bool send_input_frame('):]
packet = send[send.index('buffer[1] = htonl('):send.index('#ifdef DEBUG_NETPLAY_STEPS')]
copy_start = handle.index('if (connection->sled_steering_pulse')
copy = handle[copy_start:handle.index('#endif', copy_start)]

fixture = r'''
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <arpa/inet.h>
#define __EMSCRIPTEN__ 1
#define RETRO_DEVICE_MASK 255
#define RETRO_DEVICE_JOYPAD 1
enum { STEER_LEFT = 64, STEER_RIGHT = 128, STEER_MASK = 192 };
enum { PAD_GAP_US = 130000, PAD_TAP_RECOVERY_US = 400000 };
#define EM_ASM_INT(...) (strstr(#__VA_ARGS__, "sledCanBufferSteering") ? live : retain)
struct netplay_connection {
    uint32_t sled_next_steering, sled_recovery_steering, sled_steering_pulse;
    uint8_t sled_capture_steering, sled_received_steering;
};
struct frame { bool have_real[1]; };
struct input { bool used; unsigned client_num; struct input *next; };
static struct input *previous_pad(struct input *istate_in, unsigned client_num)
{
    ''' + search + r'''
    return istate_in;
}
static void receive(struct netplay_connection *connection, unsigned steering,
                    bool first, unsigned age, bool live, bool retain)
{
    struct frame data = {{ !first }}, *dframe = &data;
    unsigned client_num = 0;
    ''' + source[capture_start:capture_end] + r'''
}
''' + source[start:end] + r'''
#undef EM_ASM_INT
#define EM_ASM_INT(...) pending
struct session { unsigned config_devices[1]; uint32_t sled_input_note; };
static uint32_t note;
static unsigned pack(uint32_t *buffer, bool slave, unsigned pending)
{
    struct session data = {{RETRO_DEVICE_JOYPAD}, note}, *netplay = &data;
    unsigned devices = 1, bufused = 5;
    ''' + packet + r'''
    return bufused;
}
static uint32_t missing(struct netplay_connection *connection, uint32_t previous)
{
    struct session config = {{RETRO_DEVICE_JOYPAD}}, *netplay = &config;
    struct { unsigned size; uint32_t data[1]; } state = {1, {previous}}, *istate_out = &state;
    unsigned device = 0;
    ''' + copy + r'''
    return state.data[0];
}
static uint32_t commit(struct netplay_connection *c, uint32_t pad, uint32_t old, bool live)
{
    sled_commit_steering(c, &pad, old, live);
    c->sled_recovery_steering = 0;
    return pad;
}
int main(void)
{
    int failures = 0;
    struct input current = {true, 2, NULL}, stale = {false, 2, NULL};
    if (previous_pad(&stale, 2)) {
        fprintf(stderr, "rejoined seat copied an unused pad\n");
        failures++;
    }
    stale.next = &current;
    if (previous_pad(&stale, 2) != &current) {
        fprintf(stderr, "unused entry masked the current pad\n");
        failures++;
    }
    for (unsigned dir = STEER_LEFT; dir <= STEER_RIGHT; dir *= 2) {
        struct netplay_connection c = {0};
        unsigned other = dir ^ STEER_MASK;
        uint32_t wire[16] = { htonl(3), 0, htonl(100), htonl(2), htonl(1) };
        assert(pack(wire, false, dir) == 5 && pack(wire, true, 0) == 5);
        wire[4] = htonl(other | 1);
        assert(pack(wire, true, dir) == 5 && ntohl(wire[4]) == (other | 1));
        wire[4] = htonl(1);
        /* A pad that names its step already holds the tap. */
        note = 0x8000;
        assert(pack(wire, true, dir) == 5 && ntohl(wire[4]) == 1);
        note = 0;
        if (pack(wire, true, dir) != 10) {
            fprintf(stderr, "released keyboard tap omitted its release\n");
            failures++;
        } else {
            assert(!memcmp(wire, wire + 5, 4 * sizeof(uint32_t)));
            assert(ntohl(wire[4]) == (dir | 1) && ntohl(wire[9]) == 1);
            struct netplay_connection tap = {0};
            receive(&tap, ntohl(wire[4]) & STEER_MASK, true, 20000, true, true);
            receive(&tap, ntohl(wire[9]) & STEER_MASK, false, 1, true, true);
            uint32_t pad = commit(&tap, ntohl(wire[9]), 0, true);
            assert(pad == (dir | 1));
            pad = commit(&tap, missing(&tap, pad), pad, true);
            assert(pad == (dir | 1));
            assert(commit(&tap, missing(&tap, pad), pad, true) == 1);
        }
        for (int recovered = 0; recovered < 2; recovered++) {
            struct netplay_connection burst = {0};
            receive(&burst, dir, true, 20000, true, true);
            if (recovered) receive(&burst, 0, false, 1, true, true);
            assert(commit(&burst, recovered ? 0 : dir, 0, true) == dir);
            receive(&burst, other, true, 20000, true, true);
            receive(&burst, 0, false, 1, true, true);
            if (commit(&burst, 1, dir, true) != (other | 1)) {
                fprintf(stderr, "burst reversal lost after %s press\n", recovered ? "recovered" : "real");
                failures++;
                continue;
            }
            assert(commit(&burst, 0, other, true) == other);
            assert(commit(&burst, 0, other, true) == 0);
        }
        assert(commit(&c, dir, 0, true) == dir);
        assert(commit(&c, 1, dir, true) == (dir | 1));
        assert(c.sled_steering_pulse == dir);
        assert(commit(&c, 1, dir, true) == 1);
        assert(!c.sled_steering_pulse);
        assert(commit(&c, dir, 0, true) == dir);
        assert(commit(&c, other, dir, true) == other);
        assert(commit(&c, other, other, true) == other);
        assert(commit(&c, 0, other, true) == 0);
        assert(commit(&c, dir, 0, true) == dir);
        assert(commit(&c, 0, dir, false) == 0);
        assert(commit(&c, 0, 0, true) == 0);
        c.sled_recovery_steering = dir;
        assert(commit(&c, 1, 0, true) == (dir | 1));
        assert(commit(&c, 0, dir, true) == dir);
        assert(commit(&c, 0, dir, true) == 0);
        assert(commit(&c, STEER_MASK, 0, true) == STEER_MASK);
        assert(commit(&c, 0, STEER_MASK, true) == 0);
        receive(&c, dir, true, 20000, false, true);
        receive(&c, 0, false, 1, false, true);
        assert(commit(&c, 0, 0, false) == 0);
        receive(&c, dir, true, PAD_TAP_RECOVERY_US, true, true);
        receive(&c, 0, false, 1, true, true);
        assert(commit(&c, 0, 0, true) == 0);
        receive(&c, dir, true, PAD_GAP_US, false, true);
        receive(&c, 0, false, 1, false, true);
        assert(commit(&c, 0, 0, false) == dir);
        assert(commit(&c, 0, dir, false) == 0);
    }
    /* A guest that runs ahead shapes its own pads. The room's rules must
     * leave them alone, whatever was pressed and whenever a tap was caught. */
    uint32_t random = 1;
    struct netplay_connection guest = {0}, room = {0};
    uint32_t played = 0, committed = 0;
    for (int step = 0; step < 200000; step++) {
        random ^= random << 13; random ^= random >> 17; random ^= random << 5;
        const bool live = step % 1000 < 800;
        uint32_t held = random >> 8 & 3 ? 0 : (random >> 4 & 3) << 6;
        uint32_t tap = held || (random >> 12 & 3) ? 0 : 1u << (6 + (random >> 16 & 1));
        const uint32_t before = played;
        guest.sled_recovery_steering = live ? tap : 0;
        played = commit(&guest, held | 1, before, live);
        committed = commit(&room, played, committed, live);
        assert(committed == played);
        assert(!held || (played & STEER_MASK) == held);
        assert(!live || !tap || ((played | before) & tap));
    }
    return failures;
}
'''
with tempfile.TemporaryDirectory() as work:
    binary = Path(work) / 'steering-test'
    subprocess.run([compiler, '-std=c11', '-Wall', '-Werror', '-x', 'c', '-', '-o', binary],
                   input=fixture, text=True, check=True)
    subprocess.run([binary], check=True)
print('Tap length, missing release, burst reversals, reused seats and legacy recovery passed.')
