import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CHAT_GATEWAY_VERSION, ChatActivityBadge, ChatGatewayError, ChatPanel, ParticipantList, createMemoryChatStateStore,
} from '../dist/index.js';

const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = await import('react-dom/client');

const labels = {
  panel: 'Conversation', transcript: 'History', unknownAuthor: 'Unknown author',
  input: 'Message', placeholder: 'Write a message', attach: 'Attach', send: 'Send',
  connecting: 'Connecting', reconnect: 'Reconnect', stop: 'Stop', stopping: 'Stopping',
  loadOlder: 'Load older', loadingOlder: 'Loading older', jumpToLatest: 'Jump to latest',
  messageStates: { pending: 'Pending', posted: 'Posted', streaming: 'Streaming', failed: 'Failed', uncertain: 'Unconfirmed' },
  activity: { connected: 'Connected', working: 'Working', sending: 'Sending', 'awaiting-approval': 'Awaiting approval', unavailable: 'Unavailable' },
  attachmentIssues: { count: 'Too many files', 'file-size': 'File too large', 'total-size': 'Total too large', 'media-type': 'Unsupported file' },
  errors: { view: 'View failed', history: 'History failed', send: 'Send failed', stream: 'Connection lost',
    interrupt: 'Stop failed', download: 'Download failed', forbidden: 'Access denied', 'session-expired': 'Session expired' },
  removeAttachment: (name) => `Remove ${name}`,
  downloadAttachment: (name) => `Download ${name}`,
  downloadingAttachment: (name) => `Downloading ${name}`,
  newMessages: (count) => `${count} new messages`,
};

function message(id, text = id, extras = {}) {
  return { id, authorId: 'assistant', role: 'assistant', text, createdAt: '2026-01-01T00:00:00Z', ...extras };
}

const attachment = { id: 'a', name: 'notes.txt', mediaType: 'text/plain', size: 12, downloadUrl: 'adapter-download-hint' };
const capabilities = { acceptsFiles: true, imageMediaTypes: ['image/png'], canInterrupt: true, canDownloadAttachments: true };
const miB = 1024 * 1024;
const limits = { maxCount: 64, maxFileBytes: 5 * miB, maxTotalBytes: 8 * miB };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function fixture(overrides = {}, initialView = {}) {
  let queue = [];
  let wake;
  const view = {
    id: 'thread', title: 'Assistant thread', viewerId: 'human',
    participants: [{ id: 'human', label: 'Reader' }, { id: 'assistant', label: 'Assistant', secondaryLabel: 'Model A' }],
    capabilities, activity: 'connected', connected: true, messages: [],
    olderCursor: null, updatesCursor: 'opaque checkpoint', ...initialView,
  };
  return {
    view,
    push(event) { queue.push(event); wake?.(); },
    gateway: {
      version: CHAT_GATEWAY_VERSION,
      view: async () => view,
      history: async () => ({ messages: [], olderCursor: null }),
      send: async () => ({ state: 'pending' }),
      interrupt: async () => {},
      downloadAttachment: async () => new Blob(['fixture']),
      async *stream(_id, _after, signal) {
        while (!signal.aborted) {
          if (queue.length) {
            const event = queue.shift();
            if (event === 'disconnect') return;
            yield event;
          } else {
            const wait = deferred();
            wake = wait.resolve;
            signal.addEventListener('abort', wake, { once: true });
            await wait.promise;
            signal.removeEventListener('abort', wake);
          }
        }
        queue = [];
      },
      ...overrides,
    },
  };
}

const rootNode = document.querySelector('#root');
const button = (label, container = rootNode) => Array.from(container.querySelectorAll('button')).find((node) => node.textContent === label);
const activity = () => rootNode.querySelector('[data-activity]')?.getAttribute('data-activity');
const rows = () => Array.from(rootNode.querySelectorAll('[data-message-key]'));
const text = () => rootNode.querySelector('textarea');
const click = (label) => act(async () => {
  assert.ok(button(label), `Missing button: ${label}`);
  button(label).click();
});
const type = (value, input = text()) => act(async () => {
  const descriptor = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
  descriptor.set.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
});
const key = (options = {}) => act(async () => text().dispatchEvent(new window.KeyboardEvent('keydown', {
  key: 'Enter', bubbles: true, cancelable: true, ...options,
})));
const file = (name, size, type = 'text/plain') => new window.File([new Uint8Array(size)], name, { type });
const pick = (files) => act(async () => {
  const picker = rootNode.querySelector('input[type="file"]');
  Object.defineProperty(picker, 'files', { configurable: true, value: files });
  picker.dispatchEvent(new window.Event('change', { bubbles: true }));
});
const transfer = (kind, files) => act(async () => {
  const event = new window.Event(kind, { bubbles: true, cancelable: true });
  Object.defineProperty(event, kind === 'paste' ? 'clipboardData' : 'dataTransfer', {
    value: { files, types: ['Files'], getData: () => '' },
  });
  (kind === 'paste' ? text() : rootNode.querySelector('form')).dispatchEvent(event);
});

async function mount(t, gateway, props = {}, container = rootNode) {
  const root = createRoot(container);
  let live = true;
  let client = 0;
  let current = {
    gateway, conversationId: 'thread', sessionKey: 'session', labels, attachmentLimits: limits,
    createClientMessageId: () => `client-${++client}`, ...props,
  };
  const unmount = async () => {
    if (!live) return;
    live = false;
    await act(async () => root.unmount());
  };
  const render = async (delta) => {
    current = { ...current, ...delta };
    await act(async () => root.render(h(ChatPanel, current)));
  };
  t.after(unmount);
  await render();
  return { render, unmount };
}

