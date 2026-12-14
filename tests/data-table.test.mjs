import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement as h } from 'react';
import { DataTable } from '../dist/index.js';

const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = await import('react-dom/client');

const rows = Object.freeze([
  { id: 'a', name: 'Tape', quantity: 12 },
  { id: 'b', name: 'Pen', quantity: 4 },
  { id: 'c', name: 'Paper', quantity: 12 },
  { id: 'd', name: 'Clip', quantity: 9 },
]);

const columns = [
  { id: 'name', header: 'Name', renderCell: (row) => row.name, sort: { value: (row) => row.name } },
  { id: 'quantity', header: 'Quantity', renderCell: (row) => row.quantity, sort: { value: (row) => row.quantity } },
];
const sort = (columnId, direction = 'ascending') => ({ columnId, direction });

function setup(t, overrides = {}) {
  const host = document.querySelector('#root');
  const root = createRoot(host);
  t.after(() => act(() => root.unmount()));
  let props = { label: 'Inventory', rows, columns, rowKey: (row) => row.id, ...overrides };

  function render(next = {}) {
    props = { ...props, ...next };
    act(() => root.render(h(DataTable, props)));
  }
  render();

  const table = () => host.querySelector('table');
  return {
    render,
    table,
    header: (column) => table().tHead.rows[0].cells[column],
    cell: (row, column = 0) => table().tBodies[0].rows[row].cells[column],
    names: () => Array.from(table().tBodies[0].rows, (row) => row.cells[0].textContent),
    selection: () => Array.from(table().tBodies[0].rows, (row) => row.getAttribute('aria-selected')),
    tabStops: () => [...table().querySelectorAll('[tabindex="0"]')],
  };
}

const click = (node) => act(() => node.click());
const focus = (node) => act(() => node.focus());
function press(key, options = {}) {
  const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
  act(() => document.activeElement.dispatchEvent(event));
  return event.defaultPrevented;
}

test('cycles ascending, descending and input order, keeping equal rows stable', (t) => {
  const events = [];
  const s = setup(t, { onSort: (next) => events.push(next) });
  const button = s.header(1).querySelector('button');
  assert.equal(s.table().getAttribute('role'), 'grid');
  assert.equal(s.table().getAttribute('aria-label'), 'Inventory');
  assert.equal(s.table().querySelector('[aria-sort]'), null);
  click(button);
  assert.deepEqual(s.names(), ['Pen', 'Clip', 'Tape', 'Paper']);
  assert.equal(s.header(1).getAttribute('aria-sort'), 'ascending');
  assert.equal(s.table().querySelectorAll('[aria-sort]').length, 1);
  click(button);
  assert.deepEqual(s.names(), ['Tape', 'Paper', 'Clip', 'Pen']);
  assert.equal(s.header(1).getAttribute('aria-sort'), 'descending');
  click(button);
  assert.deepEqual(s.names(), ['Tape', 'Pen', 'Paper', 'Clip']);
  assert.equal(s.table().querySelector('[aria-sort]'), null);
  assert.deepEqual(events, [sort('quantity'), sort('quantity', 'descending'), null]);
});

test('runs a custom comparator and starts ascending when changing columns', (t) => {
  const s = setup(t, {
    columns: [{ ...columns[0], sort: { compare: (a, b) => a.name.length - b.name.length } }, columns[1]],
    defaultSort: sort('quantity', 'descending'),
  });
  assert.deepEqual(s.names(), ['Tape', 'Paper', 'Clip', 'Pen']);
  click(s.header(0).querySelector('button'));
  assert.deepEqual(s.names(), ['Pen', 'Tape', 'Clip', 'Paper']);
  assert.equal(s.header(0).getAttribute('aria-sort'), 'ascending');
  assert.equal(s.header(1).hasAttribute('aria-sort'), false);
});

test('controlled sort waits for the caller and caller-ordered columns preserve supplied order', (t) => {
  const requests = [];
  const s = setup(t, { sort: null, onSort: (next) => requests.push(next) });
  click(s.header(0).querySelector('button'));
  assert.deepEqual(requests, [sort('name')]);
  assert.deepEqual(s.names(), ['Tape', 'Pen', 'Paper', 'Clip']);
  assert.equal(s.header(0).hasAttribute('aria-sort'), false);

  s.render({ sort: requests[0] });
  assert.deepEqual(s.names(), ['Clip', 'Paper', 'Pen', 'Tape']);
  assert.equal(s.header(0).getAttribute('aria-sort'), 'ascending');

  s.render({ columns: [{ ...columns[0], sort: true }, columns[1]] });
  assert.deepEqual(s.names(), ['Tape', 'Pen', 'Paper', 'Clip']);
  assert.equal(s.header(0).getAttribute('aria-sort'), 'ascending');
});

