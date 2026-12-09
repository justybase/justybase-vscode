import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { encode } from '@msgpack/msgpack';
import { DataGrid, processDataGridRows } from '../packages/ui-react/src/dataGrid';
import type { DataGridColumn, DataGridViewState, GridScrollPosition } from '../packages/ui-react/src/dataGrid';
import { mountSharedResultPanel } from '../media/resultPanel/sharedView';
import '../packages/ui-react/src/resultGrid.css';

type HarnessRow = readonly unknown[];

interface SharedGridMeasurement {
  readonly durationMs: number;
  readonly rowCount: number;
  readonly firstRowId: number | null;
  readonly firstVisibleText: string;
  readonly renderedRowCount: number;
  readonly scrollTop: number;
  readonly scrollLeft: number;
  readonly anchorRow: number;
}

interface SharedGridWindowMeasurement {
  readonly durationMs: number;
  readonly requestCount: number;
  readonly windowStart: number;
  readonly firstRowId: number | null;
  readonly renderedRowCount: number;
  readonly scrollTop: number;
  readonly anchorRow: number;
}

interface SharedGridHarnessApi {
  readonly profile: string;
  readonly rowCount: number;
  /** Logical host rows; differs from `rowCount` (loaded slice) for the windowed profile. */
  readonly logicalRowCount: number;
  readonly columnCount: number;
  readonly rows: readonly HarnessRow[];
  readonly measureFilter: (query: string) => Promise<SharedGridMeasurement>;
  readonly measureSort: (descending: boolean) => Promise<SharedGridMeasurement>;
  readonly measureScroll: (top: number, left: number) => Promise<SharedGridMeasurement>;
  readonly measureWindowJump: () => Promise<SharedGridWindowMeasurement>;
  readonly measureAppend: () => Promise<{
    readonly beforeTop: number;
    readonly afterTop: number;
    readonly beforeAnchor: number;
    readonly afterAnchor: number;
    readonly beforeScrollHeight: number;
    readonly afterScrollHeight: number;
  }>;
  readonly snapshot: () => SharedGridMeasurement;
}

declare global {
  interface Window {
    __sharedDataGrid: SharedGridHarnessApi;
  }
}

const profile = new URLSearchParams(window.location.search).get('profile') ?? 'comparison';
// The windowed profile simulates a disk-backed host over 260,000 logical rows
// while only ever materializing the loaded 2,000-row window in the page.
const windowedProfile = profile === 'windowed-260k';
const profileDefinition = profile === 'panel'
  ? { rowCount: 500, columnCount: 8 }
  : profile === 'panel-wide'
    ? { rowCount: 500, columnCount: 32 }
    : profile === 'filter-4000x32'
      ? { rowCount: 4_000, columnCount: 32 }
      : windowedProfile
        ? { rowCount: 260_000, columnCount: 16 }
        : { rowCount: 10_000, columnCount: 16 };

const columnNames = ['ID', 'AMOUNT', 'NAME', 'EVENT_DATE', 'EVENT_AT', 'ACTIVE', 'CATEGORY', 'PAYLOAD', 'RANKING', 'SEARCH_LABEL', 'REFERENCE', 'QUANTITY', 'OPTIONAL_TEXT', 'RATIO', 'GROUP_KEY', 'DETAILS'];
const columnTypes = ['INTEGER', 'NUMERIC(18,2)', 'VARCHAR(160)', 'DATE', 'TIMESTAMP', 'BOOLEAN', 'VARCHAR(32)', 'VARCHAR(256)', 'INTEGER', 'VARCHAR(64)', 'VARCHAR(48)', 'INTEGER', 'VARCHAR(180)', 'DOUBLE', 'VARCHAR(32)', 'VARCHAR(512)'];

const columns: readonly DataGridColumn[] = Array.from({ length: profileDefinition.columnCount }, (_value, index) => ({
  name: columnNames[index] ?? `EXTRA_${String(index + 1).padStart(2, '0')}`,
  type: columnTypes[index] ?? (index % 3 === 0 ? 'INTEGER' : 'VARCHAR(96)'),
}));

function deterministicValue(index: number, salt: number): number {
  let value = (0x5eed_2026 ^ Math.imul(index + 1, 0x45d9f3b) ^ salt) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b) >>> 0;
  return (value ^ (value >>> 13)) >>> 0;
}

