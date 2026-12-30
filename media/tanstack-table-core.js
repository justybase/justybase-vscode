"use strict";
var TableCore = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // media/tanstack-table-core-entry.ts
  var tanstack_table_core_entry_exports = {};
  __export(tanstack_table_core_entry_exports, {
    constructTable: () => constructTable2,
    createColumnHelper: () => createColumnHelper,
    webviewFeatures: () => webviewFeatures
  });

  // node_modules/@tanstack/table-core/dist/utils.js
  function functionalUpdate(updater, input) {
    return typeof updater === "function" ? updater(input) : updater;
  }
  function cloneState(value) {
    if (Array.isArray(value)) return value.map(cloneState);
    if (value && typeof value === "object") {
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) return value;
      const copy = proto === null ? makeObjectMap() : {};
      const keys = Object.keys(value);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        Object.defineProperty(copy, key, {
          configurable: true,
          enumerable: true,
          value: cloneState(value[key]),
          writable: true
        });
      }
      return copy;
    }
    return value;
  }
  function copyInstancePropertiesWithoutMemos(target, source) {
    const keys = Object.keys(source);
    const targetRecord = target;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!key.startsWith("_memo_") && key !== "_cellsCache") targetRecord[key] = source[key];
    }
    return target;
  }
  function makeObjectMap() {
    return /* @__PURE__ */ Object.create(null);
  }
  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }
  function makeStateUpdater(key, instance) {
    return (updater) => {
      (instance.options.atoms?.[key] ?? instance.baseAtoms[key]).set((old) => functionalUpdate(updater, old));
    };
  }
  function isPlainContainer(value) {
    if (typeof value !== "object" || value === null) return false;
    if (Array.isArray(value)) return true;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }
  function getEnumerableOwnKeys(value) {
    return Reflect.ownKeys(value).filter((key) => Object.prototype.propertyIsEnumerable.call(value, key));
  }
  var MAX_STATE_COMPARE_DEPTH = 3;
  function stateSlicesEqual(a, b) {
    return stateSlicesEqualAtDepth(a, b, MAX_STATE_COMPARE_DEPTH);
  }
  function stateSlicesEqualAtDepth(a, b, depth) {
    if (Object.is(a, b)) return true;
    if (depth <= 0 || !isPlainContainer(a) || !isPlainContainer(b)) return false;
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    }
    const keysA = getEnumerableOwnKeys(a);
    const keysB = getEnumerableOwnKeys(b);
    if (keysA.length !== keysB.length) return false;
    const recordA = a;
    const recordB = b;
    for (let i = 0; i < keysA.length; i++) {
      const key = keysA[i];
      if (!Object.prototype.propertyIsEnumerable.call(b, key)) return false;
      if (!stateSlicesEqualAtDepth(recordA[key], recordB[key], depth - 1)) return false;
    }
    return true;
  }
  function setStateSlice(instance, key, updater, isEqual = stateSlicesEqual) {
    const onChangeKey = `on${key.charAt(0).toUpperCase()}${key.slice(1)}Change`;
    const onChange = instance.options[onChangeKey];
    if (!onChange) return;
    onChange((current) => {
      const next = functionalUpdate(updater, current);
      return isEqual(current, next) ? current : next;
    });
  }
  function isFunction(d) {
    return d instanceof Function;
  }
  function flattenBy(arr, getChildren) {
    const flat = [];
    const recurse = (subArr) => {
      subArr.forEach((item) => {
        flat.push(item);
        const children = getChildren(item);
        if (children.length) recurse(children);
      });
    };
    recurse(arr);
    return flat;
  }
  function haveDepsChanged(deps, newDeps) {
    if (!newDeps || newDeps.length !== deps?.length) return true;
    for (let i = 0; i < newDeps.length; i++) if (newDeps[i] !== deps[i]) return true;
    return false;
  }
  var memo = ({ fn, memoDeps, onAfterCompare, onAfterUpdate, onBeforeCompare, onBeforeUpdate }) => {
    let deps = [];
    let result;
    const memoizedFn = (depArgs) => {
      onBeforeCompare?.();
      const newDeps = memoDeps?.(depArgs);
      const depsChanged = haveDepsChanged(deps, newDeps);
      onAfterCompare?.(depsChanged);
      if (!depsChanged) return result;
      deps = newDeps;
      onBeforeUpdate?.();
      result = fn(...newDeps ?? []);
      onAfterUpdate?.(result);
      return result;
    };
    return memoizedFn;
  };
  function skipFirstRun(fn) {
    let hasRun = false;
    return () => {
      if (!hasRun) {
        hasRun = true;
        return;
      }
      fn();
    };
  }
  function tableMemo({ feature, fnName, objectId, onAfterUpdate, table, ...memoOptions }) {
    const onAfterUpdateHandler = onAfterUpdate ? () => {
      const { schedule, untrack } = table._reactivity;
      schedule(() => untrack(() => onAfterUpdate()));
    } : void 0;
    if (false) {
      let startCalcTime;
      let endCalcTime;
      let runCount = 0;
      const { debugAll } = table.options;
      const { parentName } = getFunctionNameInfo(fnName, ".");
      const debugByParent = table.options[`debug${(parentName != "table" ? parentName + "s" : parentName).replace(parentName, parentName.charAt(0).toUpperCase() + parentName.slice(1))}`];
      const debugByFeature = feature ? table.options[`debug${feature.charAt(0).toUpperCase() + feature.slice(1)}`] : false;
      const debug = debugAll || debugByParent || debugByFeature;
      const logTime = (time, depsChanged) => {
        const runType = runCount === 0 ? "(1st run)" : depsChanged ? "(rerun #" + runCount + ")" : "(cache)";
        runCount++;
        console.groupCollapsed(`%c\u23F1 ${`${time.toFixed(1)} ms`.padStart(12)} %c${runType}%c ${fnName}%c ${objectId ? `(${fnName.split(".")[0]}Id: ${objectId})` : ""}`, `font-size: .6rem; font-weight: bold; ${depsChanged ? `color: hsl(
        ${Math.max(0, Math.min(120 - Math.log10(time) * 60, 120))}deg 100% 31%);` : ""} `, `color: ${runCount < 2 ? "#FF00FF" : "#FF1493"}`, "color: #666", "color: #87CEEB");
        console.info({
          feature,
          state: table.store.state,
          deps: memoOptions.memoDeps?.toString()
        });
        console.trace();
        console.groupEnd();
      };
      return memo({
        ...memoOptions,
        onBeforeCompare: () => {
        },
        onAfterCompare: (depsChanged) => {
        },
        onBeforeUpdate: () => {
          if (debug) startCalcTime = performance.now();
        },
        onAfterUpdate: () => {
          if (debug) {
            endCalcTime = performance.now();
            const executionTime = Math.round((endCalcTime - startCalcTime) * 100) / 100;
            logTime(executionTime, true);
          }
          onAfterUpdateHandler?.();
        }
      });
    }
    return memo({
      ...memoOptions,
      onAfterUpdate: onAfterUpdateHandler
    });
  }
  function getFunctionNameInfo(staticFnName, splitBy = "_") {
    const [parentName, fnKey] = staticFnName.replace(splitBy, " ").split(" ");
    return {
      fnKey,
      fnName: `${parentName}.${fnKey}`,
      parentName
    };
  }
  function assignTableAPIs(feature, table, apis) {
    for (const [staticFnName, { fn, memoDeps }] of Object.entries(apis)) {
      const { fnKey, fnName } = getFunctionNameInfo(staticFnName);
      const method = memoDeps ? tableMemo({
        memoDeps,
        fn,
        fnName,
        table,
        feature
      }) : fn;
      if (!(fnKey in table)) Object.defineProperty(table, fnKey, {
        configurable: true,
        enumerable: true,
        value: void 0,
        writable: true
      });
      table[fnKey] = method;
    }
  }
  function instanceMemo(self, fn, memoDeps) {
    let deps = [];
    let result;
    return (depArgs) => {
      const newDeps = memoDeps(self, depArgs);
      if (haveDepsChanged(deps, newDeps)) {
        deps = newDeps;
        result = fn(self, ...newDeps ?? []);
      }
      return result;
    };
  }
  function assignPrototypeAPIs(feature, prototype, table, apis) {
    for (const [staticFnName, { fn, memoDeps }] of Object.entries(apis)) {
      const { fnKey, fnName } = getFunctionNameInfo(staticFnName);
      if (memoDeps) {
        const memoKey = `_memo_${fnKey}`;
        prototype[fnKey] = function(depArgs) {
          if (!this[memoKey]) {
            const self = this;
            this[memoKey] = false ? tableMemo({
              memoDeps: (depArgs2) => memoDeps(self, depArgs2),
              fn: (...deps) => fn(self, ...deps),
              fnName,
              objectId: self.id,
              table,
              feature
            }) : instanceMemo(self, fn, memoDeps);
          }
          return this[memoKey](depArgs);
        };
      } else prototype[fnKey] = function(...args) {
        return fn(this, ...args);
      };
    }
  }
  function callMemoOrStaticFn(obj, fnKey, staticFn, ...args) {
    return obj[fnKey]?.(...args) ?? staticFn(obj, ...args);
  }

  // node_modules/@tanstack/table-core/dist/core/cells/coreCellsFeature.utils.js
  function cell_getValue(cell) {
    return cell.row.getValue(cell.column.id);
  }
  function cell_renderValue(cell) {
    return cell.getValue() ?? cell.table.options.renderFallbackValue;
  }
  function cell_getContext(cell) {
    return {
      table: cell.table,
      column: cell.column,
      row: cell.row,
      cell,
      getValue: () => cell.getValue(),
      renderValue: () => cell.renderValue()
    };
  }

  // node_modules/@tanstack/table-core/dist/core/cells/coreCellsFeature.js
  var coreCellsFeature = { assignCellPrototype: (prototype, table) => {
    prototype.getValue = function() {
      return cell_getValue(this);
    };
    prototype.renderValue = function() {
      return cell_renderValue(this);
    };
    if (false) assignPrototypeAPIs("coreCellsFeature", prototype, table, { cell_getContext: {
      fn: cell_getContext,
      memoDeps: (cell) => [cell]
    } });
    else prototype.getContext = function() {
      if (!this._memo_getContext) {
        const context = cell_getContext(this);
        this._memo_getContext = () => context;
      }
      return this._memo_getContext();
    };
  } };

  // node_modules/@tanstack/table-core/dist/core/featureStubs.js
  function getIsColumnVisible(column) {
    return column.getIsVisible?.() ?? true;
  }
  function getVisibleLeafColumns(table) {
    return table.getVisibleLeafColumns?.() ?? table.getAllLeafColumns();
  }
  function getVisibleCells(row) {
    return row.getVisibleCells?.() ?? row.getAllCells();
  }
  function getVisibleCellsByColumnId(row) {
    return row.getVisibleCellsByColumnId?.() ?? row.getAllCellsByColumnId();
  }
  function orderLeafColumns(table, columns) {
    const orderedTable = table;
    const leafColumns = columns;
    return orderedTable.getOrderColumnsFn?.()(leafColumns) ?? orderedTable._orderGroupedColumns?.(leafColumns) ?? columns;
  }
  function orderByColumnPinning(table, items, getColumnId, getItemsByColumnId) {
    return table._orderByColumnPinning?.(items, getColumnId, getItemsByColumnId) ?? items;
  }
  function getPinnedVisibleLeafColumns(table, position) {
    return table.getPinnedVisibleLeafColumns?.(position) ?? (position && position !== "center" ? [] : getVisibleLeafColumns(table));
  }
  function getGlobalFilterFn(table) {
    return table.getGlobalFilterFn?.();
  }
  function getCanGlobalFilter(column) {
    return column.getCanGlobalFilter?.() ?? false;
  }
  function expandRowModel(table, rowModel) {
    return table._expandRows?.(rowModel) ?? rowModel;
  }
  function autoResetExpanded(table) {
    table.autoResetExpanded?.();
  }
  function autoResetPageIndex(table) {
    table.autoResetPageIndex?.();
  }
  function autoResetSorting(table) {
    table.autoResetSorting?.();
  }
  function autoResetCellSelection(table) {
    table.autoResetCellSelection?.();
  }
  function getAggregateColumnValue(table) {
    return table._aggregateColumnValue;
  }

  // node_modules/@tanstack/table-core/dist/core/columns/constructColumn.js
  function getColumnPrototype(table) {
    if (!table._columnPrototype) {
      table._columnPrototype = { table };
      const features = Object.values(table._features);
      for (let i = 0; i < features.length; i++) features[i].assignColumnPrototype?.(table._columnPrototype, table);
    }
    return table._columnPrototype;
  }
  function constructColumn(table, columnDef, depth, parent) {
    const resolvedColumnDef = {
      ...table.getDefaultColumnDef(),
      ...columnDef
    };
    const accessorKey = resolvedColumnDef.accessorKey;
    const accessorKeyString = accessorKey === void 0 ? void 0 : String(accessorKey);
    const id = resolvedColumnDef.id ?? accessorKeyString?.replaceAll(".", "_") ?? (typeof resolvedColumnDef.header === "string" ? resolvedColumnDef.header : void 0);
    let accessorFn;
    if (resolvedColumnDef.accessorFn) accessorFn = resolvedColumnDef.accessorFn;
    else if (accessorKey !== void 0) {
      if (typeof accessorKey === "string" && accessorKey.includes(".")) {
        const keys = accessorKey.split(".");
        accessorFn = (originalRow) => {
          let result = originalRow;
          for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            result = result?.[key];
            if (false) console.warn(`"${key}" in deeply nested key "${accessorKey}" returned undefined.`);
          }
          return result;
        };
      } else accessorFn = (originalRow) => originalRow[resolvedColumnDef.accessorKey];
    }
    if (!id) {
      if (false) throw new Error(resolvedColumnDef.accessorFn ? `coreColumnsFeature require an id when using an accessorFn` : `coreColumnsFeature require an id when using a non-string header`);
      throw new Error();
    }
    const columnPrototype = getColumnPrototype(table);
    const column = Object.create(columnPrototype);
    column.accessorFn = accessorFn;
    column.columnDef = resolvedColumnDef;
    column.columns = [];
    column.depth = depth;
    column.id = `${String(id)}`;
    column.parent = parent;
    const initFns = table._columnInstanceInitFns;
    for (let i = 0; i < initFns.length; i++) initFns[i](column);
    return column;
  }

  // node_modules/@tanstack/table-core/dist/core/columns/coreColumnsFeature.utils.js
  function column_getFlatColumns(column) {
    return [column, ...column.columns.flatMap((col) => col.getFlatColumns())];
  }
  function column_getLeafColumns(column) {
    if (column.columns.length) {
      const leafColumns = column.columns.flatMap((col) => col.getLeafColumns());
      return orderLeafColumns(column.table, leafColumns);
    }
    return [column];
  }
  function table_getDefaultColumnDef(table) {
    return {
      header: (props) => {
        const resolvedColumnDef = props.header.column.columnDef;
        if (resolvedColumnDef.accessorKey) return resolvedColumnDef.accessorKey;
        if (resolvedColumnDef.accessorFn) return resolvedColumnDef.id;
        return null;
      },
      cell: (props) => props.renderValue()?.toString?.() ?? null,
      ...Object.values(table._features).reduce((obj, feature) => {
        return Object.assign(obj, feature.getDefaultColumnDef?.());
      }, {}),
      ...table.options.defaultColumn
    };
  }
  function constructColumns(table, columnDefs, parent, depth = 0) {
    const columns = new Array(columnDefs.length);
    for (let i = 0; i < columnDefs.length; i++) {
      if (!(i in columnDefs)) continue;
      const columnDef = columnDefs[i];
      const column = constructColumn(table, columnDef, depth, parent);
      const groupingColumnDef = columnDef;
      column.columns = groupingColumnDef.columns ? constructColumns(table, groupingColumnDef.columns, column, depth + 1) : [];
      columns[i] = column;
    }
    return columns;
  }
  function table_getAllColumns(table) {
    return constructColumns(table, table.options.columns);
  }
  function table_getAllFlatColumns(table) {
    return table.getAllColumns().flatMap((column) => column.getFlatColumns());
  }
  function table_getAllFlatColumnsById(table) {
    const result = makeObjectMap();
    const flatColumns = table.getAllFlatColumns();
    for (let i = 0; i < flatColumns.length; i++) {
      const column = flatColumns[i];
      result[column.id] = column;
    }
    return result;
  }
  function table_getAllLeafColumns(table) {
    const leafColumns = table.getAllColumns().flatMap((c) => c.getLeafColumns());
    return orderLeafColumns(table, leafColumns);
  }
  function table_getAllLeafColumnsById(table) {
    const result = makeObjectMap();
    const leafColumns = table.getAllLeafColumns();
    for (let i = 0; i < leafColumns.length; i++) {
      const column = leafColumns[i];
      result[column.id] = column;
    }
    return result;
  }
  function table_getColumn(table, columnId) {
    const column = table.getAllFlatColumnsById()[columnId];
    if (false) console.warn(`[Table] Column with id '${columnId}' does not exist.`);
    return column;
  }

  // node_modules/@tanstack/table-core/dist/core/columns/coreColumnsFeature.js
  var coreColumnsFeature = {
    assignColumnPrototype: (prototype, table) => {
      assignPrototypeAPIs("coreColumnsFeature", prototype, table, {
        column_getFlatColumns: {
          fn: column_getFlatColumns,
          memoDeps: (column) => [column.table.options.columns]
        },
        column_getLeafColumns: {
          fn: column_getLeafColumns,
          memoDeps: (column) => [
            column.table.atoms.columnOrder?.get(),
            column.table.atoms.grouping?.get(),
            column.table.options.columns,
            column.table.options.groupedColumnMode
          ]
        }
      });
    },
    constructTableAPIs: (table) => {
      assignTableAPIs("coreColumnsFeature", table, {
        table_getDefaultColumnDef: {
          fn: () => table_getDefaultColumnDef(table),
          memoDeps: () => [table.options.defaultColumn]
        },
        table_getAllColumns: {
          fn: () => table_getAllColumns(table),
          memoDeps: () => [table.options.columns]
        },
        table_getAllFlatColumns: {
          fn: () => table_getAllFlatColumns(table),
          memoDeps: () => [table.options.columns]
        },
        table_getAllFlatColumnsById: {
          fn: () => table_getAllFlatColumnsById(table),
          memoDeps: () => [table.options.columns]
        },
        table_getAllLeafColumns: {
          fn: () => table_getAllLeafColumns(table),
          memoDeps: () => [
            table.atoms.columnOrder?.get(),
            table.atoms.grouping?.get(),
            table.options.columns,
            table.options.groupedColumnMode
          ]
        },
        table_getAllLeafColumnsById: {
          fn: () => table_getAllLeafColumnsById(table),
          memoDeps: () => [table.getAllLeafColumns()]
        },
        table_getColumn: { fn: (columnId) => table_getColumn(table, columnId) }
      });
    }
  };

  // node_modules/@tanstack/table-core/dist/core/headers/constructHeader.js
  function getHeaderPrototype(table) {
    if (!table._headerPrototype) {
      table._headerPrototype = { table };
      const features = Object.values(table._features);
      for (let i = 0; i < features.length; i++) features[i].assignHeaderPrototype?.(table._headerPrototype, table);
    }
    return table._headerPrototype;
  }
  function constructHeader(table, column, options) {
    const headerPrototype = getHeaderPrototype(table);
    const header = Object.create(headerPrototype);
    header.colSpan = 0;
    header.column = column;
    header.depth = options.depth;
    header.headerGroup = null;
    header.id = options.id ?? column.id;
    header.index = options.index;
    header.isPlaceholder = !!options.isPlaceholder;
    header.placeholderId = options.placeholderId;
    header.rowSpan = 0;
    header.subHeaders = [];
    const initFns = table._headerInstanceInitFns;
    for (let i = 0; i < initFns.length; i++) initFns[i](header);
    return header;
  }

  // node_modules/@tanstack/table-core/dist/core/headers/buildHeaderGroups.js
  function getMaxHeaderDepth(columns, depth = 1) {
    let maxDepth = depth;
    for (let i = 0; i < columns.length; i++) {
      const column = columns[i];
      if (getIsColumnVisible(column) && column.columns.length) maxDepth = Math.max(maxDepth, getMaxHeaderDepth(column.columns, depth + 1));
    }
    return maxDepth;
  }
  function formatHeaderGroupId(headerFamily, depth) {
    return headerFamily ? `${headerFamily}_${depth}` : String(depth);
  }
  function formatHeaderId(headerFamily, depth, columnId, childHeaderId) {
    let id = headerFamily ?? "";
    if (depth) id = id ? `${id}_${depth}` : String(depth);
    if (columnId) id = id ? `${id}_${columnId}` : columnId;
    if (childHeaderId) id = id ? `${id}_${childHeaderId}` : childHeaderId;
    return id;
  }
  function countPendingHeadersForColumn(headers, column) {
    let count = 0;
    for (let i = 0; i < headers.length; i++) if (headers[i].column === column) count++;
    return count;
  }
  function constructHeaderGroup(headersToGroup, depth, table, headerFamily, headerGroups, headerGroupInitFns) {
    const headerGroup = {
      depth,
      id: formatHeaderGroupId(headerFamily, depth),
      headers: []
    };
    const pendingParentHeaders = [];
    for (let i = 0; i < headersToGroup.length; i++) {
      if (!(i in headersToGroup)) continue;
      const headerToGroup = headersToGroup[i];
      const latestPendingParentHeader = pendingParentHeaders[pendingParentHeaders.length - 1];
      const isLeafHeader = headerToGroup.column.depth === headerGroup.depth;
      let column;
      let isPlaceholder = false;
      if (isLeafHeader && headerToGroup.column.parent) column = headerToGroup.column.parent;
      else {
        column = headerToGroup.column;
        isPlaceholder = true;
      }
      if (latestPendingParentHeader && latestPendingParentHeader.column === column) latestPendingParentHeader.subHeaders.push(headerToGroup);
      else {
        const header = constructHeader(table, column, {
          id: formatHeaderId(headerFamily, depth, column.id, headerToGroup.id),
          isPlaceholder,
          placeholderId: isPlaceholder ? String(countPendingHeadersForColumn(pendingParentHeaders, column)) : void 0,
          depth,
          index: pendingParentHeaders.length
        });
        header.subHeaders.push(headerToGroup);
        pendingParentHeaders.push(header);
      }
      headerGroup.headers.push(headerToGroup);
      headerToGroup.headerGroup = headerGroup;
    }
    for (let i = 0; i < headerGroupInitFns.length; i++) headerGroupInitFns[i](headerGroup);
    headerGroups.push(headerGroup);
    if (depth > 0) constructHeaderGroup(pendingParentHeaders, depth - 1, table, headerFamily, headerGroups, headerGroupInitFns);
  }
  function updateHeaderSpans(headers) {
    for (let i = 0; i < headers.length; i++) {
      const header = headers[i];
      if (!getIsColumnVisible(header.column)) continue;
      let colSpan = 0;
      if (header.subHeaders.length) {
        updateHeaderSpans(header.subHeaders);
        for (let j = 0; j < header.subHeaders.length; j++) {
          const child = header.subHeaders[j];
          if (!getIsColumnVisible(child.column)) continue;
          colSpan += child.colSpan;
        }
      } else colSpan = 1;
      header.colSpan = colSpan;
      if (header.isPlaceholder && header.subHeaders.length === 1 && header.subHeaders[0].column === header.column) {
        let rowSpan = 1;
        let chainChild = header.subHeaders[0];
        while (chainChild) {
          chainChild.rowSpan = 0;
          rowSpan++;
          chainChild = chainChild.subHeaders.length === 1 && chainChild.subHeaders[0].column === header.column ? chainChild.subHeaders[0] : void 0;
        }
        header.rowSpan = rowSpan;
      } else header.rowSpan = 1;
    }
  }
  function buildHeaderGroups(allColumns, columnsToGroup, table, headerFamily) {
    const maxDepth = getMaxHeaderDepth(allColumns);
    const headerGroups = [];
    const headerGroupInitFns = table._headerGroupInstanceInitFns;
    const bottomHeaders = new Array(columnsToGroup.length);
    for (let i = 0; i < columnsToGroup.length; i++) {
      if (!(i in columnsToGroup)) continue;
      bottomHeaders[i] = constructHeader(table, columnsToGroup[i], {
        depth: maxDepth,
        index: i
      });
    }
    constructHeaderGroup(bottomHeaders, maxDepth - 1, table, headerFamily, headerGroups, headerGroupInitFns);
    headerGroups.reverse();
    updateHeaderSpans(headerGroups[0]?.headers ?? []);
    return headerGroups;
  }

  // node_modules/@tanstack/table-core/dist/core/headers/coreHeadersFeature.utils.js
  function collectLeafHeaders(header, leafHeaders) {
    for (let i = 0; i < header.subHeaders.length; i++) collectLeafHeaders(header.subHeaders[i], leafHeaders);
    leafHeaders.push(header);
  }
  function header_getLeafHeaders(header) {
    const leafHeaders = [];
    collectLeafHeaders(header, leafHeaders);
    return leafHeaders;
  }
  function header_getContext(header) {
    return {
      column: header.column,
      header,
      table: header.column.table
    };
  }
  function table_getHeaderGroups(table) {
    return buildHeaderGroups(table.getAllColumns(), orderByColumnPinning(table, getVisibleLeafColumns(table), (column) => column.id), table);
  }
  function table_getFooterGroups(table) {
    return [...table.getHeaderGroups()].reverse();
  }
  function table_getFlatHeaders(table) {
    const headerGroups = table.getHeaderGroups();
    const result = [];
    for (let i = 0; i < headerGroups.length; i++) {
      const headers = headerGroups[i].headers;
      for (let j = 0; j < headers.length; j++) result.push(headers[j]);
    }
    return result;
  }
  function table_getLeafHeaders(table) {
    const topHeaders = table.getHeaderGroups()[0]?.headers ?? [];
    const result = [];
    for (let i = 0; i < topHeaders.length; i++) {
      const leafHeaders = topHeaders[i].getLeafHeaders();
      for (let j = 0; j < leafHeaders.length; j++) result.push(leafHeaders[j]);
    }
    return result;
  }

  // node_modules/@tanstack/table-core/dist/core/headers/coreHeadersFeature.js
  var coreHeadersFeature = {
    assignHeaderPrototype: (prototype, table) => {
      assignPrototypeAPIs("coreHeadersFeature", prototype, table, {
        header_getLeafHeaders: {
          fn: header_getLeafHeaders,
          memoDeps: (header) => [header.column.table.options.columns]
        },
        header_getContext: {
          fn: header_getContext,
          memoDeps: (header) => [header.column.table.options.columns]
        }
      });
    },
    constructTableAPIs: (table) => {
      assignTableAPIs("coreHeadersFeature", table, {
        table_getHeaderGroups: {
          fn: () => table_getHeaderGroups(table),
          memoDeps: () => [
            table.options.columns,
            table.atoms.columnOrder?.get(),
            table.atoms.grouping?.get(),
            table.atoms.columnPinning?.get(),
            table.atoms.columnVisibility?.get(),
            table.options.groupedColumnMode
          ]
        },
        table_getFooterGroups: {
          fn: () => table_getFooterGroups(table),
          memoDeps: () => [table.getHeaderGroups()]
        },
        table_getFlatHeaders: {
          fn: () => table_getFlatHeaders(table),
          memoDeps: () => [table.getHeaderGroups()]
        },
        table_getLeafHeaders: {
          fn: () => table_getLeafHeaders(table),
          memoDeps: () => [table.getHeaderGroups()]
        }
      });
    }
  };

  // node_modules/@tanstack/table-core/dist/core/rows/rowValue.js
  var emptyPrototype = /* @__PURE__ */ Object.freeze(/* @__PURE__ */ Object.create(null));
  function createRowValueCache() {
    return Object.create(emptyPrototype);
  }
  var uniqueValuesKey = /* @__PURE__ */ Symbol();
  function assignLazyRowValueCache(prototype, name, key) {
    Object.defineProperty(prototype, name, {
      configurable: true,
      get() {
        const caches = this._valuesCache;
        if (caches) caches[key] ??= createRowValueCache();
        return caches?.[key];
      },
      set(cache) {
        this._valuesCache[key] = cache;
      }
    });
  }
  function createValueReader(column) {
    const { id, table } = column;
    const method = table._coreGetValue;
    return (row) => {
      const { getValue } = row;
      if (getValue !== method) return getValue.call(row, id);
      const cache = row._valuesCache;
      if (hasOwn(cache, id)) return cache[id];
      if (!column.accessorFn) return void 0;
      cache[id] = column.accessorFn(row.original, row.index);
      return cache[id];
    };
  }

  // node_modules/@tanstack/table-core/dist/core/rows/constructRow.js
  function getRowConstructor(table) {
    if (!table._rowPrototype) {
      table._rowPrototype = { table };
      const features = Object.values(table._features);
      for (let i = 0; i < features.length; i++) features[i].assignRowPrototype?.(table._rowPrototype, table);
    }
    if (table._rowConstructor?.prototype !== table._rowPrototype) {
      const RowConstructor = function(id, original, index, depth, subRows, parentId) {
        this._displayIndexCache = -1;
        this._valuesCache = createRowValueCache();
        this.depth = depth;
        this.id = id;
        this.index = index;
        this.original = original;
        this.parentId = parentId;
        this.subRows = subRows;
      };
      RowConstructor.prototype = table._rowPrototype;
      table._rowConstructor = RowConstructor;
    }
    return table._rowConstructor;
  }
  var constructRow = (table, id, original, rowIndex, depth, subRows, parentId) => {
    const row = new (getRowConstructor(table))(id, original, rowIndex, depth, subRows ?? [], parentId);
    const initFns = table._rowInstanceInitFns;
    for (let i = 0; i < initFns.length; i++) initFns[i](row);
    return row;
  };

  // node_modules/@tanstack/table-core/dist/core/row-models/createCoreRowModel.js
  function createCoreRowModel() {
    return (table) => {
      return tableMemo({
        feature: "coreRowModelsFeature",
        table,
        fnName: "table.getCoreRowModel",
        memoDeps: () => [table.options.data],
        fn: () => _createCoreRowModel(table, table.options.data),
        onAfterUpdate: skipFirstRun(() => {
          autoResetExpanded(table);
          autoResetPageIndex(table);
          autoResetSorting(table);
          autoResetCellSelection(table);
        })
      });
    };
  }
  function accessRows(table, rowModel, originalRows, depth = 0, parentRow) {
    const rows = [];
    const { options } = table;
    for (let i = 0; i < originalRows.length; i++) {
      const originalRow = originalRows[i];
      const row = constructRow(table, table.getRowId(originalRow, i, parentRow), originalRow, i, depth, void 0, parentRow?.id);
      rowModel.rowsById[row.id] = row;
      rows.push(row);
      if (options.getSubRows) {
        rowModel.flatRows.push(row);
        row.originalSubRows = options.getSubRows(originalRow, i);
        if (row.originalSubRows?.length) row.subRows = accessRows(table, rowModel, row.originalSubRows, depth + 1, row);
      }
    }
    return rows;
  }
  function _createCoreRowModel(table, data) {
    const rowModel = {
      rows: [],
      flatRows: [],
      rowsById: makeObjectMap()
    };
    rowModel.rows = accessRows(table, rowModel, data);
    if (!rowModel.flatRows.length) rowModel.flatRows = rowModel.rows.slice();
    return rowModel;
  }

  // node_modules/@tanstack/table-core/dist/core/row-models/coreRowModelsFeature.utils.js
  function getStageRowModel(table, key, manualKey, previousKey) {
    const { _rowModels } = table;
    _rowModels[key] ??= table.options.features[key]?.(table);
    return table.options[manualKey] || !_rowModels[key] ? table[previousKey]() : _rowModels[key]();
  }
  function table_getCoreRowModel(table) {
    if (!table._rowModels.coreRowModel) table._rowModels.coreRowModel = table.options.features.coreRowModel?.(table) ?? createCoreRowModel()(table);
    return table._rowModels.coreRowModel();
  }
  function table_getPreFilteredRowModel(table) {
    return table.getCoreRowModel();
  }
  function table_getFilteredRowModel(table) {
    return getStageRowModel(table, "filteredRowModel", "manualFiltering", "getPreFilteredRowModel");
  }
  function table_getPreGroupedRowModel(table) {
    return table.getFilteredRowModel();
  }
  function table_getGroupedRowModel(table) {
    return getStageRowModel(table, "groupedRowModel", "manualGrouping", "getPreGroupedRowModel");
  }
  function table_getPreSortedRowModel(table) {
    return table.getGroupedRowModel();
  }
  function table_getSortedRowModel(table) {
    return getStageRowModel(table, "sortedRowModel", "manualSorting", "getPreSortedRowModel");
  }
  function table_getPreExpandedRowModel(table) {
    return table.getSortedRowModel();
  }
  function table_getExpandedRowModel(table) {
    return getStageRowModel(table, "expandedRowModel", "manualExpanding", "getPreExpandedRowModel");
  }
  function table_getPrePaginatedRowModel(table) {
    return table.getExpandedRowModel();
  }
  function table_getPaginatedRowModel(table) {
    return getStageRowModel(table, "paginatedRowModel", "manualPagination", "getPrePaginatedRowModel");
  }
  function table_getRowModel(table) {
    return table.getPaginatedRowModel();
  }

  // node_modules/@tanstack/table-core/dist/core/row-models/coreRowModelsFeature.js
  var coreRowModelsFeature = { constructTableAPIs: (table) => {
    assignTableAPIs("coreRowModelsFeature", table, {
      table_getCoreRowModel: { fn: () => table_getCoreRowModel(table) },
      table_getPreFilteredRowModel: { fn: () => table_getPreFilteredRowModel(table) },
      table_getFilteredRowModel: { fn: () => table_getFilteredRowModel(table) },
      table_getPreGroupedRowModel: { fn: () => table_getPreGroupedRowModel(table) },
      table_getGroupedRowModel: { fn: () => table_getGroupedRowModel(table) },
      table_getPreSortedRowModel: { fn: () => table_getPreSortedRowModel(table) },
      table_getSortedRowModel: { fn: () => table_getSortedRowModel(table) },
      table_getPreExpandedRowModel: { fn: () => table_getPreExpandedRowModel(table) },
      table_getExpandedRowModel: { fn: () => table_getExpandedRowModel(table) },
      table_getPrePaginatedRowModel: { fn: () => table_getPrePaginatedRowModel(table) },
      table_getPaginatedRowModel: { fn: () => table_getPaginatedRowModel(table) },
      table_getRowModel: { fn: () => table_getRowModel(table) }
    });
  } };

  // node_modules/@tanstack/table-core/dist/core/cells/constructCell.js
  function getCellPrototype(table) {
    if (!table._cellPrototype) {
      table._cellPrototype = { table };
      const features = Object.values(table._features);
      for (let i = 0; i < features.length; i++) features[i].assignCellPrototype?.(table._cellPrototype, table);
    }
    return table._cellPrototype;
  }
  function constructCell(column, row, table) {
    const cellPrototype = getCellPrototype(table);
    const cell = Object.create(cellPrototype);
    cell._memo_getContext = void 0;
    cell.column = column;
    cell.id = `${row.id}_${column.id}`;
    cell.row = row;
    const initFns = table._cellInstanceInitFns;
    for (let i = 0; i < initFns.length; i++) initFns[i](cell);
    return cell;
  }

  // node_modules/@tanstack/table-core/dist/core/rows/coreRowsFeature.utils.js
  function row_getDisplayIndex(row) {
    const rows = row.table.getRowsInDisplayOrder();
    const displayIndex = row._displayIndexCache;
    return rows[displayIndex] === row ? displayIndex : -1;
  }
  function table_getRowsInDisplayOrder(table) {
    const rowModel = table.getPrePaginatedRowModel();
    const rows = table.options.paginateExpandedRows === false ? expandRowModel(table, rowModel).rows : rowModel.rows;
    for (let i = 0; i < rows.length; i++) rows[i]._displayIndexCache = i;
    return rows;
  }
  function row_getValue(row, columnId) {
    const cache = row._valuesCache;
    if (hasOwn(cache, columnId)) return cache[columnId];
    const column = row.table.getColumn(columnId);
    if (!column?.accessorFn) return;
    cache[columnId] = column.accessorFn(row.original, row.index);
    return cache[columnId];
  }
  function row_getUniqueValues(row, columnId) {
    const cache = row._uniqueValuesCache;
    if (hasOwn(cache, columnId)) return cache[columnId];
    const column = row.table.getColumn(columnId);
    if (!column?.accessorFn) return;
    cache[columnId] = column.columnDef.getUniqueValues ? column.columnDef.getUniqueValues(row.original, row.index) : [row.getValue(columnId)];
    return cache[columnId];
  }
  function row_renderValue(row, columnId) {
    return row.getValue(columnId) ?? row.table.options.renderFallbackValue;
  }
  function row_getLeafRows(row) {
    return flattenBy(row.subRows, (d) => d.subRows);
  }
  function table_getMaxSubRowDepth(table) {
    const rows = table.getCoreRowModel().flatRows;
    let maxDepth = 0;
    for (let i = 0; i < rows.length; i++) maxDepth = Math.max(maxDepth, rows[i].depth);
    return maxDepth;
  }
  function row_getParentRow(row) {
    if (!row.parentId) return;
    return row.table.getCoreRowModel().rowsById[row.parentId] ?? row.table.getRow(row.parentId, true);
  }
  function row_getParentRows(row) {
    const parentRows = [];
    let currentRow = row;
    while (true) {
      const parentRow = currentRow.getParentRow();
      if (!parentRow) break;
      parentRows.push(parentRow);
      currentRow = parentRow;
    }
    return parentRows.reverse();
  }
  function row_getAllCells(row) {
    const columns = row.table.getAllLeafColumns();
    let cache = row._cellsCache;
    if (!cache) cache = row._cellsCache = /* @__PURE__ */ new WeakMap();
    const cells = new Array(columns.length);
    for (let i = 0; i < columns.length; i++) {
      const column = columns[i];
      let cell = cache.get(column);
      if (!cell) {
        cell = constructCell(column, row, row.table);
        cache.set(column, cell);
      }
      cells[i] = cell;
    }
    return cells;
  }
  function row_getAllCellsByColumnId(row) {
    const result = makeObjectMap();
    const cells = row.getAllCells();
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      result[cell.column.id] = cell;
    }
    return result;
  }
  function table_getRowId(originalRow, table, index, parent) {
    return table.options.getRowId?.(originalRow, index, parent) ?? (parent ? `${parent.id}.${index}` : String(index));
  }
  function table_getRow(table, rowId, searchAll) {
    let row = (searchAll ? table.getPrePaginatedRowModel() : table.getRowModel()).rowsById[rowId];
    if (!row) {
      row = table.getCoreRowModel().rowsById[rowId];
      if (!row) {
        if (false) throw new Error(`getRow could not find row with ID: ${rowId}`);
        throw new Error();
      }
    }
    return row;
  }

  // node_modules/@tanstack/table-core/dist/core/rows/coreRowsFeature.js
  var coreRowsFeature = {
    assignRowPrototype: (prototype, table) => {
      assignLazyRowValueCache(prototype, "_uniqueValuesCache", uniqueValuesKey);
      assignPrototypeAPIs("coreRowsFeature", prototype, table, {
        row_getDisplayIndex: { fn: row_getDisplayIndex },
        row_getAllCellsByColumnId: {
          fn: row_getAllCellsByColumnId,
          memoDeps: (row) => [row.getAllCells()]
        },
        row_getAllCells: {
          fn: row_getAllCells,
          memoDeps: (row) => [row.table.getAllLeafColumns()]
        },
        row_getLeafRows: {
          fn: row_getLeafRows,
          memoDeps: (row) => [row.subRows]
        },
        row_getParentRow: { fn: row_getParentRow },
        row_getParentRows: { fn: row_getParentRows },
        row_getUniqueValues: { fn: row_getUniqueValues },
        row_getValue: { fn: row_getValue },
        row_renderValue: { fn: row_renderValue }
      });
      table._coreGetValue = prototype.getValue;
      table._coreGetUniqueValues = prototype.getUniqueValues;
    },
    constructTableAPIs: (table) => {
      assignTableAPIs("coreRowsFeature", table, {
        table_getRowsInDisplayOrder: {
          fn: () => table_getRowsInDisplayOrder(table),
          memoDeps: () => [
            table.getPrePaginatedRowModel().rows,
            table.options.paginateExpandedRows,
            table.options.paginateExpandedRows === false ? table.atoms.expanded?.get() : void 0
          ]
        },
        table_getRowId: { fn: (originalRow, index, parent) => table_getRowId(originalRow, table, index, parent) },
        table_getRow: { fn: (id, searchAll) => table_getRow(table, id, searchAll) },
        table_getMaxSubRowDepth: {
          fn: () => table_getMaxSubRowDepth(table),
          memoDeps: () => [table.getCoreRowModel()]
        }
      });
      table._coreGetRow = table.getRow;
    }
  };

  // node_modules/@tanstack/table-core/dist/core/table/coreTablesFeature.utils.js
  function table_syncExternalStateToBaseAtoms(table, capturedState, compare = (currentState, externalState) => currentState === externalState) {
    const state = capturedState === void 0 ? table.options.state : capturedState;
    table._reactivity.batch(() => {
      if (state) for (const key in state) {
        const baseAtom = table.baseAtoms[key];
        if (!baseAtom) continue;
        const rawExternalState = state[key];
        const externalState = rawExternalState === void 0 ? table.initialState[key] : rawExternalState;
        if (!compare(table._reactivity.untrack(() => baseAtom.get()), externalState)) baseAtom.set(() => externalState);
      }
    });
  }
  function table_publishExternalState(table, state, compare = (currentState, externalState) => currentState === externalState) {
    table._reactivity.batch(() => {
      table_syncExternalStateToBaseAtoms(table, state, compare);
      table._reactivity.commit?.();
    });
  }
  function table_reset(table) {
    const snap = cloneState(table.initialState);
    table._reactivity.batch(() => {
      const keys = Object.keys(snap);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        table.baseAtoms[key].set(snap[key]);
      }
    });
    const features = Object.values(table._features);
    for (let i = 0; i < features.length; i++) features[i].resetTableInstanceData?.(table);
  }
  function table_mergeOptions(table, newOptions) {
    const { features, atoms, initialState } = table.options;
    if (!table.options.mergeOptions) return {
      ...table.options,
      ...newOptions,
      features,
      atoms,
      initialState
    };
    const mergedOptions = table.options.mergeOptions(table.options, newOptions);
    const descriptors = { ...Object.getOwnPropertyDescriptors(mergedOptions) };
    return Object.defineProperties(Object.create(Object.getPrototypeOf(mergedOptions)), {
      ...descriptors,
      features: {
        value: features,
        enumerable: true,
        configurable: true,
        writable: true
      },
      atoms: {
        value: atoms,
        enumerable: true,
        configurable: true,
        writable: true
      },
      initialState: {
        value: initialState,
        enumerable: true,
        configurable: true,
        writable: true
      }
    });
  }
  function table_setOptions(table, updater, options) {
    const mergedOptions = table_mergeOptions(table, functionalUpdate(updater, table.options));
    if (table.optionsStore) table.optionsStore.set(() => mergedOptions);
    else table.options = mergedOptions;
    if (options?.syncExternalState !== false) table_publishExternalState(table, mergedOptions.state ?? null);
  }

  // node_modules/@tanstack/table-core/dist/core/table/coreTablesFeature.js
  var coreTablesFeature = { constructTableAPIs: (table) => {
    assignTableAPIs("coreTablesFeature", table, {
      table_reset: { fn: () => table_reset(table) },
      table_setOptions: { fn: (updater) => table_setOptions(table, updater) }
    });
  } };

  // node_modules/@tanstack/table-core/dist/core/coreFeatures.js
  var coreFeatures = {
    coreCellsFeature,
    coreColumnsFeature,
    coreHeadersFeature,
    coreRowModelsFeature,
    coreRowsFeature,
    coreTablesFeature
  };

  // node_modules/@tanstack/table-core/dist/helpers/columnHelper.js
  function createColumnHelper() {
    return {
      accessor: (accessor, column) => {
        return typeof accessor === "function" ? {
          ...column,
          accessorFn: accessor
        } : {
          ...column,
          accessorKey: accessor
        };
      },
      columns: (columns) => columns,
      display: (column) => column,
      group: (column) => column
    };
  }

  // node_modules/@tanstack/table-core/dist/helpers/tableFeatures.js
  function tableFeatures(features) {
    return features;
  }

  // node_modules/@tanstack/store/dist/alien.js
  // @__NO_SIDE_EFFECTS__
  function createReactiveSystem({ update, notify, unwatched }) {
    return {
      link: link2,
      unlink: unlink2,
      propagate: propagate2,
      checkDirty: checkDirty2,
      shallowPropagate: shallowPropagate2
    };
    function link2(dep, sub, version) {
      const prevDep = sub.depsTail;
      if (prevDep !== void 0 && prevDep.dep === dep) return;
      const nextDep = prevDep !== void 0 ? prevDep.nextDep : sub.deps;
      if (nextDep !== void 0 && nextDep.dep === dep) {
        nextDep.version = version;
        sub.depsTail = nextDep;
        return;
      }
      const prevSub = dep.subsTail;
      if (prevSub !== void 0 && prevSub.version === version && prevSub.sub === sub) return;
      const newLink = sub.depsTail = dep.subsTail = {
        version,
        dep,
        sub,
        prevDep,
        nextDep,
        prevSub,
        nextSub: void 0
      };
      if (nextDep !== void 0) nextDep.prevDep = newLink;
      if (prevDep !== void 0) prevDep.nextDep = newLink;
      else sub.deps = newLink;
      if (prevSub !== void 0) prevSub.nextSub = newLink;
      else dep.subs = newLink;
    }
    function unlink2(link3, sub = link3.sub) {
      const dep = link3.dep;
      const prevDep = link3.prevDep;
      const nextDep = link3.nextDep;
      const nextSub = link3.nextSub;
      const prevSub = link3.prevSub;
      if (nextDep !== void 0) nextDep.prevDep = prevDep;
      else sub.depsTail = prevDep;
      if (prevDep !== void 0) prevDep.nextDep = nextDep;
      else sub.deps = nextDep;
      if (nextSub !== void 0) nextSub.prevSub = prevSub;
      else dep.subsTail = prevSub;
      if (prevSub !== void 0) prevSub.nextSub = nextSub;
      else if ((dep.subs = nextSub) === void 0) unwatched(dep);
      return nextDep;
    }
    function propagate2(link3) {
      let next = link3.nextSub;
      let stack;
      top: do {
        const sub = link3.sub;
        let flags = sub.flags;
        if (!(flags & 60)) sub.flags = flags | 32;
        else if (!(flags & (4 | 8))) flags = 0;
        else if (!(flags & 4)) sub.flags = flags & ~8 | 32;
        else if (!(flags & (16 | 32)) && isValidLink(link3, sub)) {
          sub.flags = flags | (8 | 32);
          flags &= 1;
        } else flags = 0;
        if (flags & 2) notify(sub);
        if (flags & 1) {
          const subSubs = sub.subs;
          if (subSubs !== void 0) {
            const nextSub = (link3 = subSubs).nextSub;
            if (nextSub !== void 0) {
              stack = {
                value: next,
                prev: stack
              };
              next = nextSub;
            }
            continue;
          }
        }
        if ((link3 = next) !== void 0) {
          next = link3.nextSub;
          continue;
        }
        while (stack !== void 0) {
          link3 = stack.value;
          stack = stack.prev;
          if (link3 !== void 0) {
            next = link3.nextSub;
            continue top;
          }
        }
        break;
      } while (true);
    }
    function checkDirty2(link3, sub) {
      let stack;
      let checkDepth = 0;
      let dirty = false;
      top: do {
        const dep = link3.dep;
        const flags = dep.flags;
        if (sub.flags & 16) dirty = true;
        else if ((flags & (1 | 16)) === (1 | 16)) {
          if (update(dep)) {
            const subs = dep.subs;
            if (subs.nextSub !== void 0) shallowPropagate2(subs);
            dirty = true;
          }
        } else if ((flags & (1 | 32)) === (1 | 32)) {
          if (link3.nextSub !== void 0 || link3.prevSub !== void 0) stack = {
            value: link3,
            prev: stack
          };
          link3 = dep.deps;
          sub = dep;
          ++checkDepth;
          continue;
        }
        if (!dirty) {
          const nextDep = link3.nextDep;
          if (nextDep !== void 0) {
            link3 = nextDep;
            continue;
          }
        }
        while (checkDepth--) {
          const firstSub = sub.subs;
          const hasMultipleSubs = firstSub.nextSub !== void 0;
          if (hasMultipleSubs) {
            link3 = stack.value;
            stack = stack.prev;
          } else link3 = firstSub;
          if (dirty) {
            if (update(sub)) {
              if (hasMultipleSubs) shallowPropagate2(firstSub);
              sub = link3.sub;
              continue;
            }
            dirty = false;
          } else sub.flags &= ~32;
          sub = link3.sub;
          const nextDep = link3.nextDep;
          if (nextDep !== void 0) {
            link3 = nextDep;
            continue top;
          }
        }
        return dirty;
      } while (true);
    }
    function shallowPropagate2(link3) {
      do {
        const sub = link3.sub;
        const flags = sub.flags;
        if ((flags & (32 | 16)) === 32) {
          sub.flags = flags | 16;
          if ((flags & (2 | 4)) === 2) notify(sub);
        }
      } while ((link3 = link3.nextSub) !== void 0);
    }
    function isValidLink(checkLink, sub) {
      let link3 = sub.depsTail;
      while (link3 !== void 0) {
        if (link3 === checkLink) return true;
        link3 = link3.prevDep;
      }
      return false;
    }
  }

  // node_modules/@tanstack/store/dist/atom.js
  function toObserver(nextHandler, errorHandler, completionHandler) {
    const isObserver = typeof nextHandler === "object";
    const self = isObserver ? nextHandler : void 0;
    return {
      next: (isObserver ? nextHandler.next : nextHandler)?.bind(self),
      error: (isObserver ? nextHandler.error : errorHandler)?.bind(self),
      complete: (isObserver ? nextHandler.complete : completionHandler)?.bind(self)
    };
  }
  var queuedEffects = [];
  var cycle = 0;
  var { link, unlink, propagate, checkDirty, shallowPropagate } = /* @__PURE__ */ createReactiveSystem({
    update(atom) {
      return atom._update();
    },
    notify(effect2) {
      queuedEffects[queuedEffectsLength++] = effect2;
      effect2.flags &= ~2;
    },
    unwatched(atom) {
      if (atom.depsTail !== void 0) {
        atom.depsTail = void 0;
        atom.flags = 1 | 16;
        purgeDeps(atom);
      }
    }
  });
  var notifyIndex = 0;
  var queuedEffectsLength = 0;
  var activeSub;
  var batchDepth = 0;
  function batch(fn) {
    try {
      ++batchDepth;
      fn();
    } finally {
      if (!--batchDepth) flush();
    }
  }
  function purgeDeps(sub) {
    const depsTail = sub.depsTail;
    let dep = depsTail !== void 0 ? depsTail.nextDep : sub.deps;
    while (dep !== void 0) dep = unlink(dep, sub);
  }
  function flush() {
    if (batchDepth > 0) return;
    while (notifyIndex < queuedEffectsLength) {
      const effect2 = queuedEffects[notifyIndex];
      queuedEffects[notifyIndex++] = void 0;
      effect2.notify();
    }
    notifyIndex = 0;
    queuedEffectsLength = 0;
  }
  function createAtom(valueOrFn, options) {
    const isComputed = typeof valueOrFn === "function";
    const getter = valueOrFn;
    const atom = {
      _snapshot: isComputed ? void 0 : valueOrFn,
      subs: void 0,
      subsTail: void 0,
      deps: void 0,
      depsTail: void 0,
      flags: isComputed ? 0 : 1,
      get() {
        if (activeSub !== void 0) link(atom, activeSub, cycle);
        return atom._snapshot;
      },
      subscribe(observerOrFn) {
        const obs = toObserver(observerOrFn);
        const observed = { current: false };
        const e = effect(() => {
          atom.get();
          if (!observed.current) observed.current = true;
          else {
            activeSub = void 0;
            obs.next?.(atom._snapshot);
          }
        });
        return { unsubscribe: () => {
          e.stop();
        } };
      },
      _update(getValue) {
        const prevSub = activeSub;
        const compare = options?.compare ?? Object.is;
        if (isComputed) {
          activeSub = atom;
          ++cycle;
          atom.depsTail = void 0;
        } else if (getValue === void 0) return false;
        if (isComputed) atom.flags = 1 | 4;
        try {
          const oldValue = atom._snapshot;
          const newValue = typeof getValue === "function" ? getValue(oldValue) : getValue === void 0 && isComputed ? getter(oldValue) : getValue;
          if (oldValue === void 0 || !compare(oldValue, newValue)) {
            atom._snapshot = newValue;
            return true;
          }
          return false;
        } finally {
          activeSub = prevSub;
          if (isComputed) atom.flags &= ~4;
          purgeDeps(atom);
        }
      }
    };
    if (isComputed) {
      atom.flags = 1 | 16;
      atom.get = function() {
        const flags = atom.flags;
        if (flags & 16 || flags & 32 && checkDirty(atom.deps, atom)) {
          if (atom._update()) {
            const subs = atom.subs;
            if (subs !== void 0) shallowPropagate(subs);
          }
        } else if (flags & 32) atom.flags = flags & ~32;
        if (activeSub !== void 0) link(atom, activeSub, cycle);
        return atom._snapshot;
      };
    } else atom.set = function(valueOrFn2) {
      if (atom._update(valueOrFn2)) {
        const subs = atom.subs;
        if (subs !== void 0) {
          propagate(subs);
          shallowPropagate(subs);
          flush();
        }
      }
    };
    return atom;
  }
  function effect(fn) {
    const run = () => {
      const prevSub = activeSub;
      activeSub = effectObj;
      ++cycle;
      effectObj.depsTail = void 0;
      effectObj.flags = 2 | 4;
      try {
        return fn();
      } finally {
        activeSub = prevSub;
        effectObj.flags &= ~4;
        purgeDeps(effectObj);
      }
    };
    const effectObj = {
      deps: void 0,
      depsTail: void 0,
      subs: void 0,
      subsTail: void 0,
      flags: 2 | 4,
      notify() {
        const flags = this.flags;
        if (flags & 16 || flags & 32 && checkDirty(this.deps, this)) run();
        else this.flags = 2;
      },
      stop() {
        this.flags = 0;
        this.depsTail = void 0;
        purgeDeps(this);
      }
    };
    run();
    return effectObj;
  }

  // node_modules/@tanstack/store/dist/shallow.js
  function shallow(objA, objB) {
    if (Object.is(objA, objB)) return true;
    if (typeof objA !== "object" || objA === null || typeof objB !== "object" || objB === null) return false;
    if (objA instanceof Map && objB instanceof Map) {
      if (objA.size !== objB.size) return false;
      for (const [k, v] of objA) if (!objB.has(k) || !Object.is(v, objB.get(k))) return false;
      return true;
    }
    if (objA instanceof Set && objB instanceof Set) {
      if (objA.size !== objB.size) return false;
      for (const v of objA) if (!objB.has(v)) return false;
      return true;
    }
    if (objA instanceof Date && objB instanceof Date) {
      if (objA.getTime() !== objB.getTime()) return false;
      return true;
    }
    const keysA = getOwnKeys(objA);
    if (keysA.length !== getOwnKeys(objB).length) return false;
    for (let i = 0; i < keysA.length; i++) if (!Object.prototype.hasOwnProperty.call(objB, keysA[i]) || !Object.is(objA[keysA[i]], objB[keysA[i]])) return false;
    return true;
  }
  function getOwnKeys(obj) {
    return Object.keys(obj).concat(Object.getOwnPropertySymbols(obj));
  }

  // node_modules/@tanstack/table-core/dist/core/reactivity/coreReactivityFeature.utils.js
  function atomToStore(atom) {
    const store = atom;
    Object.defineProperty(atom, "state", { get() {
      return atom.get();
    } });
    if ("set" in atom) store.setState = atom.set.bind(atom);
    return store;
  }

  // node_modules/@tanstack/table-core/dist/core/table/constructTable.js
  var optionsAccessor = {
    configurable: true,
    enumerable: true,
    get() {
      return this._getOptionsStore().get();
    },
    set(value) {
      this._getOptionsStore().set(() => value);
    }
  };
  function getInitialTableState(features, initialState = {}) {
    Object.values(features).forEach((feature) => {
      initialState = feature.getInitialState?.(initialState) ?? initialState;
    });
    return cloneState(initialState);
  }
  function constructTable(tableOptions) {
    const _reactivity = tableOptions.features.coreReactivityFeature;
    const { aggregationFns, columnMeta: _columnMeta, coreRowModel, expandedRowModel, facetedMinMaxValues, facetedRowModel, facetedUniqueValues, filterFns, filterMeta: _filterMeta, filteredRowModel, groupedRowModel, paginatedRowModel, sortFns: sortFns2, sortedRowModel, tableMeta: _tableMeta, ...features } = tableOptions.features;
    const table = {
      _getOptionsStore: () => table.optionsStore,
      _cellInstanceInitFns: [],
      _columnInstanceInitFns: [],
      _features: {
        ...coreFeatures,
        ...features
      },
      _headerGroupInstanceInitFns: [],
      _headerInstanceInitFns: [],
      _reactivity,
      _rowInstanceInitFns: [],
      _rowModelFns: {
        aggregationFns,
        filterFns,
        sortFns: sortFns2
      },
      _rowModels: {},
      atoms: {},
      baseAtoms: {}
    };
    const featuresList = Object.values(table._features);
    const mergedOptions = {
      ...featuresList.reduce((obj, feature) => {
        return Object.assign(obj, feature.getDefaultTableOptions?.(table));
      }, {}),
      ...tableOptions
    };
    if (_reactivity.wrapExternalAtoms && mergedOptions.atoms) for (const [atomKey, _atom] of Object.entries(mergedOptions.atoms)) {
      const atom = _atom;
      const wrappedAtom = _reactivity.createWritableAtom(atom.get(), { debugName: `externalAtom/${atomKey}` });
      mergedOptions.atoms[atomKey] = wrappedAtom;
      let syncExternal = false;
      const syncAtomToWrappedSub = atom.subscribe((value) => {
        if (syncExternal) return;
        wrappedAtom.set(value);
      });
      const syncWrappedToAtomSub = wrappedAtom.subscribe((value) => {
        syncExternal = true;
        atom.set(value);
        syncExternal = false;
      });
      _reactivity.addSubscription(syncAtomToWrappedSub);
      _reactivity.addSubscription(syncWrappedToAtomSub);
    }
    if (_reactivity.createOptionsStore) {
      table.optionsStore = _reactivity.createWritableAtom(mergedOptions, { debugName: "table/optionsStore" });
      Object.defineProperty(table, "options", optionsAccessor);
    } else table.options = mergedOptions;
    table.initialState = getInitialTableState(table._features, table.options.initialState);
    const stateKeys = Object.keys(table.initialState);
    for (let i = 0; i < stateKeys.length; i++) {
      const key = stateKeys[i];
      table.baseAtoms[key] = _reactivity.createWritableAtom(table.initialState[key], { debugName: `table/baseAtoms/${key}` });
      table.atoms[key] = _reactivity.createReadonlyAtom(() => {
        const options = table.options;
        const externalAtom = options.atoms?.[key];
        const reactiveState = externalAtom ? externalAtom.get() : table.baseAtoms[key].get();
        if (externalAtom) return reactiveState;
        const controlledState = options.state;
        if (controlledState && hasOwn(controlledState, key)) {
          const controlledValue = controlledState[key];
          return controlledValue === void 0 ? table.initialState[key] : controlledValue;
        }
        return reactiveState;
      }, { debugName: `table/atoms/${key}` });
    }
    table_syncExternalStateToBaseAtoms(table);
    table.store = atomToStore(_reactivity.createReadonlyAtom(() => {
      const snapshot = {};
      for (let i = 0; i < stateKeys.length; i++) {
        const key = stateKeys[i];
        snapshot[key] = table.atoms[key].get();
      }
      return snapshot;
    }, {
      compare: shallow,
      debugName: "table/store"
    }));
    for (let i = 0; i < featuresList.length; i++) {
      const feature = featuresList[i];
      feature.initTableInstanceData?.(table);
      if (feature.initCellInstanceData) table._cellInstanceInitFns.push(feature.initCellInstanceData.bind(feature));
      if (feature.initColumnInstanceData) table._columnInstanceInitFns.push(feature.initColumnInstanceData.bind(feature));
      if (feature.initHeaderGroupInstanceData) table._headerGroupInstanceInitFns.push(feature.initHeaderGroupInstanceData.bind(feature));
      if (feature.initHeaderInstanceData) table._headerInstanceInitFns.push(feature.initHeaderInstanceData.bind(feature));
      if (feature.initRowInstanceData) table._rowInstanceInitFns.push(feature.initRowInstanceData.bind(feature));
      feature.constructTableAPIs?.(table);
    }
    if (false) {
      const features2 = Object.keys(table._features);
      const rowModels = Object.entries({
        coreRowModel,
        filteredRowModel,
        groupedRowModel,
        sortedRowModel,
        expandedRowModel,
        paginatedRowModel,
        facetedRowModel,
        facetedMinMaxValues,
        facetedUniqueValues
      }).filter(([, factory]) => factory).map(([key]) => key);
      const states = Object.keys(table.initialState);
      console.log(`Constructing Table Instance

  Features:   ${features2.join("\n              ")}

  Row Models: ${rowModels.length ? rowModels.join("\n              ") : "(none)"}

  States:     ${states.join("\n              ")}
`, { table });
    }
    return table;
  }

  // node_modules/@tanstack/table-core/dist/features/column-filtering/columnFilteringFeature.utils.js
  function getDefaultColumnFiltersState() {
    return [];
  }
  function column_getAutoFilterFn(column) {
    const filterFns = column.table._rowModelFns.filterFns;
    const rows = column.table.getCoreRowModel().flatRows;
    let value;
    for (let i = 0; i < rows.length; i++) {
      const rowValue = rows[i].getValue(column.id);
      if (rowValue !== null && rowValue !== void 0) {
        value = rowValue;
        break;
      }
    }
    let filterFnName;
    if (typeof value === "string") filterFnName = "includesString";
    else if (typeof value === "number") filterFnName = "inNumberRange";
    else if (typeof value === "boolean") filterFnName = "equals";
    else if (Array.isArray(value)) filterFnName = "arrIncludes";
    else if (Object.prototype.toString.call(value) === "[object Date]") filterFnName = "inDateRange";
    else if (value !== null && typeof value === "object") filterFnName = "equals";
    else filterFnName = "weakEquals";
    const filterFn = filterFns?.[filterFnName];
    if (false) console.warn(`filterFn '${filterFnName}' (auto) for column '${column.id}' is not registered`);
    return filterFn;
  }
  function column_getFilterFn(column) {
    let filterFn = null;
    const filterFns = column.table._rowModelFns.filterFns;
    filterFn = isFunction(column.columnDef.filterFn) ? column.columnDef.filterFn : column.columnDef.filterFn === "auto" ? column_getAutoFilterFn(column) : filterFns?.[column.columnDef.filterFn];
    if (false) console.warn(`filterFn '${String(column.columnDef.filterFn)}' for column '${column.id}' is not registered`);
    return filterFn ?? void 0;
  }
  function column_getCanFilter(column) {
    return (column.columnDef.enableColumnFilter ?? true) && (column.table.options.enableColumnFilters ?? true) && (column.table.options.enableFilters ?? true) && !!column.accessorFn;
  }
  function column_getIsFiltered(column) {
    return column_getFilterIndex(column) > -1;
  }
  function column_getFilterValue(column) {
    return column.table.atoms.columnFilters?.get()?.find((d) => d.id === column.id)?.value;
  }
  function column_getFilterIndex(column) {
    return column.table.atoms.columnFilters?.get()?.findIndex((d) => d.id === column.id) ?? -1;
  }
  function column_setFilterValue(column, value) {
    table_setColumnFilters(column.table, (old) => {
      const filterFn = column_getFilterFn(column);
      const previousFilter = old.find((d) => d.id === column.id);
      const newFilter = functionalUpdate(value, previousFilter ? previousFilter.value : void 0);
      if (shouldAutoRemoveFilter(filterFn, newFilter, column)) return old.filter((d) => d.id !== column.id);
      const newFilterObj = {
        id: column.id,
        value: newFilter
      };
      if (previousFilter) return old.map((d) => {
        if (d.id === column.id) return newFilterObj;
        return d;
      });
      if (old.length) return [...old, newFilterObj];
      return [newFilterObj];
    });
  }
  function table_setColumnFilters(table, updater) {
    const leafColumnsById = table.getAllLeafColumnsById();
    const updateFn = (old) => {
      return functionalUpdate(updater, old).filter((filter) => {
        const column = leafColumnsById[filter.id];
        if (column) {
          if (shouldAutoRemoveFilter(column_getFilterFn(column), filter.value, column)) return false;
        }
        return true;
      });
    };
    setStateSlice(table, "columnFilters", updateFn);
  }
  function table_resetColumnFilters(table, defaultState) {
    table_setColumnFilters(table, defaultState ? [] : cloneState(table.initialState.columnFilters ?? []));
  }
  function shouldAutoRemoveFilter(filterFn, value, column) {
    if (typeof value === "undefined") return true;
    if (filterFn?.autoRemove) return !!filterFn.autoRemove(value, column);
    return typeof value === "string" && !value;
  }

  // node_modules/@tanstack/table-core/dist/features/column-filtering/rowFilterResults.js
  var livePass;
  function setFilterPass(pass) {
    if (pass) {
      pass.parent = livePass;
      livePass = pass;
    } else if (livePass) {
      const prev = livePass.parent;
      livePass.parent = void 0;
      livePass = prev;
    }
  }
  function findLivePass(row) {
    for (let p = livePass; p; p = p.parent) if (p.row === row) return p;
  }
  function markDirty(token) {
    if (token) token.dirty = true;
    for (let p = livePass; p; p = p.parent) p.token.dirty = true;
  }
  function getPassResults(pass, bits) {
    return pass.states[bits] ??= {
      bits,
      ids: pass.ids,
      token: pass.token
    };
  }
  function setMaps(row, flags, meta, state) {
    const maps = {
      flags,
      meta,
      state
    };
    const active = findLivePass(row);
    if (active) active.rowMaps = maps;
    return row._filterResults = maps;
  }
  function getMaps(row) {
    const active = findLivePass(row);
    const state = active ? active.rowMaps ?? active : row._filterResults;
    return state && state.bits === void 0 ? state : setMaps(row, 0, 0, state);
  }
  function readFlags(maps) {
    const flags = makeObjectMap();
    const { state } = maps;
    if (state) {
      const { bits, ids } = state;
      for (let i = 0; bits >> i > 1; i++) flags[ids[i]] = (bits >> i & 1) === 1;
    }
    markDirty(state?.token);
    return flags;
  }
  function readMeta(maps) {
    const m = makeObjectMap();
    if (maps.mId !== void 0) {
      m[maps.mId] = maps.mVal;
      maps.mId = maps.mVal = void 0;
    }
    return m;
  }
  function assignRowFilterResults(prototype) {
    Object.defineProperties(prototype, {
      _hasFilterAccessors: { value: true },
      columnFilters: {
        configurable: true,
        enumerable: true,
        get() {
          const maps = getMaps(this);
          return maps.flags === 0 ? maps.flags = readFlags(maps) : maps.flags;
        },
        set(flags) {
          const active = findLivePass(this);
          if (active) active.replaced ??= this.columnFilters;
          const maps = getMaps(this);
          markDirty(maps.state?.token);
          setMaps(this, flags, this.columnFiltersMeta, maps.state);
        }
      },
      columnFiltersMeta: {
        configurable: true,
        enumerable: true,
        get() {
          const maps = getMaps(this);
          return maps.meta === 0 ? maps.meta = readMeta(maps) : maps.meta;
        },
        set(meta) {
          setMaps(this, this.columnFilters, meta, getMaps(this).state);
        }
      }
    });
  }
  function initRowFilterResults(row) {
    row._filterResults = void 0;
  }
  function shareRowFilterResults(clone, source) {
    if (source._hasFilterAccessors) clone._filterResults = getMaps(source);
    else {
      clone.columnFilters = source.columnFilters;
      clone.columnFiltersMeta = source.columnFiltersMeta;
    }
  }
  function getFilterFlagsMask(ids, filterIds) {
    let mask = 0;
    for (let i = 0; i < filterIds.length; i++) {
      const bit = ids.lastIndexOf(filterIds[i]);
      if (bit >= 0) mask |= 1 << bit;
    }
    return mask;
  }
  function checkFlagsMap(flags, filterIds) {
    if (!flags) return true;
    for (let i = 0; i < filterIds.length; i++) if (flags[filterIds[i]] === false) return false;
    return true;
  }
  function createFilterFlagsPredicate(filterIds) {
    let maskIds;
    let mask = 0;
    return (row) => {
      let state = row._filterResults;
      if (state && state.bits === void 0) {
        if (state.flags !== 0) return checkFlagsMap(state.flags, filterIds);
        state = state.state;
      }
      if (!state) return checkFlagsMap(row.columnFilters, filterIds);
      if (state.ids !== maskIds) mask = getFilterFlagsMask(maskIds = state.ids, filterIds);
      return (state.bits & mask) === mask;
    };
  }

  // node_modules/@tanstack/table-core/dist/features/column-filtering/columnFilteringFeature.js
  var columnFilteringFeature = {
    getInitialState: (initialState) => {
      return {
        columnFilters: getDefaultColumnFiltersState(),
        ...initialState
      };
    },
    getDefaultColumnDef: () => {
      return { filterFn: "auto" };
    },
    getDefaultTableOptions: (table) => {
      return {
        onColumnFiltersChange: makeStateUpdater("columnFilters", table),
        filterFromLeafRows: false,
        maxLeafRowFilterDepth: 100
      };
    },
    assignColumnPrototype: (prototype, table) => {
      assignPrototypeAPIs("columnFilteringFeature", prototype, table, {
        column_getAutoFilterFn: { fn: column_getAutoFilterFn },
        column_getFilterFn: { fn: column_getFilterFn },
        column_getCanFilter: { fn: column_getCanFilter },
        column_getIsFiltered: { fn: column_getIsFiltered },
        column_getFilterValue: { fn: column_getFilterValue },
        column_getFilterIndex: { fn: column_getFilterIndex },
        column_setFilterValue: { fn: column_setFilterValue }
      });
    },
    assignRowPrototype: assignRowFilterResults,
    initRowInstanceData: initRowFilterResults,
    constructTableAPIs: (table) => {
      assignTableAPIs("columnFilteringFeature", table, {
        table_setColumnFilters: { fn: (updater) => table_setColumnFilters(table, updater) },
        table_resetColumnFilters: { fn: (defaultState) => table_resetColumnFilters(table, defaultState) }
      });
    }
  };

  // node_modules/@tanstack/table-core/dist/features/column-ordering/columnOrderingFeature.utils.js
  function getDefaultColumnOrderState() {
    return [];
  }
  function table_getColumnIndexes(table) {
    const buildIndexes = (columns) => {
      const indexes = makeObjectMap();
      for (let i = 0; i < columns.length; i++) indexes[columns[i].id] = i;
      return indexes;
    };
    return {
      all: buildIndexes(getPinnedVisibleLeafColumns(table)),
      center: buildIndexes(getPinnedVisibleLeafColumns(table, "center")),
      start: buildIndexes(getPinnedVisibleLeafColumns(table, "start")),
      end: buildIndexes(getPinnedVisibleLeafColumns(table, "end"))
    };
  }
  function column_getIndex(column, position) {
    return callMemoOrStaticFn(column.table, "getColumnIndexes", table_getColumnIndexes)[position === "start" ? "start" : position === "end" ? "end" : position === "center" ? "center" : "all"][column.id] ?? -1;
  }
  function column_getIsFirstColumn(column, position) {
    return getPinnedVisibleLeafColumns(column.table, position)[0]?.id === column.id;
  }
  function column_getIsLastColumn(column, position) {
    const columns = getPinnedVisibleLeafColumns(column.table, position);
    return columns[columns.length - 1]?.id === column.id;
  }
  function table_setColumnOrder(table, updater) {
    setStateSlice(table, "columnOrder", updater);
  }
  function table_resetColumnOrder(table, defaultState) {
    table_setColumnOrder(table, defaultState ? [] : cloneState(table.initialState.columnOrder ?? []));
  }
  function table_getOrderColumnsFn(table) {
    const columnOrder = table.atoms.columnOrder?.get();
    return (columns) => {
      let orderedColumns = [];
      if (!columnOrder?.length) orderedColumns = columns;
      else {
        const remaining = /* @__PURE__ */ new Map();
        for (let i = 0; i < columns.length; i++) {
          const column = columns[i];
          remaining.set(column.id, column);
        }
        for (let i = 0; i < columnOrder.length; i++) {
          const id = columnOrder[i];
          const column = remaining.get(id);
          if (column) {
            orderedColumns.push(column);
            remaining.delete(id);
          }
        }
        for (let i = 0; i < columns.length; i++) {
          const column = columns[i];
          if (remaining.has(column.id)) orderedColumns.push(column);
        }
      }
      return orderColumns(table, orderedColumns);
    };
  }
  function orderColumns(table, leafColumns) {
    const grouping = table.atoms.grouping?.get() ?? [];
    const { groupedColumnMode } = table.options;
    if (!grouping.length || !groupedColumnMode) return leafColumns;
    const nonGroupingColumns = leafColumns.filter((col) => !grouping.includes(col.id));
    if (groupedColumnMode === "remove") return nonGroupingColumns;
    const leafColumnsById = /* @__PURE__ */ new Map();
    for (let i = 0; i < leafColumns.length; i++) {
      const col = leafColumns[i];
      leafColumnsById.set(col.id, col);
    }
    const groupingColumns = [];
    for (let i = 0; i < grouping.length; i++) {
      const col = leafColumnsById.get(grouping[i]);
      if (col) groupingColumns.push(col);
    }
    return [...groupingColumns, ...nonGroupingColumns];
  }

  // node_modules/@tanstack/table-core/dist/features/column-grouping/columnGroupingFeature.utils.js
  function getDefaultGroupingState() {
    return [];
  }
  function column_toggleGrouping(column) {
    table_setGrouping(column.table, (old) => {
      if (old.includes(column.id)) return old.filter((d) => d !== column.id);
      return [...old, column.id];
    });
  }
  function column_getCanGroup(column) {
    return (column.columnDef.enableGrouping ?? true) && (column.table.options.enableGrouping ?? true) && (!!column.accessorFn || !!column.columnDef.getGroupingValue);
  }
  function column_getIsGrouped(column) {
    return !!column.table.atoms.grouping?.get()?.includes(column.id);
  }
  function column_getGroupedIndex(column) {
    return column.table.atoms.grouping?.get()?.indexOf(column.id) ?? -1;
  }
  function column_getToggleGroupingHandler(column) {
    const canGroup = column_getCanGroup(column);
    return () => {
      if (!canGroup) return;
      column_toggleGrouping(column);
    };
  }
  function table_setGrouping(table, updater) {
    setStateSlice(table, "grouping", updater);
  }
  function table_resetGrouping(table, defaultState) {
    table_setGrouping(table, defaultState ? [] : cloneState(table.initialState.grouping ?? []));
  }
  function row_getIsGrouped(row) {
    return !!row.groupingColumnId;
  }
  function row_getGroupingValue(row, columnId) {
    if (row._groupingValuesCache && hasOwn(row._groupingValuesCache, columnId)) return row._groupingValuesCache[columnId];
    const column = row.table.getColumn(columnId);
    if (!column.columnDef.getGroupingValue) return row.getValue(columnId);
    if (row._groupingValuesCache) row._groupingValuesCache[columnId] = column.columnDef.getGroupingValue(row.original, row.index, row);
    return row._groupingValuesCache?.[columnId];
  }
  function cell_getIsGrouped(cell) {
    const row = cell.row;
    return cell.column.id === row.groupingColumnId && column_getIsGrouped(cell.column);
  }
  function cell_getIsPlaceholder(cell) {
    return !cell_getIsGrouped(cell) && column_getIsGrouped(cell.column);
  }

  // node_modules/@tanstack/table-core/dist/features/column-grouping/columnGroupingFeature.js
  var columnGroupingFeature = {
    getInitialState: (initialState) => {
      return {
        grouping: getDefaultGroupingState(),
        ...initialState
      };
    },
    getDefaultTableOptions: (table) => {
      return {
        onGroupingChange: makeStateUpdater("grouping", table),
        groupedColumnMode: "reorder"
      };
    },
    assignCellPrototype: (prototype, table) => {
      assignPrototypeAPIs("columnGroupingFeature", prototype, table, {
        cell_getIsGrouped: { fn: cell_getIsGrouped },
        cell_getIsPlaceholder: { fn: cell_getIsPlaceholder }
      });
    },
    assignColumnPrototype: (prototype, table) => {
      assignPrototypeAPIs("columnGroupingFeature", prototype, table, {
        column_toggleGrouping: { fn: column_toggleGrouping },
        column_getCanGroup: { fn: column_getCanGroup },
        column_getIsGrouped: { fn: column_getIsGrouped },
        column_getGroupedIndex: { fn: column_getGroupedIndex },
        column_getToggleGroupingHandler: { fn: column_getToggleGroupingHandler }
      });
    },
    assignRowPrototype: (prototype, table) => {
      assignLazyRowValueCache(prototype, "_groupingValuesCache", /* @__PURE__ */ Symbol());
      assignPrototypeAPIs("columnGroupingFeature", prototype, table, {
        row_getIsGrouped: { fn: row_getIsGrouped },
        row_getGroupingValue: { fn: row_getGroupingValue }
      });
    },
    constructTableAPIs: (table) => {
      assignTableAPIs("columnGroupingFeature", table, {
        table_setGrouping: { fn: (updater) => table_setGrouping(table, updater) },
        table_resetGrouping: { fn: (defaultState) => table_resetGrouping(table, defaultState) },
        table__orderGroupedColumns: { fn: (columns) => orderColumns(table, columns) }
      });
    }
  };

  // node_modules/@tanstack/table-core/dist/features/column-ordering/columnOrderingFeature.js
  var columnOrderingFeature = {
    getInitialState: (initialState) => {
      return {
        columnOrder: getDefaultColumnOrderState(),
        ...initialState
      };
    },
    getDefaultTableOptions: (table) => {
      return { onColumnOrderChange: makeStateUpdater("columnOrder", table) };
    },
    assignColumnPrototype: (prototype, table) => {
      assignPrototypeAPIs("columnOrderingFeature", prototype, table, {
        column_getIndex: { fn: column_getIndex },
        column_getIsFirstColumn: { fn: column_getIsFirstColumn },
        column_getIsLastColumn: { fn: column_getIsLastColumn }
      });
    },
    constructTableAPIs: (table) => {
      assignTableAPIs("columnOrderingFeature", table, {
        table_getColumnIndexes: {
          fn: () => table_getColumnIndexes(table),
          memoDeps: () => [
            table.options.columns,
            table.atoms.columnOrder?.get(),
            table.atoms.columnPinning?.get(),
            table.atoms.columnVisibility?.get(),
            table.atoms.grouping?.get(),
            table.options.groupedColumnMode
          ]
        },
        table_setColumnOrder: { fn: (updater) => table_setColumnOrder(table, updater) },
        table_resetColumnOrder: { fn: (defaultState) => table_resetColumnOrder(table, defaultState) },
        table_getOrderColumnsFn: {
          fn: () => table_getOrderColumnsFn(table),
          memoDeps: () => [
            table.atoms.columnOrder?.get(),
            table.atoms.grouping?.get(),
            table.options.groupedColumnMode
          ]
        }
      });
    }
  };

  // node_modules/@tanstack/table-core/dist/features/column-pinning/columnPinningFeature.utils.js
  function getDefaultColumnPinningState() {
    return {
      start: [],
      end: []
    };
  }
  function column_pin(column, position) {
    const leafColumns = column.getLeafColumns();
    const columnIds = [];
    for (let i = 0; i < leafColumns.length; i++) {
      const id = leafColumns[i].id;
      if (id) columnIds.push(id);
    }
    table_setColumnPinning(column.table, (old) => {
      if (position === "end") return {
        start: old.start.filter((d) => !columnIds.includes(d)),
        end: [...old.end.filter((d) => !columnIds.includes(d)), ...columnIds]
      };
      if (position === "start") return {
        start: [...old.start.filter((d) => !columnIds.includes(d)), ...columnIds],
        end: old.end.filter((d) => !columnIds.includes(d))
      };
      return {
        start: old.start.filter((d) => !columnIds.includes(d)),
        end: old.end.filter((d) => !columnIds.includes(d))
      };
    });
  }
  function column_getCanPin(column) {
    return column.getLeafColumns().some((leafColumn) => (leafColumn.columnDef.enablePinning ?? true) && (column.table.options.enableColumnPinning ?? true));
  }
  function column_getIsPinned(column) {
    const leafColumns = column.getLeafColumns();
    const { start, end } = column.table.atoms.columnPinning?.get() ?? getDefaultColumnPinningState();
    for (let i = 0; i < leafColumns.length; i++) if (start.includes(leafColumns[i].id)) return "start";
    for (let i = 0; i < leafColumns.length; i++) if (end.includes(leafColumns[i].id)) return "end";
    return false;
  }
  function column_getPinnedIndex(column) {
    const position = column_getIsPinned(column);
    return position ? column.table.atoms.columnPinning?.get()?.[position].indexOf(column.id) ?? -1 : 0;
  }
  function row_getCenterVisibleCells(row) {
    const allCells = getVisibleCells(row);
    const { start, end } = row.table.atoms.columnPinning?.get() ?? getDefaultColumnPinningState();
    if (!start.length && !end.length) return allCells;
    const startAndEnd = [...start, ...end];
    return allCells.filter((d) => !startAndEnd.includes(d.column.id));
  }
  function row_getStartVisibleCells(row) {
    const { start } = row.table.atoms.columnPinning?.get() ?? getDefaultColumnPinningState();
    if (!start.length) return [];
    const allVisibleCells = getVisibleCellsByColumnId(row);
    const cells = [];
    for (let i = 0; i < start.length; i++) {
      const cell = allVisibleCells[start[i]];
      if (cell) {
        cell.position = "start";
        cells.push(cell);
      }
    }
    return cells;
  }
  function row_getEndVisibleCells(row) {
    const { end } = row.table.atoms.columnPinning?.get() ?? getDefaultColumnPinningState();
    if (!end.length) return [];
    const allVisibleCells = getVisibleCellsByColumnId(row);
    const cells = [];
    for (let i = 0; i < end.length; i++) {
      const cell = allVisibleCells[end[i]];
      if (cell) {
        cell.position = "end";
        cells.push(cell);
      }
    }
    return cells;
  }
  function table_setColumnPinning(table, updater) {
    setStateSlice(table, "columnPinning", updater);
  }
  function table_resetColumnPinning(table, defaultState) {
    table_setColumnPinning(table, defaultState ? getDefaultColumnPinningState() : cloneState(table.initialState.columnPinning ?? getDefaultColumnPinningState()));
  }
  function table_getIsSomeColumnsPinned(table, position) {
    const pinningState = table.atoms.columnPinning?.get();
    if (!position) return Boolean(pinningState?.start.length || pinningState?.end.length);
    return Boolean(pinningState?.[position].length);
  }
  function table_getStartHeaderGroups(table) {
    const allColumns = table.getAllColumns();
    const leafColumnsById = table.getAllLeafColumnsById();
    const { start } = table.atoms.columnPinning?.get() ?? getDefaultColumnPinningState();
    const orderedLeafColumns = [];
    for (let i = 0; i < start.length; i++) {
      const column = leafColumnsById[start[i]];
      if (column && getIsColumnVisible(column)) orderedLeafColumns.push(column);
    }
    return buildHeaderGroups(allColumns, orderedLeafColumns, table, "start");
  }
  function table_getEndHeaderGroups(table) {
    const allColumns = table.getAllColumns();
    const leafColumnsById = table.getAllLeafColumnsById();
    const { end } = table.atoms.columnPinning?.get() ?? getDefaultColumnPinningState();
    const orderedLeafColumns = [];
    for (let i = 0; i < end.length; i++) {
      const column = leafColumnsById[end[i]];
      if (column && getIsColumnVisible(column)) orderedLeafColumns.push(column);
    }
    return buildHeaderGroups(allColumns, orderedLeafColumns, table, "end");
  }
  function table_getCenterHeaderGroups(table) {
    const allColumns = table.getAllColumns();
    let leafColumns = getVisibleLeafColumns(table);
    const { start, end } = table.atoms.columnPinning?.get() ?? getDefaultColumnPinningState();
    if (start.length || end.length) {
      const startAndEnd = [...start, ...end];
      leafColumns = leafColumns.filter((column) => !startAndEnd.includes(column.id));
    }
    return buildHeaderGroups(allColumns, leafColumns, table, "center");
  }
  function table_getStartFooterGroups(table) {
    return [...callMemoOrStaticFn(table, "getStartHeaderGroups", table_getStartHeaderGroups)].reverse();
  }
  function table_getEndFooterGroups(table) {
    return [...callMemoOrStaticFn(table, "getEndHeaderGroups", table_getEndHeaderGroups)].reverse();
  }
  function table_getCenterFooterGroups(table) {
    return [...callMemoOrStaticFn(table, "getCenterHeaderGroups", table_getCenterHeaderGroups)].reverse();
  }
  function table_getStartFlatHeaders(table) {
    const leftHeaderGroups = callMemoOrStaticFn(table, "getStartHeaderGroups", table_getStartHeaderGroups);
    const result = [];
    for (let i = 0; i < leftHeaderGroups.length; i++) {
      const headers = leftHeaderGroups[i].headers;
      for (let j = 0; j < headers.length; j++) result.push(headers[j]);
    }
    return result;
  }
  function table_getEndFlatHeaders(table) {
    const rightHeaderGroups = callMemoOrStaticFn(table, "getEndHeaderGroups", table_getEndHeaderGroups);
    const result = [];
    for (let i = 0; i < rightHeaderGroups.length; i++) {
      const headers = rightHeaderGroups[i].headers;
      for (let j = 0; j < headers.length; j++) result.push(headers[j]);
    }
    return result;
  }
  function table_getCenterFlatHeaders(table) {
    const centerHeaderGroups = callMemoOrStaticFn(table, "getCenterHeaderGroups", table_getCenterHeaderGroups);
    const result = [];
    for (let i = 0; i < centerHeaderGroups.length; i++) {
      const headers = centerHeaderGroups[i].headers;
      for (let j = 0; j < headers.length; j++) result.push(headers[j]);
    }
    return result;
  }
  function table_getStartLeafHeaders(table) {
    return callMemoOrStaticFn(table, "getStartFlatHeaders", table_getStartFlatHeaders).filter((header) => !header.subHeaders.length);
  }
  function table_getEndLeafHeaders(table) {
    return callMemoOrStaticFn(table, "getEndFlatHeaders", table_getEndFlatHeaders).filter((header) => !header.subHeaders.length);
  }
  function table_getCenterLeafHeaders(table) {
    return callMemoOrStaticFn(table, "getCenterFlatHeaders", table_getCenterFlatHeaders).filter((header) => !header.subHeaders.length);
  }
  function table_getStartLeafColumns(table) {
    const { start } = table.atoms.columnPinning?.get() ?? getDefaultColumnPinningState();
    const leafColumnsById = table.getAllLeafColumnsById();
    const result = [];
    for (let i = 0; i < start.length; i++) {
      const column = leafColumnsById[start[i]];
      if (column) result.push(column);
    }
    return result;
  }
  function table_getEndLeafColumns(table) {
    const { end } = table.atoms.columnPinning?.get() ?? getDefaultColumnPinningState();
    const leafColumnsById = table.getAllLeafColumnsById();
    const result = [];
    for (let i = 0; i < end.length; i++) {
      const column = leafColumnsById[end[i]];
      if (column) result.push(column);
    }
    return result;
  }
  function table_getCenterLeafColumns(table) {
    const { start, end } = table.atoms.columnPinning?.get() ?? getDefaultColumnPinningState();
    if (!start.length && !end.length) return table.getAllLeafColumns();
    const startAndEnd = [...start, ...end];
    return table.getAllLeafColumns().filter((d) => !startAndEnd.includes(d.id));
  }
  function table_getPinnedLeafColumns(table, position) {
    return !position ? table.getAllLeafColumns() : position === "start" ? callMemoOrStaticFn(table, "getStartLeafColumns", table_getStartLeafColumns) : position === "end" ? callMemoOrStaticFn(table, "getEndLeafColumns", table_getEndLeafColumns) : callMemoOrStaticFn(table, "getCenterLeafColumns", table_getCenterLeafColumns);
  }
  function table_getStartVisibleLeafColumns(table) {
    return callMemoOrStaticFn(table, "getStartLeafColumns", table_getStartLeafColumns).filter((column) => getIsColumnVisible(column));
  }
  function table_getEndVisibleLeafColumns(table) {
    return callMemoOrStaticFn(table, "getEndLeafColumns", table_getEndLeafColumns).filter((column) => getIsColumnVisible(column));
  }
  function table_getCenterVisibleLeafColumns(table) {
    return callMemoOrStaticFn(table, "getCenterLeafColumns", table_getCenterLeafColumns).filter((column) => getIsColumnVisible(column));
  }
  function table_getPinnedVisibleLeafColumns(table, position) {
    return !position ? getVisibleLeafColumns(table) : position === "start" ? callMemoOrStaticFn(table, "getStartVisibleLeafColumns", table_getStartVisibleLeafColumns) : position === "end" ? callMemoOrStaticFn(table, "getEndVisibleLeafColumns", table_getEndVisibleLeafColumns) : callMemoOrStaticFn(table, "getCenterVisibleLeafColumns", table_getCenterVisibleLeafColumns);
  }

  // node_modules/@tanstack/table-core/dist/features/column-pinning/orderByColumnPinning.js
  function orderByColumnPinning2(table, items, getColumnId, getItemsByColumnId) {
    const columnPinning = table.atoms.columnPinning?.get();
    if (!columnPinning || !columnPinning.start.length && !columnPinning.end.length) return items;
    const { start, end } = columnPinning;
    let itemsByColumnId = getItemsByColumnId?.();
    if (!itemsByColumnId) {
      itemsByColumnId = makeObjectMap();
      for (let i = 0; i < items.length; i++) itemsByColumnId[getColumnId(items[i])] = items[i];
    }
    const ordered = [];
    for (let i = 0; i < start.length; i++) {
      const item = itemsByColumnId[start[i]];
      if (item) ordered.push(item);
    }
    for (let i = 0; i < items.length; i++) {
      const columnId = getColumnId(items[i]);
      if (!start.includes(columnId) && !end.includes(columnId)) ordered.push(items[i]);
    }
    for (let i = 0; i < end.length; i++) {
      const item = itemsByColumnId[end[i]];
      if (item) ordered.push(item);
    }
    return ordered;
  }

  // node_modules/@tanstack/table-core/dist/features/column-pinning/columnPinningFeature.js
  var columnPinningFeature = {
    getInitialState: (initialState) => {
      return {
        columnPinning: {
          ...getDefaultColumnPinningState(),
          ...initialState.columnPinning
        },
        ...initialState
      };
    },
    getDefaultTableOptions: (table) => {
      return { onColumnPinningChange: makeStateUpdater("columnPinning", table) };
    },
    assignColumnPrototype: (prototype, table) => {
      assignPrototypeAPIs("columnPinningFeature", prototype, table, {
        column_pin: { fn: column_pin },
        column_getCanPin: { fn: column_getCanPin },
        column_getPinnedIndex: { fn: column_getPinnedIndex },
        column_getIsPinned: { fn: column_getIsPinned }
      });
    },
    assignRowPrototype: (prototype, table) => {
      assignPrototypeAPIs("columnPinningFeature", prototype, table, {
        row_getCenterVisibleCells: {
          fn: row_getCenterVisibleCells,
          memoDeps: (row) => [
            row.getAllCells(),
            row.table.atoms.columnPinning?.get(),
            row.table.atoms.columnVisibility?.get()
          ]
        },
        row_getStartVisibleCells: {
          fn: row_getStartVisibleCells,
          memoDeps: (row) => [
            row.getAllCells(),
            row.table.atoms.columnPinning?.get()?.start,
            row.table.atoms.columnVisibility?.get()
          ]
        },
        row_getEndVisibleCells: {
          fn: row_getEndVisibleCells,
          memoDeps: (row) => [
            row.getAllCells(),
            row.table.atoms.columnPinning?.get()?.end,
            row.table.atoms.columnVisibility?.get()
          ]
        }
      });
    },
    constructTableAPIs: (table) => {
      assignTableAPIs("columnPinningFeature", table, {
        table_setColumnPinning: { fn: (updater) => table_setColumnPinning(table, updater) },
        table_resetColumnPinning: { fn: (defaultState) => table_resetColumnPinning(table, defaultState) },
        table_getIsSomeColumnsPinned: { fn: (position) => table_getIsSomeColumnsPinned(table, position) },
        table__orderByColumnPinning: { fn: (items, getColumnId, getItemsByColumnId) => orderByColumnPinning2(table, items, getColumnId, getItemsByColumnId) },
        table_getStartHeaderGroups: {
          fn: () => table_getStartHeaderGroups(table),
          memoDeps: () => [
            table.getAllColumns(),
            getVisibleLeafColumns(table),
            table.atoms.columnPinning?.get()?.start,
            table.atoms.columnOrder?.get()
          ]
        },
        table_getCenterHeaderGroups: {
          fn: () => table_getCenterHeaderGroups(table),
          memoDeps: () => [
            table.getAllColumns(),
            getVisibleLeafColumns(table),
            table.atoms.columnPinning?.get(),
            table.atoms.columnOrder?.get()
          ]
        },
        table_getEndHeaderGroups: {
          fn: () => table_getEndHeaderGroups(table),
          memoDeps: () => [
            table.getAllColumns(),
            getVisibleLeafColumns(table),
            table.atoms.columnPinning?.get()?.end,
            table.atoms.columnOrder?.get()
          ]
        },
        table_getStartFooterGroups: {
          fn: () => table_getStartFooterGroups(table),
          memoDeps: () => [callMemoOrStaticFn(table, "getStartHeaderGroups", table_getStartHeaderGroups)]
        },
        table_getCenterFooterGroups: {
          fn: () => table_getCenterFooterGroups(table),
          memoDeps: () => [callMemoOrStaticFn(table, "getCenterHeaderGroups", table_getCenterHeaderGroups)]
        },
        table_getEndFooterGroups: {
          fn: () => table_getEndFooterGroups(table),
          memoDeps: () => [callMemoOrStaticFn(table, "getEndHeaderGroups", table_getEndHeaderGroups)]
        },
        table_getStartFlatHeaders: {
          fn: () => table_getStartFlatHeaders(table),
          memoDeps: () => [callMemoOrStaticFn(table, "getStartHeaderGroups", table_getStartHeaderGroups)]
        },
        table_getEndFlatHeaders: {
          fn: () => table_getEndFlatHeaders(table),
          memoDeps: () => [callMemoOrStaticFn(table, "getEndHeaderGroups", table_getEndHeaderGroups)]
        },
        table_getCenterFlatHeaders: {
          fn: () => table_getCenterFlatHeaders(table),
          memoDeps: () => [callMemoOrStaticFn(table, "getCenterHeaderGroups", table_getCenterHeaderGroups)]
        },
        table_getStartLeafHeaders: {
          fn: () => table_getStartLeafHeaders(table),
          memoDeps: () => [callMemoOrStaticFn(table, "getStartHeaderGroups", table_getStartHeaderGroups)]
        },
        table_getEndLeafHeaders: {
          fn: () => table_getEndLeafHeaders(table),
          memoDeps: () => [callMemoOrStaticFn(table, "getEndHeaderGroups", table_getEndHeaderGroups)]
        },
        table_getCenterLeafHeaders: {
          fn: () => table_getCenterLeafHeaders(table),
          memoDeps: () => [callMemoOrStaticFn(table, "getCenterHeaderGroups", table_getCenterHeaderGroups)]
        },
        table_getStartLeafColumns: {
          fn: () => table_getStartLeafColumns(table),
          memoDeps: () => [
            table.options.columns,
            table.atoms.columnPinning?.get(),
            table.atoms.columnOrder?.get(),
            table.atoms.grouping?.get(),
            table.options.groupedColumnMode
          ]
        },
        table_getEndLeafColumns: {
          fn: () => table_getEndLeafColumns(table),
          memoDeps: () => [
            table.options.columns,
            table.atoms.columnPinning?.get(),
            table.atoms.columnOrder?.get(),
            table.atoms.grouping?.get(),
            table.options.groupedColumnMode
          ]
        },
        table_getCenterLeafColumns: {
          fn: () => table_getCenterLeafColumns(table),
          memoDeps: () => [
            table.options.columns,
            table.atoms.columnPinning?.get(),
            table.atoms.columnOrder?.get(),
            table.atoms.grouping?.get(),
            table.options.groupedColumnMode
          ]
        },
        table_getPinnedLeafColumns: { fn: (position) => table_getPinnedLeafColumns(table, position) },
        table_getStartVisibleLeafColumns: {
          fn: () => table_getStartVisibleLeafColumns(table),
          memoDeps: () => [
            table.options.columns,
            table.atoms.columnPinning?.get(),
            table.atoms.columnVisibility?.get(),
            table.atoms.columnOrder?.get(),
            table.atoms.grouping?.get(),
            table.options.groupedColumnMode
          ]
        },
        table_getCenterVisibleLeafColumns: {
          fn: () => table_getCenterVisibleLeafColumns(table),
          memoDeps: () => [
            table.options.columns,
            table.atoms.columnPinning?.get(),
            table.atoms.columnVisibility?.get(),
            table.atoms.columnOrder?.get(),
            table.atoms.grouping?.get(),
            table.options.groupedColumnMode
          ]
        },
        table_getEndVisibleLeafColumns: {
          fn: () => table_getEndVisibleLeafColumns(table),
          memoDeps: () => [
            table.options.columns,
            table.atoms.columnPinning?.get(),
            table.atoms.columnVisibility?.get(),
            table.atoms.columnOrder?.get(),
            table.atoms.grouping?.get(),
            table.options.groupedColumnMode
          ]
        },
        table_getPinnedVisibleLeafColumns: { fn: (position) => table_getPinnedVisibleLeafColumns(table, position) }
      });
    }
  };

  // node_modules/@tanstack/table-core/dist/features/column-sizing/columnSizingFeature.utils.js
  function getDefaultColumnSizingState() {
    return makeObjectMap();
  }
  function getDefaultColumnSizingColumnDef() {
    return {
      size: 150,
      minSize: 20,
      maxSize: Number.MAX_SAFE_INTEGER
    };
  }
  function column_getSize(column) {
    const defaultSizes = getDefaultColumnSizingColumnDef();
    const columnSizing = column.table.atoms.columnSizing?.get();
    const columnSize = columnSizing && hasOwn(columnSizing, column.id) ? columnSizing[column.id] : void 0;
    return Math.min(Math.max(column.columnDef.minSize ?? defaultSizes.minSize, columnSize ?? column.columnDef.size ?? defaultSizes.size), column.columnDef.maxSize ?? defaultSizes.maxSize);
  }
  function buildColumnOffsets(columns) {
    const starts = makeObjectMap();
    const afters = makeObjectMap();
    const sizes = new Array(columns.length);
    let start = 0;
    for (let i = 0; i < columns.length; i++) {
      const column = columns[i];
      const size = callMemoOrStaticFn(column, "getSize", column_getSize);
      sizes[i] = size;
      starts[column.id] = start;
      start += size;
    }
    let after = 0;
    for (let i = columns.length - 1; i >= 0; i--) {
      afters[columns[i].id] = after;
      after += sizes[i];
    }
    return {
      starts,
      afters
    };
  }
  function table_getColumnOffsets(table) {
    return {
      all: buildColumnOffsets(getPinnedVisibleLeafColumns(table)),
      center: buildColumnOffsets(getPinnedVisibleLeafColumns(table, "center")),
      start: buildColumnOffsets(getPinnedVisibleLeafColumns(table, "start")),
      end: buildColumnOffsets(getPinnedVisibleLeafColumns(table, "end"))
    };
  }
  function toOffsetsKey(position) {
    return position === "start" ? "start" : position === "end" ? "end" : position === "center" ? "center" : "all";
  }
  function column_getStart(column, position) {
    return callMemoOrStaticFn(column.table, "getColumnOffsets", table_getColumnOffsets)[toOffsetsKey(position)].starts[column.id] ?? 0;
  }
  function column_getAfter(column, position) {
    return callMemoOrStaticFn(column.table, "getColumnOffsets", table_getColumnOffsets)[toOffsetsKey(position)].afters[column.id] ?? 0;
  }
  function column_resetSize(column) {
    table_setColumnSizing(column.table, (old) => {
      const rest = makeObjectMap();
      const columnIds = Object.keys(old);
      for (let i = 0; i < columnIds.length; i++) {
        const columnId = columnIds[i];
        if (columnId !== column.id) rest[columnId] = old[columnId];
      }
      return rest;
    });
  }
  function sumHeaderSize(header) {
    if (!header.subHeaders.length) return column_getSize(header.column);
    let sum = 0;
    for (let i = 0; i < header.subHeaders.length; i++) sum += sumHeaderSize(header.subHeaders[i]);
    return sum;
  }
  function header_getSize(header) {
    return sumHeaderSize(header);
  }
  function header_getStart(header) {
    if (header.index > 0) {
      const prevSiblingHeader = header.headerGroup?.headers[header.index - 1];
      if (prevSiblingHeader) return callMemoOrStaticFn(prevSiblingHeader, "getStart", header_getStart) + callMemoOrStaticFn(prevSiblingHeader, "getSize", header_getSize);
    }
    return 0;
  }
  function table_setColumnSizing(table, updater) {
    table.options.onColumnSizingChange?.(updater);
  }
  function table_resetColumnSizing(table, defaultState) {
    table_setColumnSizing(table, defaultState ? makeObjectMap() : Object.assign(makeObjectMap(), cloneState(table.initialState.columnSizing ?? {})));
  }
  function sumColumnSizes(columns) {
    let sum = 0;
    for (let i = 0; i < columns.length; i++) sum += callMemoOrStaticFn(columns[i], "getSize", column_getSize);
    return sum;
  }
  function table_getTotalSize(table) {
    return table.getHeaderGroups()[0]?.headers.reduce((sum, header) => {
      return sum + header_getSize(header);
    }, 0) ?? 0;
  }
  function table_getStartTotalSize(table) {
    return sumColumnSizes(getPinnedVisibleLeafColumns(table, "start"));
  }
  function table_getCenterTotalSize(table) {
    return sumColumnSizes(getPinnedVisibleLeafColumns(table, "center"));
  }
  function table_getEndTotalSize(table) {
    return sumColumnSizes(getPinnedVisibleLeafColumns(table, "end"));
  }

  // node_modules/@tanstack/table-core/dist/features/column-resizing/columnResizingFeature.utils.js
  function getDefaultColumnResizingState() {
    return {
      startOffset: null,
      startSize: null,
      deltaOffset: null,
      deltaPercentage: null,
      isResizingColumn: false,
      columnSizingStart: []
    };
  }
  function column_getCanResize(column) {
    return (column.columnDef.enableResizing ?? true) && (column.table.options.enableColumnResizing ?? true);
  }
  function column_getIsResizing(column) {
    return column.table.atoms.columnResizing?.get()?.isResizingColumn === column.id;
  }
  function header_getResizeHandler(header, _contextDocument) {
    const column = header.table.getColumn(header.column.id);
    const canResize = column_getCanResize(column);
    return (event) => {
      if (!canResize) return;
      if (isTouchStartEvent(event)) {
        if (event.touches.length > 1) return;
      }
      const startSize = header_getSize(header);
      const columnSizingStart = header.getLeafHeaders().map((leafHeader) => [leafHeader.column.id, column_getSize(leafHeader.column)]);
      const clientX = isTouchStartEvent(event) ? Math.round(event.touches[0].clientX) : event.clientX;
      const newColumnSizing = makeObjectMap();
      const updateOffset = (eventType, clientXPos) => {
        if (typeof clientXPos !== "number") return;
        const table = column.table;
        const isCommit = table.options.columnResizeMode === "onChange" || eventType === "end";
        table._reactivity.batch(() => {
          table_setColumnResizing(table, (old) => {
            const deltaDirection = table.options.columnResizeDirection === "rtl" ? -1 : 1;
            const deltaOffset = (clientXPos - (old.startOffset ?? 0)) * deltaDirection;
            const startSize2 = old.startSize ?? 0;
            const deltaPercentage = Math.max(startSize2 > 0 ? deltaOffset / startSize2 : 0, -0.999999);
            if (isCommit) {
              const columnSizingStart2 = old.columnSizingStart;
              for (let i = 0; i < columnSizingStart2.length; i++) {
                const entry = columnSizingStart2[i];
                const headerSize = entry[1];
                newColumnSizing[entry[0]] = Math.round(Math.max(headerSize > 0 ? headerSize + headerSize * deltaPercentage : deltaOffset / columnSizingStart2.length, 0) * 100) / 100;
              }
            }
            return {
              ...old,
              deltaOffset,
              deltaPercentage
            };
          });
          if (isCommit) table_setColumnSizing(table, (old) => Object.assign(makeObjectMap(), old, newColumnSizing));
        });
      };
      let moveRafId = null;
      let hasPendingMove = false;
      let latestMoveX;
      const flushMove = () => {
        if (hasPendingMove) {
          hasPendingMove = false;
          updateOffset("move", latestMoveX);
          moveRafId = requestAnimationFrame(flushMove);
        } else moveRafId = null;
      };
      const onMove = (clientXPos) => {
        latestMoveX = clientXPos;
        if (typeof requestAnimationFrame !== "function") {
          updateOffset("move", clientXPos);
          return;
        }
        if (moveRafId !== null) {
          hasPendingMove = true;
          return;
        }
        updateOffset("move", clientXPos);
        moveRafId = requestAnimationFrame(flushMove);
      };
      const onEnd = (clientXPos) => {
        if (moveRafId !== null) {
          cancelAnimationFrame(moveRafId);
          moveRafId = null;
          hasPendingMove = false;
        }
        column.table._reactivity.batch(() => {
          updateOffset("end", clientXPos ?? latestMoveX);
          table_setColumnResizing(column.table, (old) => ({
            ...old,
            isResizingColumn: false,
            startOffset: null,
            startSize: null,
            deltaOffset: null,
            deltaPercentage: null,
            columnSizingStart: []
          }));
        });
      };
      const contextDocument = _contextDocument || (typeof document !== "undefined" ? document : null);
      const mouseEvents = {
        moveHandler: (e) => onMove(e.clientX),
        upHandler: (e) => {
          contextDocument?.removeEventListener("mousemove", mouseEvents.moveHandler);
          contextDocument?.removeEventListener("mouseup", mouseEvents.upHandler);
          onEnd(e.clientX);
        }
      };
      const touchEvents = {
        moveHandler: (touchEvent) => {
          if (touchEvent.cancelable) {
            touchEvent.preventDefault();
            touchEvent.stopPropagation();
          }
          onMove(touchEvent.touches[0].clientX);
          return false;
        },
        upHandler: (e) => {
          removeTouchEvents();
          if (e.cancelable) {
            e.preventDefault();
            e.stopPropagation();
          }
          onEnd(e.touches[0]?.clientX);
        },
        cancelHandler: () => {
          removeTouchEvents();
          onEnd();
        }
      };
      const removeTouchEvents = () => {
        contextDocument?.removeEventListener("touchmove", touchEvents.moveHandler);
        contextDocument?.removeEventListener("touchend", touchEvents.upHandler);
        contextDocument?.removeEventListener("touchcancel", touchEvents.cancelHandler);
      };
      const passiveIfSupported = passiveEventSupported() ? { passive: false } : false;
      if (isTouchStartEvent(event)) {
        contextDocument?.addEventListener("touchmove", touchEvents.moveHandler, passiveIfSupported);
        contextDocument?.addEventListener("touchend", touchEvents.upHandler, passiveIfSupported);
        contextDocument?.addEventListener("touchcancel", touchEvents.cancelHandler, passiveIfSupported);
      } else {
        contextDocument?.addEventListener("mousemove", mouseEvents.moveHandler, passiveIfSupported);
        contextDocument?.addEventListener("mouseup", mouseEvents.upHandler, passiveIfSupported);
      }
      table_setColumnResizing(column.table, (old) => ({
        ...old,
        startOffset: clientX,
        startSize,
        deltaOffset: 0,
        deltaPercentage: 0,
        columnSizingStart,
        isResizingColumn: column.id
      }));
    };
  }
  function table_setColumnResizing(table, updater) {
    table.options.onColumnResizingChange?.(updater);
  }
  function table_resetHeaderSizeInfo(table, defaultState) {
    table_setColumnResizing(table, defaultState ? getDefaultColumnResizingState() : cloneState(table.initialState.columnResizing ?? getDefaultColumnResizingState()));
  }
  var passiveSupported = null;
  function passiveEventSupported() {
    if (typeof passiveSupported === "boolean") return passiveSupported;
    let supported = false;
    try {
      const options = { get passive() {
        supported = true;
        return false;
      } };
      const noop = () => {
      };
      window.addEventListener("test", noop, options);
      window.removeEventListener("test", noop);
    } catch (err) {
      supported = false;
    }
    passiveSupported = supported;
    return passiveSupported;
  }
  function isTouchStartEvent(e) {
    return e.type === "touchstart";
  }

  // node_modules/@tanstack/table-core/dist/features/column-resizing/columnResizingFeature.js
  var columnResizingFeature = {
    getInitialState: (initialState) => {
      return {
        columnResizing: getDefaultColumnResizingState(),
        ...initialState
      };
    },
    getDefaultTableOptions: (table) => {
      return {
        columnResizeMode: "onEnd",
        columnResizeDirection: "ltr",
        onColumnResizingChange: makeStateUpdater("columnResizing", table)
      };
    },
    assignColumnPrototype: (prototype, table) => {
      assignPrototypeAPIs("columnResizingFeature", prototype, table, {
        column_getCanResize: { fn: column_getCanResize },
        column_getIsResizing: { fn: column_getIsResizing }
      });
    },
    assignHeaderPrototype: (prototype, table) => {
      assignPrototypeAPIs("columnResizingFeature", prototype, table, { header_getResizeHandler: { fn: header_getResizeHandler } });
    },
    constructTableAPIs: (table) => {
      assignTableAPIs("columnResizingFeature", table, {
        table_setColumnResizing: { fn: (updater) => table_setColumnResizing(table, updater) },
        table_resetHeaderSizeInfo: { fn: (defaultState) => table_resetHeaderSizeInfo(table, defaultState) }
      });
    }
  };

  // node_modules/@tanstack/table-core/dist/features/column-sizing/columnSizingFeature.js
  var columnSizingFeature = {
    getInitialState: (initialState) => {
      return {
        columnSizing: getDefaultColumnSizingState(),
        ...initialState
      };
    },
    getDefaultColumnDef: () => {
      return getDefaultColumnSizingColumnDef();
    },
    getDefaultTableOptions: (table) => {
      return { onColumnSizingChange: makeStateUpdater("columnSizing", table) };
    },
    assignColumnPrototype: (prototype, table) => {
      assignPrototypeAPIs("columnSizingFeature", prototype, table, {
        column_getSize: {
          fn: column_getSize,
          memoDeps: (column) => [table.options.columns, table.atoms.columnSizing?.get()?.[column.id]]
        },
        column_getStart: { fn: column_getStart },
        column_getAfter: { fn: column_getAfter },
        column_resetSize: { fn: column_resetSize }
      });
    },
    assignHeaderPrototype: (prototype, table) => {
      assignPrototypeAPIs("columnSizingFeature", prototype, table, {
        header_getSize: {
          fn: header_getSize,
          memoDeps: (header) => [table.options.columns, header.column.columns.length > 0 ? table.atoms.columnSizing?.get() : table.atoms.columnSizing?.get()?.[header.column.id]]
        },
        header_getStart: {
          fn: header_getStart,
          memoDeps: () => [
            table.options.columns,
            table.atoms.columnSizing?.get(),
            table.atoms.columnOrder?.get(),
            table.atoms.columnPinning?.get(),
            table.atoms.columnVisibility?.get(),
            table.atoms.grouping?.get(),
            table.options.groupedColumnMode
          ]
        }
      });
    },
    constructTableAPIs: (table) => {
      assignTableAPIs("columnSizingFeature", table, {
        table_getColumnOffsets: {
          fn: () => table_getColumnOffsets(table),
          memoDeps: () => [
            table.options.columns,
            table.atoms.columnSizing?.get(),
            table.atoms.columnOrder?.get(),
            table.atoms.columnPinning?.get(),
            table.atoms.columnVisibility?.get(),
            table.atoms.grouping?.get(),
            table.options.groupedColumnMode
          ]
        },
        table_setColumnSizing: { fn: (updater) => table_setColumnSizing(table, updater) },
        table_resetColumnSizing: { fn: (defaultState) => table_resetColumnSizing(table, defaultState) },
        table_getTotalSize: {
          fn: () => table_getTotalSize(table),
          memoDeps: () => [table.atoms.columnSizing?.get(), table.getHeaderGroups()]
        },
        table_getStartTotalSize: {
          fn: () => table_getStartTotalSize(table),
          memoDeps: () => [table.atoms.columnSizing?.get(), table.getHeaderGroups()]
        },
        table_getCenterTotalSize: {
          fn: () => table_getCenterTotalSize(table),
          memoDeps: () => [table.atoms.columnSizing?.get(), table.getHeaderGroups()]
        },
        table_getEndTotalSize: {
          fn: () => table_getEndTotalSize(table),
          memoDeps: () => [table.atoms.columnSizing?.get(), table.getHeaderGroups()]
        }
      });
    }
  };

  // node_modules/@tanstack/table-core/dist/features/column-visibility/columnVisibilityFeature.utils.js
  function getDefaultColumnVisibilityState() {
    return makeObjectMap();
  }
  function column_toggleVisibility(column, visible) {
    if (column_getCanHide(column)) table_setColumnVisibility(column.table, (old) => {
      const next = Object.assign(makeObjectMap(), old);
      const nextVisible = visible ?? !callMemoOrStaticFn(column, "getIsVisible", column_getIsVisible);
      const leafColumns = column.getLeafColumns();
      for (let i = 0; i < leafColumns.length; i++) {
        const leafColumn = leafColumns[i];
        if (column_getCanHide(leafColumn)) next[leafColumn.id] = nextVisible;
      }
      return next;
    });
  }
  function column_getIsVisible(column) {
    const columnVisibility = column.table.atoms.columnVisibility?.get();
    if (!columnVisibility) return true;
    const childColumns = column.columns;
    if (childColumns.length) return childColumns.some((childColumn) => callMemoOrStaticFn(childColumn, "getIsVisible", column_getIsVisible));
    return (hasOwn(columnVisibility, column.id) ? columnVisibility[column.id] : void 0) ?? true;
  }
  function column_getCanHide(column) {
    return (column.columnDef.enableHiding ?? true) && (column.table.options.enableHiding ?? true);
  }
  function column_getToggleVisibilityHandler(column) {
    return (e) => {
      column_toggleVisibility(column, e.target.checked);
    };
  }
  function row_getVisibleCells(row) {
    const allCells = row.getAllCells();
    const visibleCells = [];
    for (let i = 0; i < allCells.length; i++) {
      const cell = allCells[i];
      if (callMemoOrStaticFn(cell.column, "getIsVisible", column_getIsVisible)) visibleCells.push(cell);
    }
    return orderByColumnPinning(row.table, visibleCells, (cell) => cell.column.id, () => callMemoOrStaticFn(row, "getVisibleCellsByColumnId", row_getVisibleCellsByColumnId));
  }
  function row_getVisibleCellsByColumnId(row) {
    const result = makeObjectMap();
    const allCells = row.getAllCells();
    for (let i = 0; i < allCells.length; i++) {
      const cell = allCells[i];
      if (callMemoOrStaticFn(cell.column, "getIsVisible", column_getIsVisible)) result[cell.column.id] = cell;
    }
    return result;
  }
  function table_getVisibleFlatColumns(table) {
    return table.getAllFlatColumns().filter((column) => callMemoOrStaticFn(column, "getIsVisible", column_getIsVisible));
  }
  function table_getVisibleLeafColumns(table) {
    return table.getAllLeafColumns().filter((column) => callMemoOrStaticFn(column, "getIsVisible", column_getIsVisible));
  }
  function table_setColumnVisibility(table, updater) {
    setStateSlice(table, "columnVisibility", updater);
  }
  function table_resetColumnVisibility(table, defaultState) {
    table_setColumnVisibility(table, defaultState ? makeObjectMap() : Object.assign(makeObjectMap(), cloneState(table.initialState.columnVisibility ?? {})));
  }
  function table_toggleAllColumnsVisible(table, value) {
    value = value ?? !table_getIsAllColumnsVisible(table);
    const visibility = makeObjectMap();
    const leafColumns = table.getAllLeafColumns();
    for (let i = 0; i < leafColumns.length; i++) {
      const column = leafColumns[i];
      visibility[column.id] = !value ? !column_getCanHide(column) : value;
    }
    table_setColumnVisibility(table, visibility);
  }
  function table_getIsAllColumnsVisible(table) {
    return !table.getAllLeafColumns().some((column) => !callMemoOrStaticFn(column, "getIsVisible", column_getIsVisible));
  }
  function table_getIsSomeColumnsVisible(table) {
    return table.getAllLeafColumns().some((column) => callMemoOrStaticFn(column, "getIsVisible", column_getIsVisible));
  }
  function table_getToggleAllColumnsVisibilityHandler(table) {
    return (e) => {
      table_toggleAllColumnsVisible(table, e.target.checked);
    };
  }

  // node_modules/@tanstack/table-core/dist/features/column-visibility/columnVisibilityFeature.js
  var columnVisibilityFeature = {
    getInitialState: (initialState) => {
      return {
        columnVisibility: getDefaultColumnVisibilityState(),
        ...initialState
      };
    },
    getDefaultTableOptions: (table) => {
      return { onColumnVisibilityChange: makeStateUpdater("columnVisibility", table) };
    },
    assignColumnPrototype: (prototype, table) => {
      assignPrototypeAPIs("columnVisibilityFeature", prototype, table, {
        column_getIsVisible: {
          fn: column_getIsVisible,
          memoDeps: (column) => [
            table.options.columns,
            table.atoms.columnVisibility?.get(),
            column.columns
          ]
        },
        column_getCanHide: { fn: column_getCanHide },
        column_getToggleVisibilityHandler: { fn: column_getToggleVisibilityHandler },
        column_toggleVisibility: { fn: column_toggleVisibility }
      });
    },
    assignRowPrototype: (prototype, table) => {
      assignPrototypeAPIs("columnVisibilityFeature", prototype, table, {
        row_getVisibleCells: {
          fn: row_getVisibleCells,
          memoDeps: (row) => [
            row.getAllCells(),
            table.atoms.columnPinning?.get(),
            table.atoms.columnVisibility?.get()
          ]
        },
        row_getVisibleCellsByColumnId: {
          fn: row_getVisibleCellsByColumnId,
          memoDeps: (row) => [row.getAllCells(), table.atoms.columnVisibility?.get()]
        }
      });
    },
    constructTableAPIs: (table) => {
      assignTableAPIs("columnVisibilityFeature", table, {
        table_getVisibleFlatColumns: {
          fn: () => table_getVisibleFlatColumns(table),
          memoDeps: () => [
            table.atoms.columnVisibility?.get(),
            table.atoms.columnOrder?.get(),
            table.atoms.grouping?.get(),
            table.options.columns,
            table.options.groupedColumnMode
          ]
        },
        table_getVisibleLeafColumns: {
          fn: () => table_getVisibleLeafColumns(table),
          memoDeps: () => [
            table.atoms.columnVisibility?.get(),
            table.atoms.columnOrder?.get(),
            table.atoms.grouping?.get(),
            table.options.columns,
            table.options.groupedColumnMode
          ]
        },
        table_setColumnVisibility: { fn: (updater) => table_setColumnVisibility(table, updater) },
        table_resetColumnVisibility: { fn: (defaultState) => table_resetColumnVisibility(table, defaultState) },
        table_toggleAllColumnsVisible: { fn: (value) => table_toggleAllColumnsVisible(table, value) },
        table_getIsAllColumnsVisible: { fn: () => table_getIsAllColumnsVisible(table) },
        table_getIsSomeColumnsVisible: { fn: () => table_getIsSomeColumnsVisible(table) },
        table_getToggleAllColumnsVisibilityHandler: { fn: () => table_getToggleAllColumnsVisibilityHandler(table) }
      });
    }
  };

  // node_modules/@tanstack/table-core/dist/features/column-filtering/builtInFilterFns.js
  var createdFilterFns = /* @__PURE__ */ new WeakMap();

  // node_modules/@tanstack/table-core/dist/features/column-filtering/filterFns.js
  // @__NO_SIDE_EFFECTS__
  function buildFilterFn(def, tag) {
    const filterFn = Object.assign((row, columnId, filterValue, addMeta) => {
      const rawValue = row.getValue(columnId);
      const dataValue = filterFn.resolveDataValue ? filterFn.resolveDataValue(rawValue) : rawValue;
      return filterFn.filter(dataValue, filterValue, row, columnId, addMeta);
    }, def);
    createdFilterFns.set(filterFn, [tag, def]);
    return filterFn;
  }
  var testFalsy = (val) => val === void 0 || val === null || val === "";
  var resolveLowerString = (val) => String(val).toLowerCase();
  var resolveDataLowerString = (val) => val == null ? void 0 : String(val).toLowerCase();
  var filterFn_includesString = /* @__PURE__ */ buildFilterFn({
    filter: (dataValue, filterValue) => Boolean(dataValue?.includes(filterValue)),
    autoRemove: testFalsy,
    resolveFilterValue: resolveLowerString,
    resolveDataValue: resolveDataLowerString
  }, 4);

  // node_modules/@tanstack/table-core/dist/features/global-filtering/globalFilteringFeature.utils.js
  function column_getCanGlobalFilter(column) {
    return (column.columnDef.enableGlobalFilter ?? true) && (column.table.options.enableGlobalFilter ?? true) && (column.table.options.enableFilters ?? true) && (column.table.options.getColumnCanGlobalFilter?.(column) ?? true) && !!column.accessorFn;
  }
  function table_getGlobalAutoFilterFn() {
    return filterFn_includesString;
  }
  function table_getGlobalFilterFn(table) {
    const { globalFilterFn } = table.options;
    const filterFns = table._rowModelFns.filterFns;
    const filterFn = isFunction(globalFilterFn) ? globalFilterFn : globalFilterFn === "auto" ? table_getGlobalAutoFilterFn() : filterFns?.[globalFilterFn];
    if (false) console.warn(`globalFilterFn '${String(globalFilterFn)}' is not registered`);
    return filterFn;
  }
  function table_setGlobalFilter(table, updater) {
    table.options.onGlobalFilterChange?.(updater);
  }
  function table_resetGlobalFilter(table, defaultState) {
    table_setGlobalFilter(table, defaultState ? void 0 : cloneState(table.initialState.globalFilter));
  }

  // node_modules/@tanstack/table-core/dist/features/global-filtering/globalFilteringFeature.js
  var globalFilteringFeature = {
    getInitialState: (initialState) => {
      return {
        globalFilter: void 0,
        ...initialState
      };
    },
    getDefaultTableOptions: (table) => {
      return {
        onGlobalFilterChange: makeStateUpdater("globalFilter", table),
        globalFilterFn: "auto",
        getColumnCanGlobalFilter: (column) => {
          if ("enableGlobalFilter" in column.columnDef && column.columnDef.enableGlobalFilter === true) return true;
          const value = table.getCoreRowModel().flatRows.find((row) => row.getAllCellsByColumnId()[column.id]?.getValue() != null)?.getAllCellsByColumnId()[column.id]?.getValue();
          return typeof value === "string" || typeof value === "number";
        }
      };
    },
    assignColumnPrototype: (prototype, table) => {
      assignPrototypeAPIs("globalFilteringFeature", prototype, table, { column_getCanGlobalFilter: { fn: column_getCanGlobalFilter } });
    },
    constructTableAPIs: (table) => {
      assignTableAPIs("globalFilteringFeature", table, {
        table_getGlobalAutoFilterFn: { fn: () => table_getGlobalAutoFilterFn() },
        table_getGlobalFilterFn: { fn: () => table_getGlobalFilterFn(table) },
        table_setGlobalFilter: { fn: (updater) => table_setGlobalFilter(table, updater) },
        table_resetGlobalFilter: { fn: (defaultState) => table_resetGlobalFilter(table, defaultState) }
      });
    }
  };

  // node_modules/@tanstack/table-core/dist/features/row-aggregation/rowAggregationFeature.utils.js
  function resolveMaxAggregationDepth(maxDepth) {
    return maxDepth === void 0 || Number.isNaN(maxDepth) ? 0 : Math.max(0, Math.floor(maxDepth));
  }
  function collectAggregationRows(rows, depth, result, seen) {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (depth > 0 && row.subRows.length) collectAggregationRows(row.subRows, depth - 1, result, seen);
      else if (!seen?.has(row.id)) {
        seen?.add(row.id);
        result.push(row);
      }
    }
    return result;
  }
  function normalizeUniqueAggregationRows(rows, maxDepth = 0) {
    const normalizedMaxDepth = resolveMaxAggregationDepth(maxDepth);
    if (normalizedMaxDepth > 0) {
      for (let i = 0; i < rows.length; i++) if (rows[i].subRows.length) return collectAggregationRows(rows, normalizedMaxDepth, []);
    }
    return rows;
  }

  // node_modules/@tanstack/table-core/dist/features/row-expanding/isRowExpanded.js
  function isExpandedRowId(expanded, rowId) {
    return expanded === true || !!(expanded && hasOwn(expanded, rowId) && expanded[rowId]);
  }
  function isRowExpanded(row, expanded, options) {
    return !!(options.getIsRowExpanded?.(row) ?? isExpandedRowId(expanded, row.id));
  }
  var expandedIds = /* @__PURE__ */ new WeakMap();
  function hasExpandedRowId(table, expanded) {
    const known = expandedIds.get(table);
    if (known !== void 0 && Object.prototype.propertyIsEnumerable.call(expanded, known) && expanded[known]) return true;
    const ids = Object.keys(expanded);
    const middle = ids[Math.floor(ids.length / 2)];
    const id = middle !== void 0 && expanded[middle] ? middle : ids.find((rowId) => expanded[rowId]);
    if (id === void 0) return false;
    expandedIds.set(table, id);
    return true;
  }
  function hasRowIds(table, expanded) {
    return hasExpandedRowId(table, expanded) || Object.keys(expanded).length > 0;
  }

  // node_modules/@tanstack/table-core/dist/features/row-expanding/createExpandedRowModel.js
  function createExpandedRowModel() {
    return (_table) => {
      const table = _table;
      return tableMemo({
        feature: "rowExpandingFeature",
        table,
        fnName: "table.getExpandedRowModel",
        memoDeps: () => [
          table.atoms.expanded?.get(),
          table.getPreExpandedRowModel(),
          table.options.paginateExpandedRows,
          table.options.manualPagination
        ],
        fn: () => _createExpandedRowModel(table)
      });
    };
  }
  function _createExpandedRowModel(table) {
    const rowModel = table.getPreExpandedRowModel();
    const expanded = table.atoms.expanded?.get();
    if (!rowModel.rows.length || expanded !== true && !(expanded && hasRowIds(table, expanded))) return rowModel;
    if (!table.options.paginateExpandedRows && !table.options.manualPagination) return rowModel;
    return expandRows(rowModel);
  }
  function expandRows(rowModel) {
    const expandedRows = [];
    let table;
    let expanded;
    let options;
    const handleRow = (row) => {
      expandedRows.push(row);
      if (row.table !== table) {
        table = row.table;
        expanded = table.atoms.expanded?.get();
        options = table.options;
      }
      if (row.subRows.length && isRowExpanded(row, expanded, options)) row.subRows.forEach(handleRow);
    };
    rowModel.rows.forEach(handleRow);
    return {
      rows: expandedRows,
      flatRows: rowModel.flatRows,
      rowsById: rowModel.rowsById
    };
  }

  // node_modules/@tanstack/table-core/dist/features/row-expanding/rowExpandingFeature.utils.js
  function getDefaultExpandedState() {
    return makeObjectMap();
  }
  function table_autoResetExpanded(table) {
    if (!table.atoms.expanded) return;
    if (table.options.autoResetAll ?? table.options.autoResetExpanded ?? !table.options.manualExpanding) table._reactivity.schedule(() => table_resetExpanded(table));
  }
  function table_setExpanded(table, updater) {
    table.options.onExpandedChange?.(updater);
  }
  function table_toggleAllRowsExpanded(table, expanded) {
    const currentExpanded = table.atoms.expanded?.get() ?? {};
    if (expanded ?? !table_getIsAllRowsExpanded(table)) {
      if (currentExpanded === true) return;
      if (!table_getCanSomeRowsExpand(table)) return;
      table_setExpanded(table, true);
    } else {
      if (currentExpanded !== true && !hasRowIds(table, currentExpanded)) return;
      table_setExpanded(table, makeObjectMap());
    }
  }
  function table_resetExpanded(table, defaultState) {
    const initialExpanded = table.initialState.expanded;
    setStateSlice(table, "expanded", defaultState ? makeObjectMap() : initialExpanded === true ? true : Object.assign(makeObjectMap(), cloneState(initialExpanded ?? {})));
  }
  function table_getCanSomeRowsExpand(table) {
    return table.getPrePaginatedRowModel().flatRows.some((row) => row_getCanExpand(row));
  }
  function table_getToggleAllRowsExpandedHandler(table) {
    return (_e) => {
      table_toggleAllRowsExpanded(table);
    };
  }
  function table_getIsSomeRowsExpanded(table) {
    const expanded = table.atoms.expanded?.get() ?? {};
    return expanded === true || hasExpandedRowId(table, expanded);
  }
  function table_getIsAllRowsExpanded(table) {
    const expanded = table.atoms.expanded?.get() ?? {};
    if (expanded === true) return true;
    if (!hasRowIds(table, expanded)) return false;
    let sawExpandableRow = false;
    for (const row of table.getRowModel().flatRows) {
      if (!row_getCanExpand(row)) continue;
      if (!row_getIsExpanded(row)) return false;
      sawExpandableRow = true;
    }
    return sawExpandableRow;
  }
  function table_getExpandedDepth(table) {
    let maxDepth = 0;
    getExpandedRowIds(table, table.atoms.expanded?.get()).forEach((id) => {
      maxDepth = Math.max(maxDepth, id.split(".").length);
    });
    return maxDepth;
  }
  function getExpandedRowIds(table, expanded) {
    return expanded === true ? Object.values(table.getRowModel().rowsById).filter((row) => row_getCanExpand(row)).map((row) => row.id) : Object.keys(expanded ?? {});
  }
  function row_toggleExpanded(row, expanded) {
    const currentExists = isExpandedRowId(row.table.atoms.expanded?.get(), row.id);
    const targetExpanded = expanded ?? !currentExists;
    if (targetExpanded === currentExists) return;
    if (targetExpanded && !row_getCanExpand(row)) return;
    table_setExpanded(row.table, (old) => {
      if (isExpandedRowId(old, row.id) === targetExpanded) return old;
      const next = makeObjectMap();
      if (targetExpanded) return Object.assign(next, old, { [row.id]: true });
      getExpandedRowIds(row.table, old).forEach((rowId) => {
        if (rowId !== row.id && (old === true || old[rowId])) next[rowId] = true;
      });
      return next;
    });
  }
  function row_getIsExpanded(row) {
    const { atoms, options } = row.table;
    return isRowExpanded(row, atoms.expanded?.get(), options);
  }
  function row_getCanExpand(row) {
    return row.table.options.getRowCanExpand?.(row) ?? ((row.table.options.enableExpanding ?? true) && !!row.subRows.length);
  }
  function row_getIsAllParentsExpanded(row) {
    let isFullyExpanded = true;
    let currentRow = row;
    while (isFullyExpanded && currentRow.parentId) {
      currentRow = row.table.getRow(currentRow.parentId, true);
      isFullyExpanded = row_getIsExpanded(currentRow);
    }
    return isFullyExpanded;
  }
  function row_getToggleExpandedHandler(row) {
    const canExpand = row_getCanExpand(row);
    return () => {
      if (!canExpand) return;
      row_toggleExpanded(row);
    };
  }

  // node_modules/@tanstack/table-core/dist/features/row-expanding/rowExpandingFeature.js
  var rowExpandingFeature = {
    getInitialState: (initialState) => {
      return {
        expanded: getDefaultExpandedState(),
        ...initialState
      };
    },
    getDefaultTableOptions: (table) => {
      return {
        onExpandedChange: makeStateUpdater("expanded", table),
        paginateExpandedRows: true
      };
    },
    assignRowPrototype: (prototype, table) => {
      assignPrototypeAPIs("rowExpandingFeature", prototype, table, {
        row_toggleExpanded: { fn: row_toggleExpanded },
        row_getIsExpanded: { fn: row_getIsExpanded },
        row_getCanExpand: { fn: row_getCanExpand },
        row_getIsAllParentsExpanded: { fn: row_getIsAllParentsExpanded },
        row_getToggleExpandedHandler: { fn: row_getToggleExpandedHandler }
      });
    },
    constructTableAPIs: (table) => {
      assignTableAPIs("rowExpandingFeature", table, {
        table_autoResetExpanded: { fn: () => table_autoResetExpanded(table) },
        table_setExpanded: { fn: (updater) => table_setExpanded(table, updater) },
        table_toggleAllRowsExpanded: { fn: (expanded) => table_toggleAllRowsExpanded(table, expanded) },
        table_resetExpanded: { fn: (defaultState) => table_resetExpanded(table, defaultState) },
        table_getCanSomeRowsExpand: { fn: () => table_getCanSomeRowsExpand(table) },
        table_getToggleAllRowsExpandedHandler: { fn: () => table_getToggleAllRowsExpandedHandler(table) },
        table_getIsSomeRowsExpanded: { fn: () => table_getIsSomeRowsExpanded(table) },
        table_getIsAllRowsExpanded: { fn: () => table_getIsAllRowsExpanded(table) },
        table_getExpandedDepth: { fn: () => table_getExpandedDepth(table) },
        table__expandRows: { fn: expandRows }
      });
    }
  };

  // node_modules/@tanstack/table-core/dist/core/rows/cloneRow.js
  function cloneRowWithSubRows(row, subRows) {
    const clone = Object.create(Object.getPrototypeOf(row));
    copyInstancePropertiesWithoutMemos(clone, row);
    clone.subRows = subRows;
    return clone;
  }

  // node_modules/@tanstack/table-core/dist/features/row-sorting/constructedSortFns.js
  var constructedSortFns = /* @__PURE__ */ new WeakSet();
  // @__NO_SIDE_EFFECTS__
  function markConstructedSortFn(sortFn) {
    constructedSortFns.add(sortFn);
    return sortFn;
  }
  function isConstructedSortFn(sortFn) {
    return constructedSortFns.has(sortFn);
  }

  // node_modules/@tanstack/table-core/dist/features/row-sorting/sortFns.js
  var reSplitAlphaNumeric = /([0-9]+)/gm;
  // @__NO_SIDE_EFFECTS__
  function constructSortFn(def) {
    const sortFn = Object.assign((rowA, rowB, columnId) => {
      let dataValueA = rowA.getValue(columnId);
      let dataValueB = rowB.getValue(columnId);
      const resolveDataValue = sortFn.resolveDataValue;
      if (resolveDataValue) {
        dataValueA = resolveDataValue(dataValueA);
        dataValueB = resolveDataValue(dataValueB);
      }
      return sortFn.sort(dataValueA, dataValueB, rowA, rowB, columnId);
    }, def);
    return /* @__PURE__ */ markConstructedSortFn(sortFn);
  }
  var sortFn_alphanumeric = /* @__PURE__ */ markConstructedSortFn(/* @__PURE__ */ Object.assign((rowA, rowB, columnId) => {
    let dataValueA = rowA.getValue(columnId);
    let dataValueB = rowB.getValue(columnId);
    const resolveDataValue = sortFn_alphanumeric.resolveDataValue;
    if (resolveDataValue !== toLowerCase || sortFn_alphanumeric.sort !== compareAlphanumeric) {
      if (resolveDataValue) {
        dataValueA = resolveDataValue(dataValueA);
        dataValueB = resolveDataValue(dataValueB);
      }
      return sortFn_alphanumeric.sort(dataValueA, dataValueB, rowA, rowB, columnId);
    }
    return Number.isSafeInteger(dataValueA) && Number.isSafeInteger(dataValueB) && dataValueA >= 0 && dataValueB >= 0 ? compareBasic(dataValueA, dataValueB) : compareChunks(toString(dataValueA), toString(dataValueB), true);
  }, {
    resolveDataValue: toLowerCase,
    sort: compareAlphanumeric
  }));
  var sortFn_basic = /* @__PURE__ */ constructSortFn({ sort: (dataValueA, dataValueB) => {
    if (dataValueA === dataValueB) return 0;
    if (dataValueA > dataValueB) return 1;
    if (Number.isNaN(dataValueA)) return Number.isNaN(dataValueB) ? 0 : 1;
    return -1;
  } });
  function compareBasic(a, b) {
    return a === b ? 0 : a > b ? 1 : -1;
  }
  function toString(a) {
    return typeof a === "string" ? a : typeof a === "number" && isFinite(a) ? String(a) : "";
  }
  function toLowerCase(a) {
    return toString(a).toLowerCase();
  }
  function isDigit(charCode) {
    return (charCode ^ 48) <= 9;
  }
  function compareAlphanumeric(a, b) {
    return compareChunks(a, b);
  }
  function compareChunks(a, b, ignoreCase) {
    const aLen = a.length;
    const bLen = b.length;
    let ai = 0;
    let bi = 0;
    while (ai < aLen && bi < bLen) {
      let ac = a.charCodeAt(ai);
      let bc = b.charCodeAt(bi);
      if (!isDigit(ac)) {
        if (ac !== bc || ac === 931) {
          if (isDigit(bc)) return ai ? 1 : -1;
          if (ignoreCase) {
            if (ac > 127 || bc > 127) return compareChunks(a.toLowerCase(), b.toLowerCase());
            ac += ac > 64 && ac < 91 ? 32 : 0;
            bc += bc > 64 && bc < 91 ? 32 : 0;
          }
          if (ac !== bc) return ac > bc ? 1 : -1;
        }
        ai++;
        bi++;
        continue;
      }
      if (!isDigit(bc)) return ai ? -1 : 1;
      const aStart = ai;
      const bStart = bi;
      let aNumber = ac - 48;
      let bNumber = bc - 48;
      while (++ai < aLen && isDigit(ac = a.charCodeAt(ai))) aNumber = aNumber * 10 + ac - 48;
      while (++bi < bLen && isDigit(bc = b.charCodeAt(bi))) bNumber = bNumber * 10 + bc - 48;
      if (aNumber >= 1e15 && bNumber >= 1e15) {
        const aDigits = a.slice(aStart, ai).replace(/^0+/, "");
        const bDigits = b.slice(bStart, bi).replace(/^0+/, "");
        if (aDigits !== bDigits) return (aDigits.length === bDigits.length ? aDigits > bDigits : aDigits.length > bDigits.length) ? 1 : -1;
      } else if (aNumber !== bNumber) return aNumber > bNumber ? 1 : -1;
    }
    return countRemainingChunks(a, ai) - countRemainingChunks(b, bi);
  }
  function countRemainingChunks(str, index) {
    let count = 0;
    let wasDigit = index ? isDigit(str.charCodeAt(index - 1)) : void 0;
    for (; index < str.length; index++) {
      const digit = isDigit(str.charCodeAt(index));
      if (digit !== wasDigit) count++;
      else if (!count) return 1;
      wasDigit = digit;
    }
    return count;
  }

  // node_modules/@tanstack/table-core/dist/features/row-sorting/rowSortingFeature.utils.js
  function getDefaultSortingState() {
    return [];
  }
  function table_setSorting(table, updater) {
    setStateSlice(table, "sorting", updater);
  }
  function table_resetSorting(table, defaultState) {
    table_setSorting(table, defaultState ? [] : cloneState(table.initialState.sorting ?? []));
  }
  function table_autoResetSorting(table) {
    if (!table.atoms.sorting) return;
    if (table.options.autoResetAll ?? table.options.autoResetSorting ?? false) table_resetSorting(table);
  }
  function column_getAutoSortFn(column) {
    const sortFns2 = column.table._rowModelFns.sortFns;
    const firstRows = column.table.getFilteredRowModel().flatRows.slice(0, 10);
    let sortFnName;
    let isString = false;
    for (let i = 0; i < firstRows.length; i++) {
      const value = firstRows[i].getValue(column.id);
      if (Object.prototype.toString.call(value) === "[object Date]") {
        sortFnName = "datetime";
        break;
      }
      if (typeof value === "string") {
        isString = true;
        if (value.split(reSplitAlphaNumeric).length > 1) {
          sortFnName = "alphanumeric";
          break;
        }
      }
    }
    if (!sortFnName && isString) sortFnName = "text";
    if (sortFnName) {
      let sortFn = sortFns2?.[sortFnName];
      if (!sortFn) {
        if (false) console.warn(`sortFn '${sortFnName}' (auto) for column '${column.id}' is not registered`);
        if (sortFnName === "alphanumeric") sortFn = sortFns2?.text;
      }
      if (sortFn) return sortFn;
    }
    return sortFn_basic;
  }
  function column_getAutoSortDir(column) {
    const firstRows = column.table.getFilteredRowModel().flatRows.slice(0, 10);
    for (let i = 0; i < firstRows.length; i++) {
      const value = firstRows[i].getValue(column.id);
      if (value == null) continue;
      return typeof value === "string" ? "asc" : "desc";
    }
    return "desc";
  }
  function column_getSortFn(column) {
    const sortFns2 = column.table._rowModelFns.sortFns;
    if (isFunction(column.columnDef.sortFn)) return column.columnDef.sortFn;
    if (column.columnDef.sortFn === "auto") return column_getAutoSortFn(column);
    const sortFn = sortFns2?.[column.columnDef.sortFn];
    if (false) console.warn(`sortFn '${String(column.columnDef.sortFn)}' for column '${column.id}' is not registered`);
    return sortFn ?? sortFn_basic;
  }
  function column_toggleSorting(column, desc, multi) {
    const nextSortingOrder = column_getNextSortingOrder(column, multi && column_getCanMultiSort(column));
    const hasManualValue = typeof desc !== "undefined";
    table_setSorting(column.table, (old) => {
      const existingIndex = old.findIndex((d) => d.id === column.id);
      const existingSorting = existingIndex === -1 ? void 0 : old[existingIndex];
      let newSorting = [];
      let sortAction;
      const nextDesc = hasManualValue ? desc : nextSortingOrder === "desc";
      const isMultiMode = !!(old.length && column_getCanMultiSort(column) && multi);
      if (isMultiMode) {
        if (existingSorting) sortAction = "toggle";
        else sortAction = "add";
      } else if (existingSorting) sortAction = "toggle";
      else sortAction = "replace";
      if (sortAction === "toggle") {
        if (!hasManualValue) {
          if (!nextSortingOrder) sortAction = "remove";
        }
      }
      if (sortAction === "add") {
        newSorting = [...old, {
          id: column.id,
          desc: nextDesc
        }];
        newSorting.splice(0, newSorting.length - (column.table.options.maxMultiSortColCount ?? Number.MAX_SAFE_INTEGER));
      } else if (sortAction === "toggle") newSorting = isMultiMode ? old.map((d) => {
        if (d.id === column.id) return {
          ...d,
          desc: nextDesc
        };
        return d;
      }) : [{
        id: column.id,
        desc: nextDesc
      }];
      else if (sortAction === "remove") newSorting = isMultiMode ? old.filter((d) => d.id !== column.id) : [];
      else newSorting = [{
        id: column.id,
        desc: nextDesc
      }];
      return newSorting;
    });
  }
  function column_getFirstSortDir(column) {
    return column.columnDef.sortDescFirst ?? column.table.options.sortDescFirst ?? column_getAutoSortDir(column) === "desc" ? "desc" : "asc";
  }
  function column_getNextSortingOrder(column, multi) {
    const firstSortDirection = column_getFirstSortDir(column);
    const isSorted = column_getIsSorted(column);
    if (!isSorted) return firstSortDirection;
    if (isSorted !== firstSortDirection && (column.table.options.enableSortingRemoval ?? true) && (multi ? column.table.options.enableMultiRemove ?? true : true)) return false;
    return isSorted === "desc" ? "asc" : "desc";
  }
  function column_getCanSort(column) {
    return (column.columnDef.enableSorting ?? true) && (column.table.options.enableSorting ?? true) && !!column.accessorFn;
  }
  function column_getCanMultiSort(column) {
    return column.columnDef.enableMultiSort ?? column.table.options.enableMultiSort ?? !!column.accessorFn;
  }
  function column_getIsSorted(column) {
    const columnSort = column.table.atoms.sorting?.get()?.find((d) => d.id === column.id);
    return !columnSort ? false : columnSort.desc ? "desc" : "asc";
  }
  function column_getSortIndex(column) {
    return column.table.atoms.sorting?.get()?.findIndex((d) => d.id === column.id) ?? -1;
  }
  function column_clearSorting(column) {
    table_setSorting(column.table, (old) => old.length ? old.filter((d) => d.id !== column.id) : []);
  }
  function column_getToggleSortingHandler(column) {
    const canSort = column_getCanSort(column);
    return (e) => {
      if (!canSort) return;
      column_toggleSorting(column, void 0, column_getCanMultiSort(column) ? column.table.options.isMultiSortEvent?.(e) : false);
    };
  }

  // node_modules/@tanstack/table-core/dist/features/row-sorting/rowSortingFeature.js
  var rowSortingFeature = {
    getInitialState(initialState) {
      return {
        sorting: getDefaultSortingState(),
        ...initialState
      };
    },
    getDefaultColumnDef() {
      return {
        sortFn: "auto",
        sortUndefined: 1
      };
    },
    getDefaultTableOptions(table) {
      return {
        autoResetSorting: false,
        onSortingChange: makeStateUpdater("sorting", table),
        isMultiSortEvent: (e) => {
          return e.shiftKey;
        }
      };
    },
    assignColumnPrototype(prototype, table) {
      assignPrototypeAPIs("rowSortingFeature", prototype, table, {
        column_getAutoSortFn: { fn: column_getAutoSortFn },
        column_getAutoSortDir: { fn: column_getAutoSortDir },
        column_getSortFn: { fn: column_getSortFn },
        column_toggleSorting: { fn: column_toggleSorting },
        column_getFirstSortDir: { fn: column_getFirstSortDir },
        column_getNextSortingOrder: { fn: column_getNextSortingOrder },
        column_getCanSort: { fn: column_getCanSort },
        column_getCanMultiSort: { fn: column_getCanMultiSort },
        column_getIsSorted: { fn: column_getIsSorted },
        column_getSortIndex: { fn: column_getSortIndex },
        column_clearSorting: { fn: column_clearSorting },
        column_getToggleSortingHandler: { fn: column_getToggleSortingHandler }
      });
    },
    constructTableAPIs(table) {
      assignTableAPIs("rowSortingFeature", table, {
        table_autoResetSorting: { fn: () => table_autoResetSorting(table) },
        table_setSorting: { fn: (updater) => table_setSorting(table, updater) },
        table_resetSorting: { fn: (defaultState) => table_resetSorting(table, defaultState) }
      });
    }
  };

  // node_modules/@tanstack/table-core/dist/features/column-filtering/filterRowsUtils.js
  function filterRows(rows, filterRowImpl, table) {
    const flatRows = [];
    const rowsById = makeObjectMap();
    const maxDepth = table.options.maxLeafRowFilterDepth ?? 100;
    const fromLeafs = table.options.filterFromLeafRows;
    const indexSubtree = (subRows) => {
      for (let i = 0; i < subRows.length; i++) {
        const subRow = subRows[i];
        flatRows.push(subRow);
        rowsById[subRow.id] = subRow;
        if (subRow.subRows.length) indexSubtree(subRow.subRows);
      }
    };
    const visit = (list, depth = 0) => {
      const kept = [];
      for (let i = 0; i < list.length; i++) {
        const row = list[i];
        const descend = row.subRows.length > 0 && depth < maxDepth;
        if (!fromLeafs && !filterRowImpl(row)) continue;
        let children;
        if (fromLeafs) {
          if (descend) children = visit(row.subRows, depth + 1);
          if (!children?.length && !filterRowImpl(row)) continue;
        }
        let result = row;
        if (fromLeafs || descend) {
          result = constructRow(table, row.id, row.original, row.index, row.depth, void 0, row.parentId);
          shareRowFilterResults(result, row);
        }
        if (fromLeafs) result.subRows = children ?? row.subRows;
        else {
          flatRows.push(result);
          rowsById[result.id] = result;
          if (descend) result.subRows = visit(row.subRows, depth + 1);
          else if (row.subRows.length) indexSubtree(row.subRows);
        }
        kept.push(result);
      }
      return kept;
    };
    const filtered = visit(rows);
    if (fromLeafs) indexSubtree(filtered);
    return {
      rows: filtered,
      flatRows,
      rowsById
    };
  }
  function filterRowsByFlags(rows, filterIds, table) {
    return filterRows(rows, createFilterFlagsPredicate(filterIds), table);
  }

  // node_modules/@tanstack/table-core/dist/features/column-filtering/createFilteredRowModel.js
  function createFilteredRowModel() {
    return (_table) => {
      const table = _table;
      return tableMemo({
        feature: "columnFilteringFeature",
        table,
        fnName: "table.getFilteredRowModel",
        memoDeps: () => [
          table.getPreFilteredRowModel(),
          table.atoms.columnFilters?.get(),
          table.atoms.globalFilter?.get()
        ],
        fn: () => _createFilteredRowModel(table),
        onAfterUpdate: skipFirstRun(() => autoResetPageIndex(table))
      });
    };
  }
  function partsIntact(fn, def) {
    return fn.filter === def.filter && fn.resolveDataValue === def.resolveDataValue;
  }
  function isBuiltInMeta(fn, meta) {
    return meta !== void 0 && meta[0] !== 0 && partsIntact(fn, meta[1]);
  }
  function prepareRun(fn, rawVal) {
    return {
      fn,
      matcher: null,
      meta: createdFilterFns.get(fn),
      val: fn.resolveFilterValue?.(rawVal) ?? rawVal
    };
  }
  function _createFilteredRowModel(table) {
    const rowModel = table.getPreFilteredRowModel();
    const columnFilters = table.atoms.columnFilters?.get();
    const globalFilter = table.atoms.globalFilter?.get();
    const hasGlobalFilter = globalFilter !== void 0 && globalFilter !== null && globalFilter !== "";
    const t = table;
    t._filteredClean = void 0;
    const flatRows = rowModel.flatRows;
    const rowProto = table._rowPrototype;
    if (rowProto && !rowProto._hasFilterAccessors) assignRowFilterResults(rowProto);
    if (!rowModel.rows.length || !columnFilters?.length && !hasGlobalFilter) {
      for (let i = 0; i < flatRows.length; i++) {
        const row = flatRows[i];
        if (row._hasFilterAccessors) {
          if (row._filterResults !== void 0) row._filterResults = void 0;
        } else {
          row.columnFilters = makeObjectMap();
          row.columnFiltersMeta = makeObjectMap();
        }
      }
      return rowModel;
    }
    const columnRuns = [];
    const passIds = [];
    const filterableIds = columnFilters?.map((d) => d.id) ?? [];
    let allBuiltIn = true;
    let hasGlobalColId = false;
    if (columnFilters) for (let i = 0; i < columnFilters.length; i++) {
      const cf = columnFilters[i];
      const col = table_getColumn(table, cf.id);
      const fn = col && column_getFilterFn(col);
      if (!fn) continue;
      if (cf.id === "__global__") hasGlobalColId = true;
      const run = prepareRun(fn, cf.value);
      run.col = col;
      if (!isBuiltInMeta(fn, run.meta)) allBuiltIn = false;
      columnRuns.push(run);
      passIds.push(cf.id);
    }
    let globalRun;
    let globalColumns = [];
    if (hasGlobalFilter) {
      const fn = getGlobalFilterFn(table);
      if (fn) {
        globalColumns = table.getAllLeafColumns().filter(getCanGlobalFilter);
        if (globalColumns.length) {
          globalRun = prepareRun(fn, globalFilter);
          if (!isBuiltInMeta(fn, globalRun.meta)) allBuiltIn = false;
          filterableIds.push("__global__");
          passIds.push("__global__");
        }
      }
    }
    for (let i = 0; i < columnRuns.length; i++) columnRuns[i].matcher = compileRunMatcher(columnRuns[i], allBuiltIn);
    if (globalRun) globalRun.matcher = compileRunMatcher(globalRun, allBuiltIn);
    const lazyFlags = passIds.length <= 29 && (!globalRun || !hasGlobalColId);
    const token = { dirty: !lazyFlags };
    const pass = {
      bits: 1,
      ids: passIds,
      parent: void 0,
      row: void 0,
      rowMaps: void 0,
      replaced: void 0,
      states: [],
      token
    };
    const isFlat = lazyFlags && !table.options.filterFromLeafRows && rowModel.rows.length === flatRows.length;
    const directResult = runPass(pass, flatRows, rowModel.rows, columnRuns, globalColumns, globalRun, lazyFlags, isFlat, filterableIds);
    const result = directResult && !token.dirty ? directResult : filterRowsByFlags(rowModel.rows, filterableIds, table);
    if (!token.dirty) t._filteredClean = [token, result];
    return result;
  }
  function createAddMeta(row, id) {
    return (filterMeta) => {
      const active = findLivePass(row);
      if (active && !active.rowMaps) {
        active.rowMaps = row._filterResults = {
          flags: 0,
          meta: 0,
          state: active,
          mId: id,
          mVal: filterMeta
        };
        return;
      }
      const cur = row.columnFiltersMeta ??= makeObjectMap();
      cur[id] = filterMeta;
    };
  }
  function evalRun(run, col, row, readValue) {
    const { fn, matcher, meta, val } = run;
    const id = col.id;
    if (!meta) return fn(row, id, val, createAddMeta(row, id));
    const raw = readValue(row);
    if (matcher) {
      if (partsIntact(fn, meta[1])) return matcher(raw);
      run.matcher = null;
    }
    const data = fn.resolveDataValue ? fn.resolveDataValue(raw) : raw;
    return fn.filter(data, val, row, id, createAddMeta(row, id));
  }
  function commitRowResults(pass, row) {
    const state = getPassResults(pass, pass.bits);
    if (pass.rowMaps) pass.rowMaps.state = state;
    else row._filterResults = state;
  }
  function runPass(pass, flatRows, rootRows, columnRuns, globalColumns, globalRun, lazyFlags, isFlat, filterableIds) {
    const { token } = pass;
    const len = flatRows.length;
    const colLen = columnRuns.length;
    const gLen = globalRun ? globalColumns.length : 0;
    const mask = getFilterFlagsMask(pass.ids, filterableIds);
    const rows = [];
    const rowsById = makeObjectMap();
    const columnReaders = columnRuns.map((run) => createValueReader(run.col));
    const globalReaders = globalColumns.map(createValueReader);
    setFilterPass(pass);
    try {
      for (let i = 0; i < len; i++) {
        const row = flatRows[i];
        if (isFlat && rootRows[i] !== row) token.dirty = true;
        const isNative = Boolean(row._hasFilterAccessors);
        if (!isNative) {
          pass.row = void 0;
          token.dirty = true;
          row.columnFilters = makeObjectMap();
          row.columnFiltersMeta = makeObjectMap();
        } else {
          pass.row = row;
          pass.bits = 1;
          pass.rowMaps = void 0;
          if (!lazyFlags) pass.rowMaps = row._filterResults = {
            flags: makeObjectMap(),
            meta: 0,
            state: pass
          };
        }
        for (let j = 0; j < colLen; j++) {
          const run = columnRuns[j];
          const plainFlags = isNative ? void 0 : row.columnFilters;
          const res = evalRun(run, run.col, row, columnReaders[j]);
          const flags = plainFlags ?? pass.replaced ?? (pass.rowMaps ? pass.rowMaps.flags : 0);
          if (flags !== 0) {
            flags[run.col.id] = res;
            pass.replaced = void 0;
          } else if (res !== true && res !== false) row.columnFilters[run.col.id] = res;
          else pass.bits += res ? 2 << j : 1 << j;
        }
        if (gLen) {
          let matched = false;
          for (let c = 0; c < gLen; c++) if (evalRun(globalRun, globalColumns[c], row, globalReaders[c])) {
            matched = true;
            break;
          }
          const flags = isNative ? pass.rowMaps ? pass.rowMaps.flags : 0 : row.columnFilters;
          if (flags !== 0) {
            if (matched || flags.__global__ !== true) flags.__global__ = matched;
          } else pass.bits += matched ? 2 << colLen : 1 << colLen;
        }
        if (isNative) {
          pass.replaced = void 0;
          commitRowResults(pass, row);
          if (isFlat && (pass.bits & mask) === mask) {
            rows.push(row);
            rowsById[row.id] = row;
          }
        }
      }
      pass.row = void 0;
    } finally {
      if (pass.row) {
        pass.row.columnFilters;
        commitRowResults(pass, pass.row);
      }
      pass.row = pass.rowMaps = void 0;
      setFilterPass(void 0);
    }
    return isFlat && !token.dirty ? {
      rows,
      flatRows: rows.slice(),
      rowsById
    } : null;
  }
  var RE_LOWER_ASCII = /^[\x00-\x40\x5b-\x7f]{1,256}$/;
  var RE_FINITE_NUM = /^[0-9.+\-e]*$/;
  function compileRunMatcher(run, allowSet) {
    const { fn, meta, val } = run;
    if (!isBuiltInMeta(fn, meta)) return null;
    const [tag, { filter, resolveDataValue }] = meta;
    const fnFilter = filter;
    const fallback = resolveDataValue ? (v) => fnFilter(resolveDataValue(v), val) : (v) => fnFilter(v, val);
    if (tag === void 0) return fallback;
    if (tag >= 4) {
      if (typeof val !== "string" || !RE_LOWER_ASCII.test(val)) return fallback;
      const finiteCanMatch = RE_FINITE_NUM.test(val);
      let p = val.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/k/g, "[k\\u212a]");
      if (!(tag & 2)) p = p.replace(/i$/, "[i\\u0130]");
      if (tag & 1) p = `^${p}`;
      if (tag & 2) p = `${p}$`;
      const re = new RegExp(p, "i");
      return (v) => typeof v === "string" ? re.test(v) : v != null && (finiteCanMatch || !Number.isFinite(v)) && re.test(String(v));
    }
    if (tag === 1) {
      const numF = Number(val);
      let strF;
      return (v) => {
        if (numF === numF) {
          const n = v == null ? 0 : Number(v);
          if (n === n) return n > numF;
        }
        return String(v ?? "").toLowerCase().trim() > (strF ??= String(val).toLowerCase().trim());
      };
    }
    if (tag === 2 && allowSet && Array.isArray(val) && val.length >= 4) {
      const set = /* @__PURE__ */ new Set();
      for (let i = 0; i < val.length; i++) {
        const item = val[i];
        if (item === item) set.add(item);
      }
      return (v) => set.has(v);
    }
    return fallback;
  }

  // node_modules/@tanstack/table-core/dist/features/column-grouping/createGroupedRowModel.js
  function createGroupedRowModel() {
    return (_table) => {
      const table = _table;
      let hasAutoResetDependencies = false;
      let previousGrouping;
      let previousPreGroupedRowModel;
      return tableMemo({
        feature: "columnGroupingFeature",
        table,
        fnName: "table.getGroupedRowModel",
        memoDeps: () => [
          table.atoms.grouping?.get(),
          table.getPreGroupedRowModel(),
          table.options.columns
        ],
        fn: () => _createGroupedRowModel(table),
        onAfterUpdate: () => {
          const grouping = table.atoms.grouping?.get();
          const preGroupedRowModel = table.getPreGroupedRowModel();
          const rowInputsChanged = hasAutoResetDependencies && (grouping !== previousGrouping || preGroupedRowModel !== previousPreGroupedRowModel);
          previousGrouping = grouping;
          previousPreGroupedRowModel = preGroupedRowModel;
          hasAutoResetDependencies = true;
          if (rowInputsChanged) {
            autoResetExpanded(table);
            autoResetPageIndex(table);
          }
        }
      });
    };
  }
  function _createGroupedRowModel(table) {
    const rowModel = table.getPreGroupedRowModel();
    const grouping = table.atoms.grouping?.get();
    if (!rowModel.rows.length || !grouping?.length) {
      resetRowRelationships(rowModel.rows, 0, void 0);
      return rowModel;
    }
    const existingGrouping = grouping.filter((columnId) => table_getColumn(table, columnId));
    const groupedFlatRows = [];
    const groupedRowsById = makeObjectMap();
    let indexed = true;
    const aggregate = getAggregateColumnValue(table);
    const appendRows = (rows, depth, parentId, leaves) => {
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        row.depth = depth;
        if (parentId !== void 0) row.parentId = parentId;
        groupedFlatRows.push(row);
        groupedRowsById[row.id] = row;
        if (row.subRows.length) row.subRows = appendRows(row.subRows, depth + 1, void 0, leaves);
        else leaves?.push(row);
      }
      return rows.slice();
    };
    const groupUpRecursively = (rows, depth = 0, parentId) => {
      const columnId = existingGrouping[depth];
      if (columnId === void 0) return appendRows(rows, depth);
      const last = depth + 1 === existingGrouping.length;
      const getKey = createGroupingReader(table_getColumn(table, columnId));
      const groups = /* @__PURE__ */ new Map();
      const sourceIndex = rowModel.rowsById;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!depth && indexed) {
          if (sourceIndex[i] === row) groupedRowsById[i] = row;
          else indexed = false;
        }
        const key = `${getKey(row)}`;
        let group = groups.get(key);
        if (!group) {
          const id = `${columnId}:${key}`;
          group = {
            id: parentId ? `${parentId}>${id}` : id,
            rows: [row],
            hasSubRows: false
          };
          groups.set(key, group);
        } else group.rows.push(row);
        if (row.subRows.length) {
          group.hasSubRows = true;
          indexed = false;
        }
      }
      const aggregatedGroupedRows = [];
      for (const [groupingValue, { id, rows: groupedRows, hasSubRows }] of groups) {
        const flatIndex = groupedFlatRows.length;
        groupedFlatRows.push(void 0);
        let leafRows = groupedRows;
        let subRows;
        if (!last) {
          subRows = groupUpRecursively(groupedRows, depth + 1, id);
          if (hasSubRows) leafRows = normalizeUniqueAggregationRows(groupedRows, Infinity);
        } else if (indexed) {
          subRows = groupedRows.slice();
          for (let i = 0; i < groupedRows.length; i++) {
            const row2 = groupedRows[i];
            row2.depth = depth + 1;
            row2.parentId = id;
            groupedFlatRows.push(row2);
          }
        } else {
          const leaves = hasSubRows ? [] : void 0;
          subRows = appendRows(groupedRows, depth + 1, id, leaves);
          if (leaves) leafRows = leaves;
        }
        const row = constructRow(table, id, leafRows[0].original, aggregatedGroupedRows.length, depth, void 0, parentId);
        row.groupingColumnId = columnId;
        row.groupingValue = groupingValue;
        row.subRows = subRows;
        row.leafRows = leafRows;
        row.getValue = (colId) => {
          const groupingIndex = existingGrouping.indexOf(colId);
          if (groupingIndex !== -1 && groupingIndex <= depth) {
            if (hasOwn(row._valuesCache, colId)) return row._valuesCache[colId];
            if (groupedRows[0]) row._valuesCache[colId] = groupedRows[0].getValue(colId) ?? void 0;
            return row._valuesCache[colId];
          }
          const aggregationCache = row._aggregationValuesCache;
          if (aggregationCache && hasOwn(aggregationCache, colId)) return aggregationCache[colId];
          const column = table.getColumn(colId);
          if (!aggregate || typeof column.getAggregationFns !== "function") return;
          const cache = row._aggregationValuesCache ??= createRowValueCache();
          cache[colId] = aggregate({
            subRows,
            column,
            groupingRow: row,
            rows: groupedRows,
            uniqueRows: true
          });
          return cache[colId];
        };
        groupedFlatRows[flatIndex] = row;
        groupedRowsById[id] = row;
        aggregatedGroupedRows.push(row);
      }
      return aggregatedGroupedRows;
    };
    return {
      rows: groupUpRecursively(rowModel.rows, 0),
      flatRows: groupedFlatRows,
      rowsById: groupedRowsById
    };
  }
  function resetRowRelationships(rows, depth, parentId) {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      row.depth = depth;
      row.parentId = parentId;
      if (row.subRows.length) resetRowRelationships(row.subRows, depth + 1, row.id);
    }
  }
  function createGroupingReader(column) {
    const getGroupingValue = column.columnDef.getGroupingValue;
    if (!getGroupingValue) return createValueReader(column);
    const columnId = column.id;
    return (row) => {
      const cache = row._groupingValuesCache;
      if (!cache) return void 0;
      if (hasOwn(cache, columnId)) return cache[columnId];
      return cache[columnId] = getGroupingValue(row.original, row.index, row);
    };
  }

  // node_modules/@tanstack/table-core/dist/features/row-sorting/createSortedRowModel.js
  function createSortedRowModel() {
    return (_table) => {
      const table = _table;
      return tableMemo({
        feature: "rowSortingFeature",
        table,
        fnName: "table.getSortedRowModel",
        memoDeps: () => [table.atoms.sorting?.get(), table.getPreSortedRowModel()],
        fn: () => _createSortedRowModel(table),
        onAfterUpdate: skipFirstRun(() => autoResetPageIndex(table))
      });
    };
  }
  var isReusable = (value) => typeof value !== "object" && typeof value !== "function";
  function _createSortedRowModel(table) {
    const preSortedRowModel = table.getPreSortedRowModel();
    const sorting = table.atoms.sorting?.get();
    if (!preSortedRowModel.rows.length || !sorting?.length) return preSortedRowModel;
    const resolvedSorting = [];
    for (const { id, desc } of sorting) {
      const column = table.getColumn(id);
      if (column && column_getCanSort(column)) {
        const { sortUndefined, invertSorting } = column.columnDef;
        const sortFn = column_getSortFn(column);
        resolvedSorting.push({
          id,
          desc,
          sortUndefined,
          invertSorting,
          sortFn,
          isConstructed: isConstructedSortFn(sortFn),
          values: [],
          resolvedValues: []
        });
      }
    }
    if (!resolvedSorting.length) return preSortedRowModel;
    const sortedFlatRows = [];
    const sortRows = (rows) => {
      if (rows.length < 2) return rows.slice();
      for (let i = 0; i < resolvedSorting.length; i++) {
        const sort = resolvedSorting[i];
        sort.values = new Array(rows.length);
        sort.resolvedValues = new Array(rows.length);
      }
      const compare = (a, b) => {
        const rowA = rows[a];
        const rowB = rows[b];
        for (let i = 0; i < resolvedSorting.length; i++) {
          const sort = resolvedSorting[i];
          const { id, isConstructed, resolvedValues, sortFn, sortUndefined, values } = sort;
          let sortInt = 0;
          let valueA;
          let valueB;
          if (sortUndefined || isConstructed) {
            valueA = values[a] ??= rowA.getValue(id);
            valueB = values[b] ??= rowB.getValue(id);
          }
          if (sortUndefined && (valueA === void 0 || valueB === void 0)) {
            if (valueA === valueB) continue;
            sortInt = valueA === void 0 ? 1 : -1;
            if (sortUndefined === "last") return sortInt;
            if (sortUndefined === "first") return -sortInt;
            sortInt *= sortUndefined;
          }
          if (sortInt === 0) {
            if (isConstructed) {
              const { resolveDataValue } = sortFn;
              if (resolveDataValue) {
                valueA = resolvedValues[a] ?? resolveDataValue(valueA);
                valueB = resolvedValues[b] ?? resolveDataValue(valueB);
                if (isReusable(valueA)) resolvedValues[a] = valueA;
                if (isReusable(valueB)) resolvedValues[b] = valueB;
              }
              sortInt = sortFn.sort(valueA, valueB, rowA, rowB, id);
            } else sortInt = sort.sortFn(rowA, rowB, id);
          }
          if (sortInt !== 0) return !sort.desc === !sort.invertSorting ? sortInt : -sortInt;
        }
        return rowA.index - rowB.index;
      };
      return rows.map((_, position) => position).sort(compare).map((position) => rows[position]);
    };
    const sortData = (rows) => {
      const sortedData = sortRows(rows);
      let changed = false;
      for (let i = 0; i < sortedData.length; i++) {
        const row = sortedData[i];
        if (row !== rows[i]) changed = true;
        const flatIndex = sortedFlatRows.length;
        sortedFlatRows.push(row);
        if (row.subRows.length) {
          const sortedSubRows = sortData(row.subRows);
          if (sortedSubRows !== row.subRows) {
            sortedData[i] = sortedFlatRows[flatIndex] = cloneRowWithSubRows(row, sortedSubRows);
            changed = true;
          }
        }
      }
      return changed ? sortedData : rows;
    };
    return {
      rows: sortData(preSortedRowModel.rows.slice()),
      flatRows: sortedFlatRows,
      rowsById: preSortedRowModel.rowsById
    };
  }

  // node_modules/@tanstack/table-core/dist/store-reactivity-bindings.js
  function storeReactivityBindings() {
    return {
      createOptionsStore: true,
      wrapExternalAtoms: false,
      addSubscription: () => {
        throw new Error("Feature not supported in current reactivity implementation");
      },
      unmount: () => {
        throw new Error("Feature not supported in current reactivity implementation");
      },
      batch,
      schedule: (fn) => queueMicrotask(fn),
      untrack: (fn) => fn(),
      createReadonlyAtom: (fn, options) => {
        return createAtom(() => fn(), { compare: options?.compare });
      },
      createWritableAtom: (value, options) => {
        return createAtom(value, { compare: options?.compare });
      }
    };
  }

  // media/tanstack-table-core-entry.ts
  var webviewFeatures = tableFeatures({
    coreReactivityFeature: storeReactivityBindings(),
    columnFilteringFeature,
    globalFilteringFeature,
    columnGroupingFeature,
    columnOrderingFeature,
    columnPinningFeature,
    columnResizingFeature,
    columnSizingFeature,
    columnVisibilityFeature,
    rowExpandingFeature,
    rowSortingFeature,
    filteredRowModel: createFilteredRowModel(),
    groupedRowModel: createGroupedRowModel(),
    expandedRowModel: createExpandedRowModel(),
    sortedRowModel: createSortedRowModel(),
    sortFns: { alphanumeric: sortFn_alphanumeric }
  });
  function constructTable2(options) {
    const table = constructTable(options);
    return Object.assign(table, { getState: () => table.store.state });
  }
  return __toCommonJS(tanstack_table_core_entry_exports);
})();
//# sourceMappingURL=tanstack-table-core.js.map