test('retains the next draft, reconciles pending sends and prioritizes fresher streaming results', async (t) => {
  const send = deferred();
  const requests = [];
  const f = fixture({ send: (_id, request) => { requests.push(request); return send.promise; } });
  await mount(t, f.gateway);
  await type('First draft');
  await click('Send');
  assert.equal(document.activeElement, text());
  assert.equal(activity(), 'sending');
  assert.equal(rows()[0].dataset.messageState, 'pending');
  await type('Next draft');
  await act(async () => {
    f.push({ type: 'messages', messages: [
      message('posted', 'First draft', { role: 'user', authorId: 'human', clientMessageId: requests[0].clientMessageId }),
      message('reply', 'A streamed continuation', { state: 'streaming' }),
    ] });
    f.push({ type: 'activity', state: { activity: 'working', connected: true, activeTurnId: 'turn' } });
  });
  await act(async () => send.resolve({ state: 'posted', message: message('posted', 'Stale receipt') }));
  assert.equal(activity(), 'working');
  assert.equal(text().value, 'Next draft');
  assert.equal(rows().length, 2);
  assert.match(rows()[0].textContent, /Reader.*First draft/);
  assert.equal(rows()[0].dataset.alignment, 'end');
  assert.match(rows()[1].textContent, /Assistant · Model A.*A streamed continuation/);
  assert.equal(rows()[1].dataset.messageState, 'streaming');
  await act(async () => f.push({ type: 'activity', state: { activity: 'connected', connected: true } }));
  assert.equal(activity(), 'connected');
  assert.equal(text().value, 'Next draft');
});

test('allows an attachment-only send and keeps picked, pasted and dropped files removable', async (t) => {
  const requests = [];
  const revoked = [];
  t.mock.method(URL, 'createObjectURL', () => `blob:fixture-${Math.random()}`);
  t.mock.method(URL, 'revokeObjectURL', (url) => revoked.push(url));
  const f = fixture({ send: async (_id, request) => { requests.push(request); return { state: 'pending' }; } });
  await mount(t, f.gateway);
  await type('A draft');
  await pick(Array.from({ length: 4 }, (_, n) => file(`image-${n}.png`, 5, 'image/png')));
  await transfer('paste', [file('pasted.png', 5, 'image/png')]);
  await transfer('drop', [file('dropped.txt', 5)]);
  assert.equal(text().value, 'A draft');
  await click('Remove image-0.png');
  await type('');
  await click('Send');
  assert.equal(requests[0].text, '');
  assert.deepEqual(requests[0].attachments.map((item) => item.name),
    ['image-1.png', 'image-2.png', 'image-3.png', 'pasted.png', 'dropped.txt']);
  assert.equal(revoked.length, 5);
  assert.equal(document.activeElement, text());
  assert.equal(rows()[0].dataset.messageState, 'pending');
});

test('enforces exact count, per-file and cumulative attachment boundaries without losing valid selections', async (t) => {
  const requests = [];
  const f = fixture({ send: async (_id, request) => { requests.push(request); return { state: 'pending' }; } });
  const panel = await mount(t, f.gateway);
  await pick(Array.from({ length: 64 }, (_, n) => file(`small-${n}`, 1)));
  await transfer('drop', [file('one-too-many', 1)]);
  assert.match(rootNode.textContent, /Too many files/);
  assert.equal(button('Remove one-too-many'), undefined);
  await click('Send');
  assert.equal(requests[0].attachments.length, 64);

  await panel.render({ sessionKey: 'new session' });
  await pick([file('at-file-limit', 5 * miB)]);
  await pick([file('one-byte-over-file-limit', 5 * miB + 1)]);
  assert.match(rootNode.textContent, /File too large/);
  await transfer('drop', [file('one-byte-over-remainder', 3 * miB + 1)]);
  assert.match(rootNode.textContent, /Total too large/);
  await transfer('drop', [file('exact-remainder', 3 * miB)]);
  await transfer('paste', [file('one-byte-over-total-limit', 1)]);
  assert.match(rootNode.textContent, /Total too large/);
  await click('Send');
  assert.deepEqual(requests[1].attachments.map((item) => item.size), [5 * miB, 3 * miB]);
});

test('retries the exact request after uncertainty and prepares a fresh request following an edit', async (t) => {
  const requests = [];
  let preparations = 0;
  const f = fixture({ send: async (_id, request) => {
    requests.push(request);
    throw new ChatGatewayError('uncertain');
  } });
  await mount(t, f.gateway, { prepareDraft: async () => ({ revision: ++preparations }) });
  await type('Exact retry');
  await pick([file('example.txt', 2)]);
  await click('Send');
  assert.equal(text().value, 'Exact retry');
  assert.equal(document.activeElement, text());
  assert.match(rootNode.querySelector('[role="alert"]').textContent, /Send failed/);
  assert.equal(rows()[0].dataset.messageState, 'uncertain');
  await click('Send');
  assert.equal(requests[1], requests[0]);
  assert.equal(preparations, 1);
  await click('Remove example.txt');
  await click('Send');
  assert.notEqual(requests[2].clientMessageId, requests[0].clientMessageId);
  assert.equal(requests[2].attachments.length, 0);
  assert.equal(preparations, 2);
});