test('single selection replaces or clears the selected key and follows sorting', (t) => {
  const events = [];
  const s = setup(t, {
    selectionMode: 'single',
    defaultSelectedKeys: ['a'],
    onSelectionChange: (keys) => events.push(keys),
  });
  assert.deepEqual(s.selection(), ['true', 'false', 'false', 'false']);
  assert.equal(s.table().hasAttribute('aria-multiselectable'), false);
  click(s.cell(1));
  assert.deepEqual(s.selection(), ['false', 'true', 'false', 'false']);
  click(s.header(1).querySelector('button'));
  assert.deepEqual(s.selection(), ['true', 'false', 'false', 'false']);
  click(s.cell(0));
  assert.deepEqual(s.selection(), ['false', 'false', 'false', 'false']);
  assert.deepEqual(events, [['b'], []]);
});

test('multiple selection stays independent, supports controlled keys, and keeps keys across pages', (t) => {
  const events = [];
  const s = setup(t, {
    selectionMode: 'multiple',
    selectedKeys: ['a', 'other-page', 'a'],
    onSelectionChange: (keys) => events.push(keys),
  });
  assert.equal(s.table().getAttribute('aria-multiselectable'), 'true');
  click(s.cell(1));
  assert.deepEqual(s.selection(), ['true', 'false', 'false', 'false']);
  assert.deepEqual(events[0], ['a', 'other-page', 'b']);
  s.render({ selectedKeys: events[0] });
  assert.deepEqual(s.selection(), ['true', 'true', 'false', 'false']);
  click(s.cell(0));
  assert.deepEqual(events[1], ['other-page', 'b']);

  s.render({ selectedKeys: undefined });
  click(s.cell(1));
  click(s.cell(2));
  assert.deepEqual(s.selection(), ['false', 'true', 'true', 'false']);
  click(s.cell(1));
  assert.deepEqual(s.selection(), ['false', 'false', 'true', 'false']);
});

test('arrow, Home and End keys move the single tab stop and Space selects once', (t) => {
  const s = setup(t, { selectionMode: 'multiple' });
  const start = s.header(0).querySelector('button');
  assert.deepEqual(s.tabStops(), [start]);
  focus(start);
  assert.equal(press('ArrowUp'), true);
  assert.equal(document.activeElement, start);
  press('ArrowRight');
  assert.equal(document.activeElement, s.header(1).querySelector('button'));
  press('ArrowDown');
  assert.equal(document.activeElement, s.cell(0, 1));
  press('Home');
  assert.equal(document.activeElement, s.cell(0));
  press(' ');
  press(' ', { repeat: true });
  assert.equal(s.selection()[0], 'true');
  press('End');
  assert.equal(document.activeElement, s.cell(0, 1));
  press('ArrowDown');
  assert.equal(document.activeElement, s.cell(1, 1));
  press('End', { ctrlKey: true });
  assert.equal(document.activeElement, s.cell(3, 1));
  assert.deepEqual(s.tabStops(), [s.cell(3, 1)]);
  press('Home', { ctrlKey: true });
  assert.equal(document.activeElement, start);
});

test('tracks the focused cell by key and moves focus to the header on an empty page', (t) => {
  const s = setup(t, { sort: null });
  const cell = s.cell(0, 1);
  focus(cell);
  s.render({ sort: sort('quantity') });
  assert.equal(s.cell(2, 1), cell);
  assert.equal(document.activeElement, cell);
  assert.deepEqual(s.tabStops(), [cell]);
  s.render({ rows: [], sort: null });
  const header = s.header(1).querySelector('button');
  assert.deepEqual(s.tabStops(), [header]);
  assert.ok(document.activeElement === header, 'focus moves to the header after removing the focused row');
  press('ArrowLeft');
  assert.equal(document.activeElement, s.header(0).querySelector('button'));
  assert.equal(press(' '), false);
  assert.deepEqual(s.selection(), []);
});

test('moves through embedded controls and leaves their keys and clicks with the control', (t) => {
  const actions = [];
  const s = setup(t, {
    columns: [columns[0], {
      id: 'actions',
      header: 'Actions',
      renderCell: (row, props) => [
        h('button', { ...props, key: 'off', disabled: true }, 'Unavailable'),
        h('a', { ...props, key: 'details', href: '#details' }, 'Details'),
        h('button', { ...props, key: 'save', onClick: () => actions.push(row.id) }, 'Save'),
      ],
    }],
    selectionMode: 'single',
  });
  const cell = s.cell(0, 1);
  focus(cell);
  press('Enter');
  assert.equal(document.activeElement, cell.querySelector('a'));
  assert.equal(press('ArrowLeft'), false);
  assert.equal(press('Tab'), true);
  const save = document.activeElement;
  assert.equal(save.textContent, 'Save');
  click(save);
  assert.deepEqual(actions, ['a']);
  assert.equal(s.selection()[0], 'false');
  press('Escape');
  assert.equal(document.activeElement, cell);
  assert.deepEqual(s.tabStops(), [cell]);
  press('F2');
  assert.equal(document.activeElement, cell.querySelector('a'));
});

