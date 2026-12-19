import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { ConnectionSound } from "../lib/realtime/connection-sound.ts";

const originalContext = globalThis.AudioContext;
let contexts;

beforeEach(() => {
  contexts = [];
  globalThis.AudioContext = class {
    state = "suspended";
    currentTime = 10;
    destination = {};
    notes = [];
    constructor() {
      contexts.push(this);
    }
    resume() {
      this.state = "running";
      return Promise.resolve();
    }
    close() {
      this.state = "closed";
      return Promise.resolve();
    }
    createOscillator() {
      const note = {
        frequency: { value: 0 },
        connect() {},
        disconnect() {},
        start(at) {
          this.at = at;
        },
        stop(at) {
          this.end = at;
        },
      };
      this.notes.push(note);
      return note;
    }
    createGain() {
      return {
        gain: {
          setValueAtTime() {},
          linearRampToValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        connect() {},
        disconnect() {},
      };
    }
  };
});
afterEach(() => {
  globalThis.AudioContext = originalContext;
});

test("the start gesture unlocks audio; only a successful connection plays the cue", () => {
  const cue = new ConnectionSound();
  cue.prepare();
  assert.equal(contexts[0].state, "running");
  assert.equal(contexts[0].notes.length, 0);
  cue.connected();
  assert.deepEqual(
    contexts[0].notes.map((note) => note.frequency.value),
    [660, 880],
  );
  assert.ok(contexts[0].notes[1].at > contexts[0].notes[0].at);
  cue.dispose();
});

test("automatic reconnects do not repeat the initial connection cue", () => {
  const cue = new ConnectionSound();
  cue.prepare();
  cue.connected();
  cue.connected();
  assert.equal(contexts[0].notes.length, 2);
  cue.dispose();
});

test("cancelling, failing, or disabling sound prevents a late connection cue", () => {
  const cue = new ConnectionSound();
  cue.prepare();
  cue.dispose();
  cue.connected();
  assert.equal(contexts[0].state, "closed");
  assert.equal(contexts[0].notes.length, 0);
});

test("starting another session releases the old context and arms one new cue", () => {
  const cue = new ConnectionSound();
  cue.prepare();
  cue.connected();
  cue.prepare();
  assert.equal(contexts[0].state, "closed");
  cue.connected();
  assert.equal(contexts[1].notes.length, 2);
  cue.dispose();
});

test("unsupported or suspended audio does not prevent voice connections", () => {
  const cue = new ConnectionSound();
  cue.prepare();
  contexts[0].state = "suspended";
  assert.doesNotThrow(() => cue.connected());
  assert.equal(contexts[0].notes.length, 0);
  cue.dispose();
  globalThis.AudioContext = undefined;
  assert.doesNotThrow(() => {
    cue.prepare();
    cue.connected();
    cue.dispose();
  });
});
