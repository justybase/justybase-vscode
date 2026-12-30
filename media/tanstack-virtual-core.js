var VirtualCore = (() => {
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

  // node_modules/@tanstack/virtual-core/dist/esm/index.js
  var index_exports = {};
  __export(index_exports, {
    Virtualizer: () => Virtualizer,
    _resetIOSDetectionForTests: () => _resetIOSDetectionForTests,
    approxEqual: () => approxEqual,
    debounce: () => debounce,
    defaultKeyExtractor: () => defaultKeyExtractor,
    defaultRangeExtractor: () => defaultRangeExtractor,
    elementScroll: () => elementScroll,
    measureElement: () => measureElement,
    memo: () => memo,
    notUndefined: () => notUndefined,
    observeElementOffset: () => observeElementOffset,
    observeElementRect: () => observeElementRect,
    observeWindowOffset: () => observeWindowOffset,
    observeWindowRect: () => observeWindowRect,
    windowScroll: () => windowScroll
  });

  // node_modules/@tanstack/virtual-core/dist/esm/lazy-measurements.js
  function getMeasurementKey(item) {
    return typeof item === "object" ? item.key : item;
  }
  function createLazyMeasurementsView(cache, flat, built) {
    const count = cache.length;
    return new Proxy(cache, {
      get(target, prop, receiver) {
        if (typeof prop === "string") {
          const c = prop.charCodeAt(0);
          if (c >= 48 && c <= 57) {
            const i = +prop;
            if (Number.isInteger(i) && i >= 0 && i < count) {
              let v = target[i];
              if (typeof v !== "object") {
                const s = flat[i * 2];
                v = target[i] = {
                  index: i,
                  key: v,
                  start: s,
                  size: flat[i * 2 + 1],
                  end: s + flat[i * 2 + 1],
                  lane: 0
                };
                built.push(i);
              }
              return v;
            }
          }
          if (prop === "length") return count;
        }
        return Reflect.get(target, prop, receiver);
      }
    });
  }

  // node_modules/@tanstack/virtual-core/dist/esm/utils.js
  function memo(getDeps, fn, opts) {
    let deps = opts.initialDeps ?? [];
    let result;
    let isInitial = true;
    function memoizedFunction() {
      var _a;
      const debugEnabled = false;
      let depTime = 0;
      if (debugEnabled) depTime = Date.now();
      const newDeps = getDeps();
      const depsChanged = newDeps.length !== deps.length || newDeps.some((dep, index) => deps[index] !== dep);
      if (!depsChanged) {
        return result;
      }
      deps = newDeps;
      let resultTime = 0;
      if (debugEnabled) resultTime = Date.now();
      result = fn(...newDeps);
      if (debugEnabled) {
        const depEndTime = Math.round((Date.now() - depTime) * 100) / 100;
        const resultEndTime = Math.round((Date.now() - resultTime) * 100) / 100;
        const resultFpsPercentage = resultEndTime / 16;
        const pad = (str, num) => {
          str = String(str);
          while (str.length < num) {
            str = " " + str;
          }
          return str;
        };
        console.info(
          `%c\u23F1 ${pad(resultEndTime, 5)} /${pad(depEndTime, 5)} ms`,
          `
            font-size: .6rem;
            font-weight: bold;
            color: hsl(${Math.max(
            0,
            Math.min(120 - 120 * resultFpsPercentage, 120)
          )}deg 100% 31%);`,
          opts == null ? void 0 : opts.key
        );
      }
      if ((opts == null ? void 0 : opts.onChange) && !(isInitial && opts.skipInitialOnChange)) {
        opts.onChange(result);
      }
      isInitial = false;
      return result;
    }
    memoizedFunction.updateDeps = (newDeps) => {
      deps = newDeps;
    };
    return memoizedFunction;
  }
  function notUndefined(value, msg) {
    if (value === void 0) {
      throw new Error(`Unexpected undefined${msg ? `: ${msg}` : ""}`);
    } else {
      return value;
    }
  }
  var approxEqual = (a, b) => Math.abs(a - b) < 1.01;
  var debounce = (targetWindow, fn, ms) => {
    let timeoutId;
    return Object.assign(
      function(...args) {
        targetWindow.clearTimeout(timeoutId);
        timeoutId = targetWindow.setTimeout(() => fn.apply(this, args), ms);
      },
      {
        // The handle is closure-local, so a caller that has already
        // unsubscribed has no way to stop a queued call. Teardown paths use
        // this to drop the pending invocation instead of letting it land.
        cancel: () => {
          targetWindow.clearTimeout(timeoutId);
        }
      }
    );
  };

  // node_modules/@tanstack/virtual-core/dist/esm/scroll-classifier.js
  function classifyScrollEvent({
    offset,
    isScrolling,
    elementMax,
    holdOffset,
    scrollOffset,
    pendingWrite,
    clampedMaxAtWrite,
    ownWriteAt
  }) {
    var _a;
    if (isScrolling && pendingWrite === null && offset === scrollOffset) {
      return "spurious";
    }
    if (pendingWrite !== null && Math.abs(offset - pendingWrite.target) < 1.5) {
      return "readBack";
    }
    if (pendingWrite !== null && !pendingWrite.smooth && elementMax !== null && pendingWrite.target > elementMax + holdOffset + 0.5 && Math.abs(offset - (elementMax + holdOffset)) < 1.5) {
      return "clampedReadBack";
    }
    if (pendingWrite !== null && !pendingWrite.smooth && ((_a = pendingWrite.lowMaxes) == null ? void 0 : _a.some((max) => Math.abs(offset - max) < 1.5))) {
      return "clampedReadBack";
    }
    if (clampedMaxAtWrite !== null && Math.abs(offset - clampedMaxAtWrite) < 1.5) {
      return "clampedEcho";
    }
    if (!isScrolling && ownWriteAt !== null && Math.abs(offset - ownWriteAt) < 1.5) {
      return "restEcho";
    }
    return "external";
  }
  var isAnimating = (phase) => phase === "smooth" || phase === "smoothFinishing";
  function externalRetiresCommand({
    kind,
    offset,
    command,
    target,
    prevOffset,
    maxOffset
  }) {
    let fresh;
    const freshTarget = () => fresh ?? (fresh = target());
    return kind !== "spurious" && kind !== "readBack" && // Our own write, clamped (`clampedReadBack`, #1310): the command is not
    // retired by it, and reconcile retargets below the new max.
    kind !== "clampedReadBack" && (command == null ? void 0 : command.index) != null && // Nothing has been written for a command waiting for the tail; these
    // are the fling's events.
    command.phase !== "queued" && // A non-smooth write lands at once, so any other scroll event is the
    // user's, even before reconcile saw the target reached (the target may
    // keep moving, or iOS ignored the write under a finger). A write the
    // browser clamped because the sizer hasn't grown yet reads back at the
    // max, which is also where the fresh target clamps, so the check below
    // keeps it reconciling (#1294). While a smooth scroll's animation may
    // still report, its events look like a user's, so it yields only once it
    // has landed.
    !isAnimating(command.phase) && !approxEqual(offset, command.lastTargetOffset) && !approxEqual(offset, freshTarget()) && // The max dropped below where the element was (our last write, or a
    // compensation write since) and the browser clamped it there. The fresh
    // target moved too (an `auto` target that now fits switches edges), so
    // reconcile writes it.
    !(prevOffset > offset && !approxEqual(prevOffset, offset) && approxEqual(offset, maxOffset())) && // Our own write reported again at rest (`restEcho`): nothing else has
    // moved the element. Once the target has moved since the command wrote
    // it, reconcile lands the command there (with `scrollend`, a correction's
    // echo arrives before reconcile has run on the measurements behind it).
    // While it has not, reconcile brings the element back only on a frame
    // before this echo; with `scrollend` there is none, and the command ends
    // here.
    (kind !== "restEcho" || freshTarget() === command.lastTargetOffset) && // A compensation write's clamped echo (#1258) keeps the command. The
    // order is deliberate, not tidiness: this clause stays after `target()`
    // (and `clampedReadBack` before it) because `target()` can rebuild the
    // measurements, so it must run for exactly the events it always did.
    kind !== "clampedEcho";
  }
  var FLING_WINDOW_MS = 40;
  function flingSpedUp(samples) {
    const last = samples[samples.length - 1];
    if (last === void 0) return false;
    let j = samples.length - 2;
    while (j >= 0 && last.t - samples[j].t < FLING_WINDOW_MS) j--;
    if (j < 0) return false;
    const mid = samples[j];
    let k = j - 1;
    while (k >= 0 && mid.t - samples[k].t < FLING_WINDOW_MS) k--;
    if (k < 0) return false;
    const first = samples[k];
    const recent = (last.offset - mid.offset) / (last.t - mid.t);
    const before = (mid.offset - first.offset) / (mid.t - first.t);
    return recent * before >= 0 && Math.abs(recent) >= 2 * Math.abs(before) && Math.abs(recent) - Math.abs(before) >= 0.8;
  }
  function flingCaught(samples) {
    const last = samples[samples.length - 1];
    if (last === void 0) return false;
    let j = samples.length - 2;
    while (j >= 0 && last.t - samples[j].t < FLING_WINDOW_MS) j--;
    if (j < 0) return false;
    const from = samples[j];
    return Math.abs(last.offset - from.offset) / (last.t - from.t) >= 0.05;
  }

  // node_modules/@tanstack/virtual-core/dist/esm/ios-gesture.js
  var _isIOSResult;
  var isIOSWebKit = () => {
    if (_isIOSResult !== void 0) return _isIOSResult;
    if (typeof navigator === "undefined") return _isIOSResult = false;
    if (/iP(hone|od|ad)/.test(navigator.userAgent)) return _isIOSResult = true;
    const mtp = navigator.maxTouchPoints;
    return _isIOSResult = navigator.platform === "MacIntel" && mtp !== void 0 && mtp > 0;
  };
  var _iosMomentumOverridesWritesResult;
  var iosMomentumOverridesWrites = () => {
    if (_iosMomentumOverridesWritesResult !== void 0) {
      return _iosMomentumOverridesWritesResult;
    }
    return _iosMomentumOverridesWritesResult = isIOSWebKit() && typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("overflow-anchor: auto");
  };
  var momentumOverridesWrites = () => !isIOSWebKit() || iosMomentumOverridesWrites();
  var _isWebKitResult;
  var isWebKit = () => {
    if (_isWebKitResult !== void 0) return _isWebKitResult;
    if (typeof navigator === "undefined") return _isWebKitResult = false;
    const ua = navigator.userAgent;
    return _isWebKitResult = /AppleWebKit/.test(ua) && !/Chrome|Chromium|Android|jsdom|HappyDOM/.test(ua);
  };
  var _resetIOSDetectionForTests = () => {
    _isIOSResult = void 0;
    _isWebKitResult = void 0;
    _iosMomentumOverridesWritesResult = void 0;
  };
  var touchListenerOptions = {
    capture: true,
    passive: true
  };
  var IosGesture = class {
    constructor(host) {
      this.host = host;
      this._touch = null;
      this.inMotion = () => this._touch !== null && this._touch.phase !== "lateFling";
      this.dragging = () => {
        var _a;
        return ((_a = this._touch) == null ? void 0 : _a.phase) === "down" && this._touch.moved;
      };
      this.tail = () => {
        var _a;
        return ((_a = this._touch) == null ? void 0 : _a.phase) === "tail" ? this._touch.moved ? "fling" : "tap" : null;
      };
      this.onScroll = ({
        isScrolling,
        ownReadBack,
        moved,
        external
      }) => {
        var _a, _b, _c;
        if (isScrolling && ((_a = this._touch) == null ? void 0 : _a.phase) === "tail") {
          this._openTail(this._touch.moved || !ownReadBack, false);
        } else if (((_b = this._touch) == null ? void 0 : _b.phase) === "lateFling") {
          if (this.host.now() > this._touch.until) {
            this._touch = null;
          } else if (external && isScrolling && moved) {
            this._openTail(true, false);
          }
        }
        if (!ownReadBack && isScrolling && moved && ((_c = this._touch) == null ? void 0 : _c.phase) === "down") {
          this._touch.moved = true;
          return true;
        }
        return false;
      };
      this.touchStart = () => {
        this.end();
        this._touch = { phase: "down", moved: false };
      };
      this.touchEnd = () => {
        var _a;
        const moved = ((_a = this._touch) == null ? void 0 : _a.phase) === "down" && this._touch.moved;
        this.end();
        this._openTail(moved, moved);
      };
      this.end = () => {
        var _a;
        const win = this.host.getWindow();
        if (((_a = this._touch) == null ? void 0 : _a.phase) === "tail" && win != null) {
          win.clearTimeout(this._touch.timerId);
        }
        this._touch = null;
      };
      this.listen = (target) => {
        const onTouchStart = () => this.touchStart();
        const onTouchEnd = () => this.touchEnd();
        target.addEventListener("touchstart", onTouchStart, touchListenerOptions);
        target.addEventListener("touchend", onTouchEnd, touchListenerOptions);
        target.addEventListener("touchcancel", onTouchEnd, touchListenerOptions);
        return () => {
          target.removeEventListener(
            "touchstart",
            onTouchStart,
            touchListenerOptions
          );
          target.removeEventListener("touchend", onTouchEnd, touchListenerOptions);
          target.removeEventListener(
            "touchcancel",
            onTouchEnd,
            touchListenerOptions
          );
          this.end();
        };
      };
      this._openTail = (moved, awaitingFling) => {
        const win = this.host.getWindow();
        if (win == null) return;
        this.end();
        const tail = {
          phase: "tail",
          moved,
          awaitingFling,
          // Only fires while this tail is current: `end` clears it otherwise.
          timerId: win.setTimeout(() => {
            if (this.host.tailStillMoving()) {
              this._openTail(tail.moved, tail.awaitingFling);
              return;
            }
            this._touch = tail.awaitingFling ? { phase: "lateFling", until: this.host.now() + 1e3 } : null;
            this.host.onTailClosed();
          }, 150)
        };
        this._touch = tail;
      };
    }
    get touch() {
      return this._touch;
    }
  };

  // node_modules/@tanstack/virtual-core/dist/esm/index.js
  var getRect = (element) => {
    const { clientWidth, clientHeight } = element;
    return { width: clientWidth, height: clientHeight };
  };
  var createFrameQueue = (targetWindow) => {
    const ids = /* @__PURE__ */ new Set();
    return {
      schedule: (fn) => {
        const id = targetWindow.requestAnimationFrame(() => {
          ids.delete(id);
          fn();
        });
        ids.add(id);
      },
      cancel: () => {
        ids.forEach((id) => targetWindow.cancelAnimationFrame(id));
        ids.clear();
      }
    };
  };
  var defaultKeyExtractor = (index) => index;
  var defaultRangeExtractor = (range) => {
    const overscan = range.overscan * Math.max(range.lanes ?? 1, 1);
    const start = Math.max(range.startIndex - overscan, 0);
    const end = Math.min(range.endIndex + overscan, range.count - 1);
    const len = end - start + 1;
    const arr = new Array(len);
    for (let i = 0; i < len; i++) {
      arr[i] = start + i;
    }
    return arr;
  };
  var observeElementRect = (instance, cb) => {
    const element = instance.scrollElement;
    if (!element) {
      return;
    }
    const targetWindow = instance.targetWindow;
    if (!targetWindow) {
      return;
    }
    const handler = (rect) => {
      const { width, height } = rect;
      cb({ width: Math.round(width), height: Math.round(height) });
    };
    handler(getRect(element));
    if (!targetWindow.ResizeObserver) {
      return () => {
      };
    }
    const frames = createFrameQueue(targetWindow);
    const observer = new targetWindow.ResizeObserver(() => {
      const run = () => {
        handler(getRect(element));
      };
      instance.options.useAnimationFrameWithResizeObserver ? frames.schedule(run) : run();
    });
    observer.observe(element, { box: "content-box" });
    return () => {
      observer.unobserve(element);
      frames.cancel();
    };
  };
  var addEventListenerOptions = {
    passive: true
  };
  var observeWindowRect = (instance, cb) => {
    const element = instance.scrollElement;
    if (!element) {
      return;
    }
    const handler = () => {
      cb({ width: element.innerWidth, height: element.innerHeight });
    };
    handler();
    element.addEventListener("resize", handler, addEventListenerOptions);
    return () => {
      element.removeEventListener("resize", handler);
    };
  };
  var observeOffset = (instance, cb, readOffset) => {
    const element = instance.scrollElement;
    if (!element) {
      return;
    }
    const targetWindow = instance.targetWindow;
    if (!targetWindow) {
      return;
    }
    const registerScrollendEvent = instance.options.useScrollendEvent && "onscrollend" in element;
    let offset = 0;
    const fallback = registerScrollendEvent ? null : debounce(
      targetWindow,
      () => cb(readOffset(element), false),
      instance.options.isScrollingResetDelay
    );
    const createHandler = (isScrolling) => () => {
      offset = readOffset(element);
      fallback == null ? void 0 : fallback();
      cb(offset, isScrolling);
    };
    const handler = createHandler(true);
    const endHandler = createHandler(false);
    element.addEventListener("scroll", handler, addEventListenerOptions);
    if (registerScrollendEvent) {
      element.addEventListener("scrollend", endHandler, addEventListenerOptions);
    }
    return () => {
      element.removeEventListener("scroll", handler);
      if (registerScrollendEvent) {
        element.removeEventListener("scrollend", endHandler);
      }
      fallback == null ? void 0 : fallback.cancel();
    };
  };
  var observeElementOffset = (instance, cb) => observeOffset(instance, cb, (el) => {
    const { horizontal, isRtl } = instance.options;
    return horizontal ? el.scrollLeft * (isRtl && -1 || 1) : el.scrollTop;
  });
  var observeWindowOffset = (instance, cb) => observeOffset(instance, cb, (win) => {
    const { horizontal, isRtl } = instance.options;
    return horizontal ? win.scrollX * (isRtl && -1 || 1) : win.scrollY;
  });
  var measureElement = (element, entry, instance) => {
    if (instance.options.useCachedMeasurements) {
      const index = instance.indexFromElement(element);
      const key = instance.options.getItemKey(index);
      return instance.itemSizeCache.get(key) ?? instance.options.estimateSize(index);
    }
    if (entry == null ? void 0 : entry.borderBoxSize) {
      const box = entry.borderBoxSize[0];
      if (box) {
        const size = Math.round(
          box[instance.options.horizontal ? "inlineSize" : "blockSize"]
        );
        return size;
      }
    }
    if (!entry) {
      const index = instance.indexFromElement(element);
      const key = instance.options.getItemKey(index);
      const cachedSize = instance.itemSizeCache.get(key);
      if (cachedSize !== void 0) {
        return cachedSize;
      }
    }
    return element[instance.options.horizontal ? "offsetWidth" : "offsetHeight"];
  };
  var scrollWithAdjustments = (offset, {
    adjustments = 0,
    behavior
  }, instance) => {
    var _a;
    const { scrollElement, options } = instance;
    const adjustedOffset = offset + adjustments;
    const isRtl = options.horizontal && options.isRtl;
    (_a = scrollElement == null ? void 0 : scrollElement.scrollTo) == null ? void 0 : _a.call(scrollElement, {
      [options.horizontal ? "left" : "top"]: isRtl ? -adjustedOffset : adjustedOffset,
      behavior
    });
  };
  var windowScroll = scrollWithAdjustments;
  var elementScroll = scrollWithAdjustments;
  var initialScrollPhase = (behavior, atTarget) => behavior === "smooth" ? atTarget ? "smoothLanded" : "smooth" : "instant";
  var isSmoothScroll = (state) => (state == null ? void 0 : state.phase) === "smooth" || (state == null ? void 0 : state.phase) === "smoothLanded";
  function isAppendWithTrim(prevCount, nextCount, getPreviousKey, getNextKey) {
    if (nextCount === 0) return false;
    const firstKey = getNextKey(0);
    const removedKeys = /* @__PURE__ */ new Set();
    let removedCount = 0;
    while (removedCount < prevCount) {
      const key = getPreviousKey(removedCount);
      if (key === firstKey) break;
      removedKeys.add(key);
      removedCount++;
    }
    const retainedCount = prevCount - removedCount;
    if (retainedCount === 0 || retainedCount >= nextCount) return false;
    for (let i = 0; i < retainedCount; i++) {
      if (getNextKey(i) !== getPreviousKey(removedCount + i)) return false;
    }
    for (let i = retainedCount; i < nextCount; i++) {
      if (removedKeys.has(getNextKey(i))) return false;
    }
    return true;
  }
  var Virtualizer = class {
    constructor(opts) {
      this.unsubs = [];
      this._ownInitialOffset = false;
      this._detachedFrom = null;
      this._lastSeenOffset = null;
      this.scrollElement = null;
      this.targetWindow = null;
      this.isScrolling = false;
      this._scrollState = null;
      this.measurementsCache = [];
      this._singleLaneMeasurements = null;
      this.itemSizeCache = /* @__PURE__ */ new Map();
      this.elementKeys = /* @__PURE__ */ new WeakMap();
      this.itemSizeCacheVersion = 0;
      this.builtMeasurementOptions = null;
      this.builtItemSizeCacheVersion = -1;
      this.pendingResizes = [];
      this.laneAssignments = /* @__PURE__ */ new Map();
      this.laneLastIndex = [];
      this.pendingMin = null;
      this.prevLanes = void 0;
      this.lanesChangedFlag = false;
      this.lanesSettling = false;
      this.initialMeasurementsCacheApplied = false;
      this.pendingScrollAnchor = null;
      this.scrollRect = null;
      this.scrollOffset = null;
      this.scrollDirection = null;
      this._holdOffset = 0;
      this._wheelTimer = null;
      this._edgeFlushFrame = null;
      this._reportedOverscroll = false;
      this._trailing = 0;
      this._drawnListEnd = Infinity;
      this._iosGesture = new IosGesture({
        getWindow: () => this.targetWindow,
        now: () => this.now(),
        // The end of a fling can move less than a pixel per scroll event, so
        // events can stop for 150ms while the fling is still running (seen on
        // an iPhone, 27.0.1). A command waiting for it would then be written
        // into the fling and overridden. The element having moved since the
        // last event means it has not ended: wait again. Not while our own
        // write has yet to report: that moved it.
        tailStillMoving: () => {
          const state = this.scrollState;
          if ((state == null ? void 0 : state.phase) !== "queued" || this.pendingWrite !== null) {
            return false;
          }
          const now = this._readElementOffset();
          if (now === null || this._lastElementOffset === null || Math.abs(now - this._lastElementOffset) < 1) {
            return false;
          }
          this._lastElementOffset = now;
          state.samples = [...state.samples ?? [], { t: this.now(), offset: now }];
          return true;
        },
        onTailClosed: () => {
          const state = this.scrollState;
          if ((state == null ? void 0 : state.phase) === "queued" && flingCaught(state.samples ?? [])) {
            this.scrollState = null;
          }
          this._flushHoldIfReady(true);
          this._writeAwaitingCommand();
          this._retryClampedAdjustment();
        }
      });
      this._lastElementOffset = null;
      this.pendingWrite = null;
      this._ownWriteAt = null;
      this._clampedAdjustment = null;
      this.elementsCache = /* @__PURE__ */ new Map();
      this._resizeBatch = null;
      this._dropQueued = false;
      this._remountedNodes = /* @__PURE__ */ new WeakSet();
      this._measuringRemount = false;
      this.now = () => {
        var _a, _b, _c;
        return ((_c = (_b = (_a = this.targetWindow) == null ? void 0 : _a.performance) == null ? void 0 : _b.now) == null ? void 0 : _c.call(_b)) ?? Date.now();
      };
      this.observer = /* @__PURE__ */ (() => {
        let _ro = null;
        let _frames = null;
        let delivering = false;
        let observeQueued = false;
        const pendingObservations = /* @__PURE__ */ new Set();
        const get = () => {
          if (_ro) {
            return _ro;
          }
          const targetWindow = this.targetWindow;
          if (!targetWindow || !targetWindow.ResizeObserver) {
            return null;
          }
          const frames = _frames = createFrameQueue(targetWindow);
          return _ro = new targetWindow.ResizeObserver((entries) => {
            const run = () => {
              const batch = { sync: false };
              this._resizeBatch = batch;
              try {
                entries.forEach(measureEntry);
              } finally {
                this._resizeBatch = null;
                if (batch.notify) {
                  this.notify(batch.sync);
                  this._noteClampMax();
                  this._flushHoldIfReady(true);
                  this._retryClampedAdjustment();
                  this.measureElement(null);
                }
              }
            };
            if (this.options.useAnimationFrameWithResizeObserver) {
              frames.schedule(run);
            } else {
              queueMicrotask(() => {
                delivering = true;
                setTimeout(() => {
                  delivering = false;
                });
              });
              delivering = true;
              try {
                run();
              } finally {
                delivering = false;
              }
            }
          });
        };
        const measureEntry = (entry) => {
          const node = entry.target;
          const index = this.indexFromElement(node);
          if (!node.isConnected) {
            this.observer.unobserve(node);
            const cacheKey = this.elementKeys.get(node);
            if (cacheKey !== void 0 && this.elementsCache.get(cacheKey) === node) {
              this.elementsCache.delete(cacheKey);
            }
            return;
          }
          if (!this.isIndexInRange(index)) return;
          if (this.shouldMeasureDuringScroll(index)) {
            this._measuringRemount = this._remountedNodes.delete(node);
            try {
              this.resizeItem(index, this.options.measureElement(node, entry, this));
            } finally {
              this._measuringRemount = false;
            }
          }
        };
        return {
          disconnect: () => {
            var _a;
            (_a = get()) == null ? void 0 : _a.disconnect();
            _frames == null ? void 0 : _frames.cancel();
            pendingObservations.clear();
            observeQueued = false;
            _ro = null;
            _frames = null;
          },
          observe: (target) => {
            const observer = get();
            if (!observer) return;
            if (!delivering) {
              observer.observe(target, { box: "border-box" });
              return;
            }
            pendingObservations.add(target);
            if (!observeQueued) {
              observeQueued = true;
              _frames == null ? void 0 : _frames.schedule(() => {
                observeQueued = false;
                pendingObservations.forEach((node) => {
                  if (node.isConnected) _ro == null ? void 0 : _ro.observe(node, { box: "border-box" });
                });
                pendingObservations.clear();
              });
            }
          },
          unobserve: (target) => {
            var _a;
            pendingObservations.delete(target);
            (_a = get()) == null ? void 0 : _a.unobserve(target);
          },
          isDelivering: () => delivering,
          asDelivery: (fn) => {
            const prev = delivering;
            delivering = true;
            try {
              fn();
            } finally {
              delivering = prev;
            }
          }
        };
      })();
      this.range = null;
      this.setOptions = (opts2) => {
        var _a, _b;
        const merged = {
          debug: false,
          initialOffset: 0,
          overscan: 1,
          paddingStart: 0,
          paddingEnd: 0,
          scrollPaddingStart: 0,
          scrollPaddingEnd: 0,
          horizontal: false,
          getItemKey: defaultKeyExtractor,
          rangeExtractor: defaultRangeExtractor,
          onChange: () => {
          },
          measureElement,
          initialRect: { width: 0, height: 0 },
          scrollMargin: 0,
          gap: 0,
          indexAttribute: "data-index",
          initialMeasurementsCache: [],
          lanes: 1,
          anchorTo: "start",
          followOnAppend: false,
          scrollEndThreshold: 1,
          isScrollingResetDelay: 150,
          enabled: true,
          isRtl: false,
          useScrollendEvent: false,
          useAnimationFrameWithResizeObserver: false,
          laneAssignmentMode: "estimate",
          useCachedMeasurements: false
        };
        for (const key in opts2) {
          const v = opts2[key];
          if (v !== void 0) merged[key] = v;
        }
        this._ownInitialOffset = opts2.initialOffset !== void 0;
        const prevOptions = this.options;
        let anchor = null;
        let followOnAppend = null;
        let edgeKeysChanged = false;
        if (prevOptions !== void 0 && prevOptions.enabled && merged.enabled && merged.anchorTo === "end" && this.scrollElement !== null) {
          const prevCount = prevOptions.count;
          const nextCount = merged.count;
          const fromPending = prevOptions.lanes === 1 && this.canShiftFromPendingResizes();
          const measurements = fromPending ? this.measurementsCache : this.getMeasurements();
          const previousItems = ((_a = this._singleLaneMeasurements) == null ? void 0 : _a.items) ?? measurements;
          const getPreviousKey = (index) => getMeasurementKey(previousItems[index]);
          const prevFirstKey = prevCount > 0 ? getPreviousKey(0) : null;
          const prevLastKey = prevCount > 0 ? getPreviousKey(prevCount - 1) : null;
          const didCountChange = nextCount !== prevCount;
          const didEdgeKeysChange = didCountChange || prevCount > 0 && nextCount > 0 && (merged.getItemKey(0) !== prevFirstKey || merged.getItemKey(nextCount - 1) !== prevLastKey);
          const didPaddingStartChange = merged.paddingStart !== prevOptions.paddingStart;
          const didGetItemKeyChange = merged.getItemKey !== prevOptions.getItemKey && merged.scrollMargin === prevOptions.scrollMargin && this.scrollState === null && this.pendingScrollAnchor === null && this._clampedAdjustment === null;
          if (didEdgeKeysChange || didPaddingStartChange || didGetItemKeyChange) {
            edgeKeysChanged = didEdgeKeysChange;
            let item = prevCount > 0 ? fromPending ? this.pendingItemForOffset(this.getScrollOffset()) : this.getVirtualItemForOffset(this.getScrollOffset()) ?? measurements[0] : null;
            while (item && !fromPending && measurements[item.index].size === 0 && ((_b = measurements[item.index + 1]) == null ? void 0 : _b.start) === item.start) {
              item = measurements[item.index + 1];
            }
            if (item) {
              anchor = [
                item.key,
                this.getScrollOffset() - item.start,
                item.start,
                item.index
              ];
            }
            const behavior = merged.followOnAppend === true ? "auto" : merged.followOnAppend || null;
            if (behavior && nextCount > 0 && // The key check first: `isAtEnd` reads the element's layout, and
            // a new `getItemKey` brings every render here.
            (prevCount === 0 || merged.getItemKey(nextCount - 1) !== prevLastKey) && this.isAtEnd(prevOptions.scrollEndThreshold)) {
              if (nextCount > prevCount || isAppendWithTrim(
                prevCount,
                nextCount,
                getPreviousKey,
                merged.getItemKey
              )) {
                followOnAppend = behavior;
              }
            }
          }
        }
        this.options = merged;
        if (edgeKeysChanged) {
          this.pendingMin = 0;
          this.itemSizeCacheVersion++;
        }
        let anchorDelta = null;
        if (anchor && this.scrollOffset !== null && !this._awaitingCommandReadBack()) {
          const [anchorKey, anchorOffset, anchorStart, anchorIndex] = anchor;
          const newMeasurements = this.getMeasurements();
          const { count, getItemKey } = this.options;
          let idx = anchorIndex < count && getItemKey(anchorIndex) === anchorKey ? anchorIndex : 0;
          while (idx < count && getItemKey(idx) !== anchorKey) {
            idx++;
          }
          if (idx < count) {
            const anchorItem = newMeasurements[idx];
            if (anchorItem && (edgeKeysChanged || Math.abs(anchorItem.start - anchorStart) > 0.01)) {
              const newOffset = Math.max(0, anchorItem.start + anchorOffset);
              if (!followOnAppend && newOffset !== this.scrollOffset) {
                anchorDelta = newOffset - this.scrollOffset;
                this.scrollOffset = newOffset;
              }
            }
          }
        }
        if (followOnAppend) {
          this.pendingScrollAnchor = { kind: "follow", behavior: followOnAppend };
        } else if (anchorDelta !== null) {
          if (this._canWriteScroll()) {
            this.pendingScrollAnchor = { kind: "anchor", delta: anchorDelta };
          } else {
            this._holdOffset += anchorDelta;
            this._followAnchor(anchorDelta);
          }
        }
      };
      this.notify = (sync) => {
        var _a, _b;
        (_b = (_a = this.options).onChange) == null ? void 0 : _b.call(_a, this, sync);
      };
      this.maybeNotify = memo(
        () => {
          this.calculateRange();
          return [
            this.isScrolling,
            this.range ? this.range.startIndex : null,
            this.range ? this.range.endIndex : null
          ];
        },
        (isScrolling) => {
          this.notify(isScrolling);
        },
        {
          key: false,
          debug: () => this.options.debug,
          initialDeps: [
            this.isScrolling,
            this.range ? this.range.startIndex : null,
            this.range ? this.range.endIndex : null
          ]
        }
      );
      this.cleanup = () => {
        var _a;
        this.unsubs.filter(Boolean).forEach((d) => d());
        this.unsubs = [];
        this.scrollState = null;
        this.observer.disconnect();
        if (this.rafId != null && this.targetWindow) {
          this.targetWindow.cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
        (_a = this._momentumStop) == null ? void 0 : _a.restore();
        this._momentumStop = null;
        this.isScrolling = false;
        this.scrollDirection = null;
        this._holdOffset = 0;
        if (this.targetWindow) {
          if (this._wheelTimer !== null) {
            this.targetWindow.clearTimeout(this._wheelTimer);
          }
          if (this._edgeFlushFrame !== null) {
            this.targetWindow.cancelAnimationFrame(this._edgeFlushFrame);
          }
        }
        this._wheelTimer = null;
        this._edgeFlushFrame = null;
        this._reportedOverscroll = false;
        this._trailing = 0;
        this._clampedAdjustment = null;
        this.pendingWrite = null;
        this._ownWriteAt = null;
        if (this.scrollElement !== null) this._detachedFrom = this.scrollElement;
        this.scrollElement = null;
        this.targetWindow = null;
      };
      this._didMount = () => {
        return () => {
          this.cleanup();
        };
      };
      this._willUpdate = () => {
        var _a;
        const scrollElement = this.options.enabled ? this.options.getScrollElement() : null;
        if (this.scrollElement !== scrollElement) {
          this.cleanup();
          if (!scrollElement) {
            this.maybeNotify();
            return;
          }
          this.scrollElement = scrollElement;
          if (this.scrollElement && "ownerDocument" in this.scrollElement) {
            this.targetWindow = this.scrollElement.ownerDocument.defaultView;
          } else {
            this.targetWindow = ((_a = this.scrollElement) == null ? void 0 : _a.window) ?? null;
          }
          if (!this._ownInitialOffset) {
            const offset = this._readElementOffset();
            if (offset !== null) this.scrollOffset = offset;
          } else if (scrollElement === this._detachedFrom && this.scrollOffset !== null) {
            const offset = this._readElementOffset();
            if (offset !== null && this._lastSeenOffset !== null && Math.abs(offset - this._lastSeenOffset) > 1) {
              this.scrollOffset = offset;
            }
          }
          this._detachedFrom = null;
          this.elementsCache.forEach((cached) => {
            this.observer.observe(cached);
          });
          let observing = false;
          this.unsubs.push(
            this.options.observeElementRect(this, (rect) => {
              if (this.options.useCachedMeasurements) return;
              this.scrollRect = rect;
              this.maybeNotify();
              if (observing) this.measureElement(null);
            })
          );
          observing = true;
          this.unsubs.push(
            this.options.observeElementOffset(this, (offset, isScrolling) => {
              var _a2, _b, _c, _d;
              const elementMax = isScrolling ? this._elementMaxScrollOffset() : null;
              this._readTrailing(elementMax);
              const wasOverscrolled = this._reportedOverscroll;
              this._reportedOverscroll = offset < 0 || elementMax !== null && offset > elementMax + 1;
              const elementOffset = offset;
              this._lastElementOffset = elementOffset;
              this._lastSeenOffset = this._readElementOffset();
              offset = this._toLayoutOffset(offset);
              const kind = this._classifyScrollEvent(
                offset,
                isScrolling,
                elementMax
              );
              if (kind === "spurious") return;
              if (kind === "readBack") {
                offset = this.pendingWrite.target;
              } else if (kind === "clampedReadBack" && ((_a2 = this.scrollState) == null ? void 0 : _a2.index) != null && // Not `elementMax`: an adapter can report the read-back at rest.
              offset < this.getMaxScrollOffset() - 1.5) {
                this.scrollState.lastTargetOffset = offset;
                this.scrollState.targetClamped = true;
              } else if (externalRetiresCommand({
                kind,
                offset,
                command: this.scrollState,
                target: () => this.getScrollStateTarget(this.scrollState),
                prevOffset: this.getScrollOffset(),
                maxOffset: () => this.getMaxScrollOffset()
              })) {
                this.scrollState = null;
              }
              this.pendingWrite = null;
              if (kind === "readBack" || kind === "clampedReadBack" || kind === "clampedEcho") {
                this._ownWriteAt = offset;
              } else if (kind !== "restEcho") {
                this._ownWriteAt = null;
              }
              if (this._clampedAdjustment !== null && Math.abs(offset - this._clampedAdjustment.maxAtWrite) >= 1.5) {
                this._clampedAdjustment = null;
              }
              const prevOffset = this.getScrollOffset();
              const prevDirection = this.scrollDirection;
              this.scrollDirection = isScrolling ? prevOffset === offset ? this.scrollDirection : prevOffset < offset ? "forward" : "backward" : null;
              this.scrollOffset = offset;
              this.isScrolling = isScrolling;
              const queued = this.scrollState;
              if ((queued == null ? void 0 : queued.phase) === "queued" && kind === "external" && isScrolling) {
                if (wasOverscrolled || this._reportedOverscroll) {
                  queued.samples = [];
                } else {
                  const t = this.now();
                  queued.samples = [
                    ...(queued.samples ?? []).filter(
                      (sample) => t - sample.t <= 200
                    ),
                    { t, offset: elementOffset }
                  ];
                  if (prevDirection !== null && this.scrollDirection !== prevDirection || flingSpedUp(queued.samples)) {
                    this.scrollState = null;
                  }
                }
              }
              if (this._iosGesture.onScroll({
                isScrolling,
                ownReadBack: kind === "readBack",
                moved: offset !== prevOffset,
                // Neither our write's read-back nor a frame of our smooth
                // animation: the user or a fling moved it.
                external: kind === "external" && ((_b = this.scrollState) == null ? void 0 : _b.phase) !== "smooth" && ((_c = this.scrollState) == null ? void 0 : _c.phase) !== "smoothFinishing"
              }) && // The user scrolls: a command still waiting for the tail is
              // theirs to override, like a written one would be.
              ((_d = this.scrollState) == null ? void 0 : _d.phase) === "queued") {
                this.scrollState = null;
              }
              this._flushHoldIfReady(true);
              this._flushHoldAtTop();
              if (this.scrollState) {
                this.scheduleScrollReconcile();
              }
              this.maybeNotify();
            })
          );
          if ("addEventListener" in this.scrollElement) {
            const target = this.scrollElement;
            this.unsubs.push(this._iosGesture.listen(target));
            if (isWebKit()) {
              const onWheel = () => {
                const win = this.targetWindow;
                if (win === null) return;
                if (this._wheelTimer !== null) win.clearTimeout(this._wheelTimer);
                this._wheelTimer = win.setTimeout(() => {
                  this._wheelTimer = null;
                  this._flushHoldIfReady(true);
                  this._retryClampedAdjustment();
                }, 150);
                this._flushHoldAtTop();
              };
              target.addEventListener("wheel", onWheel, addEventListenerOptions);
              this.unsubs.push(() => target.removeEventListener("wheel", onWheel));
            }
          }
          this._scrollToOffset(this.getScrollOffset());
          this._readTrailing(this._elementMaxScrollOffset());
          this.maybeNotify();
        } else if (!this.isScrolling && this.options.anchorTo !== "end") {
          this._adoptSilentReset();
        }
        this._noteClampMax();
        const anchor = this.pendingScrollAnchor;
        this.pendingScrollAnchor = null;
        if (anchor && this.scrollElement && this.options.enabled) {
          if (anchor.kind === "anchor") {
            this._clampedAdjustment = this._clampedBy(this.getScrollOffset());
            if (!this._canWriteScroll()) {
              this._holdOffset += anchor.delta;
              this._followAnchor(anchor.delta);
              this.notify(false);
            } else if (isSmoothScroll(this.scrollState) && !this._landedBeforeAnchor(this.scrollState, anchor.delta)) {
              this._clampedAdjustment = null;
            } else {
              this._followAnchor(anchor.delta);
              this._scrollToOffset(this.getScrollOffset());
            }
          } else {
            const replaced = this.scrollState;
            const onSettled = (replaced == null ? void 0 : replaced.toEnd) ? replaced.onSettled : void 0;
            if (replaced && onSettled) replaced.onSettled = void 0;
            this.scrollToEnd({ behavior: anchor.behavior, onSettled });
          }
        }
        this._flushHoldIfReady(false);
        this._retryClampedAdjustment(true);
      };
      this._classifyScrollEvent = (offset, isScrolling, elementMax) => {
        var _a;
        return classifyScrollEvent({
          offset,
          isScrolling,
          elementMax,
          holdOffset: this._holdOffset,
          scrollOffset: this.scrollOffset,
          pendingWrite: this.pendingWrite,
          clampedMaxAtWrite: ((_a = this._clampedAdjustment) == null ? void 0 : _a.maxAtWrite) ?? null,
          ownWriteAt: this._ownWriteAt
        });
      };
      this._retryClampedAdjustment = (committed = false) => {
        if (!this.scrollElement || !this.options.enabled || !this._canWriteScroll()) {
          return;
        }
        const clamped = this._clampedAdjustment;
        if (clamped !== null) {
          const { target: target2, maxAtWrite } = clamped;
          const max = this.getMaxScrollOffset();
          if (max > maxAtWrite + 0.5) {
            this._clampedAdjustment = target2 > max + 0.5 ? { target: target2, maxAtWrite: max } : null;
            this._scrollToOffset(target2);
            return;
          }
        }
        const target = (clamped == null ? void 0 : clamped.target) ?? this.scrollOffset;
        if (committed && target !== null && (clamped !== null || target > 0 && this._holdOffset === 0) && this._isUnscrollable()) {
          this._clampedAdjustment = null;
          const moved = this.scrollOffset !== null && this.scrollOffset > 0;
          if (moved) {
            this.scrollOffset = 0;
          }
          if (this.pendingWrite !== null && approxEqual(this.pendingWrite.target, target)) {
            this.pendingWrite.target = 0;
          }
          if (this.scrollState !== null && this.scrollState.index == null) {
            this.scrollState.lastTargetOffset = 0;
          }
          if (moved) this.notify(false);
        }
      };
      this._writeAwaitingCommand = () => {
        const state = this.scrollState;
        if (state === null || state.phase !== "queued") return;
        const { behavior } = state;
        this.getMeasurements();
        if (state.index != null && state.align === "auto") {
          state.autoEdge = this.getAutoEdge(state.index);
        }
        const offset = this.getScrollStateTarget(state);
        state.lastTargetOffset = offset;
        state.targetClamped = this._isShortOfLayout(state, offset);
        this._clampedAdjustment = null;
        state.phase = initialScrollPhase(
          behavior,
          state.index != null && approxEqual(offset, this.getScrollOffset())
        );
        this._scrollToOffset(offset, { behavior });
        this.scheduleScrollReconcile();
      };
      this._readElementOffset = () => {
        const el = this.scrollElement;
        if (el == null) return null;
        const { horizontal, isRtl } = this.options;
        if (typeof el.scrollTop === "number") {
          return horizontal ? el.scrollLeft * (isRtl && -1 || 1) : el.scrollTop;
        }
        if (typeof el.scrollY === "number") {
          return horizontal ? el.scrollX * (isRtl && -1 || 1) : el.scrollY;
        }
        return null;
      };
      this._adoptSilentReset = () => {
        if ((this._lastSeenOffset ?? 0) <= 1 || this._readElementOffset() !== 0 || (this._elementMaxScrollOffset() ?? 0) <= 0) {
          return;
        }
        this._lastSeenOffset = 0;
        this.scrollOffset = this._toLayoutOffset(0);
        this.maybeNotify();
      };
      this._canWriteScroll = () => !(isIOSWebKit() && this._iosGesture.inMotion()) && !this._reportedOverscroll && this._wheelTimer === null;
      this._holdAtTop = () => {
        if (this._holdOffset === 0) return false;
        const offset = this._readElementOffset();
        return offset !== null && Math.min(offset, offset + this._holdOffset) < this.options.scrollMargin + 1;
      };
      this._flushHoldAtTop = () => {
        const win = this.targetWindow;
        if (win === null || this._wheelTimer === null || this._edgeFlushFrame !== null || !this._holdAtTop()) {
          return;
        }
        this._edgeFlushFrame = win.requestAnimationFrame(() => {
          this._edgeFlushFrame = win.requestAnimationFrame(() => {
            this._edgeFlushFrame = null;
            if (this._wheelTimer === null || !this._holdAtTop()) return;
            win.clearTimeout(this._wheelTimer);
            this._wheelTimer = null;
            this._flushHoldIfReady(true);
            this._retryClampedAdjustment();
          });
        });
      };
      this._flushHoldIfReady = (sync) => {
        var _a;
        if (this._holdOffset === 0) return;
        if (!this.scrollElement || !this.options.enabled) return;
        if (!this._canWriteScroll()) return;
        if (((_a = this.scrollState) == null ? void 0 : _a.phase) === "smooth") return;
        this._holdOffset = 0;
        if (this.scrollOffset !== null && this.scrollOffset < 0) {
          this.scrollOffset = 0;
        }
        this.notify(sync);
        const target = this.getCommandWrittenOffset() ?? this.getScrollOffset();
        this._clampedAdjustment = this._clampedBy(target);
        this._scrollToOffset(target);
      };
      this.rafId = null;
      this.getSize = () => {
        if (!this.options.enabled) {
          this.scrollRect = null;
          return 0;
        }
        this.scrollRect = this.scrollRect ?? this.options.initialRect;
        return this.scrollRect[this.options.horizontal ? "width" : "height"];
      };
      this.getScrollOffset = () => {
        if (!this.options.enabled) {
          this.scrollOffset = null;
          return 0;
        }
        this.scrollOffset = this.scrollOffset ?? (typeof this.options.initialOffset === "function" ? this.options.initialOffset(this) : this.options.initialOffset);
        return this.scrollOffset;
      };
      this.getMeasurementOptions = memo(
        () => [
          this.options.count,
          this.options.paddingStart,
          this.options.scrollMargin,
          this.options.getItemKey,
          this.options.enabled,
          this.options.lanes,
          this.options.laneAssignmentMode,
          this.options.gap
        ],
        (count, paddingStart, scrollMargin, getItemKey, enabled, lanes, laneAssignmentMode, gap) => {
          const lanesChanged = this.prevLanes !== void 0 && this.prevLanes !== lanes;
          if (lanesChanged) {
            this.lanesChangedFlag = true;
          }
          this.prevLanes = lanes;
          this.pendingMin = null;
          return {
            count,
            paddingStart,
            scrollMargin,
            getItemKey,
            enabled,
            lanes,
            laneAssignmentMode,
            gap
          };
        },
        {
          key: false
        }
      );
      this.laneKey = (index, key) => this.options.laneAssignmentMode === "measured" ? key : index;
      this.isIndexInRange = (index) => index >= 0 && index < this.options.count;
      this.getMeasurements = memo(
        () => [this.getMeasurementOptions(), this.itemSizeCacheVersion],
        (measurementOptions, itemSizeCacheVersion) => {
          var _a;
          const {
            count,
            paddingStart,
            scrollMargin,
            getItemKey,
            enabled,
            lanes,
            laneAssignmentMode,
            gap
          } = measurementOptions;
          const shiftResizes = lanes === 1 && this.pendingResizes.length > 0 && this.canShiftFromPendingResizes() && this.pendingResizes.every(
            ({ index }) => getMeasurementKey(this._singleLaneMeasurements.items[index]) === getItemKey(index)
          ) ? this.pendingResizes : null;
          this.builtMeasurementOptions = measurementOptions;
          this.builtItemSizeCacheVersion = itemSizeCacheVersion;
          this.pendingResizes = [];
          const itemSizeCache = this.itemSizeCache;
          if (!enabled) {
            this.measurementsCache = [];
            this._singleLaneMeasurements = null;
            this.itemSizeCache.clear();
            this.laneAssignments.clear();
            this.initialMeasurementsCacheApplied = false;
            return [];
          }
          if (laneAssignmentMode === "estimate" && this.laneAssignments.size > count) {
            for (const index of this.laneAssignments.keys()) {
              if (typeof index === "number" && index >= count) {
                this.laneAssignments.delete(index);
              }
            }
          }
          if (this.lanesChangedFlag) {
            this.lanesChangedFlag = false;
            this.lanesSettling = true;
            this.measurementsCache = [];
            this._singleLaneMeasurements = null;
            this.itemSizeCache.clear();
            this.laneAssignments.clear();
            this.pendingMin = null;
          }
          if (!this.initialMeasurementsCacheApplied && this.measurementsCache.length === 0 && !this.lanesSettling) {
            this.initialMeasurementsCacheApplied = true;
            this.measurementsCache = this.options.initialMeasurementsCache;
            this.measurementsCache.forEach((item) => {
              this.itemSizeCache.set(item.key, item.size);
              if (lanes > 1 && (laneAssignmentMode === "measured" || item.index >= lanes) && item.index < count && Number.isInteger(item.lane) && item.lane >= 0 && item.lane < lanes && getItemKey(item.index) === item.key) {
                this.laneAssignments.set(
                  this.laneKey(item.index, item.key),
                  item.lane
                );
              }
            });
          }
          const min = this.lanesSettling ? 0 : this.pendingMin ?? 0;
          this.pendingMin = null;
          if (this.lanesSettling && this.measurementsCache.length === count) {
            this.lanesSettling = false;
          }
          if (lanes === 1 && shiftResizes) {
            const { flat, items, built } = this._singleLaneMeasurements;
            const indices = Array.from(
              new Set(shiftResizes.map((resize) => resize.index))
            ).sort((a, b) => a - b);
            const deltas = indices.map((index) => {
              const measured = itemSizeCache.get(getMeasurementKey(items[index]));
              const size = typeof measured === "number" ? measured : this.options.estimateSize(index);
              const delta = size - flat[index * 2 + 1];
              flat[index * 2 + 1] = size;
              return delta;
            });
            let shift = 0;
            for (let k = 0; k < indices.length; k++) {
              shift += deltas[k];
              if (shift === 0) continue;
              const end = k + 1 < indices.length ? indices[k + 1] + 1 : count;
              for (let i = indices[k] + 1; i < end; i++) flat[i * 2] += shift;
            }
            let kept = 0;
            for (const index of built) {
              if (index < indices[0]) built[kept++] = index;
              else items[index] = getMeasurementKey(items[index]);
            }
            built.length = kept;
            this._singleLaneMeasurements = { flat, items, built };
            const view = createLazyMeasurementsView(items, flat, built);
            this.measurementsCache = view;
            return view;
          }
          if (lanes === 1) {
            const need = count * 2;
            let flat = (_a = this._singleLaneMeasurements) == null ? void 0 : _a.flat;
            if (!flat || flat.length < need) {
              const next = new Float64Array(need);
              if (flat && min > 0) next.set(flat.subarray(0, min * 2));
              flat = next;
            }
            const items = min === 0 ? new Array(count) : this._singleLaneMeasurements.items.slice();
            let runningStart;
            if (min === 0) {
              runningStart = paddingStart + scrollMargin;
            } else {
              const prevIdx = min - 1;
              runningStart = flat[prevIdx * 2] + flat[prevIdx * 2 + 1] + gap;
            }
            for (let i = min; i < count; i++) {
              const key = getItemKey(i);
              items[i] = key;
              const measuredSize = itemSizeCache.get(key);
              const size = typeof measuredSize === "number" ? measuredSize : this.options.estimateSize(i);
              flat[i * 2] = runningStart;
              flat[i * 2 + 1] = size;
              runningStart += size + gap;
            }
            const built = min === 0 ? [] : this._singleLaneMeasurements.built.filter((index) => index < min);
            this._singleLaneMeasurements = { flat, items, built };
            const view = createLazyMeasurementsView(items, flat, built);
            this.measurementsCache = view;
            return view;
          }
          const measurements = this.measurementsCache.slice(0, min);
          const laneLastIndex = new Array(lanes).fill(
            void 0
          );
          const laneEnds = new Float64Array(lanes);
          let filledLanes = 0;
          for (let m = 0; m < min; m++) {
            const item = measurements[m];
            if (item) {
              if (laneLastIndex[item.lane] === void 0) filledLanes++;
              laneLastIndex[item.lane] = m;
              laneEnds[item.lane] = item.end;
            }
          }
          for (let i = min; i < count; i++) {
            const key = getItemKey(i);
            const laneKey = this.laneKey(i, key);
            const cachedLane = this.laneAssignments.get(laneKey);
            let lane;
            let start;
            const shouldCacheLane = laneAssignmentMode === "estimate" || itemSizeCache.has(key);
            if (cachedLane !== void 0 && this.options.lanes > 1) {
              lane = cachedLane;
              const prevIndex = laneLastIndex[lane];
              const prevInLane = prevIndex !== void 0 ? measurements[prevIndex] : void 0;
              start = prevInLane ? prevInLane.end + gap : paddingStart + scrollMargin;
            } else if (filledLanes === lanes) {
              let bestLane = 0;
              let bestEnd = laneEnds[0];
              let bestIdx = laneLastIndex[0];
              for (let l = 1; l < lanes; l++) {
                const e = laneEnds[l];
                if (e < bestEnd || e === bestEnd && laneLastIndex[l] < bestIdx) {
                  bestLane = l;
                  bestEnd = e;
                  bestIdx = laneLastIndex[l];
                }
              }
              lane = bestLane;
              start = bestEnd + gap;
              if (shouldCacheLane) {
                this.laneAssignments.set(laneKey, lane);
              }
            } else {
              lane = laneLastIndex.indexOf(void 0);
              start = paddingStart + scrollMargin;
              if (shouldCacheLane) {
                this.laneAssignments.set(laneKey, lane);
              }
            }
            const measuredSize = itemSizeCache.get(key);
            const size = typeof measuredSize === "number" ? measuredSize : this.options.estimateSize(i);
            const end = start + size;
            measurements[i] = {
              index: i,
              start,
              size,
              end,
              key,
              lane
            };
            if (laneLastIndex[lane] === void 0) filledLanes++;
            laneLastIndex[lane] = i;
            laneEnds[lane] = end;
          }
          this.measurementsCache = measurements;
          this.laneLastIndex = laneLastIndex;
          return measurements;
        },
        {
          key: false,
          debug: () => this.options.debug
        }
      );
      this.calculateRange = memo(
        () => [
          this.getMeasurements(),
          this.getSize(),
          this.getScrollOffset(),
          this.options.lanes,
          // scrollOffset is measured in the scroll element and the layout total
          // from the list start, so the list ends scrollMargin further down.
          this._getLayoutTotalSize() + this.options.scrollMargin,
          this._trailing
        ],
        (measurements, outerSize, scrollOffset, lanes, listEnd, trailing) => {
          if (measurements.length === 0 || outerSize === 0) {
            this.range = null;
            return null;
          }
          const maxScrollOffset = Math.max(listEnd + trailing - outerSize, 0);
          this.range = calculateRangeImpl(
            measurements,
            outerSize,
            Math.min(scrollOffset, maxScrollOffset),
            lanes,
            // Pass the typed array so binary search + forward-walk can read
            // start/end directly from Float64Array, skipping the Proxy traps.
            lanes === 1 && this._singleLaneMeasurements !== null ? this._singleLaneMeasurements.flat : null,
            this.laneLastIndex
          );
          return this.range;
        },
        {
          key: false,
          debug: () => this.options.debug
        }
      );
      this.getVirtualIndexes = memo(
        () => {
          let startIndex = null;
          let endIndex = null;
          const range = this.calculateRange();
          if (range) {
            startIndex = range.startIndex;
            endIndex = range.endIndex;
          }
          this.maybeNotify.updateDeps([this.isScrolling, startIndex, endIndex]);
          return [
            this.options.rangeExtractor,
            this.options.overscan,
            this.options.count,
            startIndex,
            endIndex,
            this.options.lanes
          ];
        },
        (rangeExtractor, overscan, count, startIndex, endIndex, lanes) => {
          return startIndex === null || endIndex === null ? [] : rangeExtractor({
            startIndex,
            endIndex,
            overscan,
            count,
            lanes
          });
        },
        {
          key: false,
          debug: () => this.options.debug
        }
      );
      this.indexFromElement = (node) => {
        const attributeName = this.options.indexAttribute;
        const indexStr = node.getAttribute(attributeName);
        if (!indexStr) {
          console.warn(
            `Missing attribute name '${attributeName}={index}' on measured element.`
          );
          return -1;
        }
        return parseInt(indexStr, 10);
      };
      this.shouldMeasureDuringScroll = (index) => {
        var _a, _b;
        if (((_a = this.scrollState) == null ? void 0 : _a.phase) !== "smooth") {
          return true;
        }
        const scrollIndex = this.scrollState.index ?? ((_b = this.getVirtualItemForOffset(this.scrollState.lastTargetOffset)) == null ? void 0 : _b.index);
        if (scrollIndex !== void 0 && this.range) {
          const bufferSize = Math.max(
            this.options.overscan,
            Math.ceil((this.range.endIndex - this.range.startIndex) / 2)
          );
          const minIndex = Math.max(0, scrollIndex - bufferSize);
          const maxIndex = Math.min(
            this.options.count - 1,
            scrollIndex + bufferSize
          );
          return index >= minIndex && index <= maxIndex;
        }
        return true;
      };
      this.remeasureMountedRows = () => {
        this.elementsCache.forEach((node) => {
          this.observer.unobserve(node);
          this.observer.observe(node);
        });
      };
      this.dropDisconnected = () => {
        this.elementsCache.forEach((cached, key) => {
          if (!cached.isConnected) {
            this.observer.unobserve(cached);
            this.elementsCache.delete(key);
          }
        });
      };
      this.measureElement = (node) => {
        if (!node) {
          this.dropDisconnected();
          if (!this._dropQueued) {
            this._dropQueued = true;
            queueMicrotask(() => {
              this._dropQueued = false;
              this.dropDisconnected();
            });
          }
          return;
        }
        if (!node.isConnected && !node.getAttribute(this.options.indexAttribute)) {
          const delivering = this.observer.isDelivering();
          queueMicrotask(() => {
            if (!node.getAttribute(this.options.indexAttribute)) {
              this.indexFromElement(node);
            } else if (delivering) {
              this.observer.asDelivery(() => this.measureElement(node));
            } else {
              this.measureElement(node);
            }
          });
          return;
        }
        const index = this.indexFromElement(node);
        if (!this.isIndexInRange(index)) return;
        const key = this.options.getItemKey(index);
        const prevNode = this.elementsCache.get(key);
        if (prevNode !== node) {
          if (prevNode) {
            this.observer.unobserve(prevNode);
          }
          const prevKey = this.elementKeys.get(node);
          if (prevKey !== void 0 && this.elementsCache.get(prevKey) === node) {
            this.elementsCache.delete(prevKey);
            this.observer.unobserve(node);
          }
          this.observer.observe(node);
          this.elementsCache.set(key, node);
          this.elementKeys.set(node, key);
          if (prevKey !== void 0) {
            this._remountedNodes.delete(node);
          } else if (prevNode === void 0 && this.itemSizeCache.has(key)) {
            this._remountedNodes.add(node);
          }
        }
        if (node.isConnected && (!this.isScrolling || this.scrollState) && this.shouldMeasureDuringScroll(index)) {
          this.resizeItem(index, this.options.measureElement(node, void 0, this));
        }
      };
      this.onlyPendingResizesSinceBuild = () => this.itemSizeCacheVersion === this.builtItemSizeCacheVersion + this.pendingResizes.length;
      this.canShiftFromPendingResizes = () => (this.options.lanes === 1 ? this._singleLaneMeasurements !== null : this.options.laneAssignmentMode === "estimate") && !this.lanesChangedFlag && !this.lanesSettling && this.getMeasurementOptions() === this.builtMeasurementOptions && this.onlyPendingResizesSinceBuild();
      this.callbackItem = (index, key, start, size) => {
        const cached = this.measurementsCache[index];
        if (cached && cached.start === start && cached.size === size) return cached;
        return {
          index,
          key,
          start,
          size,
          end: start + size,
          lane: (cached == null ? void 0 : cached.lane) ?? 0
        };
      };
      this.resizeItem = (index, size) => {
        var _a, _b, _c, _d;
        if (!this.isIndexInRange(index)) return;
        if (this.getMeasurementOptions() !== this.builtMeasurementOptions || !this.onlyPendingResizesSinceBuild()) {
          this.getMeasurements();
        }
        let startShift = 0;
        const lane = this.options.lanes === 1 ? 0 : ((_a = this.measurementsCache[index]) == null ? void 0 : _a.lane) ?? 0;
        const endFromPending = this.options.anchorTo === "end" && this.options.lanes === 1 && !isSmoothScroll(this.scrollState) && this.canShiftFromPendingResizes();
        let pendingDelta = 0;
        if (((_b = this._resizeBatch) == null ? void 0 : _b.sync) || endFromPending) {
          if (this.canShiftFromPendingResizes()) {
            for (const resize of this.pendingResizes) {
              if (resize.index < index && resize.lane === lane) {
                startShift += resize.delta;
              }
              pendingDelta += resize.delta;
            }
          } else {
            this.getMeasurements();
          }
        }
        let cachedSize;
        let itemStart;
        let key;
        const flat = (_c = this._singleLaneMeasurements) == null ? void 0 : _c.flat;
        if (this.options.lanes === 1 && flat != null) {
          key = this.options.getItemKey(index);
          itemStart = flat[index * 2] + startShift;
          cachedSize = flat[index * 2 + 1];
        } else {
          const item = this.measurementsCache[index];
          if (!item) return;
          key = item.key;
          itemStart = item.start + startShift;
          cachedSize = item.size;
        }
        const itemSize = this.itemSizeCache.get(key) ?? cachedSize;
        const delta = size - itemSize;
        if (delta !== 0) {
          const pendingTotalSize = endFromPending ? this.singleLaneTotalSize(pendingDelta) : void 0;
          const wasAtEnd = this.options.anchorTo === "end" && !isSmoothScroll(this.scrollState) && this.getVirtualDistanceFromEnd(pendingTotalSize) <= this.options.scrollEndThreshold;
          const prevTotalSize = wasAtEnd ? pendingTotalSize ?? this._getLayoutTotalSize() : 0;
          const nextTotalSize = wasAtEnd && endFromPending ? this.singleLaneTotalSize(pendingDelta + delta) : void 0;
          const scrollOffset = this.getScrollOffset();
          const isFirstMeasure = this._measuringRemount || !this.itemSizeCache.has(key);
          const defaultShouldAdjust = isFirstMeasure ? (
            // First measurement: compensate any item whose top sits above the
            // fold — the estimate→actual delta must be corrected regardless of
            // scroll direction, since the whole estimated block was above it.
            // The same holds for a remounted row: the cached size is all the
            // layout had for it while it was out of the range.
            itemStart < scrollOffset
          ) : (
            // Re-measurement: only compensate an item that is ENTIRELY above the
            // fold. An item that merely *spans* the fold (top above, bottom
            // below — e.g. a streaming chat message growing at its bottom)
            // changes size *below* the anchor point, so shifting scrollTop by the
            // delta would drag the viewport downward on every growth (#1218).
            // Also skip during backward scroll to avoid the "items jump while
            // scrolling up" cascade.
            itemStart + itemSize <= scrollOffset && this.scrollDirection !== "backward"
          );
          const shouldAdjustScroll = !isSmoothScroll(this.scrollState) && (this.shouldAdjustScrollPositionOnItemSizeChange !== void 0 ? this.shouldAdjustScrollPositionOnItemSizeChange(
            // The callback expects a VirtualItem; build one lazily only
            // when the consumer actually supplied a custom predicate. The
            // cached one is stale once an earlier entry of this batch
            // shifted it, or this row was resized since the last build.
            this.callbackItem(index, key, itemStart, itemSize),
            delta,
            this
          ) : defaultShouldAdjust);
          if (this.pendingMin === null || index < this.pendingMin) {
            this.pendingMin = index;
          }
          this.itemSizeCache.set(key, size);
          this.itemSizeCacheVersion++;
          this.pendingResizes.push({ index, delta, lane });
          let adjustedSync = false;
          if (!this._awaitingCommandReadBack()) {
            if (wasAtEnd) {
              adjustedSync = this.applyScrollAdjustment(
                (nextTotalSize ?? this._getLayoutTotalSize()) - prevTotalSize
              );
            } else if (shouldAdjustScroll) {
              adjustedSync = this.applyScrollAdjustment(delta);
            }
          }
          if (this._resizeBatch) {
            this._resizeBatch.notify = true;
            (_d = this._resizeBatch).sync || (_d.sync = adjustedSync);
            return;
          }
          this.notify(adjustedSync);
          this._noteClampMax();
          this._flushHoldIfReady(true);
          this._retryClampedAdjustment();
        } else if (!this.options.useCachedMeasurements) {
          if (!this.itemSizeCache.has(key)) this.itemSizeCache.set(key, size);
          const laneKey = this.laneKey(index, key);
          if (this.options.lanes > 1 && !this.laneAssignments.has(laneKey)) {
            const item = this.getMeasurements()[index];
            if (item) this.laneAssignments.set(laneKey, item.lane);
          }
        }
      };
      this.getVirtualItems = memo(
        () => [this.getVirtualIndexes(), this.getMeasurements(), this._holdOffset],
        (indexes, measurements, hold) => {
          const virtualItems = [];
          for (let k = 0, len = indexes.length; k < len; k++) {
            const i = indexes[k];
            const measurement = measurements[i];
            virtualItems.push(
              hold === 0 ? measurement : {
                ...measurement,
                start: measurement.start - hold,
                end: measurement.end - hold
              }
            );
          }
          return virtualItems;
        },
        {
          key: false,
          debug: () => this.options.debug
        }
      );
      this.getVirtualItemForOffset = (offset) => {
        var _a;
        const measurements = this.getMeasurements();
        if (measurements.length === 0) {
          return void 0;
        }
        const flat = (_a = this._singleLaneMeasurements) == null ? void 0 : _a.flat;
        const useFlat = this.options.lanes === 1 && flat != null;
        const idx = findNearestBinarySearch(
          0,
          measurements.length - 1,
          useFlat ? (i) => flat[i * 2] : (i) => notUndefined(measurements[i]).start,
          offset
        );
        return notUndefined(measurements[idx]);
      };
      this._noteClampMax = () => {
        if (!this._awaitingCommandReadBack()) return;
        const elementMax = this._elementMaxScrollOffset();
        if (elementMax === null) return;
        const write = this.pendingWrite;
        const max = Math.max(elementMax, 0) + this._holdOffset;
        if (max >= write.target) return;
        const lowMaxes = write.lowMaxes ?? (write.lowMaxes = []);
        if (lowMaxes[lowMaxes.length - 1] !== max) lowMaxes.push(max);
      };
      this.getMaxScrollOffset = () => (this._elementMaxScrollOffset() ?? 0) + this._holdOffset;
      this._toLayoutOffset = (elementOffset) => {
        var _a;
        let offset = elementOffset + this._holdOffset;
        if (((_a = this.pendingScrollAnchor) == null ? void 0 : _a.kind) === "anchor") {
          offset += this.pendingScrollAnchor.delta;
        }
        return offset;
      };
      this._readTrailing = (elementMax) => {
        if (elementMax === null) return;
        const trailing = elementMax + this.getSize() - this._drawnListEnd;
        this._trailing = trailing > 0 ? trailing : 0;
      };
      this._elementMaxScrollOffset = () => {
        const el = this.scrollElement;
        if (el === null) return null;
        if ("scrollHeight" in el) {
          return this.options.horizontal ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
        }
        if ("document" in el) {
          const doc = el.document.documentElement;
          return this.options.horizontal ? doc.scrollWidth - el.innerWidth : doc.scrollHeight - el.innerHeight;
        }
        return null;
      };
      this._momentumStop = null;
      this._stopMomentum = (done) => {
        const el = this.scrollElement;
        const win = this.targetWindow;
        if (el === null || win === null) return;
        const scroller = "document" in el ? el.document.scrollingElement : el;
        if (!(scroller == null ? void 0 : scroller.style)) return;
        if (this._momentumStop) {
          this._momentumStop.done = done;
          return;
        }
        const { style } = scroller;
        const property = this.options.horizontal ? "overflow-x" : "overflow-y";
        const value = style.getPropertyValue(property);
        const priority = style.getPropertyPriority(property);
        const crossSize = () => this.options.horizontal ? scroller.clientHeight : scroller.clientWidth;
        const crossSizeBefore = crossSize();
        style.setProperty(property, "hidden", "important");
        if (crossSize() !== crossSizeBefore) {
          style.setProperty(property, value, priority);
          return;
        }
        const stop = {
          // False when the app replaced the hidden value: the fling may not
          // have stopped.
          restore: () => {
            if (style.getPropertyValue(property) !== "hidden" || style.getPropertyPriority(property) !== "important") {
              return false;
            }
            style.setProperty(property, value, priority);
            return true;
          },
          done
        };
        this._momentumStop = stop;
        win.requestAnimationFrame(
          () => win.requestAnimationFrame(() => {
            if (this._momentumStop !== stop) return;
            this._momentumStop = null;
            if (stop.restore()) stop.done();
          })
        );
      };
      this._isUnscrollable = () => {
        const layoutMax = this._getLayoutTotalSize() + this.options.scrollMargin - this.getSize();
        if (layoutMax > 0) return false;
        if (this._drawnListEnd !== Math.max(this._getLayoutTotalSize() - this._holdOffset, 0) + this.options.scrollMargin) {
          return false;
        }
        const elementMax = this._elementMaxScrollOffset();
        return elementMax !== null && elementMax <= 0.5;
      };
      this._clampedBy = (target) => {
        const elementMax = this._elementMaxScrollOffset();
        if (elementMax === null) return null;
        const maxAtWrite = elementMax + this._holdOffset;
        return target > maxAtWrite + 0.5 ? { target, maxAtWrite } : null;
      };
      this.getVirtualDistanceFromEnd = (totalSize = this._getLayoutTotalSize()) => {
        return Math.max(
          totalSize + this.options.scrollMargin - this.getSize() - this.getScrollOffset(),
          0
        );
      };
      this.getDistanceFromEnd = () => {
        return Math.max(this.getMaxScrollOffset() - this.getScrollOffset(), 0);
      };
      this.isAtEnd = (threshold = this.options.scrollEndThreshold) => {
        return this.getDistanceFromEnd() <= threshold;
      };
      this._getAlignedOffset = (toOffset, align, itemSize = 0) => {
        const size = this.getSize();
        if (align === "auto") {
          align = toOffset >= this.getScrollOffset() + size ? "end" : "start";
        }
        if (align === "center") {
          toOffset += (itemSize - size) / 2;
        } else if (align === "end") {
          toOffset -= size;
        }
        const maxOffset = this.getMaxScrollOffset();
        return {
          offset: Math.max(Math.min(maxOffset, toOffset), 0),
          natural: toOffset
        };
      };
      this.getOffsetForAlignment = (toOffset, align, itemSize = 0) => {
        if (!this.scrollElement) return 0;
        return this._getAlignedOffset(toOffset, align, itemSize).offset;
      };
      this.getOffsetForIndex = (index, align = "auto") => {
        const target = this._getOffsetForIndex(index, align);
        return target ? [target.offset, target.align] : void 0;
      };
      this._isShortOfLayout = (target, offset) => {
        if (target.index == null || target.toEnd) return false;
        if (this._elementMaxScrollOffset() === null) return false;
        const info = this._getOffsetForIndex(
          target.index,
          target.align,
          target.autoEdge
        );
        if (info === void 0) return false;
        const layoutMax = Math.max(
          this._getLayoutTotalSize() + this.options.scrollMargin - this.getSize(),
          0
        );
        return offset < Math.min(info.natural, layoutMax) - 1;
      };
      this.scrollToOffset = (toOffset, {
        align = "start",
        behavior = "auto",
        onSettled
      } = {}) => {
        this._startScroll(
          { index: null, align },
          this.getOffsetForAlignment(toOffset, align),
          behavior,
          "absolute",
          onSettled
        );
      };
      this.scrollToIndex = (index, {
        align: initialAlign = "auto",
        behavior = "auto",
        onSettled
      } = {}) => {
        index = Math.max(0, Math.min(index, this.options.count - 1));
        const offsetInfo = this.getOffsetForIndex(index, initialAlign);
        if (!offsetInfo) {
          if (onSettled) queueMicrotask(() => onSettled(false));
          return;
        }
        const [offset] = offsetInfo;
        const autoEdge = initialAlign === "auto" ? this.getAutoEdge(index) : void 0;
        this._startScroll(
          { index, align: initialAlign, autoEdge },
          offset,
          behavior,
          "absolute",
          onSettled
        );
      };
      this.scrollBy = (delta, { behavior = "auto", onSettled } = {}) => {
        const offset = this.getOffsetForAlignment(
          (this.getCommandWrittenOffset() ?? this.getScrollOffset()) + delta,
          "start"
        );
        this._startScroll(
          { index: null, align: "start" },
          offset,
          behavior,
          "relative",
          onSettled
        );
      };
      this.scrollToEnd = ({ behavior = "auto", onSettled } = {}) => {
        if (this.options.count > 0) {
          this._startScroll(
            { index: this.options.count - 1, align: "end", toEnd: true },
            Math.max(this.getMaxScrollOffset(), 0),
            behavior,
            "absolute",
            onSettled
          );
          return;
        }
        this._startScroll(
          { index: null, align: "start", toEnd: true },
          this.getOffsetForAlignment(
            Math.max(this.getTotalSize() - this.getSize(), 0),
            "start"
          ),
          behavior,
          "absolute",
          onSettled
        );
      };
      this.cancelScroll = () => {
        if (this.rafId != null && this.targetWindow) {
          this.targetWindow.cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
        this.scrollState = null;
      };
      this.getTotalSize = () => {
        const total = Math.max(this._getLayoutTotalSize() - this._holdOffset, 0);
        this._drawnListEnd = total + this.options.scrollMargin;
        return total;
      };
      this.pendingItemForOffset = (offset) => {
        const { flat, items } = this._singleLaneMeasurements;
        const start = (index2) => {
          let shifted = flat[index2 * 2];
          for (const resize of this.pendingResizes) {
            if (resize.index < index2) shifted += resize.delta;
          }
          return shifted;
        };
        let index = findNearestBinarySearch(
          0,
          this.options.count - 1,
          start,
          offset
        );
        while (index + 1 < this.options.count && start(index + 1) === start(index)) {
          index++;
        }
        return {
          key: getMeasurementKey(items[index]),
          start: start(index),
          index
        };
      };
      this.singleLaneTotalSize = (pendingDelta) => {
        const flat = this._singleLaneMeasurements.flat;
        const last = this.options.count - 1;
        return Math.max(
          flat[last * 2] + flat[last * 2 + 1] + pendingDelta - this.options.scrollMargin + this.options.paddingEnd,
          0
        );
      };
      this._getLayoutTotalSize = () => {
        var _a, _b;
        const measurements = this.getMeasurements();
        let end;
        if (measurements.length === 0) {
          end = this.options.scrollMargin + this.options.paddingStart;
        } else if (this.options.lanes === 1) {
          const lastIdx = measurements.length - 1;
          const flat = (_a = this._singleLaneMeasurements) == null ? void 0 : _a.flat;
          if (flat != null) {
            end = flat[lastIdx * 2] + flat[lastIdx * 2 + 1];
          } else {
            end = ((_b = measurements[lastIdx]) == null ? void 0 : _b.end) ?? 0;
          }
        } else {
          end = -Infinity;
          for (const index of this.laneLastIndex) {
            if (index !== void 0) end = Math.max(end, measurements[index].end);
          }
        }
        return Math.max(
          end - this.options.scrollMargin + this.options.paddingEnd,
          0
        );
      };
      this.takeSnapshot = () => {
        var _a;
        const snapshot = [];
        if (this.itemSizeCache.size === 0) return snapshot;
        const m = this.getMeasurements();
        const lazyItems = this.options.lanes === 1 ? (_a = this._singleLaneMeasurements) == null ? void 0 : _a.items : null;
        for (let i = 0; i < m.length; i++) {
          const key = lazyItems ? getMeasurementKey(lazyItems[i]) : m[i].key;
          if (this.itemSizeCache.has(key)) {
            const item = m[i];
            snapshot.push({
              index: item.index,
              key: item.key,
              start: item.start,
              size: item.size,
              end: item.end,
              lane: item.lane
            });
          }
        }
        return snapshot;
      };
      this._scrollToOffset = (offset, {
        adjustments,
        behavior
      } = {}) => {
        const write = {
          target: offset + (adjustments ?? 0),
          smooth: behavior === "smooth"
        };
        this.pendingWrite = write;
        this.options.scrollToFn(
          offset - this._holdOffset,
          { behavior, adjustments },
          this
        );
        const seen = this._readElementOffset();
        if (seen !== null) this._lastSeenOffset = seen;
        return write;
      };
      this.getCommandWrittenOffset = () => this.scrollState !== null && this.pendingWrite !== null && !this.pendingWrite.smooth ? this.pendingWrite.target : null;
      this._awaitingCommandReadBack = () => {
        const writtenOffset = this.getCommandWrittenOffset();
        return !(isIOSWebKit() && this._iosGesture.dragging()) && writtenOffset !== null && !approxEqual(writtenOffset, this.getScrollOffset());
      };
      this._followOffsetTarget = (delta) => {
        if (this.scrollState !== null && this.scrollState.index == null) {
          this.scrollState.lastTargetOffset += delta;
        }
      };
      this._landedBeforeAnchor = (state, delta) => state.phase !== "queued" && (state.stableFrames > 0 || approxEqual(this.getScrollOffset() - delta, state.lastTargetOffset));
      this._followAnchor = (delta) => {
        this._followOffsetTarget(delta);
        const state = this.scrollState;
        if ((state == null ? void 0 : state.index) != null && !state.toEnd && this._landedBeforeAnchor(state, delta)) {
          state.reached = !state.targetClamped;
          this.scrollState = null;
        }
      };
      this.measure = ({ keepMeasured = false } = {}) => {
        this.pendingMin = null;
        if (!keepMeasured) {
          this.itemSizeCache.clear();
          this.laneAssignments.clear();
        }
        this.itemSizeCacheVersion++;
        this.notify(false);
      };
      this.setOptions(opts);
    }
    // The in-flight command. Assigning here is the one way a command ends,
    // whichever code path ends it, so its `onSettled` is called from the setter. A
    // microtask keeps it out of the operation that ended the command, which
    // may still be updating the position or about to notify.
    get scrollState() {
      return this._scrollState;
    }
    set scrollState(next) {
      const prev = this._scrollState;
      this._scrollState = next;
      if ((prev == null ? void 0 : prev.phase) === "smooth" && (next == null ? void 0 : next.phase) !== "smooth") {
        this.remeasureMountedRows();
      }
      if (prev !== null && prev !== next && prev.onSettled) {
        const { onSettled, reached = false } = prev;
        queueMicrotask(() => onSettled(reached));
      }
    }
    /**
     * @deprecated Always 0: a scroll correction is folded into `scrollOffset`
     * at once, so there is never an outstanding adjustment to add to it. Read
     * `scrollOffset` alone.
     */
    get scrollAdjustments() {
      return 0;
    }
    // Returns `true` when it performed a synchronous `scrollTop` write this
    // tick, `false` when the delta was zero or the write was deferred (iOS).
    // `resizeItem` uses that to decide whether the follow-up `notify` must be
    // synchronous so the grown transforms commit in the same paint (#1227).
    applyScrollAdjustment(delta, behavior) {
      if (delta === 0) return false;
      if (false) {
        console.info("correction", delta);
      }
      this._followOffsetTarget(delta);
      if (!this._canWriteScroll()) {
        this._holdOffset += delta;
        if (this.scrollOffset !== null) this.scrollOffset += delta;
        return true;
      } else {
        const offset = this.getScrollOffset();
        this._clampedAdjustment = this._clampedBy(offset + delta);
        const write = this._scrollToOffset(offset, {
          adjustments: delta,
          behavior
        });
        if (write.target < 0) write.target = 0;
        const state = this.scrollState;
        if (state !== null && state.index == null && state.lastTargetOffset < 0) {
          state.lastTargetOffset = 0;
        }
        if (this.scrollOffset !== null) {
          if (this.pendingWrite === write) this.scrollOffset += delta;
          if (this.scrollOffset < 0) this.scrollOffset = 0;
        }
        return true;
      }
    }
    scheduleScrollReconcile() {
      if (!this.targetWindow) {
        this.scrollState = null;
        return;
      }
      if (this.rafId != null) return;
      this.rafId = this.targetWindow.requestAnimationFrame(() => {
        this.rafId = null;
        this.reconcileScroll();
      });
    }
    getScrollStateTarget(state) {
      var _a;
      if (state.index == null) return state.lastTargetOffset;
      if (state.toEnd) return Math.max(this.getMaxScrollOffset(), 0);
      return ((_a = this._getOffsetForIndex(state.index, state.align, state.autoEdge)) == null ? void 0 : _a.offset) ?? state.lastTargetOffset;
    }
    reconcileScroll() {
      if (!this.scrollState) return;
      const el = this.scrollElement;
      if (!el) return;
      if (this.options.count === 0 && this.scrollState.index != null && !this.scrollState.toEnd) {
        this.scrollState = null;
        return;
      }
      const MAX_RECONCILE_MS = 5e3;
      if (this.now() - this.scrollState.startedAt > MAX_RECONCILE_MS) {
        this.scrollState = null;
        return;
      }
      if (this.scrollState.phase === "queued") {
        this.scheduleScrollReconcile();
        return;
      }
      if (this.scrollState.toEnd && this.scrollState.index == null && this.options.count > 0) {
        this.scrollState.index = this.options.count - 1;
        this.scrollState.align = "end";
      }
      this.getMeasurements();
      const targetOffset = this.getScrollStateTarget(this.scrollState);
      const STABLE_FRAMES = this.scrollState.index == null ? 1 : this.options.useAnimationFrameWithResizeObserver ? 3 : 2;
      const targetChanged = targetOffset !== this.scrollState.lastTargetOffset;
      if (!targetChanged && approxEqual(targetOffset, this.getScrollOffset())) {
        if (this.scrollState.phase === "smooth") {
          this.scrollState.phase = "smoothLanded";
          this.remeasureMountedRows();
        } else if (this.scrollState.phase === "smoothFinishing") {
          this.scrollState.phase = "instant";
        }
        this.scrollState.stableFrames++;
        if (this.scrollState.stableFrames >= STABLE_FRAMES) {
          const state = this.scrollState;
          state.reached = true;
          if (this.getScrollOffset() !== targetOffset) {
            this._scrollToOffset(targetOffset, { behavior: "auto" });
          }
          if (this.scrollState === state) this.scrollState = null;
          return;
        }
      } else {
        this.scrollState.stableFrames = 0;
        if (targetChanged) {
          const viewport = this.getSize() || 600;
          const distance = Math.abs(targetOffset - this.getScrollOffset());
          const keepSmooth = isSmoothScroll(this.scrollState) && distance > viewport;
          this.scrollState.lastTargetOffset = targetOffset;
          this.scrollState.targetClamped = this._isShortOfLayout(
            this.scrollState,
            targetOffset
          );
          if (keepSmooth) {
            this.scrollState.phase = "smooth";
          } else if (this.scrollState.phase === "smooth") {
            this.scrollState.phase = "smoothFinishing";
            this.remeasureMountedRows();
          } else if (this.scrollState.phase === "smoothLanded") {
            this.scrollState.phase = "instant";
          }
          this._clampedAdjustment = null;
          this._scrollToOffset(targetOffset, {
            behavior: keepSmooth ? "smooth" : "auto"
          });
        } else if (
          // A correction moved the element and not the target: a row in
          // another lane, or deltas that cancel out at the target. Nothing
          // else would bring the element back.
          this.scrollState.index != null && this.scrollState.phase === "instant" && this.pendingWrite === null && this._canWriteScroll()
        ) {
          this._clampedAdjustment = null;
          this._scrollToOffset(targetOffset, { behavior: "auto" });
        }
      }
      this.scheduleScrollReconcile();
    }
    // The edge of the viewport an item is past, which is the edge `auto`
    // brings it to. None for an item in view, or one that fills the viewport.
    getAutoEdge(index) {
      const item = this.getMeasurements()[Math.max(0, Math.min(index, this.options.count - 1))];
      if (!item) return;
      const size = this.getSize();
      const scrollOffset = this.getScrollOffset();
      const viewStart = scrollOffset + this.options.scrollPaddingStart;
      const viewEnd = scrollOffset + size - this.options.scrollPaddingEnd;
      const isLarger = size > 0 && item.size > viewEnd - viewStart;
      if (isLarger && item.start <= viewStart && item.end >= viewEnd) return;
      if (item.end >= viewEnd) return "end";
      if (item.start <= viewStart) return "start";
      return;
    }
    // `autoEdge`: the edge an in-flight `auto` command brings the item to (see
    // `ScrollState`), in place of the one the current position gives. `natural`
    // is the alignment target before the sizer clamps it.
    _getOffsetForIndex(index, align, autoEdge = align === "auto" ? this.getAutoEdge(index) : void 0) {
      index = Math.max(0, Math.min(index, this.options.count - 1));
      const size = this.getSize();
      const scrollOffset = this.getScrollOffset();
      const item = this.getMeasurements()[index];
      if (!item) return;
      if (align === "auto") {
        if (autoEdge === void 0) {
          return { offset: scrollOffset, align, natural: scrollOffset };
        }
        const fits = size <= 0 || item.size <= size - this.options.scrollPaddingStart - this.options.scrollPaddingEnd;
        align = autoEdge === "end" && fits ? "end" : "start";
      }
      if (align === "end" && index === this.options.count - 1) {
        const maxOffset = this.getMaxScrollOffset();
        const {
          lanes,
          paddingEnd,
          scrollMargin,
          scrollPaddingStart: scrollPaddingStart2,
          scrollPaddingEnd: scrollPaddingEnd2
        } = this.options;
        const ownEnd = item.end + scrollPaddingEnd2 - size;
        let toOffset2 = maxOffset - paddingEnd + scrollPaddingEnd2;
        if (lanes > 1 && Math.min(toOffset2, maxOffset) + scrollPaddingStart2 > item.start) {
          const tallestEnd = this._getLayoutTotalSize() + scrollMargin - paddingEnd;
          toOffset2 = Math.max(toOffset2 - (tallestEnd - item.end), ownEnd);
        }
        toOffset2 = Math.min(toOffset2, maxOffset);
        if (toOffset2 + scrollPaddingStart2 >= item.end) toOffset2 = ownEnd;
        return {
          offset: Math.max(Math.min(toOffset2, maxOffset), 0),
          align,
          natural: ownEnd
        };
      }
      const { scrollPaddingStart, scrollPaddingEnd } = this.options;
      const freeSize = Math.max(size - scrollPaddingStart - scrollPaddingEnd, 0);
      const toOffset = align === "end" ? item.end + scrollPaddingEnd : align === "center" ? item.start - scrollPaddingStart + (size - freeSize) / 2 : item.start - scrollPaddingStart;
      if (!this.scrollElement) return { offset: 0, align, natural: 0 };
      return {
        ...this._getAlignedOffset(toOffset, align, item.size),
        align
      };
    }
    // Every scroll command starts here: it becomes the in-flight command,
    // writes its first target and leaves reconcile to retarget and retire it.
    //
    // Targets are layout offsets. A correction held for the wheel is written
    // before the command (below). One held for a touch or a bounce is not
    // dropped by a command: the write lands the element `_holdOffset` short
    // of the target, under the rows exposed shifted by the same amount, and
    // the flush moves both together once a write is possible. Unless the
    // target is less than the hold (below).
    //
    // An index or end target that is already at its offset starts a smooth
    // scroll as landed; an offset target never does, so its first scroll
    // event is read as the user's (see the scroll handler in `_willUpdate`).
    _startScroll(target, offset, behavior, kind, onSettled) {
      if (this._wheelTimer !== null && this.targetWindow) {
        this.targetWindow.clearTimeout(this._wheelTimer);
        this._wheelTimer = null;
        this.scrollState = null;
        this._flushHoldIfReady(true);
      }
      this.pendingScrollAnchor = null;
      this._clampedAdjustment = null;
      const tail = this._iosGesture.tail();
      if (kind === "absolute" && tail !== null) {
        if (tail === "fling" && momentumOverridesWrites()) {
          this._stopMomentum(() => {
            const state = this.scrollState;
            if ((state == null ? void 0 : state.phase) !== "queued" || // A finger came down: it owns the scroll until it lifts.
            this._iosGesture.tail() !== "fling" || // In a bounce WebKit can drop the write (#1287): the tail
            // decides, as without the stop. (Not `flingCaught`: our stop
            // also ends the fling at speed, so a slow frame would read as
            // a catch and the tail would drop the command.)
            this._reportedOverscroll) {
              return;
            }
            this._iosGesture.end();
            this._flushHoldIfReady(true);
            this._writeAwaitingCommand();
          });
          this.scrollState = {
            ...target,
            startedAt: this.now(),
            lastTargetOffset: offset,
            targetClamped: this._isShortOfLayout(target, offset),
            stableFrames: 0,
            phase: "queued",
            behavior,
            samples: [],
            onSettled
          };
          this.scheduleScrollReconcile();
          return;
        }
        this._iosGesture.end();
      }
      if (offset < this._holdOffset && this._canWriteScroll()) {
        this.scrollState = null;
        this._flushHoldIfReady(true);
        this._clampedAdjustment = null;
        offset = Math.min(offset, Math.max(this.getMaxScrollOffset(), 0));
      }
      this.scrollState = {
        ...target,
        startedAt: this.now(),
        lastTargetOffset: offset,
        targetClamped: this._isShortOfLayout(target, offset),
        stableFrames: 0,
        behavior,
        phase: initialScrollPhase(
          behavior,
          target.index != null && approxEqual(offset, this.getScrollOffset())
        ),
        onSettled
      };
      this._scrollToOffset(offset, { behavior });
      this.scheduleScrollReconcile();
    }
  };
  var findNearestBinarySearch = (low, high, getCurrentValue, value) => {
    while (low <= high) {
      const middle = (low + high) / 2 | 0;
      const currentValue = getCurrentValue(middle);
      if (currentValue < value) {
        low = middle + 1;
      } else if (currentValue > value) {
        high = middle - 1;
      } else {
        return middle;
      }
    }
    if (low > 0) {
      return low - 1;
    } else {
      return 0;
    }
  };
  function findNearestBinarySearchFlat(flat, high, value) {
    let low = 0;
    while (low <= high) {
      const middle = (low + high) / 2 | 0;
      const currentValue = flat[middle * 2];
      if (currentValue < value) {
        low = middle + 1;
      } else if (currentValue > value) {
        high = middle - 1;
      } else {
        return middle;
      }
    }
    return low > 0 ? low - 1 : 0;
  }
  function calculateRangeImpl(measurements, outerSize, scrollOffset, lanes, flat, laneLastIndex) {
    const lastIndex = measurements.length - 1;
    if (measurements.length <= lanes) {
      return { startIndex: 0, endIndex: lastIndex };
    }
    if (lanes === 1 && flat !== null) {
      const startIndex2 = findNearestBinarySearchFlat(
        flat,
        lastIndex,
        scrollOffset
      );
      let endIndex2 = startIndex2;
      const limit = scrollOffset + outerSize;
      while (endIndex2 < lastIndex && flat[endIndex2 * 2] + flat[endIndex2 * 2 + 1] < limit) {
        endIndex2++;
      }
      return { startIndex: startIndex2, endIndex: endIndex2 };
    }
    const getStart = (index) => measurements[index].start;
    let startIndex = findNearestBinarySearch(0, lastIndex, getStart, scrollOffset);
    let endIndex = startIndex;
    if (lanes === 1) {
      while (endIndex < lastIndex && measurements[endIndex].end < scrollOffset + outerSize) {
        endIndex++;
      }
    } else if (lanes > 1) {
      const endPerLane = Array(lanes).fill(0);
      while (endIndex < lastIndex && endPerLane.some(
        (pos, lane) => pos < scrollOffset + outerSize && (laneLastIndex[lane] ?? -1) >= endIndex
      )) {
        const item = measurements[endIndex];
        endPerLane[item.lane] = item.end;
        endIndex++;
      }
      const startPerLane = Array(lanes).fill(scrollOffset + outerSize);
      while (startIndex >= 0 && startPerLane.some((pos) => pos >= scrollOffset)) {
        const item = measurements[startIndex];
        startPerLane[item.lane] = item.start;
        startIndex--;
      }
      startIndex = Math.max(0, startIndex - startIndex % lanes);
      endIndex = Math.min(lastIndex, endIndex + (lanes - 1 - endIndex % lanes));
    }
    return { startIndex, endIndex };
  }
  return __toCommonJS(index_exports);
})();
//# sourceMappingURL=tanstack-virtual-core.js.map