test('retains focused draft and attachments when the adapter cannot read a file before dispatch', async (t) => {
  let transportCalls = 0;
  const f = fixture({ send: async (_id, request) => {
    if (request.attachments.length) throw new ChatGatewayError('rejected');
    transportCalls++;
    return { state: 'pending' };
  } });
  await mount(t, f.gateway);
  await type('Keep this');
  await pick([file('unreadable.txt', 3)]);
  await click('Send');
  assert.equal(document.activeElement, text());
  assert.equal(text().value, 'Keep this');
  assert.ok(button('Remove unreadable.txt'));
  assert.equal(rows()[0].dataset.messageState, 'failed');
  assert.equal(transportCalls, 0);
});

test('uses desktop Enter, skips modified, composing and repeated keys, and keeps touch Enter for a newline', async (t) => {
  const requests = [];
  const f = fixture({ send: async (_id, request) => { requests.push(request); return { state: 'pending' }; } });
  const panel = await mount(t, f.gateway);
  await type('Desktop draft');
  for (const options of [{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true },
    { isComposing: true }, { keyCode: 229 }, { repeat: true }]) await key(options);
  assert.equal(requests.length, 0);
  await key();
  assert.equal(requests.length, 1);
  window.matchMedia = () => ({ matches: true });
  t.after(() => { delete window.matchMedia; });
  await type('Touch draft');
  await key();
  assert.equal(text().value, 'Touch draft');
  assert.equal(requests.length, 1);
  await click('Send');
  assert.equal(requests.length, 2);
  assert.equal(document.activeElement, text());

  await panel.render({ enterKey: 'modifier' });
  await type('Shortcut draft');
  await key();
  assert.equal(requests.length, 2);
  await key({ metaKey: true });
  assert.equal(requests.length, 3);
});

test('blocks a disconnected Send and never retries a submission on reconnect', async (t) => {
  const requests = [];
  const f = fixture({ send: async (_id, request) => {
    requests.push(request);
    throw new ChatGatewayError('uncertain');
  } });
  await mount(t, f.gateway);
  await type('Keep draft');
  await key();
  await act(async () => f.push('disconnect'));
  assert.equal(activity(), 'unavailable');
  assert.equal(button('Send').disabled, true);
  await key();
  assert.equal(text().value, 'Keep draft');
  assert.equal(requests.length, 1);
  await click('Reconnect');
  assert.equal(activity(), 'connected');
  assert.equal(requests.length, 1);
});

test('interrupts the exact active turn after a failed attempt and shows its acknowledged completion', async (t) => {
  const result = deferred();
  const calls = [];
  const f = fixture({ interrupt: (id, turnId, signal) => {
    calls.push({ id, turnId, signal });
    if (calls.length === 1) return Promise.reject(new Error('hidden adapter error'));
    return result.promise;
  } }, { activity: 'working', activeTurnId: 'current-turn' });
  await mount(t, f.gateway);
  await click('Stop');
  assert.match(rootNode.querySelector('[role="alert"]').textContent, /Stop failed/);
  assert.equal(activity(), 'working');
  await click('Stop');
  assert.equal(button('Stopping').disabled, true);
  assert.deepEqual(calls.map(({ id, turnId }) => [id, turnId]), [
    ['thread', 'current-turn'], ['thread', 'current-turn'],
  ]);
  assert.equal(calls[1].signal.aborted, false);
  await act(async () => result.resolve());
  assert.equal(activity(), 'connected');
  assert.equal(button('Stop'), undefined);
  await act(async () => f.push({ type: 'activity', state: { activity: 'working', connected: true, activeTurnId: 'next-turn' } }));
  assert.ok(button('Stop'));
});

test('displays approval and permissions without offering approval or presenting a reply as the viewer', async (t) => {
  const f = fixture({}, {
    activity: 'awaiting-approval', activeTurnId: 'turn',
    permissions: { read: true, write: false, approve: true },
    messages: [message('reply', 'Reply', { authorId: 'absent' })],
  });
  await mount(t, f.gateway);
  assert.equal(activity(), 'awaiting-approval');
  assert.equal(rootNode.querySelector('[data-activity]').getAttribute('aria-atomic'), 'true');
  assert.equal(button('Send').disabled, true);
  assert.equal(button('Stop'), undefined);
  assert.equal(button('Approve'), undefined);
  assert.equal(rows()[0].dataset.alignment, 'start');
  assert.match(rows()[0].textContent, /Unknown author/);
  const html = renderToStaticMarkup(h(ParticipantList, {
    label: 'Participants',
    participants: [{ id: 'assistant', label: 'Assistant', secondaryLabel: 'Model B',
      avatar: h('span', {}, 'A'), status: { tone: 'positive', label: 'Online' } }],
  }));
  assert.match(html, /aria-label="Participants".*Assistant.*Model B.*data-tone="positive".*Online/);
  for (const [value, label] of Object.entries(labels.activity)) {
    assert.match(renderToStaticMarkup(h(ChatActivityBadge, { activity: value, labels: labels.activity })),
      new RegExp(`role="status" aria-atomic="true".*${label}`));
  }
});

