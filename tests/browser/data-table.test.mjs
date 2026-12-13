import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('contains wide tables at 320px and scrolls the last column into view from the keyboard', async (t) => {
  const bundle = await build({
    bundle: true,
    write: false,
    stdin: {
      resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
      contents: `
        import { createElement as h, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { DataTable } from './dist/index.js';

        function ItemAction({ actionProps }) {
          const [complete, setComplete] = useState(false);
          if (complete) return 'Complete';
          return h('button', {
            ...actionProps,
            style: { whiteSpace: 'nowrap' },
            onClick: () => setComplete(true),
          }, 'View item details');
        }

        const columns = [
          { id: 'name', header: 'Item name', sort: true, renderCell: () => 'Paper' },
          { id: 'quantity', header: 'Quantity remaining', sort: true, renderCell: () => 12 },
          { id: 'status', header: 'Status', renderCell: () => 'Available' },
          { id: 'owner', header: 'Owner', renderCell: () => 'Warehouse' },
          { id: 'updated', header: 'Last updated', sort: true, renderCell: () => '2026-01-01' },
          {
            id: 'actions',
            header: 'Actions',
            renderCell: (_row, actionProps) => h(ItemAction, { actionProps }),
          },
        ];

        createRoot(document.querySelector('main')).render(h(DataTable, {
          label: 'Inventory', rows: [{ id: 'a' }], columns, rowKey: (row) => row.id,
        }));
      `,
    },
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 480 } });
  await page.setContent('<!doctype html><main></main>');
  await page.addStyleTag({ path: fileURLToPath(new URL('../../dist/styles.css', import.meta.url)) });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });

  const grid = page.getByRole('grid', { name: 'Inventory' });
  await grid.waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);

  await page.keyboard.press('Tab');
  const firstHeader = grid.getByRole('button', { name: 'Item name' });
  assert.equal(await firstHeader.evaluate((button) => document.activeElement === button), true);
  await page.keyboard.press('Control+End');
  const lastCell = grid.getByRole('gridcell').last();
  assert.equal(await lastCell.evaluate((cell) => document.activeElement === cell), true);
  const bounds = await lastCell.evaluate((cell) => {
    const scroller = cell.closest('table').parentElement;
    const visibleArea = scroller.getBoundingClientRect();
    const cellBounds = cell.getBoundingClientRect();
    return {
      scrollWidth: scroller.scrollWidth,
      clientWidth: scroller.clientWidth,
      scrollLeft: scroller.scrollLeft,
      visibleLeft: visibleArea.left,
      visibleRight: visibleArea.right,
      cellLeft: cellBounds.left,
      cellRight: cellBounds.right,
    };
  });
  assert.ok(bounds.scrollWidth > bounds.clientWidth, 'the table overflows its own container');
  assert.ok(bounds.scrollLeft > 0, 'keyboard navigation scrolls the table container');
  assert.ok(
    bounds.cellLeft >= bounds.visibleLeft && bounds.cellRight <= bounds.visibleRight + 1,
    `the last cell is visible inside the container: ${JSON.stringify(bounds)}`,
  );

  await page.keyboard.press('F2');
  const action = lastCell.getByRole('button', { name: 'View item details' });
  assert.equal(await action.evaluate((button) => document.activeElement === button), true);
  assert.equal(await page.evaluate(() => window.scrollX), 0);

  await page.keyboard.press('Enter');
  await lastCell.getByText('Complete').waitFor();
  assert.equal(await lastCell.evaluate((cell) => document.activeElement === cell), true);
  await page.keyboard.press('ArrowLeft');
  const previousCell = grid.getByRole('gridcell', { name: '2026-01-01' });
  assert.equal(await previousCell.evaluate((cell) => document.activeElement === cell), true);
});

