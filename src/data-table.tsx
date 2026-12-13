import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode, TableHTMLAttributes } from 'react';

export type DataTableKey = string | number;

export type DataTableSort = {
  columnId: string;
  direction: 'ascending' | 'descending';
};

type SortValue = string | number | null | undefined;

type CellActionProps = {
  tabIndex: -1;
  'data-ryl-table-action': '';
};

const actionProps: CellActionProps = { tabIndex: -1, 'data-ryl-table-action': '' };
const enabledAction = '[data-ryl-table-action]:not(:disabled, [aria-disabled="true"], [hidden], [hidden] *, [inert], [inert] *)';

export type DataTableColumn<Row> = {
  /** Stable, unique column identifier. */
  id: string;
  header: ReactNode;
  /** Spread the second argument on each focusable control rendered inside a cell. */
  renderCell: (row: Row, actionProps: CellActionProps) => ReactNode;
  /** true exposes a sortable header and leaves row ordering to the caller. */
  sort?: true | { value: (row: Row) => SortValue } | { compare: (left: Row, right: Row) => number };
};

export type DataTableProps<Row, Key extends DataTableKey = DataTableKey> =
  Omit<TableHTMLAttributes<HTMLTableElement>, 'children' | 'onSelect' | 'role' | 'tabIndex'> & {
    label: string;
    rows: readonly Row[];
    columns: readonly DataTableColumn<Row>[];
    /** Return a stable, unique key for each row. */
    rowKey: (row: Row) => Key;
    /** Pass null to control the table with no active sort. */
    sort?: DataTableSort | null;
    defaultSort?: DataTableSort | null;
    onSort?: (sort: DataTableSort | null) => void;
    selectionMode?: 'none' | 'single' | 'multiple';
    selectedKeys?: readonly Key[];
    defaultSelectedKeys?: readonly Key[];
    onSelectionChange?: (keys: Key[]) => void;
  };

function compareValues(left: SortValue, right: SortValue): number {
  const leftMissing = left == null || Number.isNaN(left);
  const rightMissing = right == null || Number.isNaN(right);
  if (leftMissing || rightMissing) return Number(leftMissing) - Number(rightMissing);
  if (typeof left !== typeof right) return typeof left === 'number' ? -1 : 1;
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

function orderRows<Row>(
  rows: readonly Row[],
  sorting: DataTableColumn<Row>['sort'],
  direction: DataTableSort['direction'] | undefined,
): readonly Row[] {
  if (!sorting || sorting === true || !direction) return rows;
  const compare = 'compare' in sorting
    ? sorting.compare
    : (left: Row, right: Row) => compareValues(sorting.value(left), sorting.value(right));
  return [...rows].sort(direction === 'ascending' ? compare : (left, right) => -compare(left, right));
}

function navigationTarget(cell: HTMLTableCellElement): HTMLElement {
  return cell.querySelector<HTMLButtonElement>(':scope > [data-ryl-table-sort]') ?? cell;
}

function isUnavailable(element: Element): boolean {
  if (!element.isConnected || element.matches(':disabled, [aria-disabled="true"]')
    || element.closest('[hidden], [inert]')) return true;

  if (element.checkVisibility) return !element.checkVisibility({ visibilityProperty: true });

  const view = element.ownerDocument.defaultView;
  if (!view) return false;
  const { visibility } = view.getComputedStyle(element);
  if (visibility === 'hidden' || visibility === 'collapse') return true;
  for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
    if (view.getComputedStyle(ancestor).display === 'none') return true;
  }
  return false;
}

function focusCell(cell: HTMLTableCellElement): boolean {
  const target = navigationTarget(cell);
  if (isUnavailable(target)) return false;
  target.focus({ preventScroll: true });
  if (!target.matches(':focus')) return false;
  target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  return true;
}

function focusNearestCell(table: HTMLTableElement, cell: HTMLTableCellElement) {
  if (focusCell(cell)) return;

  const row = cell.parentElement as HTMLTableRowElement;
  const distance = (candidate: HTMLTableCellElement) =>
    Math.abs((candidate.parentElement as HTMLTableRowElement).rowIndex - row.rowIndex)
    + Math.abs(candidate.cellIndex - cell.cellIndex);
  const candidates = Array.from(table.rows).flatMap((row) => Array.from(row.cells))
    .filter((candidate) => candidate !== cell);
  candidates.sort((left, right) => distance(left) - distance(right)).some(focusCell);
}