test('uses the opaque cursor once, preserves the visible anchor, deduplicates history and follows the tail on demand', async (t) => {
  const page = deferred();
  const calls = [];
  const f = fixture({ history: (_id, query) => { calls.push(query); return page.promise; } },
    { messages: ['04', '05', '06', '07', '08'].map((id) => message(id)), olderCursor: 'opaque older / ?' });
  const geometry = mockScrollGeometry(t);
  await mount(t, f.gateway);
  assert.equal(geometry.top, 160);
  await geometry.scrollTo(45);
  await click('Load older');
  await click('Loading older');
  assert.deepEqual(calls, [{ before: 'opaque older / ?', limit: 50 }]);
  await act(async () => f.push({ type: 'messages', messages: [message('05', 'current text'), message('09')] }));
  assert.equal(geometry.top, 45);
  assert.match(rootNode.querySelector('.ryl-chat-announcement').textContent, /1 new messages/);
  await act(async () => page.resolve({
    messages: [message('02'), message('03'), message('04'), message('05', 'stale text')], olderCursor: null,
  }));
  assert.equal(geometry.top, 125);
  assert.equal(rows().length, 8);
  assert.match(rows()[3].textContent, /current text/);
  assert.equal(button('Load older'), undefined);
  assert.equal(rootNode.querySelector('.ryl-chat-announcement').textContent, '1 new messages');
  await click('Jump to latest');
  assert.equal(geometry.top, 280);
  await act(async () => f.push({ type: 'messages', messages: [message('10')] }));
  assert.equal(geometry.top, 320);
});

for (const shadow of [false, true]) {
  for (const moveFocus of [false, true]) {
    const behavior = moveFocus ? 'leaves focus on the composer' : 'moves focus from Load older to the transcript';
    test(`finishing history ${behavior} in ${shadow ? 'a shadow root' : 'the document'}`, async (t) => {
      const host = shadow ? document.body.appendChild(document.createElement('div')) : null;
      const focusRoot = host ? host.attachShadow({ mode: 'open' }) : document;
      const container = host ? focusRoot.appendChild(document.createElement('div')) : rootNode;
      if (host) t.after(() => host.remove());
      const page = deferred();
      const f = fixture({ history: () => page.promise }, { olderCursor: 'older', messages: [message('recent')] });
      await mount(t, f.gateway, {}, container);
      const load = button('Load older', container);
      load.focus();
      await act(async () => load.click());
      assert.ok(focusRoot.activeElement === button('Loading older', container), 'History control should retain focus while loading');
      const input = container.querySelector('textarea');
      if (moveFocus) input.focus();
      await act(async () => page.resolve({ messages: [message('older')], olderCursor: null }));
      assert.equal(button('Load older', container), undefined);
      const expectedFocus = moveFocus ? input : container.querySelector('[aria-label="History"]');
      assert.ok(focusRoot.activeElement === expectedFocus, 'Focus should stay in the conversation');
    });
  }
}

function mockScrollGeometry(t, rowHeight = () => 40) {
  let top = 0;
  const proto = window.HTMLElement.prototype;
  const rect = (y, height) => ({ top: y, bottom: y + height, height });
  const get = (name, callback) => {
    const original = Object.getOwnPropertyDescriptor(proto, name);
    Object.defineProperty(proto, name, { configurable: true, ...callback });
    t.after(() => original ? Object.defineProperty(proto, name, original) : delete proto[name]);
  };
  get('scrollHeight', { get: () => rows().length * rowHeight() });
  get('clientHeight', { get: rowHeight });
  get('scrollTop', {
    get: () => top,
    set: (value) => { top = Math.max(0, Math.min(value, (rows().length - 1) * rowHeight())); },
  });
  t.mock.method(proto, 'getBoundingClientRect', function () {
    const index = rows().indexOf(this);
    return rect(index < 0 ? 0 : index * rowHeight() - top, rowHeight());
  });
  return {
    get top() { return top; },
    async scrollTo(value) {
      await act(async () => {
        const transcript = rootNode.querySelector('.ryl-conversation-transcript');
        transcript.scrollTop = value;
        transcript.dispatchEvent(new window.Event('scroll'));
      });
    },
  };
}

test('restores a draft and a paged reading anchor in another surface', async (t) => {
  const values = createMemoryChatStateStore();
  const write = deferred();
  const store = {
    get: (key) => values.get(key),
    async set(key, patch) {
      await write.promise;
      values.set(key, structuredClone(patch));
    },
  };
  const key = { conversationId: 'thread', sessionKey: 'session' };
  let rowHeight = 40;
  const geometry = mockScrollGeometry(t, () => rowHeight);
  const messages = Array.from({ length: 10 }, (_, n) => message(String(n + 1)));
  const first = fixture({}, { messages: messages.slice(0, 5) });
  const a = await mount(t, first.gateway, { stateStore: store });
  const pending = file('notes.txt', 12);
  await type('Finish this draft');
  await pick([pending]);
  await geometry.scrollTo(45);
  await a.unmount();

  const history = [];
  const sent = [];
  const second = fixture({
    history: async (_id, query) => {
      history.push(query);
      return { messages: messages.slice(0, 5), olderCursor: null };
    },
    send: async (_id, request) => { sent.push(request); return { state: 'pending' }; },
  }, { messages: messages.slice(5), olderCursor: 'opaque older' });
  rowHeight = 60;
  const b = await mount(t, second.gateway, { stateStore: store });
  assert.equal(text().value, '');
  assert.equal(geometry.top, 240);

  await act(async () => write.resolve());
  assert.equal(text().value, 'Finish this draft');
  assert.match(rootNode.textContent, /Select file again: notes.txt/);
  assert.equal(button('Send').disabled, true);
  const { revision, ...draft } = values.get(key).draft;
  assert.equal(typeof revision, 'string');
  assert.deepEqual(draft, {
    text: 'Finish this draft', attachments: [{
      name: pending.name, mediaType: pending.type, size: pending.size, lastModified: pending.lastModified,
    }],
  });
  assert.deepEqual(values.get(key).readingPosition, { messageId: '2', offset: -5 });
  assert.deepEqual(history, [{ before: 'opaque older', limit: 50 }]);
  assert.equal(geometry.top, 65);
  await act(async () => second.push({ type: 'messages', messages: [message('11')] }));
  assert.equal(geometry.top, 65);
  await pick([pending]);
  assert.doesNotMatch(rootNode.textContent, /Select file again/);
  await click('Send');
  assert.deepEqual(sent[0].attachments, [pending]);
  assert.deepEqual(values.get(key).draft, { text: '', attachments: [] });
  assert.deepEqual(values.get(key).readingPosition, { messageId: '2', offset: -5 });

  await b.render({ conversationId: 'another thread' });
  assert.equal(geometry.top, 240);
  await b.render({ conversationId: 'thread', sessionKey: 'new grant' });
  assert.equal(geometry.top, 240);
});