test('recovers focus when grid updates invalidate the focused element', async (t) => {
  const bundle = await build({
    bundle: true,
    write: false,
    stdin: {
      resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
      contents: `
        import { createElement as h, useState } from 'react';
        import { flushSync } from 'react-dom';
        import { createRoot } from 'react-dom/client';
        import { DataTable } from './dist/index.js';

        function ItemAction({ actionProps }) {
          const [state, setState] = useState('enabled');
          window.updateAction = (next) => flushSync(() => setState(next));
          if (state === 'removed') return 'Complete';
          const control = state === 'replaced'
            ? h('a', { ...actionProps, href: '#details' }, 'Details')
            : h('button', { ...actionProps, disabled: state === 'disabled' }, 'Open');
          return h('details', {
            open: state !== 'collapsed',
            hidden: state === 'hidden',
            inert: state === 'inert',
            style: { visibility: state === 'invisible' ? 'hidden' : undefined },
          }, h('summary', { tabIndex: -1 }, 'Options'), control);
        }

        const root = createRoot(document.querySelector('main'));
        window.updateGrid = (state) => flushSync(() => root.render(h(DataTable, {
          label: 'Inventory',
          rows: state === 'no rows' ? [] : [{ id: 'a' }],
          columns: [
            { id: 'item', header: 'Item', sort: state === 'sortable' ? true : undefined,
              renderCell: () => 'Paper' },
            { id: 'actions', header: 'Actions',
              renderCell: (_, actionProps) => h(ItemAction, { actionProps }) },
          ],
          rowKey: (row) => row.id,
        })));
        window.updateGrid();
      `,
    },
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const cases = [
    { name: 'enabling sorting on a focused header', start: 'header', change: 'sortable',
      target: 'sort button', key: 'ArrowDown', next: 'item' },
    { name: 'removing sorting from a focused header', start: 'sort button', change: 'plain',
      target: 'header', key: 'ArrowDown', next: 'item' },
    ...['disabled', 'hidden', 'invisible', 'inert', 'collapsed', 'removed', 'replaced'].map((change) => ({
      name: `cell action becomes ${change}`, start: 'action', change,
      target: 'cell', key: 'ArrowLeft', next: 'item',
    })),
    { name: 'removing the focused row', start: 'action', change: 'no rows',
      target: 'actions header', key: 'ArrowLeft', next: 'header' },
    { name: 'hiding the focused cell', start: 'cell', change: 'hide cell',
      target: 'actions header', key: 'ArrowLeft', next: 'header' },
    { name: 'a focused action stays usable', start: 'action', change: 'enabled', target: 'action' },
    { name: 'focus has moved outside', start: 'outside', change: 'disabled', target: 'outside' },
    { name: 'focus was explicitly cleared', start: 'blur', change: 'disabled', target: 'body' },
  ];

  for (const width of [1280, 320]) {
    for (const { name, start, change, target, key, next } of cases) {
      await t.test(`${width}px: ${name}`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 480 } });
        try {
          await page.setContent('<!doctype html><main></main><button>Outside</button>');
          await page.addScriptTag({ content: bundle.outputFiles[0].text });

          const grid = page.getByRole('grid', { name: 'Inventory' });
          const targets = {
            'header': grid.getByRole('columnheader', { name: 'Item' }),
            'sort button': grid.getByRole('button', { name: 'Item' }),
            'actions header': grid.getByRole('columnheader', { name: 'Actions' }),
            'item': grid.getByRole('gridcell', { name: 'Paper' }),
            'cell': grid.getByRole('gridcell').nth(1),
            'action': grid.getByRole('button', { name: 'Open' }),
            'outside': page.getByRole('button', { name: 'Outside' }),
            'body': page.locator('body'),
          };
          const expectFocus = async (target) => {
            assert.equal(
              await targets[target].evaluate((element) => document.activeElement === element),
              true,
              `focus is on ${target}`,
            );
          };

          if (start === 'sort button') await page.evaluate(() => window.updateGrid('sortable'));
          if (start === 'header' || start === 'sort button') {
            await targets[start].focus();
            await expectFocus(start);
          } else {
            await targets.cell.focus();
            if (start !== 'cell') {
              await page.keyboard.press('F2');
              await expectFocus('action');
            }
            if (start === 'outside') await targets.outside.focus();
            if (start === 'blur') await targets.action.evaluate((action) => action.blur());
          }

          const retained = change === 'sortable' ? await targets.header.elementHandle()
            : change === 'disabled' ? await targets.action.elementHandle() : null;
          if (['sortable', 'plain', 'no rows'].includes(change)) {
            await page.evaluate((change) => window.updateGrid(change), change);
          } else if (change === 'hide cell') {
            await targets.cell.evaluate((cell) => { cell.style.display = 'none'; });
          } else {
            await page.evaluate((change) => window.updateAction(change), change);
          }

          if (retained) assert.equal(await retained.evaluate((element) => element.isConnected), true);
          if (change === 'disabled') assert.equal(await targets.action.isDisabled(), true);
          await expectFocus(target);
          if (key) {
            assert.equal(await targets[target].getAttribute('tabindex'), '0');
            await page.keyboard.press(key);
            await expectFocus(next);
          }
        } finally {
          await page.close();
        }
      });
    }
  }
});
