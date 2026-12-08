import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { createViewportInteraction } from './viewport-interaction.js';

export interface ViewportPoint { x: number; y: number }
export interface ViewportSize { width: number; height: number }
export interface ViewportInsets { top?: number; right?: number; bottom?: number; left?: number }

export interface ViewportPositionOptions {
  /** Controlled coordinates in [0, 1] over the available travel on each axis. */
  position: ViewportPoint;
  viewport: ViewportSize;
  size: ViewportSize;
  insets?: ViewportInsets;
  locked?: boolean;
  /** Movement must exceed this CSS pixel distance; defaults to 6. */
  threshold?: number;
  keyboardStep?: number;
  fineKeyboardStep?: number;
  /** One normalized position per completed gesture; never called on cancel or resize. */
  onComplete?: (position: ViewportPoint) => void;
}

const finite = (value: number, fallback = 0) => Number.isFinite(value) ? value : fallback;
const nonnegative = (value: number) => Math.max(0, finite(value));
const unit = (value: number) => Math.min(1, Math.max(0, finite(value)));

function axis(viewport: number, size: number, start = 0, end = 0) {
  const extent = nonnegative(viewport);
  const minimum = Math.min(extent, nonnegative(start));
  // Oversized content is pinned to the leading inset; overflow is unavoidable.
  const travel = Math.max(0, extent - minimum - nonnegative(end) - nonnegative(size));
  return { minimum, travel };
}

function bounds({ viewport, size, insets = {} }: Omit<ViewportPositionOptions, 'position'>) {
  return {
    x: axis(viewport.width, size.width, insets.left, insets.right),
    y: axis(viewport.height, size.height, insets.top, insets.bottom),
  };
}

/** Resolve a top-left position in viewport-local CSS pixels. */
export function calculateViewportPosition(options: ViewportPositionOptions): ViewportPoint {
  const { x, y } = bounds(options);
  return {
    x: x.minimum + unit(options.position.x) * x.travel,
    y: y.minimum + unit(options.position.y) * y.travel,
  };
}

/** Clamp a pixel position and convert it to normalized available travel. */
export function normalizeViewportPosition(
  point: ViewportPoint,
  options: Omit<ViewportPositionOptions, 'position'>,
): ViewportPoint {
  const { x, y } = bounds(options);
  return {
    x: x.travel ? unit((finite(point.x) - x.minimum) / x.travel) : 0,
    y: y.travel ? unit((finite(point.y) - y.minimum) / y.travel) : 0,
  };
}

/** Headless controlled positioning with optional pointer and keyboard gesture bindings. */
export function useViewportPosition(options: ViewportPositionOptions) {
  const { viewport, size, insets } = options;
  const [interaction] = useState(() => createViewportInteraction(options));
  const preview = useSyncExternalStore(interaction.subscribe, interaction.getSnapshot, () => null);
  useLayoutEffect(() => interaction.configure(options));
  useEffect(() => () => interaction.cancel(), [interaction]);
  const toNormalizedPosition = useCallback(
    (point: ViewportPoint) => normalizeViewportPosition(point, {
      viewport: { width: viewport.width, height: viewport.height },
      size: { width: size.width, height: size.height },
      insets: { top: insets?.top, right: insets?.right, bottom: insets?.bottom, left: insets?.left },
    }),
    [viewport.width, viewport.height, size.width, size.height,
      insets?.top, insets?.right, insets?.bottom, insets?.left],
  );
  const normalized = options.locked ? options.position : preview ?? options.position;
  return {
    position: calculateViewportPosition({ ...options, position: normalized }),
    toNormalizedPosition,
    bindings: interaction.bindings,
    moving: !options.locked && preview !== null,
    cancel: interaction.cancel,
  };
}