test('reloads a shared draft when a surface kept mounted becomes active again', async (t) => {
  const store = createMemoryChatStateStore();
  const key = { conversationId: 'thread', sessionKey: 'session' };
  const f = fixture();
  const surface = await mount(t, f.gateway, { stateStore: store });
  await type('First surface');
  await surface.render({ stateActive: false });
  store.set(key, { draft: { text: 'Second surface', attachments: [] } });
  await surface.render({ stateActive: true });
  assert.equal(text().value, 'Second surface');
});

for (const scenario of [
  'next surface opens after acknowledgment',
  'next surface already restored the draft',
  'next surface is still restoring the draft',
  'next surface edits the draft',
]) {
  test(`reconciles an acknowledged send after a surface switch when the ${scenario}`, async (t) => {
    const values = createMemoryChatStateStore();
    const restore = deferred();
    let waitForRestore = false;
    const store = {
      async get(key) {
        const saved = structuredClone(values.get(key));
        if (waitForRestore) {
          waitForRestore = false;
          await restore.promise;
        }
        return saved;
      },
      set: async (key, update) => values.set(key, structuredClone(update)),
    };
    const stateKey = { conversationId: 'thread', sessionKey: 'session' };
    const readingPosition = { messageId: 'recent', offset: 0 };
    values.set(stateKey, { readingPosition });
    const send = deferred();
    const requests = [];
    const first = fixture({ send: (_id, request) => { requests.push(request); return send.promise; } });
    const a = await mount(t, first.gateway, { stateStore: store });
    await type('Submitted draft');
    await click('Send');
    assert.equal(requests.length, 1);
    const opensAfterAck = scenario === 'next surface opens after acknowledgment';
    const readingDraft = scenario === 'next surface is still restoring the draft';
    if (opensAfterAck || readingDraft) await a.unmount();
    else await a.render({ stateActive: false });

    const posted = message('posted', 'Submitted draft', {
      role: 'user', authorId: 'human', clientMessageId: requests[0].clientMessageId,
    });
    const second = fixture({ send: async (_id, request) => { requests.push(request); return { state: 'pending' }; } },
      { messages: opensAfterAck ? [posted] : [] });
    const container = document.body.appendChild(document.createElement('div'));
    t.after(() => container.remove());
    const acknowledge = () => act(async () => send.resolve({ state: 'posted', message: posted }));
    if (opensAfterAck) await acknowledge();
    waitForRestore = readingDraft;
    await mount(t, second.gateway, { stateStore: store, createClientMessageId: () => 'second-surface-send' }, container);
    const input = container.querySelector('textarea');
    if (readingDraft) {
      assert.equal(waitForRestore, false);
      assert.equal(input.value, '');
      await acknowledge();
      await act(async () => restore.resolve());
    } else if (!opensAfterAck) {
      assert.equal(input.value, 'Submitted draft');
      assert.equal(button('Send', container).disabled, true, 'An in-flight draft cannot be sent from a second panel');
      assert.equal(container.querySelector('[data-activity]').dataset.activity, 'sending');
      await act(async () => button('Send', container).click());
      assert.equal(requests.length, 1);
      if (scenario === 'next surface edits the draft') {
        await type('Newer edit', input);
        await type('Submitted draft', input);
      }
      await acknowledge();
    }

    const newerEdit = scenario === 'next surface edits the draft';
    const expected = newerEdit ? 'Submitted draft' : '';
    if (!opensAfterAck && !readingDraft) assert.equal(text().value, '');
    assert.equal(input.value, expected);
    if (opensAfterAck) assert.match(container.querySelector('[data-message-key]').textContent, /Submitted draft/);
    assert.equal(values.get(stateKey).draft.text, expected);
    assert.deepEqual(values.get(stateKey).readingPosition, readingPosition);
    assert.equal(button('Send', container).disabled, !newerEdit);
    if (!newerEdit) await act(async () => button('Send', container).click());
    assert.equal(requests.length, 1);
  });
}