function focusAction(action: HTMLElement): boolean {
  if (isUnavailable(action)) return false;
  action.focus();
  return action.matches(':focus');
}

function handleCellKeys(event: KeyboardEvent<HTMLTableCellElement>, select?: () => void) {
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.metaKey) return;

  const cell = event.currentTarget;
  const target = navigationTarget(cell);

  if (event.target !== target) {
    if (event.key === 'Escape') {
      event.preventDefault();
      focusCell(cell);
    } else if (event.key === 'Tab') {
      const actions = Array.from(cell.querySelectorAll<HTMLElement>(enabledAction));
      const index = actions.findIndex((action) => action === event.target);
      if (index >= 0) {
        const remaining = event.shiftKey ? actions.slice(0, index).reverse() : actions.slice(index + 1);
        if (remaining.some(focusAction)) event.preventDefault();
      }
    }
    return;
  }

  if (event.ctrlKey && event.key !== 'Home' && event.key !== 'End') return;
  if ((event.key === 'Enter' || event.key === 'F2') && cell.tagName === 'TD') {
    const actions = Array.from(cell.querySelectorAll<HTMLElement>(enabledAction));
    if (actions.some(focusAction)) event.preventDefault();
    return;
  }
  if (event.key === ' ' && select) {
    event.preventDefault();
    if (!event.repeat) select();
    return;
  }

  const row = cell.parentElement as HTMLTableRowElement;
  const table = row.closest('table')!;
  let rowIndex = row.rowIndex;
  let columnIndex = cell.cellIndex;

  switch (event.key) {
    case 'ArrowUp':
      rowIndex--;
      break;
    case 'ArrowDown':
      rowIndex++;
      break;
    case 'ArrowLeft':
    case 'ArrowRight': {
      const rtl = cell.ownerDocument.defaultView?.getComputedStyle(cell).direction === 'rtl';
      columnIndex += (event.key === 'ArrowRight') !== rtl ? 1 : -1;
      break;
    }
    case 'Home':
      columnIndex = 0;
      if (event.ctrlKey) rowIndex = 0;
      break;
    case 'End':
      columnIndex = row.cells.length - 1;
      if (event.ctrlKey) rowIndex = table.rows.length - 1;
      break;
    default:
      return;
  }

  event.preventDefault();
  const next = table.rows[rowIndex]?.cells[columnIndex];
  if (next) focusCell(next);
}

