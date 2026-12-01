import { fireEvent, render, screen } from '@testing-library/react';
import { DataGrid } from '../src';

const groupedView = { globalFilter: '', columnFilters: {}, sorting: [], grouping: ['TEAM'] } as const;

describe('grouped result-grid navigation', () => {
  it('skips group bands so the current cell never lands on a band row', () => {
    const onSelectionChange = jest.fn();
    const { container } = render(<DataGrid
      resultSetId="grouped-navigation"
      columns={[{ name: 'TEAM' }, { name: 'VALUE', type: 'INTEGER' }]}
      rows={[['A', 1], ['B', 2], ['B', 3]]}
      view={groupedView}
      onSelectionChange={onSelectionChange}
    />);
    const scroller = container.querySelector<HTMLDivElement>('.ui-data-grid-scroll');
    expect(scroller).not.toBeNull();
    if (!scroller) return;
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 });

    fireEvent.click(screen.getByRole('button', { name: 'Expand group TEAM: A' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand group TEAM: B' }));

    // Tree order is [band A, row A/1, band B, row B/2, row B/3].
    fireEvent.mouseDown(screen.getByRole('cell', { name: '1' }), { button: 0 });
    expect(onSelectionChange).toHaveBeenLastCalledWith({ anchorRow: 1, anchorColumn: 1, focusRow: 1, focusColumn: 1 });

    fireEvent.keyDown(scroller, { key: 'ArrowDown' });
    // The band at tree index 2 must be skipped, not selected.
    expect(onSelectionChange).toHaveBeenLastCalledWith({ anchorRow: 3, anchorColumn: 1, focusRow: 3, focusColumn: 1 });
    const current = container.querySelectorAll('.ui-data-grid-cell-current');
    expect(current).toHaveLength(1);
    expect(current[0]?.closest('tr')?.getAttribute('aria-label')).toBe('B 2');

    fireEvent.keyDown(scroller, { key: 'ArrowDown' });
    expect(onSelectionChange).toHaveBeenLastCalledWith({ anchorRow: 4, anchorColumn: 1, focusRow: 4, focusColumn: 1 });
  });

  it('moves focus out of a group band button so arrows drive the grid', () => {
    const onSelectionChange = jest.fn();
    const { container } = render(<DataGrid
      resultSetId="grouped-band-focus"
      columns={[{ name: 'TEAM' }, { name: 'VALUE', type: 'INTEGER' }]}
      rows={[['A', 1], ['A', 2]]}
      view={groupedView}
      onSelectionChange={onSelectionChange}
    />);
    const scroller = container.querySelector<HTMLDivElement>('.ui-data-grid-scroll');
    expect(scroller).not.toBeNull();
    if (!scroller) return;
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 });

    fireEvent.click(screen.getByRole('button', { name: 'Expand group TEAM: A' }));
    const bandToggle = screen.getByRole('button', { name: 'Collapse group TEAM: A' });
    bandToggle.focus();
    expect(document.activeElement).toBe(bandToggle);

    fireEvent.keyDown(bandToggle, { key: 'ArrowDown' });

    // The scroller owns the keyboard, the band is not collapsed, and the first
    // data row became the current cell instead of the webview scrolling.
    expect(document.activeElement).toBe(scroller);
    expect(screen.getByRole('button', { name: 'Collapse group TEAM: A' })).toBeInTheDocument();
    expect(onSelectionChange).toHaveBeenLastCalledWith({ anchorRow: 1, anchorColumn: 0, focusRow: 1, focusColumn: 0 });
  });

  it('still lets a group band toggle handle Enter and Space', () => {
    render(<DataGrid
      resultSetId="grouped-band-keys"
      columns={[{ name: 'TEAM' }, { name: 'VALUE', type: 'INTEGER' }]}
      rows={[['A', 1]]}
      view={groupedView}
    />);
    const bandToggle = screen.getByRole('button', { name: 'Expand group TEAM: A' });
    bandToggle.focus();
    fireEvent.keyDown(bandToggle, { key: 'Enter' });
    // Enter/Space stay native, so the button is not consumed by grid navigation.
    expect(screen.getByRole('button', { name: 'Expand group TEAM: A' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps the current cell on the same row after a collapsed group of hundreds of rows', () => {
    // Reproduces the reported scenario: a small collapsed group sits above an
    // open group. One ArrowRight must stay in the clicked row, not jump by the
    // collapsed group size.
    const onSelectionChange = jest.fn();
    const rows: unknown[][] = [];
    for (let index = 0; index < 522; index += 1) rows.push(['Saturday', `sat-${index}`]);
    for (let index = 0; index < 3; index += 1) rows.push(['Sunday', `sun-${index}`]);
    const { container } = render(<DataGrid
      resultSetId="grouped-collapsed-offset"
      columns={[{ name: 'DAY' }, { name: 'VALUE' }, { name: 'EXTRA' }]}
      rows={rows.map(row => [...row, 'x'])}
      view={{ globalFilter: '', columnFilters: {}, sorting: [], grouping: ['DAY'] }}
      onSelectionChange={onSelectionChange}
    />);
    const scroller = container.querySelector<HTMLDivElement>('.ui-data-grid-scroll');
    expect(scroller).not.toBeNull();
    if (!scroller) return;
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 });
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 526 * 26 });

    // Saturday stays collapsed; open Sunday only.
    fireEvent.click(screen.getByRole('button', { name: 'Expand group DAY: Sunday' }));
    expect(screen.queryByRole('cell', { name: 'sat-0' })).not.toBeInTheDocument();

    // Visible list is [band Saturday, band Sunday, sun-0, sun-1, sun-2].
    fireEvent.mouseDown(screen.getByRole('cell', { name: 'sun-0' }), { button: 0 });
    const clicked = onSelectionChange.mock.calls.at(-1)?.[0];
    expect(clicked).toEqual({ anchorRow: 2, anchorColumn: 1, focusRow: 2, focusColumn: 1 });

    fireEvent.keyDown(scroller, { key: 'ArrowRight' });
    const moved = onSelectionChange.mock.calls.at(-1)?.[0];
    // Same row, one column right. Before the fix this reported row 524.
    expect(moved).toEqual({ anchorRow: 2, anchorColumn: 2, focusRow: 2, focusColumn: 2 });
    const current = container.querySelectorAll('.ui-data-grid-cell-current');
    expect(current).toHaveLength(1);
    // Still the first visible Sunday data row, now in the EXTRA column.
    expect(current[0]?.closest('tr')?.getAttribute('aria-label')).toContain('sun-0');
    expect(current[0]?.getAttribute('data-column-index')).toBe('2');
    expect(scroller.scrollTop).toBe(0);
  });

  it('selects a whole row from the gutter using the visible row position', () => {
    const onSelectionChange = jest.fn();
    const onRowSelect = jest.fn();
    const { container } = render(<DataGrid
      resultSetId="grouped-gutter"
      columns={[{ name: 'TEAM' }, { name: 'VALUE', type: 'INTEGER' }]}
      rows={[['A', 1], ['B', 2], ['B', 3]]}
      view={groupedView}
      onSelectionChange={onSelectionChange}
      onRowSelect={onRowSelect}
    />);
    const scroller = container.querySelector<HTMLDivElement>('.ui-data-grid-scroll');
    expect(scroller).not.toBeNull();
    if (!scroller) return;

    fireEvent.click(screen.getByRole('button', { name: 'Expand group TEAM: A' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand group TEAM: B' }));

    // Visible list: [band A, A/1, band B, B/2, B/3]. The second data row is the
    // fourth visible row, so the gutter must address index 3, not a tree index.
    const gutterButtons = screen.getAllByRole('button', { name: /^Select row \d$/ });
    expect(gutterButtons).toHaveLength(3);
    const secondRow = gutterButtons[1]!.closest('th');
    expect(secondRow).not.toBeNull();
    fireEvent.mouseDown(secondRow!, { button: 0 });
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      anchorRow: 3,
      anchorColumn: 0,
      focusRow: 3,
      focusColumn: 1,
    });

    // The gutter click also selects the host row by its source index.
    fireEvent.click(gutterButtons[1]!);
    expect(onRowSelect).toHaveBeenLastCalledWith(1);
  });

  it('numbers the gutter by data row and keeps copy aligned under grouping', () => {
    const onCopySelection = jest.fn();
    const { container } = render(<DataGrid
      resultSetId="grouped-copy"
      columns={[{ name: 'TEAM' }, { name: 'VALUE', type: 'INTEGER' }]}
      rows={[['A', 1], ['B', 2], ['B', 3]]}
      view={groupedView}
      onCopySelection={onCopySelection}
    />);
    const scroller = container.querySelector<HTMLDivElement>('.ui-data-grid-scroll');
    expect(scroller).not.toBeNull();
    if (!scroller) return;

    fireEvent.click(screen.getByRole('button', { name: 'Expand group TEAM: A' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand group TEAM: B' }));

    expect(Array.from(container.querySelectorAll('.ui-data-grid-row-number button')).map(button => button.getAttribute('aria-label')))
      .toEqual(['Select row 1', 'Select row 2', 'Select row 3']);

    // Select the whole tree; copy must export the three data rows, not the bands.
    fireEvent.keyDown(scroller, { key: 'a', ctrlKey: true });
    fireEvent.keyDown(scroller, { key: 'c', ctrlKey: true });
    const payload = onCopySelection.mock.calls.at(-1)?.[0] as { rows: readonly (readonly unknown[])[] } | undefined;
    expect(payload?.rows).toEqual([['A', 1], ['B', 2], ['B', 3]]);
  });

  it('keeps the selection off bands when every group is collapsed', () => {
    const onSelectionChange = jest.fn();
    const { container } = render(<DataGrid
      resultSetId="grouped-collapsed"
      columns={[{ name: 'TEAM' }, { name: 'VALUE', type: 'INTEGER' }]}
      rows={[['A', 1], ['B', 2]]}
      view={groupedView}
      onSelectionChange={onSelectionChange}
    />);
    const scroller = container.querySelector<HTMLDivElement>('.ui-data-grid-scroll');
    expect(scroller).not.toBeNull();
    if (!scroller) return;

    // Collapsed by default: the tree holds two bands and no data row.
    fireEvent.keyDown(scroller, { key: 'ArrowDown' });
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(container.querySelectorAll('.ui-data-grid-cell-current')).toHaveLength(0);
  });
});