test('clears a restored submission when history contains its client message ID', async (t) => {
  const store = createMemoryChatStateStore();
  const key = { conversationId: 'thread', sessionKey: 'session' };
  const send = deferred();
  const requests = [];
  const first = fixture({ send: (_id, request) => { requests.push(request); return send.promise; } });
  const a = await mount(t, first.gateway, { stateStore: store });
  await type('Submitted draft');
  await click('Send');
  await a.unmount();
  await act(async () => send.reject(new ChatGatewayError('uncertain')));

  const posted = message('posted', 'Submitted draft', {
    role: 'user', authorId: 'human', clientMessageId: requests[0].clientMessageId,
  });
  const restoredStore = createMemoryChatStateStore();
  restoredStore.set(key, structuredClone(store.get(key)));
  const second = fixture({}, { messages: [posted] });
  await mount(t, second.gateway, { stateStore: restoredStore });
  assert.match(rows()[0].textContent, /Submitted draft/);
  assert.equal(text().value, '');
  assert.equal(button('Send').disabled, true);
  assert.equal(button('Send as new message'), undefined);
  assert.equal(restoredStore.get(key).draft.text, '');
});

for (const withFile of [false, true]) {
  test(`retries the exact prepared request across surfaces ${withFile ? 'with a file' : 'without files'}`, async (t) => {
    const values = createMemoryChatStateStore();
    const store = {
      get: async (key) => structuredClone(values.get(key)),
      set: async (key, update) => values.set(key, structuredClone(update)),
    };
    const requests = [];
    let captures = 0;
    const prepareDraft = async () => ({ capture: ++captures });
    const first = fixture({ send: async (_id, request) => {
      requests.push(request);
      throw new ChatGatewayError('uncertain');
    } });
    const a = await mount(t, first.gateway, { stateStore: store, prepareDraft });
    const original = file('notes.txt', 12);
    await type('Try again');
    if (withFile) await pick([original]);
    await click('Send');
    await a.unmount();

    const second = fixture({ send: async (_id, request) => {
      requests.push(request);
      assert.deepEqual(request, requests[0]);
      return { state: 'pending' };
    } });
    await mount(t, second.gateway, { stateStore: store, prepareDraft, createClientMessageId: () => 'second-surface-send' });
    assert.equal(text().value, 'Try again');
    assert.equal(button('Send').disabled, false);
    await click('Send');
    assert.equal(requests.length, 2);
    assert.equal(requests[1], requests[0]);
    assert.deepEqual(requests[1].attachments, withFile ? [original] : []);
    assert.deepEqual(requests[1].context, { capture: 1 });
    assert.equal(captures, 1);
    assert.equal(text().value, '');
  });
}

test('keeps the newer prepared request when an older draft finishes preparing afterward', async (t) => {
  const store = createMemoryChatStateStore();
  const olderContext = deferred();
  const requests = [];
  const send = async (_id, request) => {
    requests.push(request);
    throw new ChatGatewayError('uncertain');
  };
  const a = await mount(t, fixture({ send }).gateway, {
    stateStore: store, prepareDraft: () => olderContext.promise, createClientMessageId: () => 'older',
  });
  await type('Older draft');
  await click('Send');
  assert.equal(requests.length, 0);

  const container = document.body.appendChild(document.createElement('div'));
  t.after(() => container.remove());
  const b = await mount(t, fixture({ send }).gateway, {
    stateStore: store, prepareDraft: async () => ({ capture: 'newer' }), createClientMessageId: () => 'newer',
  }, container);
  await type('Newer draft', container.querySelector('textarea'));
  await act(async () => button('Send', container).click());
  await act(async () => olderContext.resolve({ capture: 'older' }));
  assert.deepEqual(requests.map(({ clientMessageId }) => clientMessageId), ['newer', 'older']);
  await a.unmount();
  await b.unmount();

  const third = fixture({ send: async (_id, request) => { requests.push(request); return { state: 'pending' }; } });
  await mount(t, third.gateway, { stateStore: store });
  assert.equal(text().value, 'Newer draft');
  await click('Send');
  assert.equal(requests[2], requests[0]);
});

test('requires an explicit fresh send when the prepared request was lost', async (t) => {
  const stateKey = { conversationId: 'thread', sessionKey: 'session' };
  const store = createMemoryChatStateStore();
  const requests = [];
  let captures = 0;
  const prepareDraft = async () => ({ capture: ++captures });
  const first = fixture({ send: async (_id, request) => {
    requests.push(request);
    throw new ChatGatewayError('uncertain');
  } });
  const a = await mount(t, first.gateway, { stateStore: store, prepareDraft });
  await type('Try again');
  await click('Send');
  await a.unmount();

  const restoredStore = createMemoryChatStateStore();
  restoredStore.set(stateKey, structuredClone(store.get(stateKey)));
  assert.equal(restoredStore.get(stateKey).draft.clientMessageId, requests[0].clientMessageId);
  const second = fixture({ send: async (_id, request) => { requests.push(request); return { state: 'pending' }; } });
  await mount(t, second.gateway, { stateStore: restoredStore, prepareDraft });
  assert.equal(text().value, 'Try again');
  await type('Try againx');
  await type('Try again');
  assert.match(rootNode.querySelector('[role="alert"]')?.textContent ?? '', /may have been sent/);
  assert.equal(button('Send').disabled, true);
  await click('Send');
  await key();
  assert.equal(requests.length, 1);
  assert.equal(captures, 1);

  await click('Send as new message');
  assert.equal(requests.length, 2);
  assert.notEqual(requests[1].clientMessageId, requests[0].clientMessageId);
  assert.equal(requests[1].text, requests[0].text);
  assert.deepEqual(requests[1].context, { capture: 2 });
  assert.equal(text().value, '');
  assert.equal(rootNode.querySelector('[role="alert"]'), null);
});

