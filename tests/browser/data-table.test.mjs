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
