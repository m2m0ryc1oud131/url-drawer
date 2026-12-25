/**
 * @fileoverview Windows File Explorer-style marquee (rubber-band) drag selection
 * across all list surfaces in URL Drawer:
 *  - `groupTabs` : tabs inside an open Tab Group (`#group-tabs [data-group-row]`)
 *  - `groups`    : Tab Group collection list (`.group-collection [data-record]`)
 *  - `links`     : Link Drawer / Trash rows (`.detail-grid > section [data-record]`)
 *  - `tabs`      : Open Tabs & Bookmark Import rows (`.tab-row [data-select-index]`)
 *  - `vault`     : Secret Folder rows (`[data-sv-id]`)
 *
 * Supports starting a marquee drag from ANY whitespace, panel gutter, card
 * padding, or workspace margin (no dead-zone around lists) and automatically
 * targets whichever list surface the rubber-band sweeps into, with smooth edge
 * auto-scrolling and scroll-aware anchor tracking.
 */

const THRESHOLD_PX = 8;
const AUTO_SCROLL_EDGE = 52;
const AUTO_SCROLL_MAX_SPEED = 18;

const INTERACTIVE_BLOCK_SELECTOR = [
  'button:not(.group-inspect)',
  'input',
  'textarea',
  'select',
  'dialog',
  '[draggable="true"]',
  '.topbar',
  '.sidebar',
  '.mouse-menu',
  'summary',
  'footer',
  'progress',
].join(', ');

function intersects(a, b) {
  return !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
}

function isScrollableY(el) {
  if (!el || el === document.body || el === document.documentElement) return false;
  const style = getComputedStyle(el);
  return /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 4;
}

/**
 * Returns true if the mousedown landed directly on a native scrollbar track/thumb
 * so users can always drag scrollbars without triggering marquee selection.
 */
function isOnNativeScrollbar(event) {
  const el = event.target;
  if (!(el instanceof HTMLElement)) return false;
  if (el === document.documentElement || el === document.body) {
    return event.clientX >= document.documentElement.clientWidth
      || event.clientY >= document.documentElement.clientHeight;
  }
  const rect = el.getBoundingClientRect();
  const hasVBar = el.scrollHeight > el.clientHeight + 1 && (el.offsetWidth - el.clientWidth) >= 4;
  if (hasVBar && event.clientX >= rect.left + el.clientLeft + el.clientWidth) return true;
  const hasHBar = el.scrollWidth > el.clientWidth + 1 && (el.offsetHeight - el.clientHeight) >= 4;
  if (hasHBar && event.clientY >= rect.top + el.clientTop + el.clientHeight) return true;
  return false;
}

function makeSurface(mode, queryRoot) {
  if (mode === 'groupTabs') {
    const scrollEl = queryRoot.querySelector('#group-tabs');
    if (!scrollEl || !scrollEl.querySelector('[data-group-row]')) return null;
    return {
      mode: 'groupTabs',
      selector: '#group-tabs [data-group-row]',
      attr: 'groupRow',
      boundsEl: scrollEl,
      scrollEl: isScrollableY(scrollEl) ? scrollEl : null,
    };
  }
  if (mode === 'groups') {
    const container = queryRoot.querySelector('.group-collection');
    if (!container || !container.querySelector('[data-record]')) return null;
    const listEl = container.querySelector('.group-collection-list') || container;
    return {
      mode: 'groups',
      selector: '.group-collection [data-record]',
      attr: 'record',
      boundsEl: listEl,
      scrollEl: isScrollableY(listEl) ? listEl : null,
    };
  }
  if (mode === 'vault') {
    if (!queryRoot.querySelector('[data-sv-id]')) return null;
    return {
      mode: 'vault',
      selector: '[data-sv-id]',
      attr: 'svId',
      boundsEl: queryRoot.querySelector('.settings-card') || queryRoot,
      scrollEl: null,
    };
  }
  if (mode === 'tabs') {
    if (!queryRoot.querySelector('.tab-row [data-select-index]')) return null;
    return {
      mode: 'tabs',
      selector: '.tab-row [data-select-index]',
      attr: 'selectIndex',
      rowSelector: '.tab-row',
      boundsEl: queryRoot.querySelector('.list') || queryRoot,
      scrollEl: null,
    };
  }
  if (mode === 'links') {
    const section = queryRoot.querySelector('.detail-grid > section');
    if (!section || !section.querySelector('[data-record]')) return null;
    return {
      mode: 'links',
      selector: '.detail-grid > section [data-record]',
      attr: 'record',
      boundsEl: section.querySelector('.list') || section,
      scrollEl: null,
    };
  }
  return null;
}

