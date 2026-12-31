import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GameEngine } from '../src/gameEngine.ts';
import { JumpInput, MOUSE_LEFT, isJumpKey } from '../src/jumpInput.ts';
import type { Level } from '../src/levelGenerator.ts';
import { EMPTY_WORLD, SCROLL_SPEED } from '../src/physics.ts';
import type { Mode } from '../src/physics.ts';
import { buildTimeline } from '../src/timeline.ts';

const SOURCES = ['Space', 'ArrowUp', 'KeyW', MOUSE_LEFT];

/** A key as pressed on a US keyboard, unless `key` says otherwise. */
function keyPress(code: string, more: Partial<KeyboardEvent> = {}) {
  const key = code === 'Space' ? ' ' : code.replace(/^Key/, '').toLowerCase();
  return { code, key, ctrlKey: false, metaKey: false, altKey: false, ...more };
}

/** Inputs listening to a made-up page, with every change they reported. */
function setUp(onChange: (held: boolean) => void = () => {}) {
  const page = new EventTarget();
  const doc = new EventTarget();
  const changes: boolean[] = [];
  const input = new JumpInput((held) => {
    changes.push(held);
    onChange(held);
  });
  input.listenForReleases(page, doc);
  const send = (type: string, details = {}) => page.dispatchEvent(Object.assign(new Event(type), details));
  const letGo = (source: string) =>
    source === MOUSE_LEFT ? send('mouseup', { button: 0 }) : send('keyup', { code: source });
  return { input, doc, changes, send, letGo };
}

/** A level with nothing in it, played in one mode. */
function startGame(mode: Mode, orbs: Level['orbs'] = []) {
  const level: Level = {
    ...EMPTY_WORLD,
    orbs,
    modes: mode === 'cube' ? [] : [{ x: 1, mode }],
    duration: 20,
    length: 20 * SCROLL_SPEED,
    timeline: buildTimeline([{ time: 0, speed: SCROLL_SPEED }]),
    parts: [], portals: [], pieces: [], sections: [], route: [], flightPath: [], beats: [],
  };
  const music = { currentTime: 0, start: 0, play(when: number) { this.start = when; }, stop() {} };
  const engine = new GameEngine(level, music);
  engine.start();
  const goTo = (songTime: number) => {
    while (music.currentTime < music.start + songTime) {
      music.currentTime = Math.min(music.start + songTime, music.currentTime + 1 / 60);
      engine.update();
    }
    return engine.view();
  };
  return { engine, goTo, ...setUp((held) => engine.setJumpHeld(held)) };
}

test('Space, the up arrow and W are jump keys; other keys and Ctrl+W are not', () => {
  for (const code of ['Space', 'ArrowUp', 'KeyW']) assert.ok(isJumpKey(keyPress(code)), code);
  assert.ok(isJumpKey(keyPress('KeyW', { key: 'W' })), 'with Shift or Caps Lock');
  for (const code of ['ArrowDown', 'KeyP', 'KeyZ', 'KeyX', 'Escape']) assert.ok(!isJumpKey(keyPress(code)), code);
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) {
    assert.ok(!isJumpKey(keyPress('KeyW', { [modifier]: true })), modifier);
  }
});

test('W is the key with W printed on it, or the one in its place without Latin letters', () => {
  assert.ok(isJumpKey(keyPress('KeyZ', { key: 'w' })), 'AZERTY');
  assert.ok(!isJumpKey(keyPress('KeyW', { key: 'z' })), 'AZERTY places a checkpoint here');
  assert.ok(isJumpKey(keyPress('KeyW', { key: 'ц' })), 'Cyrillic');
});

test('every source jumps, and keeps jumping while held', () => {
  for (const source of SOURCES) {
    const { input, goTo, letGo } = startGame('cube');
    goTo(1);
    input.press(source);
    assert.ok(goTo(1.2).y > 1.5, source);
    assert.ok(goTo(1.6).y > 1.5, `${source} jumps again on landing`); // One jump takes 0.4 s.
    letGo(source);
    assert.equal(goTo(2.5).y, 0, `${source} stops`);
  }
});

test('every source flies the ship and the wave', () => {
  for (const mode of ['ship', 'wave'] as const) {
    for (const source of SOURCES) {
      const { input, goTo, letGo } = startGame(mode);
      const before = goTo(1);
      assert.equal(before.mode, mode);
      input.press(source);
      const up = goTo(1.3);
      assert.ok(up.y > before.y + 0.5, `${source} lifts the ${mode}`);
      letGo(source);
      assert.ok(goTo(2).y < up.y, `letting go of ${source} drops the ${mode}`);
    }
  }
});

test('every source sets off an orb', () => {
  const orbs = [{ x: 1.25 * SCROLL_SPEED, y: 2.5 }];
  for (const source of [...SOURCES, null]) {
    const { input, goTo, letGo } = startGame('cube', orbs);
    goTo(1);
    input.press('Space');
    goTo(1.05);
    letGo('Space');
    goTo(1.22);
    if (source) input.press(source);
    assert.equal(goTo(1.36).launch?.kind === 'orb', source !== null, `${source}`);
  }
});

test('letting go of one source while another is held changes nothing', () => {
  for (const first of SOURCES) {
    for (const second of SOURCES) {
      if (first === second) continue;
      const { input, changes, letGo } = setUp();
      input.press(first);
      input.press(second);
      letGo(first);
      assert.deepEqual(changes, [true], `${first}, then ${second}`);
      letGo(second);
      assert.deepEqual(changes, [true, false]);
    }
  }
});

test('the ship climbs and the cube jumps on through a change of keys', () => {
  const heights = [false, true].map((overlap) => {
    const { input, goTo, letGo } = startGame('ship');
    goTo(1);
    input.press('ArrowUp');
    goTo(1.1);
    if (overlap) {
      input.press('KeyW');
      goTo(1.15);
      letGo('ArrowUp');
    }
    return goTo(1.3).y;
  });
  assert.equal(heights[1], heights[0]);

  const { input, goTo, letGo } = startGame('cube');
  goTo(1);
  input.press('Space');
  input.press('ArrowUp');
  goTo(1.2);
  letGo('Space');
  assert.ok(goTo(1.6).y > 1.5);
});

test('leaving the page lets go of everything', () => {
  for (const leave of ['blur', 'visibilitychange']) {
    const { input, doc, goTo, send, changes, letGo } = startGame('cube');
    goTo(1);
    for (const source of SOURCES) input.press(source);
    goTo(1.1);
    if (leave === 'blur') send('blur');
    else doc.dispatchEvent(new Event(leave));
    assert.equal(goTo(2).y, 0, leave);

    // Key-ups that still arrive are harmless, and the next press works at once.
    letGo('Space');
    assert.deepEqual(changes, [true, false]);
    input.press('KeyW');
    assert.ok(goTo(2.2).y > 1.5);
  }
});

test('other keys and mouse buttons coming up do not end a press', () => {
  const { input, changes, send, letGo } = setUp();
  input.press(MOUSE_LEFT);
  send('mouseup', { button: 2 });
  letGo('KeyP');
  letGo('ArrowUp');
  assert.deepEqual(changes, [true]);
});
