import test from 'node:test';
import assert from 'node:assert/strict';
import { invitationUrl, onlineInvitationUrl, parseInvitation } from './invitation.js';

test('guest resharing restores private access after the gateway redirect', () => {
  const room = { room: 'a'.repeat(24), token: 'b'.repeat(64) };
  const options = { progress: 'all', camera: true };
  const path = '/access/' + 'c'.repeat(48);
  const host = invitationUrl('https://game.example/?dev=1', path, room, options);
  const redirected = new URL(host); redirected.pathname = '/';
  const invitation = parseInvitation(redirected.hash);
  const guest = invitationUrl(redirected.href, path, invitation, options);
  assert.equal(guest, host);
  assert.deepEqual(parseInvitation(new URL(guest).hash), { v: 6, ...room, ...options });
  assert.equal(new URL(host).search, '');
});

test('malformed and outdated invitations fail before disc loading', () => {
  assert.equal(parseInvitation(''), null);
  for (const hash of ['#garbage', '#' + btoa(JSON.stringify({ v: 5 })), '#' + btoa('{}')])
    assert.throws(() => parseInvitation(hash), /Invalid or outdated/);
});

test('a loopback host shares the private HTTPS room without downloading through the tunnel', () => {
  const room = { v: 8, room: '1'.repeat(24), token: '2'.repeat(64) }, options = { progress: 'all', camera: true };
  const path = '/access/' + '3'.repeat(48);
  const shared = new URL(onlineInvitationUrl('http://127.0.0.1:8000/?dev=1', path, room, options, 'https://game.example'));
  assert.equal(shared.origin, 'https://game.example');
  assert.equal(shared.pathname, path);
  assert.deepEqual(parseInvitation(shared.hash), { ...room, ...options });
  assert.throws(() => invitationUrl('http://127.0.0.1:8000/', path, room, options, 'http://game.example'), /Invalid public/);
});

test('copying an online invitation cannot return localhost before the tunnel is ready', () => {
  const room = { v: 8, room: '1'.repeat(24), token: '2'.repeat(64) };
  const options = { progress: 'all', camera: true };
  assert.throws(() => onlineInvitationUrl('http://127.0.0.1:8000/', null, room, options), /Tunnel is not active/);
  const publicLink = onlineInvitationUrl('https://game.example/', '/access/key', room, options);
  assert.equal(new URL(publicLink).pathname, '/access/key');
});

test('a packaged room reports a pending public invite and copies it once both headers arrive', () => {
  const local = 'http://127.0.0.1:8000/';
  const origin = 'https://race.trycloudflare.com';
  const path = '/access/' + '3'.repeat(48);
  const room = { v: 8, room: '1'.repeat(24), token: '2'.repeat(64) };
  const options = { progress: 'all', camera: true, nativeCamera: true, raceView: 'split' };
  const managed = { serverRoom: true };
  for (const [publicOrigin, accessPath] of [[null, null], [null, path], [origin, null]]) {
    assert.throws(() => onlineInvitationUrl(local, accessPath, room, options, publicOrigin, managed),
      { message: 'The public invite is not ready yet. Try again shortly or ask the host for the link.' });
  }
  const expected = invitationUrl(`${origin}/`, path, room, options);
  assert.equal(onlineInvitationUrl(local, path, room, options, origin, managed), expected);
  assert.equal(onlineInvitationUrl(`${origin}/`, path, room, options, null, managed), expected);
});

test('legacy personal links cannot be used as invitations', () => {
  const room = { v: 8, room: '1'.repeat(24), token: '2'.repeat(64) };
  const link = invitationUrl('https://game.example/', '/', room,
    { progress: 'all', camera: true, recovery: '4'.repeat(32) });
  assert.throws(() => parseInvitation(new URL(link).hash), /Invalid or outdated/);
});

test('the experimental native camera setting travels with the room invitation', () => {
  const room = { v: 8, room: '1'.repeat(24), token: '2'.repeat(64) };
  const options = { progress: 'all', camera: true, nativeCamera: true };
  const link = invitationUrl('https://game.example/?nativeCamera=1', '/', room, options);
  assert.deepEqual(parseInvitation(new URL(link).hash), { ...room, ...options });
  const invalid = invitationUrl(link, '/', room, { ...options, camera: false });
  assert.throws(() => parseInvitation(new URL(invalid).hash), /Invalid or outdated/);
});

test('split screen is carried by a native room invitation', () => {
  const room = { v: 8, room: '1'.repeat(24), token: '2'.repeat(64) };
  const options = { progress: 'all', camera: true, nativeCamera: true, raceView: 'split' };
  const link = invitationUrl('https://game.example/', '/', room, options);
  assert.deepEqual(parseInvitation(new URL(link).hash), { ...room, ...options });
  for (const change of [{ nativeCamera: undefined }, { raceView: 'custom' }]) {
    const invalid = invitationUrl(link, '/', room, { ...options, ...change });
    assert.throws(() => parseInvitation(new URL(invalid).hash), /Invalid or outdated/);
  }
});

test('an invitation of the earlier version is refused in its own words', () => {
  const room = { room: '1'.repeat(24), token: '2'.repeat(64) };
  const earlier = '#' + btoa(JSON.stringify({ v: 7, ...room, progress: 'all', camera: true, nativeCamera: true }));
  assert.throws(() => parseInvitation(earlier), /made for an earlier version of the game\. Ask the host for a new link\./);
  // It is not read as a current one, and a current one is not written as it.
  const current = invitationUrl('https://game.example/', '/', { v: 8, ...room }, { progress: 'all', camera: true });
  assert.equal(parseInvitation(new URL(current).hash).v, 8);
  assert.equal(JSON.parse(atob(new URL(current).hash.slice(1))).v, 8);
});

test('the legacy transport keeps its own invitation version', () => {
  const room = { room: '1'.repeat(24), token: '2'.repeat(64) };
  const link = invitationUrl('https://game.example/', '/', room, { progress: 'original', camera: false });
  assert.equal(parseInvitation(new URL(link).hash).v, 6);
  const withNativeCamera = invitationUrl('https://game.example/', '/', room, { progress: 'all', camera: true, nativeCamera: true });
  assert.throws(() => parseInvitation(new URL(withNativeCamera).hash), /Invalid or outdated/);
});
