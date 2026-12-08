import assert from 'node:assert/strict';
import test from 'node:test';
import { createViewportInteraction } from '../dist/viewport-interaction.js';

function setup(overrides = {}) {
  const completed = [];
  let captured = null;
  const target = {
    setPointerCapture(id) { captured = id; },
    hasPointerCapture(id) { return captured === id; },
    releasePointerCapture(id) { assert.equal(captured, id); captured = null; },
  };
  const options = { position: { x: 0.5, y: 0.5 }, viewport: { width: 300, height: 300 },
    size: { width: 100, height: 100 }, onComplete: (point) => completed.push(point), ...overrides };
  const store = createViewportInteraction(options);
  function send(name, props = {}) {
    const event = { pointerId: 1, clientX: 120, clientY: 120, button: 0, isPrimary: true,
      target, currentTarget: target, defaultPrevented: false, detail: 1,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...props };
    store.bindings[name](event);
    return event;
  }
  return { store, options, completed, target, send, captured: () => captured };
}

test('below/equal threshold activates without moving or completing; above threshold completes once', () => {
  for (const delta of [5, 6, 7]) {
    const s = setup();
    s.send('onPointerDown');
    assert.equal(s.captured(), 1);
    s.send('onPointerMove', { clientX: 120 + delta });
    assert.equal(s.store.getSnapshot() !== null, delta > 6);
    s.send('onPointerUp', { clientX: 120 + delta });
    assert.equal(s.completed.length, delta > 6 ? 1 : 0);
    assert.equal(s.captured(), null);
    s.send('onPointerUp');
    assert.equal(s.completed.length, delta > 6 ? 1 : 0);
    assert.equal(s.send('onClickCapture').defaultPrevented, delta > 6);
  }
});

test('pointer preserves grab offset, clamps whole surface, ignores other pointers and releases capture', () => {
  const s = setup(); s.send('onPointerDown');
  s.send('onPointerMove', { pointerId: 2, clientX: 500 });
  s.send('onPointerUp', { pointerId: 2 });
  assert.equal(s.store.getSnapshot(), null);
  s.send('onPointerMove', { clientX: 140, clientY: 100 });
  assert.deepEqual(s.store.getSnapshot(), { x: 0.6, y: 0.4 });
  s.send('onPointerUp', { clientX: 500, clientY: -500 });
  assert.deepEqual(s.completed, [{ x: 1, y: 0 }]);
});

test('pointer cancel, lost capture, Escape and explicit cancel roll back without completion', () => {
  for (const action of ['onPointerCancel', 'onLostPointerCapture', 'onKeyDown', 'cancel']) {
    const s = setup(); s.send('onPointerDown'); s.send('onPointerMove', { clientX: 150 });
    if (action === 'cancel') s.store.cancel(); else s.send(action, { key: 'Escape' });
    assert.equal(s.store.getSnapshot(), null);
    assert.equal(s.captured(), null);
    s.send('onPointerUp', { clientX: 150 });
    assert.deepEqual(s.completed, []);
  }
});

test('primary left pointer only, dedicated handle, capture failure and canceled events', () => {
  for (const props of [{ isPrimary: false }, { button: 2 }, { target: {} }, { defaultPrevented: true }]) {
    const s = setup(); s.send('onPointerDown', props); assert.equal(s.captured(), null);
  }
  const s = setup(); s.target.setPointerCapture = () => { throw Error('detached'); };
  s.send('onPointerDown'); s.send('onPointerMove', { clientX: 180 });
  assert.equal(s.store.getSnapshot(), null);
});

test('keyboard repeat and fine steps preview, then keyup commits a single sequence', () => {
  const s = setup();
  assert.equal(s.send('onKeyDown', { key: 'ArrowRight' }).defaultPrevented, true);
  s.send('onKeyDown', { key: 'ArrowRight', repeat: true });
  s.send('onKeyDown', { key: 'ArrowDown', shiftKey: true });
  assert.ok(Math.abs(s.store.getSnapshot().x - 0.6) < 1e-10);
  assert.ok(Math.abs(s.store.getSnapshot().y - 0.505) < 1e-10);
  assert.equal(s.completed.length, 0);
  s.send('onKeyUp', { key: 'ArrowDown' }); s.send('onKeyUp', { key: 'ArrowRight' });
  assert.equal(s.completed.length, 1);
});

