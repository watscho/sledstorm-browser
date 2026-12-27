import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// What a screen reader hears of the Game files tab (D87, D90).
const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');

test('each source is read once, and the memory notice of a ZIP is announced', () => {
  const radios = html.match(/<input type="radio" name="disc-source"[^>]*>/g) ?? [];
  assert.equal(radios.length, 3);
  // The help sits inside each radio's label, so it is already part of its name.
  for (const radio of radios) assert.doesNotMatch(radio, /aria-describedby/);
  assert.match(html, /<p [^>]*id="disc-held"[^>]*aria-live="polite"/);
  assert.match(html, /<p [^>]*id="disc-selection"[^>]*role="status"/);
});

test('the disc choice names the version that a player needs, for files and for a ZIP', () => {
  const group = html.split('id="disc-source"')[1].split('</fieldset>')[0];
  const [, hint] = group.match(/<p [^>]*id="disc-version"[^>]*>(.*?)<\/p>/) ?? [];
  assert.ok(hint, 'the group has the hint');
  assert.ok(group.indexOf('id="disc-version"') < group.indexOf('type="radio"'), 'it stands above the choices');
  for (const text of ['Sled Storm (Europe) (En,Fr,De,Es)', 'PAL SLES-02194', 'eleven BIN tracks', 'USA', 'CHD']) {
    assert.ok(hint.includes(text), text);
  }
  assert.doesNotMatch(hint, /<a |https?:/);
  for (const id of ['choose-disc-files', 'choose-disc-zip']) {
    const button = group.match(new RegExp(`<button [^>]*id="${id}"[^>]*>`))[0];
    assert.match(button, /aria-describedby="[^"]*\bdisc-version\b[^"]*"/);
  }
});

test('the download status and cancel button share the launch actions', () => {
  const actions = html.split('class="launch-actions"')[1].split('id="launch-hint"')[0];
  assert.match(actions, /<progress [^>]*id="download-progress"[^>]*aria-label="Game data download"/);
  assert.match(actions, /<button [^>]*id="cancel-download"[^>]*>Cancel<\/button>/);
});

// The AGPL asks that everyone who plays over the network can get the source.
test('the lobby links to the source code and names the license', () => {
  const footer = html.match(/<footer>.*<\/footer>/)?.[0] ?? '';
  const link = footer.match(/<a [^>]*href="https:\/\/github\.com\/watscho\/sledstorm-browser"[^>]*>([^<]*)<\/a>/);
  assert.ok(link, 'the foot of the page has the link');
  assert.match(link[1], /Source code/);
  assert.match(link[1], /AGPL-3\.0/);
  // It leaves the game open, and an invitation's address stays out of the request to GitHub.
  assert.match(link[0], /target="_blank"/);
  assert.match(link[0], /rel="noopener noreferrer"/);
});