function detectInitialSurface(target, queryRoot) {
  // 1. Direct hit inside a specific list surface
  if (target.closest('#group-tabs, .group-drag-surface')) {
    const s = makeSurface('groupTabs', queryRoot);
    if (s) return { surface: s, candidates: [s], direct: true };
  }
  if (target.closest('.group-collection-list, .group-collection-row')) {
    const s = makeSurface('groups', queryRoot);
    if (s) return { surface: s, candidates: [s], direct: true };
  }

  // 2. Started in gutter, panel padding, header whitespace, or outer workspace margin:
  //    gather all live selectable surfaces on the current view so dragging from ANY
  //    boundary or empty margin seamlessly picks up the target list!
  const candidates = [];
  for (const mode of ['groupTabs', 'groups', 'vault', 'tabs', 'links']) {
    const s = makeSurface(mode, queryRoot);
    if (s) candidates.push(s);
  }
  if (!candidates.length) return null;
  if (candidates.length === 1) {
    return { surface: candidates[0], candidates, direct: false };
  }
  // Multiple live surfaces (e.g. split-pane Tab Groups: left groups + right groupTabs).
  // Wait lazily in `auto` mode until the drag box reaches either list!
  return { surface: null, candidates, direct: false };
}

/**
 * Installs scroll-aware, zero-dead-zone rubber-band marquee drag selection.
 *
 * @param {HTMLElement} listenRoot Element listening for mousedown (e.g. `.workspace`)
 * @param {{
 *   queryRoot?: HTMLElement,
 *   isEnabled: () => boolean,
 *   onStart?: (info: { additive: boolean, mode: string, isGroup: boolean }) => void,
 *   onUpdate: (hitIds: Array<string>, options: { additive: boolean, mode: string, isGroup: boolean }) => void,
 *   onEmptyDrag?: () => void,
 * }} callbacks
 */