for (const undo of [true, false]) {
  test(`reconciles an unresolved submission after ${undo ? 'editing and undoing the edit' : 'writing a new draft'}`, async (t) => {
    const stateKey = { conversationId: 'thread', sessionKey: 'session' };
    const store = createMemoryChatStateStore();
    const submitted = { text: 'Submitted draft', attachments: [], clientMessageId: 'submitted' };
    store.set(stateKey, { draft: submitted });
    const requests = [];
    const posted = message('posted', submitted.text, {
      role: 'user', authorId: 'human', clientMessageId: submitted.clientMessageId,
    });
    const f = fixture({
      history: async () => ({ messages: [posted], olderCursor: null }),
      send: async (_id, request) => { requests.push(request); return { state: 'pending' }; },
    }, { olderCursor: 'older', messages: [message('recent')] });
    const props = { stateStore: store };
    const surface = await mount(t, f.gateway, props);
    await type('A newer draft');
    if (undo) await type(submitted.text);
    const editedText = text().value;
    if (!undo) {
      await surface.unmount();
      await mount(t, f.gateway, props);
    }
    assert.equal(text().value, editedText);
    assert.equal(button('Send').disabled, true);
    assert.equal(button('Send as new message').disabled, false);
    await click('Load older');

    assert.equal(rows()[0].querySelector('.ryl-chat-text').textContent, submitted.text);
    assert.equal(text().value, undo ? '' : editedText);
    assert.equal(store.get(stateKey).draft.text, text().value);
    assert.equal(store.get(stateKey).draft.clientMessageId, undefined);
    assert.equal(button('Send as new message'), undefined);
    assert.equal(button('Send').disabled, undo);
    await key();
    assert.deepEqual(requests.map(({ clientMessageId, text }) => ({ clientMessageId, text })),
      undo ? [] : [{ clientMessageId: 'client-1', text: editedText }]);
  });
}

test('keeps sending when the state store throws or rejects', async (t) => {
  const f = fixture();
  const sent = [];
  f.gateway.send = async (_id, request) => { sent.push(request.text); return { state: 'pending' }; };
  const store = {
    get() { throw new Error('Read failed'); },
    set(_key, update) {
      if (update.draft.text) return Promise.reject(new Error('Write rejected'));
      throw new Error('Write failed');
    },
  };
  await mount(t, f.gateway, { stateStore: store });
  await type('Deliver this');
  await click('Send');
  assert.deepEqual(sent, ['Deliver this']);
  assert.equal(text().value, '');
  assert.equal(rootNode.querySelector('[role="alert"]'), null);
});

test('keeps edits and scroll made while the state store is reading', async (t) => {
  const read = deferred();
  const geometry = mockScrollGeometry(t);
  const f = fixture({}, { messages: ['1', '2', '3', '4', '5'].map((id) => message(id)) });
  await mount(t, f.gateway, { stateStore: { get: () => read.promise, set() {} } });
  await type('New draft');
  await geometry.scrollTo(45);
  await act(async () => read.resolve({
    draft: { text: 'Stale draft', attachments: [] },
    readingPosition: { messageId: '1', offset: 0 },
  }));
  assert.equal(text().value, 'New draft');
  assert.equal(geometry.top, 45);
});

for (const count of [63, 123]) {
  test(`backfills a disjoint window of ${count} messages and keeps the reader anchored`, async (t) => {
    const geometry = mockScrollGeometry(t);
    const all = Array.from({ length: 10 + count }, (_, n) => message(String(n)));
    const checkpoints = [];
    let connected = 0;
    const f = fixture({ history: async (_id, { before, limit }) => {
      const end = Number(before.slice(1));
      const start = Math.max(0, end - limit);
      return { messages: all.slice(start, end), olderCursor: start ? `#${start}` : null };
    } });
    const adapterStream = f.gateway.stream;
    f.gateway.stream = function (id, after, signal) {
      checkpoints.push(after);
      return adapterStream(id, after, signal);
    };
    f.gateway.view = async () => connected++ ? {
      ...f.view, messages: all.slice(-50), olderCursor: `#${all.length - 50}`, updatesCursor: 'resumed',
    } : { ...f.view, messages: all.slice(0, 10) };
    await mount(t, f.gateway);
    await geometry.scrollTo(85);
    if (count === 63) {
      await act(async () => f.push('disconnect'));
      await click('Reconnect');
    } else {
      await act(async () => f.push({ type: 'reset' }));
    }
    assert.equal(rows().length, all.length);
    assert.deepEqual(rows().map((row) => row.dataset.messageKey), all.map((item) => `message:${item.id}`));
    assert.deepEqual(checkpoints, ['opaque checkpoint', 'resumed']);
    assert.equal(geometry.top, 85);
  });
}

test('cancels the previous scope and ignores late history and context after an identity change', async (t) => {
  const page = deferred();
  const context = deferred();
  const signals = [];
  let sends = 0;
  const f = fixture({
    history: (_id, _query, signal) => { signals.push(signal); return page.promise; },
    send: async () => { sends++; return { state: 'pending' }; },
  }, { messages: [message('old')], olderCursor: 'backend cursor' });
  const panel = await mount(t, f.gateway, {
    prepareDraft: (_draft, signal) => { signals.push(signal); return context.promise; },
  });
  await click('Load older');
  await type('Previous identity only');
  await click('Send');
  const next = fixture({}, { messages: [message('new')] });
  await panel.render({ gateway: next.gateway, sessionKey: 'replacement' });
  assert.equal(signals.length, 2);
  assert.ok(signals.every((signal) => signal.aborted));
  await act(async () => {
    page.resolve({ messages: [message('stale private history')], olderCursor: null });
    context.resolve({ old: true });
  });
  assert.equal(sends, 0);
  assert.equal(text().value, '');
  assert.equal(rows().length, 1);
  assert.match(rows()[0].textContent, /new/);
  assert.doesNotMatch(rootNode.textContent, /stale private history/);
});

