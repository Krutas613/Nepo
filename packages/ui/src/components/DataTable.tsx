import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useElementSize } from './useElementSize.js';
import { computeWindow } from './virtual.js';

export interface Column<T> {
  key: string;
  header: ReactNode;
  /** CSS grid track, e.g. `120px`, `1fr`, `minmax(160px, 2fr)`. Default `1fr`. */
  width?: string;
  align?: 'left' | 'right' | 'center';
  render: (row: T, index: number) => ReactNode;
}

export interface DataTableProps<T> {
  rows: readonly T[];
  columns: readonly Column<T>[];
  rowKey: (row: T, index: number) => string;
  /** Row height in px; every row has the same height (that is what makes windowing O(1)). */
  rowHeight?: number;
  /** Fixed height in px. Omit to fill the parent (parent must be a sized flex/grid item). */
  height?: number;
  /** Show the last row first without copying the array. */
  reverse?: boolean;
  onRowClick?: (row: T, index: number) => void;
  selectedKey?: string | null;
  rowClassName?: (row: T) => string | undefined;
  empty?: ReactNode;
  'aria-label'?: string;
}

const OVERSCAN = 8;
const FALLBACK_VIEWPORT = 480;

/** What a key does on the focused row at view position `index` of `count`. */
export function rowKeyAction(key: string, index: number, count: number): 'select' | number | null {
  if (key === 'Enter' || key === ' ') return 'select';
  if (key === 'ArrowDown') return Math.min(count - 1, index + 1);
  if (key === 'ArrowUp') return Math.max(0, index - 1);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/**
 * Virtualized table: only rows intersecting the viewport (plus overscan) are in the DOM, so
 * 100k rows cost the same as 30. Fixed row height, CSS-grid columns shared by header and rows.
 *
 * With `onRowClick` it is a grid of selectable rows: one row is in the tab order, arrows, Home and
 * End move between rows, Enter and Space select.
 */
export function DataTable<T>(props: DataTableProps<T>): ReactElement {
  const { rows, columns, rowKey, rowHeight = 28, height, reverse = false, empty } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const size = useElementSize(scroller, { width: 0, height: height ?? FALLBACK_VIEWPORT });
  const viewport = size.height > 0 ? size.height : (height ?? FALLBACK_VIEWPORT);
  const count = rows.length;
  const win = computeWindow({
    scrollTop,
    viewportHeight: viewport,
    rowHeight,
    count,
    overscan: OVERSCAN,
  });

  const selectable = props.onRowClick !== undefined;
  // The row the keyboard is on, by key, so it follows its row when rows are added.
  const [cursor, setCursor] = useState<string | null>(null);
  const focusPending = useRef(false);
  const keyAt = (i: number): string | null => {
    const dataIndex = reverse ? count - 1 - i : i;
    const row = rows[dataIndex];
    return row === undefined ? null : rowKey(row, dataIndex);
  };
  // The single tab stop: the keyboard's row, else the selected one, else the first in view.
  let tabStop: string | null = null;
  if (selectable) {
    const rendered = new Set<string | null>();
    for (let i = win.start; i < win.end; i++) rendered.add(keyAt(i));
    tabStop =
      [cursor, props.selectedKey ?? null].find((k) => k !== null && rendered.has(k)) ?? null;
    tabStop ??= keyAt(Math.max(0, Math.min(count - 1, Math.ceil(scrollTop / rowHeight))));
  }

  useLayoutEffect(() => {
    if (!focusPending.current) return;
    const target = scroller.current?.querySelector<HTMLElement>('[role="row"][tabindex="0"]');
    if (target === null || target === undefined) return;
    focusPending.current = false;
    target.focus({ preventScroll: true });
  });

  /** Scrolls view position `i` into sight and gives it focus once it is rendered. */
  const moveTo = (i: number): void => {
    const element = scroller.current;
    if (element !== null) {
      const top = i * rowHeight;
      if (top < element.scrollTop) element.scrollTop = top;
      else if (top + rowHeight > element.scrollTop + element.clientHeight) {
        element.scrollTop = top + rowHeight - element.clientHeight;
      }
      setScrollTop(element.scrollTop);
    }
    focusPending.current = true;
    setCursor(keyAt(i));
  };

  const onRowKeyDown = (e: KeyboardEvent, i: number, row: T, dataIndex: number): void => {
    if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return;
    const action = rowKeyAction(e.key, i, count);
    if (action === null) return;
    e.preventDefault();
    if (action !== 'select') moveTo(action);
    else if (!e.repeat) props.onRowClick?.(row, dataIndex);
  };

  const template = columns.map((c) => c.width ?? '1fr').join(' ');
  const gridStyle: CSSProperties = { gridTemplateColumns: template };
  const rowStyle: CSSProperties = { ...gridStyle, height: rowHeight };

  const visible: ReactElement[] = [];
  for (let i = win.start; i < win.end; i++) {
    const dataIndex = reverse ? count - 1 - i : i;
    const row = rows[dataIndex];
    if (row === undefined) continue;
    const key = rowKey(row, dataIndex);
    const cls = [
      'dt-row',
      props.onRowClick !== undefined ? 'clickable' : '',
      props.selectedKey === key ? 'selected' : '',
      props.rowClassName?.(row) ?? '',
    ]
      .filter(Boolean)
      .join(' ');
    visible.push(
      <div
        key={key}
        role="row"
        aria-rowindex={i + 2}
        aria-selected={selectable ? props.selectedKey === key : undefined}
        tabIndex={selectable ? (key === tabStop ? 0 : -1) : undefined}
        onFocus={
          selectable
            ? () => {
                setCursor(key);
              }
            : undefined
        }
        onKeyDown={
          selectable
            ? (e) => {
                onRowKeyDown(e, i, row, dataIndex);
              }
            : undefined
        }
        className={cls}
        style={rowStyle}
        onClick={
          props.onRowClick !== undefined
            ? () => {
                props.onRowClick?.(row, dataIndex);
              }
            : undefined
        }
      >
        {columns.map((c) => (
          <div
            key={c.key}
            role={selectable ? 'gridcell' : 'cell'}
            className={`dt-cell align-${c.align ?? 'left'}`}
          >
            {c.render(row, dataIndex)}
          </div>
        ))}
      </div>,
    );
  }

  return (
    <div
      className="dt"
      role={selectable ? 'grid' : 'table'}
      aria-label={props['aria-label']}
      aria-rowcount={count + 1}
      style={height !== undefined ? { height } : undefined}
    >
      <div className="dt-head" role="row" style={gridStyle}>
        {columns.map((c) => (
          <div key={c.key} role="columnheader" className={`dt-cell align-${c.align ?? 'left'}`}>
            {c.header}
          </div>
        ))}
      </div>
      <div
        ref={scroller}
        className="dt-scroll"
        onScroll={(e) => {
          setScrollTop(e.currentTarget.scrollTop);
        }}
      >
        {count === 0 ? (
          <div className="dt-empty">{empty ?? 'Nothing to show.'}</div>
        ) : (
          <div className="dt-sizer" style={{ height: win.totalHeight }}>
            <div className="dt-window" style={{ transform: `translateY(${String(win.offset)}px)` }}>
              {visible}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