function buildRow(index: number): HarnessRow {
  const middle = Math.floor(profileDefinition.rowCount / 2);
  const row: unknown[] = [
    index + 1,
    Number((((deterministicValue(index, 1) % 100_000) / 100) - 250).toFixed(2)),
    index === 0 ? 'needle-start customer-000000' : index === middle ? 'needle-middle customer-005000' : `customer-${String(index).padStart(6, '0')}`,
    `2024-${String((index % 12) + 1).padStart(2, '0')}-${String((index % 28) + 1).padStart(2, '0')}`,
    `2024-${String((index % 12) + 1).padStart(2, '0')}-${String((index % 28) + 1).padStart(2, '0')} ${String(index % 24).padStart(2, '0')}:00:30`,
    index % 3 !== 0,
    ['engineering', 'finance', 'operations', 'sales', 'support'][index % 5],
    `payload-${String(index).padStart(6, '0')}-${'x'.repeat(32 + (index % 32))}`,
    (deterministicValue(index, 2) % 100) + 1,
    index === 0 ? 'search-start' : index === middle ? 'search-middle' : `label-${index % 23}`,
    `ref-${(deterministicValue(index, 3) % 1_000_000).toString(16).padStart(6, '0')}`,
    deterministicValue(index, 4) % 500,
    index % 11 === 0 ? null : `optional-${index % 19}`,
    Number(((deterministicValue(index, 5) % 10_000) / 997).toFixed(4)),
    `group-${index % 17}`,
    `details-${String(index).padStart(6, '0')}-${'d'.repeat(48 + (index % 64))}`,
  ];
  while (row.length < profileDefinition.columnCount) {
    const columnIndex = row.length;
    row.push(columnIndex % 3 === 0 ? deterministicValue(index, columnIndex) % 10_000 : `extra-${columnIndex}-${index % 37}`);
  }
  return row.slice(0, profileDefinition.columnCount);
}

const WINDOW_PAGE_ROWS = 2_000;
function buildWindowSlice(start: number, end: number): HarnessRow[] {
  return Array.from({ length: Math.max(0, end - start) }, (_value, index) => buildRow(start + index));
}
const rows = windowedProfile
  ? buildWindowSlice(0, WINDOW_PAGE_ROWS)
  : Array.from({ length: profileDefinition.rowCount }, (_value, index) => buildRow(index));
const appendRows = windowedProfile
  ? []
  : Array.from({ length: 10_000 }, (_value, index) => buildRow(profileDefinition.rowCount + index));
const initialScroll: GridScrollPosition = {
  resultSetId: `shared-harness:${profile}`,
  top: Number(sessionStorage.getItem(`shared-grid-scroll:${profile}:top`) ?? 0),
  left: Number(sessionStorage.getItem(`shared-grid-scroll:${profile}:left`) ?? 0),
  anchorRow: Number(sessionStorage.getItem(`shared-grid-scroll:${profile}:anchor`) ?? 0),
};

function expectedRowCount(view: DataGridViewState): number {
  return processDataGridRows(columns, rows, view).length;
}

function firstVisibleText(): string {
  return document.querySelector('.ui-data-grid-scroll tbody tr:not(.ui-data-grid-virtual-spacer)')?.textContent?.trim() ?? '';
}