for (const operation of ['view', 'history', 'send', 'stream', 'interrupt', 'download']) {
  test(`403 during ${operation} clears protected UI and informs the host`, async (t) => {
    const forbidden = [];
    const fail = async () => { throw new ChatGatewayError('forbidden', 'adapter details'); };
    const f = fixture({
      ...(operation === 'stream' ? { async *stream() { await fail(); } }
        : { [operation === 'download' ? 'downloadAttachment' : operation]: fail }),
    }, { messages: [message('one', 'Private text', { attachments: [attachment] })], olderCursor: 'secret cursor',
      activity: 'working', activeTurnId: 'running' });
    await mount(t, f.gateway, { onForbidden: (...args) => forbidden.push(args) });
    if (operation === 'history') await click('Load older');
    if (operation === 'download') await click('Download notes.txt');
    if (operation === 'interrupt') await click('Stop');
    if (operation === 'send') {
      await type('Private draft');
      await click('Send');
    }
    assert.deepEqual(forbidden, [[operation, 'thread']]);
    assert.match(rootNode.querySelector('[role="alert"]').textContent, /Access denied/);
    assert.doesNotMatch(rootNode.textContent, /Private text|Private draft|adapter details|notes.txt/);
    assert.equal(text(), null);
    assert.equal(activity(), 'unavailable');
  });
}

test('session expiry and streamed revocation each clear data and call the matching host handler', async (t) => {
  const blocked = [];
  const f = fixture({ view: async () => { throw new ChatGatewayError('session-expired'); } });
  const panel = await mount(t, f.gateway, { onSessionExpired: (...args) => blocked.push(['expired', ...args]) });
  assert.match(rootNode.querySelector('[role="alert"]').textContent, /Session expired/);
  const next = fixture({}, { messages: [message('private')] });
  await panel.render({ gateway: next.gateway, onForbidden: (...args) => blocked.push(['forbidden', ...args]) });
  await act(async () => next.push({ type: 'permissions', permissions: { read: false, write: false, approve: false } }));
  assert.equal(rows().length, 0);
  assert.deepEqual(blocked, [['expired', 'view', 'thread'], ['forbidden', 'stream', 'thread']]);
});

test('scopes download progress to the message and clears object URLs on reset or unmount', async (t) => {
  const requests = [];
  const revoked = [];
  let nextUrl = 0;
  t.mock.method(URL, 'createObjectURL', () => `blob:test-${++nextUrl}`);
  t.mock.method(URL, 'revokeObjectURL', (url) => revoked.push(url));
  const links = [];
  t.mock.method(window.HTMLAnchorElement.prototype, 'click', function () { links.push([this.href, this.download]); });
  const f = fixture({ downloadAttachment: (...args) => {
    const response = deferred();
    requests.push({ args, response });
    return response.promise;
  } }, { messages: [message('one', 'First', { attachments: [attachment] }),
    message('two', 'Second', { attachments: [attachment] })] });
  const panel = await mount(t, f.gateway);
  await click('Download notes.txt');
  assert.equal(button('Downloading notes.txt').disabled, true);
  assert.equal(button('Download notes.txt').disabled, true);
  assert.deepEqual(requests[0].args.slice(0, 3), ['thread', 'one', 'a']);
  assert.equal(rootNode.querySelector('a'), null);
  await act(async () => requests[0].response.resolve(new Blob(['first'])));
  assert.deepEqual(links, [['blob:test-1', 'notes.txt']]);
  await panel.render({ sessionKey: 'reset' });
  assert.deepEqual(revoked, ['blob:test-1']);
  await click('Download notes.txt');
  await act(async () => requests[1].response.resolve(new Blob(['second'])));
  await click('Download notes.txt');
  await panel.unmount();
  assert.equal(requests[2].args[3].aborted, true);
  await act(async () => requests[2].response.resolve(new Blob(['too late'])));
  assert.deepEqual(revoked, ['blob:test-1', 'blob:test-2']);
  assert.equal(links.length, 2);
});

test('renders rich content through the host and treats plain text as text by default', async (t) => {
  const raw = '<img src="adapter-private"> **bold**';
  const f = fixture({}, { messages: [message('answer', raw)] });
  const panel = await mount(t, f.gateway);
  assert.equal(rows()[0].querySelector('img'), null);
  assert.match(rows()[0].textContent, /<img src="adapter-private">/);
  await panel.render({
    renderMarkdown: (text, item) => {
      assert.equal(text, raw);
      assert.equal(item.id, 'answer');
      return h('strong', {}, 'Rendered safely');
    },
  });
  assert.equal(rows()[0].querySelector('strong').textContent, 'Rendered safely');
});

test('falls back to the original draft if optional host context fails', async (t) => {
  const requests = [];
  const f = fixture({ send: async (_id, request) => { requests.push(request); return { state: 'pending' }; } });
  await mount(t, f.gateway, { prepareDraft: async () => { throw new Error('capture unavailable'); } });
  await type('  Original text');
  await click('Send');
  assert.equal(requests[0].text, '  Original text');
  assert.equal('context' in requests[0], false);
  assert.equal(rootNode.querySelector('[role="alert"]'), null);
});