test('keyboard Escape rolls back; blur completes once; unrelated or modified keys pass through', () => {
  const s = setup();
  for (const props of [{ key: 'Enter' }, { key: 'ArrowLeft', ctrlKey: true },
    { key: 'ArrowLeft', altKey: true }, { key: 'ArrowLeft', metaKey: true },
    { key: 'ArrowLeft', target: {} }, { key: 'ArrowLeft', defaultPrevented: true }]) {
    s.send('onKeyDown', props); assert.equal(s.store.getSnapshot(), null);
  }
  s.send('onKeyDown', { key: 'ArrowLeft' }); s.send('onKeyDown', { key: 'Escape' });
  s.send('onKeyUp', { key: 'ArrowLeft' }); assert.equal(s.completed.length, 0);
  s.send('onKeyDown', { key: 'ArrowUp' }); s.send('onBlur'); s.send('onBlur');
  assert.deepEqual(s.completed, [{ x: 0.5, y: 0.45 }]);
});

test('locked pointer and keyboard do nothing; locking mid-gesture cancels and unlock resumes', () => {
  const s = setup({ locked: true });
  s.send('onPointerDown'); s.send('onKeyDown', { key: 'ArrowLeft' });
  assert.equal(s.captured(), null); assert.equal(s.store.getSnapshot(), null);
  s.store.configure({ ...s.options, locked: false });
  s.send('onPointerDown'); s.send('onPointerMove', { clientX: 150 });
  s.store.configure(s.options);
  assert.equal(s.captured(), null); assert.equal(s.store.getSnapshot(), null);
  s.send('onPointerUp'); assert.equal(s.completed.length, 0);
  s.store.configure({ ...s.options, locked: false });
  s.send('onKeyDown', { key: 'ArrowLeft' }); s.store.configure(s.options);
  s.send('onKeyUp', { key: 'ArrowLeft' }); assert.equal(s.completed.length, 0);
  s.store.configure({ ...s.options, locked: false });
  s.send('onKeyDown', { key: 'ArrowRight' }); s.send('onKeyUp', { key: 'ArrowRight' });
  assert.deepEqual(s.completed, [{ x: 0.55, y: 0.5 }]);
});

test('resize and collapsed travel preserve normalized placement without completing', () => {
  const s = setup({ size: { width: 400, height: 100 } });
  s.send('onKeyDown', { key: 'ArrowRight' });
  assert.deepEqual(s.store.getSnapshot(), { x: 0.5, y: 0.5 });
  s.send('onKeyUp', { key: 'ArrowRight' }); assert.equal(s.completed.length, 0);
  s.store.configure({ ...s.options, viewport: { width: 600, height: 500 }, insets: { left: 10 } });
  assert.equal(s.completed.length, 0);
  s.send('onKeyDown', { key: 'ArrowDown' }); s.send('onKeyUp', { key: 'ArrowDown' });
  assert.deepEqual(s.completed, [{ x: 0.5, y: 0.525 }]);
});

test('latest measurements and completion callback are used and subscriptions unsubscribe', () => {
  const s = setup(); let updates = 0; const newer = [];
  const off = s.store.subscribe(() => updates++);
  s.store.configure({ ...s.options, viewport: { width: 500, height: 500 },
    onComplete: (point) => newer.push(point) });
  s.send('onKeyDown', { key: 'ArrowRight' }); s.send('onKeyUp', { key: 'ArrowRight' });
  assert.deepEqual(newer, [{ x: 0.525, y: 0.5 }]); assert.equal(s.completed.length, 0);
  off(); const count = updates; s.store.cancel(); assert.equal(updates, count);
});


