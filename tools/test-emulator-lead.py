#!/usr/bin/env python3
"""Run the generated Netplay source as one room and its guests on a simulated network.

The guests' pads, the network and the clock are simulated. The protocol,
prediction and replay code is the code that ships."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parent.parent
frontend = root / '.cache/emulator-retroarch'
compiler = shutil.which('clang') or shutil.which('cc')
if not compiler or not (frontend / 'network/netplay').is_dir():
    sys.exit('Install a C compiler and run tools/build-emulator.py first.')
subprocess.run([sys.executable, root / 'tools/prepare-emulator-native.py'], check=True)
source = (frontend / 'network/netplay/netplay_frontend.c').read_text()
assert 'Module.sledPadSampled' in source, 'a guest waits for the room to return its own pad'

browser = r'''
#pragma once
int sled_js(const char *code, ...);
#define EM_ASM_INT(code, ...) sled_js(#code, ##__VA_ARGS__)
#define EM_ASM(code, ...) ((void)sled_js(#code, ##__VA_ARGS__))
'''

# Functions that the simulated session never reaches.
unused = '''
content_get_crc core_get_memory core_reset core_set_controller_port_device core_unset_netplay_callbacks
driver_set_nonblock_state encoding_crc32 freeaddrinfo_retro frontend_driver_get_cpu_architecture_str
net_http_urlencode path_basename path_get path_get_subsystem_list runloop_state_get_ptr
sha256_hash socket_connect socket_nonblock socket_wait task_push_http_post_transfer
task_push_netplay_nat_close trans_stream_get_pipe_backend
'''.split()
stubs = '#include <stdlib.h>\n' + '\n'.join(f'void {name}(void) {{ abort(); }}' for name in unused)

fixture = r'''
#define __EMSCRIPTEN__ 1
#include <errno.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#define accept(fd, address, size) (errno = EAGAIN, -1)
#include "network/netplay/netplay_frontend.c"
#undef accept
#undef assert
#define assert(ok) do { if (!(ok)) { fprintf(stderr, "%s, line %d: %s\n", scenario.name, __LINE__, #ok); exit(1); } } while (0)

enum { STEPS = 2500, SEATS = 4, GUEST_FD = 16, STEP_US = 20000, START_US = 1000000 };

static struct scenario {
   const char *name;
   int guests;
   int lead[SEATS];              /* Microseconds before the room's step. 0 follows the room. */
   retro_time_t up, down, jitter;
   retro_time_t outage, outage_length;
   int cost;                     /* Microseconds to compute one step */
   bool buffer, rests;           /* Short taps count. Guests stop leading from time to time. */
   uint32_t load;                /* The step at which the room loads a saved race */
} scenario;

struct pipe {
   uint8_t data[1 << 20];
   struct { retro_time_t at; size_t end; } messages[1 << 14];
   size_t size, read, count;
};
struct step {
   uint32_t hash;
   uint16_t pads[SEATS], first, sampled, held, taps;
   unsigned runs;
   retro_time_t at, arrival;     /* Room: the poll. Guest: when its pad reached the room. */
   retro_time_t started;
   int margin;
   bool led, reported, decided;  /* The guest ran the step after the room. */
};
struct peer {
   netplay_t *net;
   struct { uint32_t step, hash; } game;
   struct step steps[STEPS + 64];
   int seat, lead;
   retro_time_t next, next_key;
   uint16_t held, tap;
};
static struct peer peers[SEATS + 1], *active;
static struct pipe up[SEATS + 1], down[SEATS + 1];
static retro_time_t now_us;
static uint32_t seed;
static unsigned between_steps;

static uint32_t rnd(uint32_t limit)
{
   seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5;
   return limit ? seed % limit : 0;
}

/* The outside world */
int sled_loading_checkpoint;
static settings_t settings;
static input_driver_state_t inputs;
retro_time_t cpu_features_get_time_usec(void) { return now_us; }
settings_t *config_get_ptr(void) { return &settings; }
input_driver_state_t *input_state_get_ptr(void) { return &inputs; }
const char *msg_hash_to_str(enum msg_hash_enums msg) { return ""; }
void runloop_msg_queue_push(const char *msg, size_t len, unsigned prio, unsigned duration, bool flush,
      char *title, enum message_queue_icon icon, enum message_queue_category category) {}
void RARCH_LOG(const char *format, ...) {}
void RARCH_WARN(const char *format, ...) {}
void RARCH_ERR(const char *format, ...) { fprintf(stderr, "%s: %s", scenario.name, format); exit(1); }
int socket_close(int fd) { return 0; }

static bool leads(const struct peer *peer, uint32_t step)
{
   return peer->lead && !(scenario.rests && step / 150 % 3 == 2);
}
static retro_time_t due(const struct peer *peer, uint32_t step)
{
   return START_US + (retro_time_t)STEP_US * step - peer->lead;
}

static struct step *step_at(struct peer *peer, uint32_t step)
{
   assert(step < STEPS + 64);
   return &peer->steps[step];
}

static void push(struct pipe *pipe, const void *data, size_t size, retro_time_t delay)
{
   retro_time_t at = now_us + delay + rnd(scenario.jitter);
   const retro_time_t from = START_US + scenario.outage, to = from + scenario.outage_length;
   if (scenario.outage && at >= from && at < to)
      at = to;
   if (pipe->count && at < pipe->messages[pipe->count - 1].at)
      at = pipe->messages[pipe->count - 1].at;
   assert(pipe->size + size <= sizeof(pipe->data) && pipe->count < ARRAY_SIZE(pipe->messages));
   memcpy(pipe->data + pipe->size, data, size);
   pipe->size += size;
   pipe->messages[pipe->count].at = at;
   pipe->messages[pipe->count++].end = pipe->size;
}
ssize_t socket_send_all_nonblocking(int fd, const void *data, size_t size, bool no_signal)
{
   if (fd < GUEST_FD)
      push(&down[fd], data, size, scenario.down);
   else
   {
      push(&up[fd - GUEST_FD], data, size, scenario.up);
      step_at(active, active->net->self_frame_count)->arrival = up[fd - GUEST_FD].messages[up[fd - GUEST_FD].count - 1].at;
   }
   return size;
}
bool socket_send_all_blocking(int fd, const void *data, size_t size, bool no_signal)
{
   return socket_send_all_nonblocking(fd, data, size, no_signal) >= 0;
}
ssize_t socket_receive_all_nonblocking(int fd, bool *error, void *data, size_t size)
{
   struct pipe *pipe = fd < GUEST_FD ? &up[fd] : &down[fd - GUEST_FD];
   size_t i, end = pipe->read;
   for (i = 0; i < pipe->count && pipe->messages[i].at <= now_us; i++)
      end = MAX(end, pipe->messages[i].end);
   size = MIN(size, end - pipe->read);
   memcpy(data, pipe->data + pipe->read, size);
   pipe->read += size;
   /* Forget what was read. Keep the last message for its age. */
   for (i = 0; i + 1 < pipe->count && pipe->messages[i].end + 4096 < pipe->read; i++) {}
   memmove(pipe->messages, pipe->messages + i, (pipe->count - i) * sizeof(*pipe->messages));
   pipe->count -= i;
   return size;
}

/* Savestates travel as they are. */
static struct { const uint8_t *from; uint8_t *to; uint32_t size; } copy;
static void copy_from(void *stream, const uint8_t *data, uint32_t size) { copy.from = data; copy.size = size; }
static void copy_to(void *stream, uint8_t *data, uint32_t size) { assert(copy.size <= size); copy.to = data; }
static bool copy_all(void *stream, bool flush, uint32_t *read, uint32_t *written, enum trans_stream_error *error)
{
   memcpy(copy.to, copy.from, *read = *written = copy.size);
   return true;
}
static const struct trans_stream_backend copying = { .set_in = copy_from, .set_out = copy_to, .trans = copy_all };

/* A console that depends on every pad of every step */
size_t core_serialize_size_special(void) { return sizeof(active->game); }
bool core_serialize_special(retro_ctx_serialize_info_t *info)
{
   memcpy(info->data, &active->game, sizeof(active->game));
   return true;
}
bool core_unserialize_special(retro_ctx_serialize_info_t *info)
{
   memcpy(&active->game, info->data_const, sizeof(active->game));
   return true;
}
void core_run(void)
{
   netplay_t *net = active->net;
   const uint32_t number = net->is_replay ? net->replay_frame_count : net->run_frame_count;
   struct step *step = step_at(active, number);
   int seat;
   assert(active->game.step == number);
   for (seat = 0; seat < SEATS; seat++)
   {
      step->pads[seat] = input_state_net(seat, RETRO_DEVICE_JOYPAD, 0, RETRO_DEVICE_ID_JOYPAD_MASK);
      active->game.hash = (active->game.hash ^ step->pads[seat] ^ seat << 16) * 16777619u;
   }
   if (!net->is_replay && active != peers)
   {
      netplay_input_state_t own = netplay_input_state_for(
            &net->buffer[net->run_ptr].real_input[active->seat], MAX_CLIENTS, 1, false, true);
      step->first = step->pads[active->seat];
      step->sampled = own ? own->data[0] : 0;
      step->decided = net->read_frame_count[active->seat + 1] > number;
      step->started = now_us;
   }
   step->hash = active->game.hash;
   step->runs++;
   active->game.step++;
   now_us += scenario.cost ? scenario.cost : 3500;
}

/* The page */
int sled_js(const char *code, ...)
{
   const bool room = active == peers;
   int first, second, result = 0;
   va_list list;
   va_start(list, code);
   if (strstr(code, "sledNetplayActive")) result = !room;
   else if (strstr(code, "sledDedicatedHost")) result = room;
   else if (strstr(code, "sledReplaySlice"))
   {
      /* Finish in time for the next pad. */
      const uint32_t step = active->net->self_frame_count, pad = sled_netplay_status(8);
      assert(!room);
      result = leads(active, step) ? MIN(MAX((due(active, pad) - now_us) / 1000, 1), 10) : 18;
   }
   else if (strstr(code, "sledReplayPending")) result = 0;
   else if (strstr(code, "sledCanBufferSteering")) result = scenario.buffer;
   else if (strstr(code, "sledCanRetainSteering")) result = 1;
   else if (strstr(code, "sledPredictionLimit")) result = leads(active, active->net->self_frame_count) ? 30 : 3;
   else if (strstr(code, "sledReadSteering"))
   {
      first = va_arg(list, int);
      result = !scenario.buffer || (first & STEER_MASK) ? 0 : active->tap;
      step_at(active, active->net->self_frame_count)->taps = active->tap;
      active->tap = 0;
   }
   else if (strstr(code, "sledPadSampled"))
   {
      first = va_arg(list, int);
      assert(!room && (uint32_t)first == active->net->self_frame_count);
      step_at(active, first)->led = leads(active, first);
      result = leads(active, first) ? 2 : 0;
   }
   else if (strstr(code, "sledPadAge"))
   {
      first = va_arg(list, int);
      second = va_arg(list, int);
      assert(room && first < GUEST_FD);
      const struct pipe *pipe = &up[first];
      size_t i = 0;
      while (pipe->messages[i].end < pipe->read - second)
         i++;
      result = (int)(now_us - pipe->messages[i].at);
   }
   else if (strstr(code, "sledPadReport"))
   {
      first = va_arg(list, int);
      second = va_arg(list, int);
      struct step *step = step_at(active, first);
      assert(!room && step->led && !step->reported);
      step->reported = true;
      step->margin = second;
   }
   else assert(!"unknown page call");
   va_end(list);
   return result;
}
static int16_t read_pad(unsigned port, unsigned device, unsigned index, unsigned id)
{
   return active->held >> id & 1;
}

static void open_buffer(struct socket_buffer *buffer, size_t size)
{
   assert(netplay_init_socket_buffer(buffer, size));
}
static netplay_t *create(struct peer *peer)
{
   const bool room = peer == peers;
   netplay_t *net = (netplay_t*)calloc(1, sizeof(*net));
   int i;
   active = peer;
   net->is_server = room;
   net->modus = NETPLAY_MODUS_INPUT_FRAME_SYNC;
   net->crcs_valid = net->sled_received_state = true;
   net->next_announce = net->next_ping = -1;
   net->cbs.state_cb = read_pad;
   net->compress_nil.compression_backend = net->compress_nil.decompression_backend = &copying;
   net->self_mode = room ? NETPLAY_CONNECTION_SPECTATING : NETPLAY_CONNECTION_SLAVE;
   net->connections_size = room ? SEATS : 1;
   net->connections = (struct netplay_connection*)calloc(net->connections_size, sizeof(*net->connections));
   for (i = 0; i < SEATS; i++)
   {
      net->config_devices[i] = RETRO_DEVICE_JOYPAD;
      if (i >= scenario.guests)
         continue;
      net->connected_players |= 1u << (i + 1);
      net->client_devices[i + 1] = 1u << i;
      net->device_clients[i] = 1u << (i + 1);
   }
   if (room)
      net->connected_slaves = net->connected_players;
   else
   {
      net->self_client_num = peer->seat + 1;
      net->self_devices = 1u << peer->seat;
   }
   for (i = 0; i < (room ? scenario.guests : 1); i++)
   {
      struct netplay_connection *connection = &net->connections[i];
      connection->flags = NETPLAY_CONN_FLAG_ACTIVE;
      connection->fd = room ? i + 1 : GUEST_FD + peer->seat + 1;
      connection->mode = room ? NETPLAY_CONNECTION_SLAVE : NETPLAY_CONNECTION_PLAYING;
      connection->netplay_protocol = HIGH_NETPLAY_PROTOCOL_VERSION;
      connection->sled_last_input_at = START_US;
      connection->sled_sync_grace_until = START_US + 5000000;
   }
   assert(netplay_init_buffers(net));
   return net;
}
static void destroy(netplay_t *net)
{
   size_t i;
   int device;
   for (i = 0; i < net->connections_size; i++)
   {
      netplay_deinit_socket_buffer(&net->connections[i].send_packet_buffer);
      netplay_deinit_socket_buffer(&net->connections[i].recv_packet_buffer);
   }
   for (i = 0; i < net->buffer_size; i++)
   {
      free(net->buffer[i].state);
      for (device = 0; device < MAX_INPUT_DEVICES; device++)
      {
         free_input_state(&net->buffer[i].resolved_input[device]);
         free_input_state(&net->buffer[i].real_input[device]);
         free_input_state(&net->buffer[i].simulated_input[device]);
      }
   }
   free(net->buffer); free(net->zbuffer); free(net->connections); free(net);
}

static void move_keys(struct peer *peer)
{
   while (peer->next_key <= now_us)
   {
      const uint16_t direction = peer->held & STEER_MASK;
      const uint16_t turn = rnd(2) ? STEER_LEFT : STEER_RIGHT;
      if (direction && rnd(3))
         peer->held &= ~STEER_MASK;
      else if (turn != direction)
      {
         peer->held = (peer->held & ~STEER_MASK) | turn;
         peer->tap = turn;
      }
      if (!rnd(4))
         peer->held ^= 1u << rnd(4);
      peer->next_key += rnd(4) ? 30000 + rnd(400000) : 1000 + rnd(25000);
   }
}
/* The page reads every pad by the clock, even while its computer is late. */
static void take_pads(struct peer *peer)
{
   const netplay_t *net = peer->net;
   const uint32_t self = net->self_frame_count;
   const size_t ptr = net->self_ptr;
   uint32_t step;
   while (leads(peer, step = sled_netplay_status(8)) && now_us >= due(peer, step))
   {
      move_keys(peer);
      step_at(peer, step)->held = peer->held;
      sled_netplay_read_pad();
      assert(net->self_frame_count == self && net->self_ptr == ptr);
      if (sled_netplay_status(8) == step)
      {
         /* The pads of unconfirmed steps fill the whole ring. */
         assert(step - net->other_frame_count >= NETPLAY_MAX_STALL_FRAMES);
         break;
      }
   }
}
static retro_time_t next_message(const struct pipe *pipe)
{
   size_t i;
   for (i = 0; i < pipe->count; i++)
      if (pipe->messages[i].end > pipe->read)
         return pipe->messages[i].at;
   return INT64_MAX;
}
static void iterate(struct peer *peer)
{
   netplay_t *net = peer->net;
   const uint32_t before = net->run_frame_count;
   const bool ahead = peer != peers && leads(peer, before);
   active = peer;
   networking_driver_st.data = net;
   if (peer != peers)
      take_pads(peer);
   if (net->sled_replay_pending)
      sled_netplay_resume_replay();
   else if (ahead && now_us < due(peer, before))
   {
      /* A message came before the time of the next step. */
      const uint32_t replays = sled_replay_generation;
      sled_netplay_reconcile();
      assert(net->run_frame_count == before && net->self_frame_count == before);
      between_steps += sled_replay_generation - replays;
   }
   else
   {
      const uint32_t number = net->self_frame_count;
      if (peer != peers)
         move_keys(peer);
      if (peer == peers)
      {
         step_at(peer, number)->at = now_us;
         if (scenario.load && number == scenario.load)
         {
            peer->game.hash = scenario.load;
            netplay_load_savestate(net, NULL, true);
         }
      }
      else if (!net->buffer[net->self_ptr].have_local || net->buffer[net->self_ptr].frame != number)
         step_at(peer, number)->held = peer->held;
      if (netplay_pre_frame(net))
      {
         core_run();
         netplay_post_frame(net);
      }
   }
   assert(networking_driver_st.data == net);
   if (net->sled_replay_pending)
      peer->next = now_us + 100;
   else if (peer == peers)
      peer->next = MAX(now_us, due(peer, net->run_frame_count));
   else if (leads(peer, net->run_frame_count) && (net->run_frame_count != before || now_us < due(peer, before)))
      peer->next = MAX(now_us, MIN(due(peer, net->run_frame_count), next_message(&down[peer->seat + 1])));
   else
      peer->next = now_us + 1000;
}

struct result { unsigned late, corrected, pulses, replayed, unreported, idle; retro_time_t lag, wait; };
static struct result play(struct scenario setup, uint32_t random)
{
   struct result result = {0};
   int i;
   scenario = setup;
   seed = random;
   memset(peers, 0, sizeof(peers));
   memset(up, 0, sizeof(up));
   memset(down, 0, sizeof(down));
   now_us = between_steps = 0;
   for (i = 0; i <= setup.guests; i++)
   {
      peers[i].seat = i - 1;
      peers[i].lead = i ? setup.lead[i - 1] : 0;
      peers[i].held = 1;
      peers[i].next = START_US - peers[i].lead;
      peers[i].next_key = START_US + 400000;
      peers[i].net = create(&peers[i]);
   }
   while (peers[0].net->run_frame_count < STEPS)
   {
      struct peer *next = peers;
      for (i = 1; i <= setup.guests; i++)
         if (peers[i].next < next->next)
            next = &peers[i];
      now_us = next->next;
      iterate(next);
   }
   for (i = 1; i <= setup.guests; i++)
   {
      const struct peer *peer = &peers[i];
      const uint32_t confirmed = peer->net->other_frame_count;
      uint32_t number, last_late = 0;
      assert(confirmed > STEPS - 40);
      for (number = 0; number < confirmed; number++)
      {
         const struct step *room = &peers[0].steps[number], *step = &peer->steps[number];
         const bool late = step->arrival > room->at;
         /* Every replay must end in the room's version of the step. */
         assert(step->hash == room->hash && !memcmp(step->pads, room->pads, sizeof(step->pads)));
         if (late)
            last_late = number;
         if (number < 30)
            continue;
         result.replayed += step->runs - 1;
         if (!step->led)
            continue;
         result.lag = MAX(result.lag, step->started - due(peer, number));
         result.wait += (step->started - due(peer, number)) / (STEPS * setup.guests);
         /* The player's pad is in the step for which it was read. */
         assert(step->first == (step->decided ? room->pads[peer->seat] : step->sampled));
         assert((step->held & ~STEER_MASK) == (step->sampled & ~STEER_MASK));
         assert(!(step->held & STEER_MASK) || (step->held & STEER_MASK) == (step->sampled & STEER_MASK));
         /* A pulse extends a turn that the player has just made. */
         assert(!(step->sampled & STEER_MASK & ~(step->held | step->taps |
               step[-1].held | step[-1].taps)));
         result.pulses += (step->held ^ step->sampled) != 0;
         result.late += late;
         /* The room may extend a tap that started late. */
         if (room->pads[peer->seat] != step->sampled)
         {
            assert(last_late && number - last_late <= 2);
            result.corrected++;
         }
         if (step->reported)
         {
            const int margin = (int)((room->at - step->arrival + 1000000000) / 1000) - 1000000;
            assert(step->margin == MAX(-512, MIN(511, margin)));
         }
         else
            result.unreported++;
      }
   }
   for (i = 0; i <= setup.guests; i++)
      destroy(peers[i].net);
   result.idle = between_steps;
   return result;
}

/* Send one input message to the room and return the pad it commits next. */
static void send_pad(uint32_t step, uint32_t note, uint32_t pad)
{
   const uint32_t message[5] = { htonl(NETPLAY_CMD_INPUT), htonl(12), htonl(step), htonl(note << 16 | 1), htonl(pad) };
   push(&up[1], message, sizeof(message), 0);
}
static uint32_t commit(void)
{
   netplay_t *net = peers[0].net;
   const uint32_t number = net->run_frame_count;
   now_us += STEP_US;
   iterate(&peers[0]);
   assert(net->run_frame_count == number + 1);
   return peers[0].steps[number].pads[0];
}
/* The room's last word on the timing of the guest's pads */
static uint32_t told(void)
{
   uint32_t head[4], note = 0;
   size_t at;
   for (at = 0; at < down[1].size; at += 8 + ntohl(head[1]))
   {
      memcpy(head, down[1].data + at, sizeof(head));
      if (ntohl(head[0]) == NETPLAY_CMD_INPUT)
         note = ntohl(head[3]) >> 16;
   }
   return note;
}
static void odd_pads(void)
{
   struct scenario setup = { "odd pads", 1, {0} };
   uint32_t step, play_request = htonl(1);
   scenario = setup;
   memset(peers, 0, sizeof(peers));
   memset(up, 0, sizeof(up));
   memset(down, 0, sizeof(down));
   peers[0].seat = -1;
   now_us = START_US;
   netplay_t *net = peers[0].net = create(&peers[0]);
   struct netplay_connection *connection = &net->connections[0];
   assert(commit() == 0);
   /* Pads for later steps wait. The newest version of a step counts. */
   send_pad(3, 0x8000, 3);
   send_pad(2, 0x8000, 9);
   send_pad(2, 0x8000, 2);
   assert(commit() == 0 && commit() == 2 && commit() == 3 && commit() == 3);
   step = net->run_frame_count;
   /* A pad from the past or the far future counts at once, like an unnamed one. */
   send_pad(step - 1, 0x8000, 4);
   assert(commit() == 4);
   send_pad(step + 200, 0x8000, 5);
   assert(commit() == 5);
   send_pad(step + 5, 0, 6);
   assert(commit() == 6);
   /* A late pad does not replace the one sent for the current step. */
   step = net->run_frame_count;
   send_pad(step - 1, 0x8000, 7);
   send_pad(step, 0x8000, 8);
   assert(commit() == 8);
   /* A tap that arrives late survives next to the current pad. */
   scenario.buffer = true;
   step = net->run_frame_count;
   send_pad(step - 1, 0x8000, STEER_LEFT | 1);
   send_pad(step, 0x8000, 1);
   assert(commit() == (STEER_LEFT | 1));
   assert(commit() == (STEER_LEFT | 1));
   assert(commit() == 1);
   scenario.buffer = false;
   /* A tap that comes after a gap in delivery survives too. */
   for (step = 0; step < 4; step++)
      assert(commit() == 1);
   step = net->run_frame_count;
   send_pad(step - 2, 0x8000, STEER_LEFT | 1);
   send_pad(step - 1, 0x8000, 1);
   assert(commit() == (STEER_LEFT | 1));
   assert(commit() == 1);
   /* The room holds a turn through a short gap and then lets go. */
   connection->sled_shared_input_gap = true;
   send_pad(net->run_frame_count, 0x8000, STEER_RIGHT | 1);
   for (step = 0; step < 7; step++)
      assert(commit() == (STEER_RIGHT | 1));
   assert(commit() == 0);
   send_pad(net->run_frame_count, 0x8000, 1);
   assert(commit() == 1);
   /* The guest hears how early or late a pad was, unless it was far too late. */
   while (net->run_frame_count < 45)
      commit();
   send_pad(net->run_frame_count, 0x8000, 1);
   assert(commit() == 1 && told() == (0x8000 | (512 + 20)));
   send_pad(net->run_frame_count - 3, 0x8000, 1);
   assert(commit() == 1 && told() >> 10 == (0x20 | 3));
   send_pad(net->run_frame_count - 40, 0x8000, 1);
   assert(commit() == 1 && !told());
   /* Another player in this seat does not inherit pads. */
   step = net->run_frame_count;
   send_pad(step + 1, 0x8000, 11);
   send_pad(step + 2, 0x8000, 12);
   assert(commit() == 1);
   settings.bools.netplay_allow_slaves = settings.bools.netplay_require_slaves = true;
   netplay_handle_play_spectate(net, 1, connection, NETPLAY_CMD_SPECTATE, 0, NULL);
   net->device_share_modes[0] = NETPLAY_SHARE_DIGITAL_OR;
   net->device_clients[0] = 2;
   play_request = htonl(1 | (NETPLAY_SHARE_DIGITAL_OR << 16));
   netplay_handle_play_spectate(net, 1, connection, NETPLAY_CMD_PLAY, sizeof(play_request), &play_request);
   assert(connection->mode == NETPLAY_CONNECTION_SLAVE);
   assert(commit() == 0 && commit() == 0 && commit() == 0);
   /* A pad with sticks is longer. It counts at once, whatever it names. */
   const uint32_t sticks[7] = { htonl(NETPLAY_CMD_INPUT), htonl(20), htonl(net->run_frame_count),
      htonl(0x80000001), htonl(13), 0, 0 };
   net->config_devices[0] = RETRO_DEVICE_ANALOG;
   struct delta_frame *frame = &net->buffer[net->self_ptr];
   push(&up[1], sticks, sizeof(sticks), 0);
   commit();
   netplay_input_state_t pad = netplay_input_state_for(&frame->real_input[0], 1, 3, false, true);
   assert(pad && pad->data[0] == 13);
   destroy(net);
}

int main(int count, char **names)
{
   const int calm = 45000, tight = 38000, roomy = 62000;
   uint32_t run;
   odd_pads();
   for (run = 1; run <= 6; run++)
   {
      struct result result;
      result = play((struct scenario){ "one guest", 1, {calm}, 38000, 40000, 3000 }, run);
      assert(!result.late && !result.replayed && !result.pulses && result.unreported < 8);
      result = play((struct scenario){ "two guests", 2, {calm, calm + 9000}, 38000, 40000, 3000 }, run);
      assert(result.late < 15 && result.corrected < 8 && result.replayed && result.idle > 100);
      result = play((struct scenario){ "a guest that follows", 2, {calm, 0}, 38000, 40000, 3000 }, run);
      assert(result.late < 15 && result.corrected < 8 && result.unreported < 15);
      result = play((struct scenario){ "a tight lead", 2, {tight, tight}, 36000, 30000, 30000 }, run);
      assert(result.late > 1000 && result.corrected < result.late / 3 && result.unreported < result.late / 3);
      result = play((struct scenario){ "four players", 4, {calm, calm, calm, calm}, 38000, 40000, 3000, .buffer = true }, run);
      assert(result.late < 60 && result.corrected < 15 && result.pulses);
      result = play((struct scenario){ "a long route", 2, {130000, 130000}, 120000, 120000, 4000, .buffer = true }, run);
      assert(!result.late && !result.corrected && result.pulses);
      /* Pads keep their time while the steps cannot. */
      result = play((struct scenario){ "slow computers", 2, {roomy, roomy}, 38000, 40000, 3000, .cost = 8000 }, run);
      assert(result.late < 5 && result.wait < 15000);
      result = play((struct scenario){ "slower computers", 2, {roomy, roomy}, 38000, 40000, 3000, .cost = 15000 }, run);
      assert(result.late < 60 && result.corrected < 20 && result.wait > 40000 && result.wait < 90000);
      result = play((struct scenario){ "an outage", 3, {calm, calm, 0}, 38000, 40000, 3000, 20000000, 450000, .buffer = true }, run);
      assert(result.late && result.late < 120);
      result = play((struct scenario){ "a longer outage", 2, {calm, calm}, 38000, 40000, 3000, 20000000, 1500000 }, run);
      assert(result.late && result.late < 300);
      result = play((struct scenario){ "rests", 3, {calm, calm, 0}, 38000, 40000, 3000, .buffer = true, .rests = true }, run);
      assert(result.late < 40 && result.corrected < 15 && result.pulses);
      result = play((struct scenario){ "a saved race", 3, {calm, calm, 0}, 38000, 40000, 3000, .load = 1000 }, run);
      assert(result.late < 40 && result.corrected < 15);
   }
   return 0;
}
'''

# A guest that runs ahead keeps its own time. Its sound must not hold up a step.
sound = r"""
#include <assert.h>
#include <stdlib.h>
#include <string.h>
#define memalign(alignment, size) malloc(size)
#include "audio/drivers/rwebaudio.c"
static bool ahead;
static size_t free_frames;
static int blocks;
int sled_js(const char *code, ...) { assert(strstr(code, "sledStepDelay")); return ahead; }
void RARCH_LOG(const char *format, ...) {}
void RARCH_ERR(const char *format, ...) {}
void platform_emscripten_enter_fake_block(int ms) { blocks++; }
void platform_emscripten_exit_fake_block(void) {}
unsigned RWebAudioSampleRate(void) { return 48000; }
void *RWebAudioInit(unsigned latency) { return &free_frames; }
ssize_t RWebAudioQueueBuffer(size_t frames, float *left, float *right) { return frames; }
bool RWebAudioStop(void) { return true; }
bool RWebAudioStart(void) { return true; }
void RWebAudioSetNonblockState(bool state) {}
void RWebAudioFree(void) {}
size_t RWebAudioWriteAvailFrames(void) { return free_frames; }
size_t RWebAudioBufferSizeFrames(void) { return 3072; }
void RWebAudioRecalibrateTime(void) {}
bool RWebAudioResumeCtx(void) { return true; }
int main(void)
{
   static float step[2 * 960];
   unsigned rate;
   void *driver = rwebaudio_init(NULL, 48000, 64, 0, &rate);
   assert(audio_rwebaudio.write(driver, step, sizeof(step)) == 960 && blocks == 1);
   free_frames = 100;
   assert(audio_rwebaudio.write(driver, step, sizeof(step)) == 960 && blocks == 1);
   free_frames = 0;
   ahead = true;
   assert(audio_rwebaudio.write(driver, step, sizeof(step)) == 960 && blocks == 1);
   return 0;
}
"""
queue = r"""
const assert = require('node:assert/strict');
const vm = require('node:vm');
let library, time = 5000;
const context = vm.createContext({ Module: {}, HEAPF32: new Float32Array(4096), performance: { now: () => time },
  autoAddDeps() {}, addToLibrary: value => { library = value; } });
