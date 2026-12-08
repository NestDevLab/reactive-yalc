import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { calculateViewportPosition, normalizeViewportPosition, useViewportPosition } from '../dist/index.js';

const geometry = {
  viewport: { width: 390, height: 844 }, size: { width: 120, height: 68 },
  insets: { top: 14, right: 12, bottom: 34, left: 10 },
};
const at = (x, y, overrides = {}) => calculateViewportPosition({ ...geometry, ...overrides, position: { x, y } });

test('all corners keep the full element within asymmetric insets', () => {
  assert.deepEqual(at(0, 0), { x: 10, y: 14 });
  assert.deepEqual(at(1, 0), { x: 258, y: 14 });
  assert.deepEqual(at(0, 1), { x: 10, y: 742 });
  assert.deepEqual(at(1, 1), { x: 258, y: 742 });
  assert.deepEqual(at(0.5, 0.5), { x: 134, y: 378 });
});

test('resizing viewport and content preserves normalized intent', () => {
  const small = { viewport: { width: 320, height: 600 }, size: { width: 120, height: 98 } };
  assert.deepEqual(at(1, 1, small), { x: 188, y: 468 });
  assert.deepEqual(at(1, 1), { x: 258, y: 742 });
});

test('pixel conversion round trips fractional positions and clamps drags', () => {
  const position = { x: 0.25, y: 0.75 };
  const pixel = calculateViewportPosition({ ...geometry, position });
  assert.deepEqual(normalizeViewportPosition(pixel, geometry), position);
  assert.deepEqual(normalizeViewportPosition({ x: -100, y: 9999 }, geometry), { x: 0, y: 1 });
});

test('zero travel and oversized content pin to the leading inset', () => {
  const options = { ...geometry, size: { width: 1000, height: 1000 } };
  assert.deepEqual(at(1, 1, options), { x: 10, y: 14 });
  assert.deepEqual(normalizeViewportPosition({ x: 50, y: 50 }, options), { x: 0, y: 0 });
  assert.deepEqual(at(1, 1, { size: { width: 368, height: 796 } }), { x: 10, y: 14 });
});

test('omitted insets, invalid numbers and negative extents have finite deterministic fallbacks', () => {
  assert.deepEqual(at(-1, 2, { insets: undefined }), { x: 0, y: 776 });
  assert.deepEqual(at(NaN, Infinity), { x: 10, y: 14 });
  assert.deepEqual(at(1, 1, { viewport: { width: NaN, height: -10 } }), { x: 0, y: 0 });
  assert.deepEqual(at(1, 1, { size: { width: -1, height: Infinity }, insets: { left: -1, top: NaN } }), { x: 390, y: 844 });
  assert.deepEqual(at(1, 1, { insets: { left: 900, top: 900 } }), { x: 390, y: 844 });
  assert.deepEqual(normalizeViewportPosition({ x: Infinity, y: NaN }, geometry), { x: 0, y: 0 });
});

test('headless hook renders without browser globals and consumes current controlled measurements', () => {
  function Probe(props) {
    const result = useViewportPosition(props);
    const back = result.toNormalizedPosition({ x: 134, y: 378 });
    return createElement('output', null, JSON.stringify({ ...result.position, back }));
  }
  assert.equal(typeof window, 'undefined');
  assert.equal(renderToStaticMarkup(createElement(Probe, { ...geometry, position: { x: 1, y: 1 } })),
    '<output>{&quot;x&quot;:258,&quot;y&quot;:742,&quot;back&quot;:{&quot;x&quot;:0.5,&quot;y&quot;:0.5}}</output>');
  assert.match(renderToStaticMarkup(createElement(Probe, {
    ...geometry, viewport: { width: 320, height: 600 }, position: { x: 0, y: 0 },
  })), /&quot;x&quot;:10,&quot;y&quot;:14/);
});