test('skips CSS-hidden actions in both directions and leaves Tab alone at the ends', (t) => {
  const s = setup(t, {
    columns: [{
      id: 'actions',
      header: 'Actions',
      renderCell: (_row, props) => h('div', null,
        h('div', { style: { display: 'none' } }, h('button', props, 'Hidden first')),
        h('button', props, 'Open'),
        h('button', { ...props, style: { visibility: 'hidden' } }, 'Hidden middle'),
        h('button', props, 'Save'),
        h('button', { ...props, style: { display: 'none' } }, 'Hidden last'),
      ),
    }],
  });
  const cell = s.cell(0);
  const [, open, , save] = cell.querySelectorAll('button');

  focus(cell);
  assert.equal(press('F2'), true);
  assert.ok(document.activeElement === open, 'Open receives focus');
  assert.equal(press('Tab', { shiftKey: true }), false);
  assert.equal(press('Tab'), true);
  assert.ok(document.activeElement === save, 'Save receives focus');
  assert.equal(press('Tab'), false);
  assert.equal(press('Tab', { shiftKey: true }), true);
  assert.ok(document.activeElement === open, 'Open receives focus');

  press('Escape');
  assert.equal(press('Enter'), true);
  assert.ok(document.activeElement === open, 'Open receives focus');

  press('Escape');
  open.style.display = 'none';
  save.style.visibility = 'hidden';
  assert.equal(press('F2'), false);
  assert.equal(document.activeElement, cell);
  assert.equal(press('Tab'), false);
});

test('restores focus from a removed row action and preserves focus outside the grid', (t) => {
  const s = setup(t, {
    columns: [columns[0], {
      id: 'actions',
      header: 'Actions',
      renderCell: (_row, props) => h('button', props, 'Open'),
    }],
  });
  const outside = document.createElement('button');
  document.body.append(outside);
  t.after(() => outside.remove());

  focus(s.cell(0, 1));
  press('F2');
  assert.equal(document.activeElement, s.cell(0, 1).querySelector('button'));
  s.render({ rows: rows.slice(1) });
  assert.deepEqual(s.tabStops(), [s.header(1)]);
  assert.ok(document.activeElement === s.header(1), 'focus moves from the removed action to the header');

  focus(s.cell(0, 1));
  focus(outside);
  s.render({ rows: [] });
  assert.deepEqual(s.tabStops(), [s.header(1)]);
  assert.equal(document.activeElement, outside);
});

test('restores navigation when a row action is replaced with text in the same cell', (t) => {
  const actionColumn = {
    id: 'actions',
    header: 'Actions',
    renderCell: (_row, props) => h('button', props, 'Open'),
  };
  const s = setup(t, { columns: [columns[0], actionColumn] });
  const cell = s.cell(0, 1);
  const action = cell.querySelector('button');
  const textColumn = { ...actionColumn, renderCell: () => 'Complete' };
  focus(cell);
  press('F2');
  assert.equal(document.activeElement, action);

  s.render({ columns: [columns[0], textColumn] });
  assert.equal(s.cell(0, 1), cell);
  assert.equal(cell.textContent, 'Complete');
  assert.ok(document.activeElement === cell, 'the retained cell regains focus');
  press('ArrowLeft');
  assert.equal(document.activeElement, s.cell(0));

  const outside = document.createElement('button');
  document.body.append(outside);
  t.after(() => outside.remove());
  s.render({ columns: [columns[0], actionColumn] });
  focus(cell);
  press('F2');
  focus(outside);
  s.render({ columns: [columns[0], textColumn] });
  assert.equal(document.activeElement, outside);
});

test('restores navigation when a sort button is removed from the same header', (t) => {
  const s = setup(t);
  const header = s.header(1);
  focus(header.querySelector('button'));

  s.render({ columns: [columns[0], { ...columns[1], sort: undefined }] });
  assert.equal(s.header(1), header);
  assert.equal(header.querySelector('button'), null);
  assert.ok(document.activeElement === header, 'the retained header regains focus');
  press('ArrowDown');
  assert.equal(document.activeElement, s.cell(0, 1));
});