/** A keyboard-navigable table with optional sorting and row selection. */
export function DataTable<Row, Key extends DataTableKey = DataTableKey>({
  label,
  rows,
  columns,
  rowKey,
  sort: controlledSort,
  defaultSort = null,
  onSort,
  selectionMode = 'none',
  selectedKeys: controlledKeys,
  defaultSelectedKeys = [],
  onSelectionChange,
  className,
  ...props
}: DataTableProps<Row, Key>) {
  const [sortState, setSort] = useState(defaultSort);
  const [selectionState, setSelection] = useState(defaultSelectedKeys);
  const [focus, setFocus] = useState<{ key: Key | null; columnId: string }>();
  const tableRef = useRef<HTMLTableElement>(null);
  const tabStopCell = useRef<HTMLTableCellElement>(null);
  const focusedElement = useRef<{ element: HTMLElement; hadTabIndex: boolean }>(null);
  const restoreFocus = useCallback(() => {
    const table = tableRef.current;
    const previous = focusedElement.current;
    if (!table || !previous) return;

    const { element, hadTabIndex } = previous;
    const { activeElement, body } = table.ownerDocument;
    if (activeElement !== element && activeElement !== body) {
      focusedElement.current = null;
      return;
    }

    // Some browsers can still report an invalidated control as active during the update.
    const lostTabIndex = hadTabIndex && !element.hasAttribute('tabindex')
      && (activeElement !== element || element.tabIndex < 0);
    if (table.contains(element) && !lostTabIndex && !isUnavailable(element)) return;

    focusedElement.current = null;
    if (tabStopCell.current) focusNearestCell(table, tabStopCell.current);
  }, []);

  useLayoutEffect(restoreFocus);
  useLayoutEffect(() => {
    const table = tableRef.current;
    const view = table?.ownerDocument.defaultView;
    if (!table || !view) return;
    // Cell content can change its focusability independently of the table's render.
    const observer = new view.MutationObserver(restoreFocus);
    observer.observe(table, { attributes: true, childList: true, subtree: true });
    return () => observer.disconnect();
  }, [restoreFocus]);

  const sort = controlledSort === undefined ? sortState : controlledSort;
  const sortedColumn = columns.find((column) => column.id === sort?.columnId && column.sort);
  const orderedRows = useMemo(
    () => orderRows(rows, sortedColumn?.sort, sort?.direction),
    [rows, sortedColumn?.sort, sort?.direction],
  );
  const keyedRows = orderedRows.map((row) => ({ row, key: rowKey(row) }));
  const selectable = selectionMode !== 'none';
  const keys = controlledKeys ?? selectionState;
  const selected = new Set(selectionMode === 'single' ? keys.slice(0, 1) : keys);
  const focusedColumn = columns.find((column) => column.id === focus?.columnId)?.id ?? columns[0]?.id;
  const focusedKey = keyedRows.find(({ key }) => key === focus?.key)?.key ?? null;

  function changeSort(columnId: string) {
    const direction = sortedColumn?.id === columnId ? sort?.direction : undefined;
    const next = direction === 'descending'
      ? null
      : { columnId, direction: direction === 'ascending' ? 'descending' : 'ascending' } satisfies DataTableSort;
    if (controlledSort === undefined) setSort(next);
    onSort?.(next);
  }

  function toggleSelection(key: Key) {
    const next = selected.has(key)
      ? [...selected].filter((selectedKey) => selectedKey !== key)
      : selectionMode === 'single' ? [key] : [...selected, key];
    if (controlledKeys === undefined) setSelection(next);
    onSelectionChange?.(next);
  }

  const grid = (
    <table
      {...props}
      ref={tableRef}
      role="grid"
      aria-label={label}
      aria-multiselectable={selectionMode === 'multiple' ? true : undefined}
      className={['ryl-data-table', className].filter(Boolean).join(' ')}
    >
      <thead>
        <tr>
          {columns.map((column) => {
            const tabIndex = focusedKey === null && focusedColumn === column.id ? 0 : -1;
            const direction = column === sortedColumn ? sort?.direction : undefined;
            return (
              <th
                key={column.id}
                scope="col"
                ref={tabIndex === 0 ? tabStopCell : undefined}
                aria-sort={direction}
                tabIndex={column.sort ? undefined : tabIndex}
                onFocus={() => setFocus({ key: null, columnId: column.id })}
                onKeyDown={(event) => handleCellKeys(event)}
              >
                {column.sort ? (
                  <button
                    className="ryl-data-table-sort"
                    data-ryl-table-sort=""
                    type="button"
                    tabIndex={tabIndex}
                    onClick={() => changeSort(column.id)}
                  >
                    {column.header}
                    <span aria-hidden="true">{direction === 'ascending' ? '↑' : direction === 'descending' ? '↓' : '↕'}</span>
                  </button>
                ) : column.header}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {keyedRows.map(({ row, key }) => {
          const select = selectable ? () => toggleSelection(key) : undefined;
          return (
            <tr key={`${typeof key}:${key}`} aria-selected={selectable ? selected.has(key) : undefined}>
              {columns.map((column) => {
                const tabIndex = focusedKey === key && focusedColumn === column.id ? 0 : -1;
                return (
                  <td
                    key={column.id}
                    ref={tabIndex === 0 ? tabStopCell : undefined}
                    tabIndex={tabIndex}
                    onFocus={() => setFocus({ key, columnId: column.id })}
                    onKeyDown={(event) => handleCellKeys(event, select)}
                    onClick={select && ((event) => {
                      const target = event.target as Element;
                      if (event.defaultPrevented || target.closest(
                        '[data-ryl-table-action], a, button, input, label, select, textarea, summary, [contenteditable]',
                      )) return;
                      event.currentTarget.focus();
                      select();
                    })}
                  >
                    {column.renderCell(row, actionProps)}
                  </td>
                );
              })}
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <div
      className="ryl-data-table-scroll"
      onFocusCapture={(event) => {
        const element = event.target;
        if (tableRef.current?.contains(element)) {
          focusedElement.current = { element, hadTabIndex: element.hasAttribute('tabindex') };
        }
      }}
      onBlurCapture={(event) => {
        const previous = focusedElement.current;
        if (event.relatedTarget) {
          focusedElement.current = null;
          return;
        }

        // A browser can emit blur before it detaches or disables the focused control.
        queueMicrotask(() => {
          if (focusedElement.current !== previous) return;
          restoreFocus();
          if (focusedElement.current === previous) focusedElement.current = null;
        });
      }}
    >
      {grid}
    </div>
  );
}