vm.runInContext(require('node:fs').readFileSync(process.argv[1], 'utf8'), context);
const played = [];
const RWA = Object.assign(library.$RWA, { latency: 64, virtualBufferFrames: 3072, contextRunning: true, context: {
  sampleRate: 48000, createBuffer: (channels, frames, rate) => ({ duration: frames / rate, getChannelData: () => ({ set() {} }) }),
  createBufferSource: () => ({ connect() {}, start: at => played.push(at) }) } });
Object.assign(context, { RWA, RWebAudioGetCurrentTime: library.$RWebAudioGetCurrentTime,
  _RWebAudioResumeCtx: () => true, _RWebAudioWriteAvailFrames: library.RWebAudioWriteAvailFrames });
const queue = () => library.RWebAudioQueueBuffer(480, 0, 0);
for (let i = 0; i < 30; i++) assert.equal(queue(), 480);
time += 1000;
context.Module.sledStepDelay = () => undefined;
for (let i = 0; i < 30; i++) assert.equal(queue(), 480);
time += 1000;
context.Module.sledStepDelay = () => -3;
// One step more than the queue should hold is normal. Sound beyond that would play too late.
let accepted = 0;
while (queue()) accepted++;
assert.ok(accepted >= 8 && accepted <= 9, String(accepted));
for (let step = 0; step < 50; step++) {
  time += 20;
  assert.equal(queue() + queue(), 960);
  assert.ok(RWA.endTime * 1000 - time <= 96);
}
"""
with tempfile.TemporaryDirectory() as work:
    work = Path(work)
    (work / 'emscripten').mkdir()
    (work / 'emscripten/emscripten.h').write_text(browser)
    (work / 'stubs.c').write_text(stubs)
    trim = '-Wl,-dead_strip' if sys.platform == 'darwin' else '-Wl,--gc-sections'

    def run(code, *options):
        binary = work / 'lead-test'
        subprocess.run([compiler, '-std=gnu11', '-w', '-O1', '-g', '-ffunction-sections', '-fdata-sections', trim,
                        '-DRARCH_INTERNAL', *sys.argv[1:], *options,
                        f'-I{work}', f'-I{frontend}', f'-I{frontend}/libretro-common/include', f'-I{frontend}/deps',
                        '-x', 'c', '-', '-o', binary], input=code, text=True, check=True)
        subprocess.run([binary], check=True)

    run(sound, '-DEMSCRIPTEN_AUDIO_EXTERNAL_BLOCK', '-DEMSCRIPTEN_AUDIO_EXTERNAL_WRITE_BLOCK',
        '-DEMSCRIPTEN_AUDIO_FAKE_BLOCK')
    subprocess.run(['node', '-e', queue, frontend / 'emscripten/library_rwebaudio.js'], check=True)
    run(fixture, '-DHAVE_NETWORKING', work / 'stubs.c')
print('Guests play their own pads at once and end every step on the pads the room committed.')