export function installMarqueeSelect(listenRoot, { queryRoot = listenRoot, isEnabled, onStart, onUpdate, onEmptyDrag }) {
  let startClientX = 0;
  let startClientY = 0;
  let startAnchorX = 0;
  let startAnchorY = 0;
  let curClientX = 0;
  let curClientY = 0;
  let active = false;
  let tracking = false;
  let additive = false;
  let current = null;
  let candidates = [];
  let startedNotified = false;
  let suppressNextClick = false;
  let boxEl = null;
  let scrollFrame = 0;

  const stopScrollLoop = () => {
    if (scrollFrame) {
      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
    }
  };

  const cleanup = () => {
    stopScrollLoop();
    tracking = false;
    active = false;
    current = null;
    candidates = [];
    startedNotified = false;
    if (boxEl) {
      boxEl.remove();
      boxEl = null;
    }
    document.body.classList.remove('marquee-selecting');
  };

  const lockSurface = (surface) => {
    current = surface;
    // Refresh live scrollability in case list overflow changed
    if (surface.mode === 'groupTabs') {
      const el = queryRoot.querySelector('#group-tabs');
      surface.scrollEl = isScrollableY(el) ? el : null;
    }
    if (surface.scrollEl && surface.scrollEl.isConnected) {
      const rect = surface.scrollEl.getBoundingClientRect();
      startAnchorX = startClientX - rect.left + surface.scrollEl.scrollLeft;
      startAnchorY = startClientY - rect.top + surface.scrollEl.scrollTop;
    } else {
      startAnchorX = startClientX + window.scrollX;
      startAnchorY = startClientY + window.scrollY;
    }
    if (!startedNotified) {
      startedNotified = true;
      onStart?.({ additive, mode: surface.mode, isGroup: surface.mode === 'groups' });
    }
  };

  const anchorInViewport = () => {
    const scrollEl = current?.scrollEl;
    if (scrollEl && scrollEl.isConnected) {
      const rect = scrollEl.getBoundingClientRect();
      return {
        x: rect.left + startAnchorX - scrollEl.scrollLeft,
        y: rect.top + startAnchorY - scrollEl.scrollTop,
        clipY: rect,
      };
    }
    return {
      x: startAnchorX - window.scrollX,
      y: startAnchorY - window.scrollY,
      clipY: null,
    };
  };

  const tryResolveAutoSurface = (rect) => {
    // 1. Prefer the first surface that actually has an item intersecting the marquee rect
    for (const surface of candidates) {
      for (const node of queryRoot.querySelectorAll(surface.selector)) {
        const targetEl = surface.rowSelector ? (node.closest(surface.rowSelector) || node) : node;
        if (intersects(rect, targetEl.getBoundingClientRect())) {
          lockSurface(surface);
          return true;
        }
      }
    }
    // 2. Otherwise lock as soon as the marquee enters a surface's list container
    for (const surface of candidates) {
      if (surface.boundsEl && surface.boundsEl.isConnected
          && intersects(rect, surface.boundsEl.getBoundingClientRect())) {
        lockSurface(surface);
        return true;
      }
    }
    return false;
  };

  const updateSelection = () => {
    if (!active || !boxEl) return;

    if (!current) {
      // Auto-targeting from gutter/margin: draw box freely in viewport coords until it enters a list
      const left = Math.min(startClientX, curClientX);
      const right = Math.max(startClientX, curClientX);
      const top = Math.min(startClientY, curClientY);
      const bottom = Math.max(startClientY, curClientY);
      Object.assign(boxEl.style, {
        left: `${Math.max(0, left)}px`,
        top: `${Math.max(0, top)}px`,
        width: `${Math.max(0, Math.min(window.innerWidth, right) - Math.max(0, left))}px`,
        height: `${Math.max(0, Math.min(window.innerHeight, bottom) - Math.max(0, top))}px`,
      });
      if (!tryResolveAutoSurface({ left, top, right, bottom })) return;
    }

    const anchor = anchorInViewport();
    const left = Math.min(anchor.x, curClientX);
    const right = Math.max(anchor.x, curClientX);
    const top = Math.min(anchor.y, curClientY);
    const bottom = Math.max(anchor.y, curClientY);

    // Keep horizontal rubber-band unclipped so dragging from gutters/margins feels continuous,
    // while preventing vertical scroll overflow above/below scroll containers.
    const visLeft = Math.max(0, left);
    const visRight = Math.min(window.innerWidth, right);
    let visTop = Math.max(0, top);
    let visBottom = Math.min(window.innerHeight, bottom);
    if (anchor.clipY) {
      const topBound = Math.min(startClientY, anchor.clipY.top);
      const bottomBound = Math.max(startClientY, anchor.clipY.bottom);
      visTop = Math.max(0, Math.max(topBound, top));
      visBottom = Math.min(window.innerHeight, Math.min(bottomBound, bottom));
    }

    Object.assign(boxEl.style, {
      left: `${visLeft}px`,
      top: `${visTop}px`,
      width: `${Math.max(0, visRight - visLeft)}px`,
      height: `${Math.max(0, visBottom - visTop)}px`,
    });

    const rect = { left, top, right, bottom };
    const hitIds = [];
    for (const node of queryRoot.querySelectorAll(current.selector)) {
      const targetEl = current.rowSelector ? (node.closest(current.rowSelector) || node) : node;
      if (intersects(rect, targetEl.getBoundingClientRect())) {
        hitIds.push(node.dataset[current.attr]);
      }
    }
    onUpdate(hitIds, { additive, mode: current.mode, isGroup: current.mode === 'groups' });
  };

  const autoScrollStep = () => {
    scrollFrame = 0;
    if (!active || !current) return;
    let scrolled = false;
    const scrollEl = current.scrollEl;
    if (scrollEl && scrollEl.isConnected) {
      const rect = scrollEl.getBoundingClientRect();
      if (curClientY < rect.top + AUTO_SCROLL_EDGE && scrollEl.scrollTop > 0) {
        const ratio = Math.min(1, (rect.top + AUTO_SCROLL_EDGE - curClientY) / AUTO_SCROLL_EDGE);
        scrollEl.scrollTop -= Math.max(2, ratio * AUTO_SCROLL_MAX_SPEED);
        scrolled = true;
      } else if (curClientY > rect.bottom - AUTO_SCROLL_EDGE && scrollEl.scrollTop + scrollEl.clientHeight < scrollEl.scrollHeight) {
        const ratio = Math.min(1, (curClientY - (rect.bottom - AUTO_SCROLL_EDGE)) / AUTO_SCROLL_EDGE);
        scrollEl.scrollTop += Math.max(2, ratio * AUTO_SCROLL_MAX_SPEED);
        scrolled = true;
      }
    } else {
      if (curClientY < AUTO_SCROLL_EDGE && window.scrollY > 0) {
        const ratio = Math.min(1, (AUTO_SCROLL_EDGE - curClientY) / AUTO_SCROLL_EDGE);
        window.scrollBy(0, -Math.max(2, ratio * AUTO_SCROLL_MAX_SPEED));
        scrolled = true;
      } else if (curClientY > window.innerHeight - AUTO_SCROLL_EDGE) {
        const ratio = Math.min(1, (curClientY - (window.innerHeight - AUTO_SCROLL_EDGE)) / AUTO_SCROLL_EDGE);
        window.scrollBy(0, Math.max(2, ratio * AUTO_SCROLL_MAX_SPEED));
        scrolled = true;
      }
    }
    if (scrolled) {
      updateSelection();
      scrollFrame = requestAnimationFrame(autoScrollStep);
    }
  };

  listenRoot.addEventListener('mousedown', event => {
    if (event.button !== 0 || !isEnabled()) return;
    if (isOnNativeScrollbar(event)) return;
    if (event.target.closest(INTERACTIVE_BLOCK_SELECTOR)) return;

    const detected = detectInitialSurface(event.target, queryRoot);
    if (!detected) return;

    tracking = true;
    active = false;
    current = detected.surface;
    candidates = detected.candidates;
    startedNotified = false;
    additive = event.ctrlKey || event.metaKey || event.shiftKey;
    startClientX = event.clientX;
    startClientY = event.clientY;
    curClientX = event.clientX;
    curClientY = event.clientY;

    if (current) {
      if (current.scrollEl) {
        const rect = current.scrollEl.getBoundingClientRect();
        startAnchorX = event.clientX - rect.left + current.scrollEl.scrollLeft;
        startAnchorY = event.clientY - rect.top + current.scrollEl.scrollTop;
      } else {
        startAnchorX = event.clientX + window.scrollX;
        startAnchorY = event.clientY + window.scrollY;
      }
    }
  });

  window.addEventListener('mousemove', event => {
    if (!tracking) return;
    curClientX = event.clientX;
    curClientY = event.clientY;
    const dx = curClientX - startClientX;
    const dy = curClientY - startClientY;
    if (!active) {
      if (Math.hypot(dx, dy) < THRESHOLD_PX) return;
      active = true;
      suppressNextClick = true;
      if (current) {
        startedNotified = true;
        onStart?.({ additive, mode: current.mode, isGroup: current.mode === 'groups' });
      }
      boxEl = document.createElement('div');
      boxEl.className = 'marquee-box';
      document.body.append(boxEl);
      document.body.classList.add('marquee-selecting');
      window.getSelection()?.removeAllRanges();
    }

    updateSelection();
    if (current && !scrollFrame) scrollFrame = requestAnimationFrame(autoScrollStep);
  });

  window.addEventListener('mouseup', () => {
    if (!tracking) return;
    const wasActive = active;
    const wasEmpty = active && !startedNotified && !additive;
    cleanup();
    if (wasEmpty) onEmptyDrag?.();
    if (wasActive) {
      setTimeout(() => { suppressNextClick = false; }, 0);
    }
  });

  window.addEventListener('blur', cleanup);
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && tracking) cleanup();
  });

  document.addEventListener('click', event => {
    if (!suppressNextClick) return;
    event.preventDefault();
    event.stopPropagation();
    suppressNextClick = false;
  }, true);
}