function firstRowId(): number | null {
  const text = document.querySelector('.ui-data-grid-scroll tbody tr:not(.ui-data-grid-virtual-spacer) td')?.textContent ?? '';
  const normalized = text.replace(/[\s,\u00a0]/gu, '');
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

function renderedRowCount(): number {
  return document.querySelectorAll('.ui-data-grid-scroll tbody tr:not(.ui-data-grid-virtual-spacer)').length;
}

function currentVisibleCount(fallback: number): number {
  const value = Number(document.getElementById('shared-visible-count')?.textContent ?? '');
  return Number.isFinite(value) ? value : fallback;
}

function currentAnchor(fallback: number): number {
  const value = Number(document.getElementById('shared-anchor')?.textContent ?? '');
  return Number.isFinite(value) ? value : fallback;
}

function waitForFrame(): Promise<void> {
  return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

function App(): ReactElement {
  const resultSetId = `shared-harness:${profile}`;
  const [loadedRows, setLoadedRows] = useState<readonly HarnessRow[]>(rows);
  const [windowStart, setWindowStart] = useState(0);
  const [windowRequests, setWindowRequests] = useState(0);
  const windowStartRef = useRef(0);
  const windowRequestCountRef = useRef(0);
  const handleRequestWindow = useCallback((start: number, end: number): void => {
    const clampedStart = Math.max(0, Math.min(profileDefinition.rowCount - 1, Math.floor(start)));
    const clampedEnd = Math.max(clampedStart, Math.min(profileDefinition.rowCount, Math.floor(end)));
    windowRequestCountRef.current += 1;
    setWindowRequests(windowRequestCountRef.current);
    windowStartRef.current = clampedStart;
    setWindowStart(clampedStart);
    setLoadedRows(buildWindowSlice(clampedStart, clampedEnd));
  }, []);
  const [view, setView] = useState<DataGridViewState>({ globalFilter: '', columnFilters: {}, sorting: [], grouping: [] });
  const [scroll, setScroll] = useState<GridScrollPosition>(initialScroll);
  const [ready, setReady] = useState(false);
  const visibleCount = useMemo(() => expectedRowCount(view), [view]);

  const onScroll = useCallback((position: GridScrollPosition): void => {
    setScroll(position);
    sessionStorage.setItem(`shared-grid-scroll:${profile}:top`, String(position.top));
    sessionStorage.setItem(`shared-grid-scroll:${profile}:left`, String(position.left));
    sessionStorage.setItem(`shared-grid-scroll:${profile}:anchor`, String(position.anchorRow ?? 0));
  }, []);

  const snapshot = useCallback((): SharedGridMeasurement => ({
    durationMs: 0,
    rowCount: currentVisibleCount(visibleCount),
    firstRowId: firstRowId(),
    firstVisibleText: firstVisibleText(),
    renderedRowCount: renderedRowCount(),
    scrollTop: document.querySelector<HTMLDivElement>('.ui-data-grid-scroll')?.scrollTop ?? 0,
    scrollLeft: document.querySelector<HTMLDivElement>('.ui-data-grid-scroll')?.scrollLeft ?? 0,
    anchorRow: currentAnchor(scroll.anchorRow ?? Math.floor(scroll.top / 30)),
  }), [scroll.anchorRow, scroll.top, visibleCount]);

  useEffect(() => {
    const measure = async (action: () => void): Promise<SharedGridMeasurement> => {
      const startedAt = performance.now();
      action();
      await waitForFrame();
      const current = snapshot();
      return { ...current, durationMs: performance.now() - startedAt };
    };
    window.__sharedDataGrid = {
      profile,
      rowCount: rows.length,
      logicalRowCount: profileDefinition.rowCount,
      columnCount: columns.length,
      rows,
      measureFilter: query => measure(() => setView(previous => ({ ...previous, globalFilter: query, sorting: [] }))),
      measureSort: descending => measure(() => setView(previous => ({ ...previous, globalFilter: '', sorting: [{ column: 'ID', descending }] }))),
      measureScroll: (top, left) => measure(() => {
        const next = { sourceId: 'shared-harness', resultSetId, top, left, anchorRow: Math.floor(top / 30) };
        setScroll(next);
        const scroller = document.querySelector<HTMLDivElement>('.ui-data-grid-scroll');
        if (scroller) {
          scroller.scrollTop = top;
          scroller.scrollLeft = left;
          scroller.dispatchEvent(new Event('scroll'));
        }
      }),
      measureWindowJump: async () => {
        const scroller = document.querySelector<HTMLDivElement>('.ui-data-grid-scroll');
        if (!scroller || !windowedProfile) throw new Error('Windowed profile is not initialized');
        // Resetting to the first window is setup; the timed section is the
        // jump to the last row and the single replacement request it causes.
        windowRequestCountRef.current = 0;
        setWindowRequests(0);
        windowStartRef.current = 0;
        setWindowStart(0);
        setLoadedRows(buildWindowSlice(0, WINDOW_PAGE_ROWS));
        scroller.scrollTop = 0;
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
        await waitForFrame();
        await waitForFrame();
        const startedAt = performance.now();
        scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
        const expectedStart = profileDefinition.rowCount - WINDOW_PAGE_ROWS;
        const deadline = startedAt + 10_000;
        while (performance.now() < deadline) {
          const hasPlaceholder = document.querySelector('.ui-data-grid-placeholder-row') !== null;
          const firstDataRow = document.querySelector<HTMLElement>('tbody tr[data-row-index]:not(.ui-data-grid-placeholder-row)');
          const firstIndex = firstDataRow ? Number(firstDataRow.dataset.rowIndex) : -1;
          if (windowStartRef.current >= expectedStart && !hasPlaceholder && firstIndex >= expectedStart) break;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        await waitForFrame();
        return {
          durationMs: performance.now() - startedAt,
          requestCount: windowRequestCountRef.current,
          windowStart: windowStartRef.current,
          firstRowId: firstRowId(),
          renderedRowCount: renderedRowCount(),
          scrollTop: scroller.scrollTop,
          anchorRow: Math.floor(Math.max(0, scroller.scrollTop) / 26),
        };
      },
      measureAppend: async () => {
        const scroller = document.querySelector<HTMLDivElement>('.ui-data-grid-scroll');
        if (!scroller) throw new Error('Shared grid scroller is not initialized');
        scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight - 20);
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
        await waitForFrame();
        const beforeTop = scroller.scrollTop;
        const beforeAnchor = Math.floor(beforeTop / 30);
        const beforeScrollHeight = scroller.scrollHeight;
        setLoadedRows(previous => previous.length === rows.length ? [...previous, ...appendRows] : previous);
        await waitForFrame();
        await waitForFrame();
        return {
          beforeTop,
          afterTop: scroller.scrollTop,
          beforeAnchor,
          afterAnchor: Math.floor(scroller.scrollTop / 30),
          beforeScrollHeight,
          afterScrollHeight: scroller.scrollHeight,
        };
      },
      snapshot,
    };
    setReady(true);
  }, [resultSetId, snapshot]);

  return <main className="shared-grid-harness" data-result-set-id={resultSetId} data-ready={ready ? 'true' : 'false'}>
    <header><strong>Shared Result Grid fixture</strong><span id="shared-profile">{profile}</span><span id="shared-row-count">{rows.length}</span><span id="shared-visible-count">{visibleCount}</span><span id="shared-anchor">{scroll.anchorRow ?? 0}</span><span id="shared-window-start">{windowStart}</span><span id="shared-window-requests">{windowRequests}</span></header>
    <DataGrid sourceId="shared-harness" resultSetId={resultSetId} columns={columns} rows={loadedRows} totalRowCount={windowedProfile ? profileDefinition.rowCount : loadedRows.length} view={view} onViewChange={patch => setView(previous => ({ ...previous, ...patch }))} scroll={scroll} onScroll={onScroll} {...(windowedProfile ? { windowRowStart: windowStart, onRequestWindow: handleRequestWindow } : {})} />
  </main>;
}

if (profile === 'panel' || profile === 'panel-wide') {
  document.body.innerHTML = '<div id="shared-ui-root"></div>';
  if (mountSharedResultPanel()) {
    const panelColumnCount = profile === 'panel-wide' ? 32 : 8;
    const panelColumns = columns.slice(0, panelColumnCount);
    const panelRows = rows.slice(0, 200).map(row => row.slice(0, panelColumnCount));
    const withBaseline = new URLSearchParams(window.location.search).has('baseline');
    const panelResultSets: Array<Record<string, unknown>> = [
            {
              resultSetId: 'panel-logs',
              columns: [{ name: 'Time', type: 'VARCHAR' }, { name: 'Message', type: 'VARCHAR' }],
              data: [
                ['12:00:00', 'Shared panel fixture ready'],
                ['12:00:00', '--- Run 1 ---'],
                ['12:00:01', '▶ RUNNING: SELECT ID, NAME FROM PEOPLE | DEV | 12ms | 200 rows', { executionId: 'run-1', event: 'start', status: 'running', sql: 'SELECT ID, NAME FROM PEOPLE', connectionName: 'DEV' }],
                ['12:00:01', 'Fetched page 1', { executionId: 'run-1', event: 'message', status: 'running' }],
                ['12:00:01', '✓ SUCCESS: SELECT ID, NAME FROM PEOPLE | DEV | 42ms | 200 rows', { executionId: 'run-1', event: 'end', status: 'success', durationMs: 42, rowCount: 200 }],
                ['12:00:02', '✗ ERROR: SELECT * FROM MISSING | DEV | 8ms | relation "MISSING" does not exist', { executionId: 'run-2', event: 'start', status: 'error', sql: 'SELECT * FROM MISSING', connectionName: 'DEV' }],
                ['12:00:02', '✗ ERROR: SELECT * FROM MISSING | DEV | 8ms | relation "MISSING" does not exist', { executionId: 'run-2', event: 'end', status: 'error', durationMs: 8 }],
                ['12:00:03', '▶ RUNNING: SELECT COUNT(*) FROM PAYLOAD | DEV', { executionId: 'run-3', event: 'start', status: 'running', sql: 'SELECT COUNT(*) FROM PAYLOAD', connectionName: 'DEV' }],
              ],
              totalRowCount: 8,
              isLog: true,
            },
            {
              resultSetId: 'panel-result',
              columns: panelColumns,
              data: panelRows,
              totalRowCount: panelRows.length,
              isEditable: true,
              editSource: { db: 'DEV', schema: 'PUBLIC', table: 'PEOPLE' },
              sql: 'SELECT ID, AMOUNT, NAME, CATEGORY, ACTIVE, CREATED, SCORE, RATIO FROM PEOPLE',
            },
    ];
    if (withBaseline) {
      const baselineRows = panelRows.map((row, index) => index === 1
        ? [row[0], -999.99, 'baseline-changed', ...row.slice(3)]
        : row);
      panelResultSets.push({
        resultSetId: 'panel-baseline',
        columns: panelColumns,
        data: baselineRows,
        totalRowCount: baselineRows.length,
      });
    }
    window.dispatchEvent(new MessageEvent('message', {
      data: {
        command: 'hydrate',
        data: {
          activeSourceJson: JSON.stringify('file:///panel.sql'),
          activeResultSetIndex: 1,
          executingSourcesJson: '[]',
          resultSetsMsgPack: encode(panelResultSets),
          resultSyncVersion: 1,
        },
      },
    }));
  }
} else {
  createRoot(document.getElementById('root')!).render(<App />);
}