test('a new descendant press is not suppressed after a canceled or completed drag', () => {
  for (const end of ['onPointerCancel', 'onLostPointerCapture', 'onKeyDown', 'onPointerUp']) {
    const s = setup(); s.send('onPointerDown'); s.send('onPointerMove', { clientX: 150 });
    s.send(end, { key: 'Escape', clientX: 150 });
    const child = {};
    s.send('onPointerDown', { target: child });
    const click = s.send('onClickCapture', { target: child });
    assert.equal(click.defaultPrevented, false, end);
    assert.equal(click.stopped, undefined, end);
    assert.equal(s.captured(), null);
  }
});

for (const cancellation of ['Escape', 'cancel', 'lock']) {
  test(`${cancellation} suppresses a held multi-key sequence until every key is released`, () => {
    const s = setup();
    s.send('onKeyDown', { key: 'ArrowRight' });
    s.send('onKeyDown', { key: 'ArrowDown' });
    s.send('onKeyDown', { key: 'ArrowRight', repeat: true });
    if (cancellation === 'Escape') s.send('onKeyDown', { key: 'Escape' });
    else if (cancellation === 'cancel') s.store.cancel();
    else {
      s.store.configure({ ...s.options, locked: true });
      s.store.configure({ ...s.options, locked: false });
    }
    assert.equal(s.store.getSnapshot(), null);
    s.send('onKeyDown', { key: 'ArrowRight', repeat: true });
    s.send('onKeyUp', { key: 'ArrowRight' });
    s.send('onKeyDown', { key: 'ArrowDown', repeat: true });
    // Even a new direction cannot restart while part of the canceled sequence is held.
    s.send('onKeyDown', { key: 'ArrowLeft' });
    s.send('onKeyUp', { key: 'ArrowDown' });
    s.send('onKeyDown', { key: 'ArrowLeft', repeat: true });
    assert.equal(s.store.getSnapshot(), null);
    s.send('onKeyUp', { key: 'ArrowLeft' });
    s.send('onBlur');
    assert.deepEqual(s.completed, []);
    s.send('onKeyDown', { key: 'ArrowRight' });
    s.send('onKeyUp', { key: 'ArrowRight' });
    assert.deepEqual(s.completed, [{ x: 0.55, y: 0.5 }]);
  });
}

for (const cancellation of ['Escape', 'cancel', 'lock']) {
  test(`${cancellation} ignores held single-key repeats and permits the next fresh press`, () => {
    const s = setup(); s.send('onKeyDown', { key: 'ArrowRight' });
    if (cancellation === 'Escape') s.send('onKeyDown', { key: 'Escape' });
    else if (cancellation === 'cancel') s.store.cancel();
    else {
      s.store.configure({ ...s.options, locked: true });
      s.store.configure({ ...s.options, locked: false });
    }
    for (let i = 0; i < 3; i++) s.send('onKeyDown', { key: 'ArrowRight', repeat: true });
    assert.equal(s.store.getSnapshot(), null);
    s.send('onKeyUp', { key: 'ArrowRight' });
    assert.deepEqual(s.completed, []);
    s.send('onKeyDown', { key: 'ArrowRight' }); s.send('onKeyUp', { key: 'ArrowRight' });
    assert.deepEqual(s.completed, [{ x: 0.55, y: 0.5 }]);
  });
}

test('a held arrow started while locked and orphan repeats cannot resume movement after unlock or blur', () => {
  const s = setup({ locked: true });
  s.send('onKeyDown', { key: 'ArrowRight' });
  s.store.configure({ ...s.options, locked: false });
  s.send('onKeyDown', { key: 'ArrowRight', repeat: true });
  assert.equal(s.store.getSnapshot(), null);
  s.send('onKeyUp', { key: 'ArrowRight' });
  s.send('onKeyDown', { key: 'ArrowRight' }); s.store.cancel(); s.send('onBlur');
  s.send('onKeyDown', { key: 'ArrowRight', repeat: true });
  assert.equal(s.store.getSnapshot(), null);
  s.send('onKeyUp', { key: 'ArrowRight' }); assert.deepEqual(s.completed, []);
  s.send('onKeyDown', { key: 'ArrowRight' }); s.send('onKeyUp', { key: 'ArrowRight' });
  assert.deepEqual(s.completed, [{ x: 0.55, y: 0.5 }]);
});
