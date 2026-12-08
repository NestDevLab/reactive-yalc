import type { HTMLAttributes } from 'react';
import { calculateViewportPosition, normalizeViewportPosition } from './viewport-position.js';
import type { ViewportPoint, ViewportPositionOptions } from './viewport-position.js';

type Bindings = Pick<HTMLAttributes<HTMLElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' |
  'onPointerCancel' | 'onLostPointerCapture' | 'onKeyDown' | 'onKeyUp' | 'onBlur' | 'onClickCapture'>;
const distance = (value: number | undefined, fallback: number) =>
  value !== undefined && Number.isFinite(value) ? Math.max(0, value) : fallback;
const arrows: Record<string, ViewportPoint> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
};

// Internal interaction store: the hook subscribes to preview changes, while completion stays controlled.
export function createViewportInteraction(initial: ViewportPositionOptions) {
  let options = initial;
  let preview: ViewportPoint | null = null;
  let gesture: { kind: 'pointer' | 'keyboard'; start: ViewportPoint;
    pointer?: { id: number; x: number; y: number; target: HTMLElement }; } | null = null;
  let suppressClick = false;
  const heldKeys = new Set<string>();
  let suppressKeyboard = false;
  const listeners = new Set<() => void>();
  const emit = () => { for (const listener of listeners) listener(); };
  const setPreview = (point: ViewportPoint | null) => { preview = point; emit(); };
  const release = () => {
    const pointer = gesture?.pointer;
    gesture = null;
    if (pointer) {
      try {
        if (pointer.target.hasPointerCapture(pointer.id)) pointer.target.releasePointerCapture(pointer.id);
      } catch { /* The browser may already have released a detached target. */ }
    }
  };
  const cancel = () => {
    if (heldKeys.size) suppressKeyboard = true;
    release();
    setPreview(null);
  };
  const complete = () => {
    const result = preview;
    const start = gesture?.start;
    release();
    setPreview(null);
    if (result && start && (result.x !== start.x || result.y !== start.y)) options.onComplete?.(result);
  };
  const normalized = (pixel: ViewportPoint, previous: ViewportPoint) => {
    const point = normalizeViewportPosition(pixel, options);
    const min = calculateViewportPosition({ ...options, position: { x: 0, y: 0 } });
    const max = calculateViewportPosition({ ...options, position: { x: 1, y: 1 } });
    // Collapsed travel must not erase the caller's relative placement on that axis.
    return { x: max.x === min.x ? previous.x : point.x, y: max.y === min.y ? previous.y : point.y };
  };
  const movePointer = (event: { pointerId: number; clientX: number; clientY: number }) => {
    const pointer = gesture?.pointer;
    if (!pointer || pointer.id !== event.pointerId) return;
    if (options.locked) { cancel(); return; }
    const dx = event.clientX - pointer.x, dy = event.clientY - pointer.y;
    if (!preview && Math.hypot(dx, dy) <= distance(options.threshold, 6)) return;
    const origin = calculateViewportPosition({ ...options, position: gesture!.start });
    suppressClick = true;
    setPreview(normalized({ x: origin.x + dx, y: origin.y + dy }, gesture!.start));
  };
  const bindings: Bindings = {
    onPointerDown(event) {
      // A fresh primary press ends suppression from the previous gesture, even on a descendant.
      if (!gesture && event.isPrimary && event.button === 0) suppressClick = false;
      if (options.locked || gesture || event.defaultPrevented || !event.isPrimary || event.button !== 0 ||
          event.target !== event.currentTarget) return;
      suppressClick = false;
      gesture = { kind: 'pointer', start: { ...options.position },
        pointer: { id: event.pointerId, x: event.clientX, y: event.clientY, target: event.currentTarget } };
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { cancel(); }
    },
    onPointerMove(event) {
      movePointer(event);
      if (gesture?.pointer?.id === event.pointerId && preview) event.preventDefault();
    },
    onPointerUp(event) {
      if (gesture?.pointer?.id !== event.pointerId) return;
      movePointer(event);
      complete();
    },
    onPointerCancel(event) { if (gesture?.pointer?.id === event.pointerId) cancel(); },
    onLostPointerCapture(event) { if (gesture?.pointer?.id === event.pointerId) cancel(); },
    onKeyDown(event) {
      if (event.key === 'Escape' && gesture) { event.preventDefault(); cancel(); return; }
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
          event.target !== event.currentTarget || gesture?.kind === 'pointer') return;
      const direction = Object.hasOwn(arrows, event.key) ? arrows[event.key] : undefined;
      if (!direction) return;
      event.preventDefault();
      heldKeys.add(event.key);
      // A canceled held sequence cannot become a new gesture through auto-repeat or another key.
      // Orphan repeat events (e.g. after focus returns) also require release and a fresh press.
      if (options.locked || suppressKeyboard || (!gesture && event.repeat)) {
        suppressKeyboard = true;
        return;
      }
      if (!gesture) gesture = { kind: 'keyboard', start: { ...options.position } };
      const current = preview ?? gesture.start;
      const pixel = calculateViewportPosition({ ...options, position: current });
      const step = event.shiftKey ? distance(options.fineKeyboardStep, 1) : distance(options.keyboardStep, 10);
      setPreview(normalized({ x: pixel.x + direction.x * step, y: pixel.y + direction.y * step }, current));
    },
    onKeyUp(event) {
      if (!Object.hasOwn(arrows, event.key)) return;
      heldKeys.delete(event.key);
      if (suppressKeyboard) {
        event.preventDefault();
        if (!heldKeys.size) suppressKeyboard = false;
        return;
      }
      if (gesture?.kind === 'keyboard') { event.preventDefault(); complete(); }
    },
    onBlur() {
      if (gesture?.kind === 'keyboard') complete(); else if (gesture) cancel();
      // Releases may occur outside this handle. A later repeat cannot start a gesture by itself.
      heldKeys.clear();
      suppressKeyboard = false;
    },
    onClickCapture(event) {
      if (suppressClick && event.detail !== 0) {
        suppressClick = false;
        event.preventDefault();
        event.stopPropagation();
      }
    },
  };
  return {
    bindings, cancel,
    configure(next: ViewportPositionOptions) { options = next; if (next.locked && (gesture || heldKeys.size)) cancel(); },
    getSnapshot: () => preview,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
