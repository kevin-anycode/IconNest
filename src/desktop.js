/* global window, document, requestAnimationFrame, cancelAnimationFrame */
'use strict';

(function () {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const hostInvoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
  const hostListen = window.__TAURI__?.event?.listen?.bind(window.__TAURI__.event);

  const DEFAULT_CARD_WIDTH = 236;
  const DEFAULT_CARD_HEIGHT = 258;
  const MIN_CARD_WIDTH = 204;
  const MIN_CARD_HEIGHT = 196;
  const CARD_GAP = 20;
  const CARD_MARGIN = 28;
  const DRAG_THRESHOLD = 4;

  const state = {
    snapshot: null,
    positions: {},
    sizes: {},
    savedPositionIds: new Set(),
    savedSizeIds: new Set(),
    editingCategoryId: null,
    selectedEmoji: '📁',
    selectedColor: '#6F9CFF',
    contextCategoryId: null,
    pendingDeleteCategoryId: null,
    deletingCategory: false,
    saveBusy: false,
    creatingCard: false,
    renamingCategoryId: null,
    lastNewCardAt: 0,
    drag: null,
    iconDrag: null,
    resize: null,
    suppressClickUntil: 0,
    hitSyncTimer: 0,
    hitSyncChain: Promise.resolve(),
    modalActive: false,
    modalRevision: 0,
    layoutRevision: 0,
    persistChain: Promise.resolve(),
    fileDropCategoryId: null,
    fileDropBusy: false,
  };

  const icons = {
    more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none"></circle><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"></circle><circle cx="19" cy="12" r="1.2" fill="currentColor" stroke="none"></circle></svg>',
    arrow: '<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"></path></svg>',
    folder: '<svg viewBox="0 0 24 24"><path d="M4 7h6l2-2h8v14H4z"></path></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="m4 20 4.2-1 10.9-10.9a2.1 2.1 0 0 0-3-3L5.2 16z"></path><path d="m14.8 6.4 3 3"></path></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5"></path></svg>',
    open: '<svg viewBox="0 0 24 24"><path d="M5 5h6M5 5v14h14v-6"></path><path d="m13 11 6-6M14 5h5v5"></path></svg>',
    refresh: '<svg viewBox="0 0 24 24"><path d="M20 6v5h-5"></path><path d="M18.2 15a7 7 0 1 1 .8-6l1 2"></path></svg>',
    organize: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="6" height="6" rx="1"></rect><rect x="14" y="4" width="6" height="6" rx="1"></rect><rect x="4" y="14" width="6" height="6" rx="1"></rect><path d="M14 17h6M17 14v6"></path></svg>',
    app: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="4"></rect><path d="M8 9h8M8 13h8M8 17h5"></path></svg>',
  };

  function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[char]));
  }

  function errorText(error) {
    if (typeof error === 'string') return error;
    if (error && typeof error.message === 'string') return error.message;
    return String(error || '操作失败，请稍后再试');
  }

  async function invoke(command, args = {}) {
    if (typeof hostInvoke !== 'function') throw new Error('桌面交互服务尚未连接');
    return hostInvoke(command, args);
  }

  function showToast(message, type = 'info', duration = 2600) {
    const stack = $('#toast-stack');
    if (!stack) return;
    const toast = document.createElement('div');
    toast.className = `toast${type === 'error' ? ' error' : ''}`;
    toast.textContent = message;
    stack.appendChild(toast);
    window.setTimeout(() => {
      toast.classList.add('leaving');
      window.setTimeout(() => toast.remove(), 220);
    }, duration);
  }

  function itemFallback(item) {
    if (item.kind === 'folder') return '📁';
    if (item.kind === 'media') return '🎬';
    if (item.kind === 'document') return '📄';
    if (item.kind === 'app' || item.kind === 'shortcut') return '▣';
    return '◈';
  }

  function itemPreview(item) {
    if (item.icon && String(item.icon).startsWith('data:image/')) {
      return `<img src="${escapeHTML(item.icon)}" alt="" draggable="false">`;
    }
    return `<span>${itemFallback(item)}</span>`;
  }

  function categoryItems(categoryId) {
    return state.snapshot?.items?.filter((item) => item.categoryId === categoryId) || [];
  }

  function getCategory(categoryId) {
    return state.snapshot?.categories?.find((category) => category.id === categoryId) || null;
  }

  function defaultCardSize() {
    return { width: DEFAULT_CARD_WIDTH, height: DEFAULT_CARD_HEIGHT };
  }

  function normalizeCardSize(value) {
    const fallback = defaultCardSize();
    const width = Number(value?.width);
    const height = Number(value?.height);
    return {
      width: Number.isFinite(width) ? Math.max(MIN_CARD_WIDTH, width) : fallback.width,
      height: Number.isFinite(height) ? Math.max(MIN_CARD_HEIGHT, height) : fallback.height,
    };
  }

  function sizeForCategory(categoryId) {
    return state.sizes[categoryId] || defaultCardSize();
  }

  function viewportSize() {
    return {
      width: Math.max(document.documentElement.clientWidth, window.innerWidth || 0, MIN_CARD_WIDTH + CARD_MARGIN * 2),
      height: Math.max(document.documentElement.clientHeight, window.innerHeight || 0, MIN_CARD_HEIGHT + CARD_MARGIN * 2),
    };
  }

  function clampCardSize(value, position = { x: 8, y: 8 }) {
    const viewport = viewportSize();
    const size = normalizeCardSize(value);
    return {
      width: Math.max(MIN_CARD_WIDTH, Math.min(size.width, viewport.width - position.x - 8)),
      height: Math.max(MIN_CARD_HEIGHT, Math.min(size.height, viewport.height - position.y - 8)),
    };
  }

  function clampPosition(value, size = defaultCardSize()) {
    const viewport = viewportSize();
    const cardSize = normalizeCardSize(size);
    return {
      x: Math.max(8, Math.min(Number(value.x) || 0, viewport.width - cardSize.width - 8)),
      y: Math.max(8, Math.min(Number(value.y) || 0, viewport.height - cardSize.height - 8)),
    };
  }

  function defaultPosition(index, size = defaultCardSize()) {
    const viewport = viewportSize();
    const cardSize = normalizeCardSize(size);
    const usableHeight = Math.max(cardSize.height, viewport.height - CARD_MARGIN * 2);
    const rows = Math.max(1, Math.floor((usableHeight + CARD_GAP) / (cardSize.height + CARD_GAP)));
    const column = Math.floor(index / rows);
    const row = index % rows;
    const x = viewport.width - CARD_MARGIN - cardSize.width - column * (cardSize.width + CARD_GAP);
    const y = CARD_MARGIN + row * (cardSize.height + CARD_GAP);
    return clampPosition({ x, y }, cardSize);
  }

  function cardMarkup(category) {
    const items = categoryItems(category.id);
    const renaming = state.renamingCategoryId === category.id;
    const previewMarkup = items.map((item) => (
      `<span class="widget-app" title="${escapeHTML(item.name)}" data-open-item="${escapeHTML(item.path)}" role="button" tabindex="0">
        <span class="widget-app-icon">${itemPreview(item)}</span>
        <span class="widget-app-name">${escapeHTML(item.name)}</span>
      </span>`
    )).join('');
    const emptyMarkup = items.length
      ? ''
      : `<span class="widget-app empty" aria-hidden="true"><span class="widget-app-icon">${escapeHTML(category.emoji || '📁')}</span></span>`;

    return `
      <article class="desktop-widget region-item" style="--accent:${escapeHTML(category.color)}" data-category-id="${escapeHTML(category.id)}" tabindex="0" role="group" aria-label="${escapeHTML(category.name)}分类卡片，拖动可调整位置，右下角拖动可调整大小，双击图标打开，右键可管理">
        ${renaming
          ? `<input class="widget-label widget-label-input" type="text" maxlength="18" autocomplete="off" spellcheck="false" data-rename-category="${escapeHTML(category.id)}" value="${escapeHTML(category.name)}" aria-label="分类名称">`
          : `<div class="widget-label"><span class="widget-label-emoji">${escapeHTML(category.emoji || '📁')}</span>${escapeHTML(category.name)}</div>`}
        <div class="widget-surface">
          <button class="widget-delete" type="button" data-delete-category="${escapeHTML(category.id)}" title="删除卡片" aria-label="删除「${escapeHTML(category.name)}」卡片">${icons.trash}</button>
          <div class="widget-icons${items.length ? '' : ' is-empty'}">${previewMarkup}${emptyMarkup}</div>
          <span class="widget-resize" data-resize-category="${escapeHTML(category.id)}" title="拖动调整卡片大小" aria-hidden="true"></span>
        </div>
      </article>`;
  }
  function renderCards(layoutAll = true) {
    const canvas = $('#cards-canvas');
    if (!canvas) return;
    const categories = state.snapshot?.categories || [];
    canvas.innerHTML = categories.map(cardMarkup).join('');

    categories.forEach((category, index) => {
      const element = canvas.querySelector(`[data-category-id="${CSS.escape(category.id)}"]`);
      if (!element) return;
      const size = state.sizes[category.id] || defaultCardSize();
      state.sizes[category.id] = size;
      if (layoutAll || !state.positions[category.id]) {
        state.positions[category.id] = state.savedPositionIds.has(category.id)
          ? clampPosition(state.snapshot.cardPositions[category.id], size)
          : defaultPosition(index, size);
      } else {
        state.positions[category.id] = clampPosition(state.positions[category.id], size);
      }
      const position = state.positions[category.id];
      element.style.width = `${Math.round(size.width)}px`;
      element.style.height = `${Math.round(size.height)}px`;
      element.style.left = `${Math.round(position.x)}px`;
      element.style.top = `${Math.round(position.y)}px`;
    });

    const empty = $('#empty-state');
    if (empty) {
      empty.hidden = categories.length > 0;
      if (!categories.length) {
        const position = defaultPosition(0);
        empty.style.left = `${position.x}px`;
        empty.style.top = `${position.y}px`;
      }
    }

    scheduleHitRegionSync();
  }

  function applySnapshot(snapshot) {
    const previousPositions = state.positions;
    const previousSizes = state.sizes;
    state.snapshot = snapshot;
    if (state.renamingCategoryId && !getCategory(state.renamingCategoryId)) {
      state.renamingCategoryId = null;
    }
    state.savedPositionIds = new Set(Object.keys(snapshot.cardPositions || {}));
    state.savedSizeIds = new Set(Object.keys(snapshot.cardSizes || {}));
    state.positions = {};
    state.sizes = {};

    for (const category of snapshot.categories || []) {
      const savedSize = snapshot.cardSizes?.[category.id];
      state.sizes[category.id] = savedSize
        ? normalizeCardSize(savedSize)
        : (previousSizes[category.id] || defaultCardSize());
      const saved = snapshot.cardPositions?.[category.id];
      if (saved && Number.isFinite(Number(saved.x)) && Number.isFinite(Number(saved.y))) {
        state.positions[category.id] = clampPosition(saved, state.sizes[category.id]);
      } else if (previousPositions[category.id]) {
        state.positions[category.id] = clampPosition(previousPositions[category.id], state.sizes[category.id]);
      }
    }

    renderCards(true);

    const detail = $('#detail-layer');
    if (detail && !detail.hidden && detail.dataset.categoryId) {
      if (getCategory(detail.dataset.categoryId)) renderDetail(detail.dataset.categoryId, true);
      else hideDetail();
    }
    if (state.contextCategoryId && !getCategory(state.contextCategoryId)) hideContextMenu();
  }

  async function loadSnapshot(command = 'get_snapshot', announce = false) {
    try {
      const snapshot = await invoke(command);
      applySnapshot(snapshot);
      if (announce) showToast('桌面图标已重新扫描');
      return snapshot;
    } catch (error) {
      showToast(errorText(error), 'error', 3800);
      throw error;
    }
  }

  function visibleHitRects() {
    // offsetParent is null for position: fixed menus, even while visible.
    // Using client rects keeps the desktop context menu inside the native hit region.
    return $$('.region-item')
      .filter((element) => !element.hidden && element.getClientRects().length > 0)
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
      })
      .filter((rect) => rect.width > 0 && rect.height > 0);
  }

  function syncHitRegions(fullscreen = false) {
    const rects = fullscreen ? [] : visibleHitRects();
    state.hitSyncChain = state.hitSyncChain
      .catch(() => {})
      .then(() => invoke('set_desktop_cards_hit_regions', { rects, fullscreen }))
      .catch((error) => {
        console.warn('更新桌面命中区域失败', error);
      });
    return state.hitSyncChain;
  }

  function scheduleHitRegionSync(delay = 36) {
    window.clearTimeout(state.hitSyncTimer);
    state.hitSyncTimer = window.setTimeout(() => {
      state.hitSyncTimer = 0;
      syncHitRegions(Boolean(state.modalActive || state.drag?.moved));
    }, delay);
  }

  function positionMenu(menu, x, y) {
    if (!menu) return;
    menu.hidden = false;
    menu.classList.add('region-item');
    menu.style.left = '0px';
    menu.style.top = '0px';
    const rect = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    // 右键菜单开启期间临时接管整个桌面窗口，保证每一项都能点击；
    // 菜单关闭后会立即恢复为只命中卡片的区域。
    requestAnimationFrame(() => syncHitRegions(true));
  }

  function hideContextMenu() {
    const menu = $('#card-context');
    if (!menu) return;
    menu.hidden = true;
    menu.innerHTML = '';
    state.contextCategoryId = null;
    scheduleHitRegionSync(20);
  }

  function showCardContext(categoryId, x, y) {
    const category = getCategory(categoryId);
    if (!category) return;
    state.contextCategoryId = categoryId;
    const menu = $('#card-context');
    menu.innerHTML = `
      <div class="context-caption">${escapeHTML(category.name)}</div>
      <button type="button" data-card-action="open">${icons.open}<span>打开分类</span></button>
      <button type="button" data-card-action="edit">${icons.edit}<span>编辑卡片</span></button>
      <button type="button" data-card-action="open-app">${icons.app}<span>在完整管理中查看</span></button>
      <div class="context-separator"></div>
      <button type="button" data-card-action="refresh">${icons.refresh}<span>重新扫描桌面</span></button>
      <button type="button" data-card-action="organize">${icons.organize}<span>重新智能整理</span></button>
      <div class="context-separator"></div>
      <button class="danger" type="button" data-card-action="delete">${icons.trash}<span>删除卡片</span></button>`;
    positionMenu(menu, x, y);
  }

  function hasOpenLayer() {
    return !$('#editor-layer').hidden
      || !$('#detail-layer').hidden
      || !$('#delete-layer').hidden
      || Boolean(state.renamingCategoryId);
  }

  async function enterModalMode() {
    if (state.modalActive) {
      await syncHitRegions(true);
      return;
    }
    const revision = ++state.modalRevision;
    state.modalActive = true;
    try {
      await invoke('set_desktop_editor_mode', { active: true });
      if (revision === state.modalRevision) await syncHitRegions(true);
    } catch (error) {
      showToast(`无法打开桌面编辑层：${errorText(error)}`, 'error', 3800);
    }
  }

  async function leaveModalMode() {
    if (hasOpenLayer() || state.creatingCard) return;
    const revision = ++state.modalRevision;
    state.modalActive = false;
    try {
      await invoke('set_desktop_editor_mode', { active: false });
    } catch (error) {
      console.warn('退出桌面编辑层失败', error);
    }
    if (revision === state.modalRevision) scheduleHitRegionSync(20);
  }

  function updateEditorPreview() {
    const name = $('#card-name').value.trim() || '新分类卡片';
    $('#name-preview-icon').textContent = state.selectedEmoji;
    $('#preview-icon').textContent = state.selectedEmoji;
    $('#preview-name').textContent = name;
    $('#card-preview').style.setProperty('--accent', state.selectedColor);
    $$('#emoji-options button').forEach((button) => button.classList.toggle('selected', button.dataset.emoji === state.selectedEmoji));
    $$('#color-options button').forEach((button) => button.classList.toggle('selected', button.dataset.color.toUpperCase() === state.selectedColor.toUpperCase()));
  }

  function hideDetail() {
    const layer = $('#detail-layer');
    layer.hidden = true;
    delete layer.dataset.categoryId;
  }

  function openEditor(category = null) {
    hideContextMenu();
    if (!$('#detail-layer').hidden) hideDetail();
    state.editingCategoryId = category?.id || null;
    state.selectedEmoji = category?.emoji || '📁';
    state.selectedColor = category?.color || '#6F9CFF';
    $('#editor-title').textContent = category ? '编辑分类卡片' : '新建分类卡片';
    $('.editor-head .section-kicker').textContent = category ? 'EDIT DESKTOP CARD' : 'NEW DESKTOP CARD';
    $('#card-name').value = category?.name || '';
    $('#save-card').textContent = category ? '保存修改' : '创建卡片';
    $('#delete-card').hidden = !category;
    updateEditorPreview();
    $('#editor-layer').hidden = false;
    enterModalMode();
    window.setTimeout(() => {
      $('#card-name').focus();
      $('#card-name').select();
    }, 80);
  }

  function closeEditor() {
    if ($('#editor-layer').hidden) return;
    $('#editor-layer').hidden = true;
    state.editingCategoryId = null;
    leaveModalMode();
  }

  function nextCategoryName() {
    const used = new Set((state.snapshot?.categories || []).map((category) => category.name.toLocaleLowerCase()));
    if (!used.has('新分类')) return '新分类';
    let index = 2;
    while (used.has(`新分类 ${index}`.toLocaleLowerCase())) index += 1;
    return `新分类 ${index}`;
  }

  function focusInlineRename(categoryId, attempt = 1) {
    window.setTimeout(() => {
      if (state.renamingCategoryId !== categoryId) return;
      const input = $(`.widget-label-input[data-rename-category="${CSS.escape(categoryId)}"]`);
      if (!input) return;
      if (document.activeElement !== input) {
        input.focus({ preventScroll: true });
        input.select();
      }
      if (attempt < 4) focusInlineRename(categoryId, attempt + 1);
    }, attempt === 1 ? 60 : 220);
  }

  async function finishInlineRename(categoryId, { cancel = false } = {}) {
    if (state.renamingCategoryId !== categoryId) return;
    const category = getCategory(categoryId);
    const input = $(`.widget-label-input[data-rename-category="${CSS.escape(categoryId)}"]`);
    const nextName = cancel ? category?.name : (input?.value.trim() || category?.name);
    state.renamingCategoryId = null;

    if (!category || !nextName || nextName === category.name) {
      applySnapshot(state.snapshot);
      await leaveModalMode();
      return;
    }

    state.saveBusy = true;
    try {
      const snapshot = await invoke('update_category', {
        id: category.id,
        name: nextName,
        color: category.color,
        emoji: category.emoji,
      });
      applySnapshot(snapshot);
    } catch (error) {
      applySnapshot(state.snapshot);
      showToast(errorText(error), 'error', 3800);
    } finally {
      state.saveBusy = false;
      await leaveModalMode();
    }
  }

  async function openNewCardFromDesktop() {
    const now = Date.now();
    if (state.creatingCard || state.renamingCategoryId || now - state.lastNewCardAt < 2200) return;
    state.lastNewCardAt = now;
    state.creatingCard = true;
    hideContextMenu();
    if (!$('#editor-layer').hidden) {
      $('#editor-layer').hidden = true;
      state.editingCategoryId = null;
    }
    if (!$('#detail-layer').hidden) hideDetail();

    const defaultName = nextCategoryName();
    try {
      await enterModalMode();
      const existingIds = new Set((state.snapshot?.categories || []).map((category) => category.id));
      const snapshot = await invoke('create_category', {
        name: defaultName,
        color: '#6F9CFF',
        emoji: '📁',
      });
      const created = (snapshot.categories || []).find((category) => !existingIds.has(category.id))
        || (snapshot.categories || []).find((category) => category.name === defaultName);
      state.renamingCategoryId = created?.id || null;
      applySnapshot(snapshot);
      if (state.renamingCategoryId) focusInlineRename(state.renamingCategoryId);
    } catch (error) {
      showToast(errorText(error), 'error', 3800);
    } finally {
      state.creatingCard = false;
      if (!state.renamingCategoryId) await leaveModalMode();
    }
  }

  function renderDetail(categoryId, preserveModal = false) {
    const category = getCategory(categoryId);
    if (!category) {
      hideDetail();
      if (!preserveModal) leaveModalMode();
      return;
    }
    const items = categoryItems(categoryId);
    const layer = $('#detail-layer');
    layer.dataset.categoryId = categoryId;
    layer.hidden = false;
    $('.detail-card').style.setProperty('--detail-accent', category.color);
    $('#detail-emoji').textContent = category.emoji || '📁';
    $('#detail-title').textContent = category.name;
    $('#detail-subtitle').textContent = items.length ? '双击图标可直接打开' : '这个分类暂时还是空的';
    $('#detail-count').textContent = `${items.length} 个图标`;
    $('#detail-open-app').dataset.categoryId = categoryId;
    $('#detail-grid').innerHTML = items.length ? items.map((item) => `
      <button class="detail-item" type="button" data-open-item="${escapeHTML(item.path)}" title="双击打开 ${escapeHTML(item.name)}">
        ${itemPreview(item)}
        <span>${escapeHTML(item.name)}</span>
      </button>`).join('') : `
      <div class="detail-empty"><div><b>这里还没有图标</b>在完整管理页面中，把桌面图标拖进「${escapeHTML(category.name)}」即可。</div></div>`;
  }

  function openDetail(categoryId) {
    hideContextMenu();
    renderDetail(categoryId);
    enterModalMode();
  }

  function closeDetail() {
    if ($('#detail-layer').hidden) return;
    hideDetail();
    leaveModalMode();
  }

  async function openItem(path) {
    try {
      await invoke('open_item', { path });
    } catch (error) {
      showToast(errorText(error), 'error', 3800);
    }
  }

  async function persistPositions() {
    const positions = {};
    for (const category of state.snapshot?.categories || []) {
      const position = state.positions[category.id];
      if (!position) continue;
      positions[category.id] = { x: Math.round(position.x), y: Math.round(position.y) };
      state.savedPositionIds.add(category.id);
    }
    state.persistChain = state.persistChain
      .catch(() => {})
      .then(() => invoke('save_card_positions', { positions }))
      .catch((error) => showToast(`卡片位置保存失败：${errorText(error)}`, 'error', 3800));
    return state.persistChain;
  }

  async function persistCardSizes() {
    const sizes = {};
    for (const category of state.snapshot?.categories || []) {
      const size = state.sizes[category.id];
      if (!size) continue;
      const normalized = normalizeCardSize(size);
      sizes[category.id] = { width: Math.round(normalized.width), height: Math.round(normalized.height) };
      state.savedSizeIds.add(category.id);
    }
    state.persistChain = state.persistChain
      .catch(() => {})
      .then(() => invoke('save_card_sizes', { sizes }))
      .catch((error) => showToast('卡片尺寸保存失败：' + errorText(error), 'error', 3800));
    return state.persistChain;
  }

  function closeDeleteDialog() {
    if (state.deletingCategory || $('#delete-layer').hidden) return;
    $('#delete-layer').hidden = true;
    state.pendingDeleteCategoryId = null;
    leaveModalMode();
  }

  function requestDeleteCategory(categoryId) {
    const category = getCategory(categoryId);
    if (!category) return;
    hideContextMenu();
    state.pendingDeleteCategoryId = categoryId;
    $('#delete-card-name').textContent = category.name;
    $('#confirm-delete').disabled = false;
    $('#confirm-delete').textContent = '删除卡片';
    $('#cancel-delete').disabled = false;
    $('#delete-layer').hidden = false;
    enterModalMode();
    window.setTimeout(() => $('#cancel-delete').focus(), 80);
  }

  async function deleteCategory(categoryId) {
    const category = getCategory(categoryId);
    if (!category || state.deletingCategory) return;
    state.deletingCategory = true;
    const confirmButton = $('#confirm-delete');
    const cancelButton = $('#cancel-delete');
    confirmButton.disabled = true;
    cancelButton.disabled = true;
    confirmButton.textContent = '正在删除…';
    try {
      const snapshot = await invoke('delete_category', { id: categoryId });
      if (state.editingCategoryId === categoryId) {
        $('#editor-layer').hidden = true;
        state.editingCategoryId = null;
      }
      if (state.renamingCategoryId === categoryId) state.renamingCategoryId = null;
      if ($('#detail-layer').dataset.categoryId === categoryId) hideDetail();
      $('#delete-layer').hidden = true;
      state.pendingDeleteCategoryId = null;
      applySnapshot(snapshot);
      await leaveModalMode();
      showToast(`已删除「${category.name}」`);
    } catch (error) {
      showToast(errorText(error), 'error', 3800);
    } finally {
      state.deletingCategory = false;
      confirmButton.disabled = false;
      cancelButton.disabled = false;
      confirmButton.textContent = '删除卡片';
    }
  }

  async function saveEditor(event) {
    event.preventDefault();
    if (state.saveBusy) return;
    const name = $('#card-name').value.trim();
    if (!name) {
      showToast('请先填写卡片名称', 'error');
      $('#card-name').focus();
      return;
    }

    const button = $('#save-card');
    state.saveBusy = true;
    button.disabled = true;
    button.textContent = '正在保存…';
    try {
      const args = { name, color: state.selectedColor, emoji: state.selectedEmoji };
      const snapshot = state.editingCategoryId
        ? await invoke('update_category', { id: state.editingCategoryId, ...args })
        : await invoke('create_category', args);
      const wasEditing = Boolean(state.editingCategoryId);
      applySnapshot(snapshot);
      $('#editor-layer').hidden = true;
      state.editingCategoryId = null;
      leaveModalMode();
      showToast(wasEditing ? '卡片已更新' : `已创建「${name}」`);
    } catch (error) {
      showToast(errorText(error), 'error', 3800);
    } finally {
      state.saveBusy = false;
      button.disabled = false;
      button.textContent = state.editingCategoryId ? '保存修改' : '创建卡片';
    }
  }

  async function refreshCards() {
    try {
      await loadSnapshot('refresh_desktop', true);
    } catch (_) {}
  }

  async function organizeCards() {
    try {
      const snapshot = await invoke('auto_organize', { force: true });
      applySnapshot(snapshot);
      showToast('已按图标类型重新智能整理');
    } catch (error) {
      showToast(errorText(error), 'error', 3800);
    }
  }

  function cardElementFromEvent(event) {
    return event.target.closest?.('.desktop-widget') || null;
  }

  function fileDropCategoryAt(event) {
    if (state.modalActive || state.fileDropBusy || !event.dataTransfer?.types.includes('Files')) return null;
    return cardElementFromEvent(event)?.dataset.categoryId || null;
  }

  function setFileDropTarget(categoryId) {
    if (state.fileDropCategoryId === categoryId) return;
    if (state.fileDropCategoryId) {
      const previous = $(`.desktop-widget[data-category-id="${CSS.escape(state.fileDropCategoryId)}"]`);
      previous?.classList.remove('drop-target');
    }
    state.fileDropCategoryId = categoryId || null;
    if (state.fileDropCategoryId) {
      const next = $(`.desktop-widget[data-category-id="${CSS.escape(state.fileDropCategoryId)}"]`);
      next?.classList.add('drop-target');
    }
  }

  let dropRequestId = 0;
  function readDroppedPaths(files) {
    const webview = window.chrome?.webview;
    if (!webview?.postMessageWithAdditionalObjects) throw new Error('当前 WebView2 不支持文件拖放');
    const id = ++dropRequestId;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        window.clearTimeout(timer);
        webview.removeEventListener('message', receive);
      };
      const receive = ({ data }) => {
        if (data?.icon_nest_drop !== id) return;
        cleanup();
        resolve(data.paths);
      };
      const timer = window.setTimeout(() => {
        cleanup();
        reject(new Error('读取拖入的文件超时，请重试'));
      }, 4000);
      webview.addEventListener('message', receive);
      try {
        // Wry reads the message as a string before WebView2 calls our file handler.
        webview.postMessageWithAdditionalObjects(JSON.stringify({ icon_nest_drop: id }), files);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  function showDropResult(categoryId, message, paths = []) {
    const card = $(`.desktop-widget[data-category-id="${CSS.escape(categoryId)}"]`);
    if (!card) return;
    const dropped = new Set(paths);
    const icons = $$('.widget-app[data-open-item]', card)
      .filter((icon) => dropped.has(icon.dataset.openItem));
    icons[0]?.scrollIntoView({ block: 'nearest' });
    icons.forEach((icon) => icon.classList.add('just-dropped'));
    // The native window clips anything outside the cards, including page-level toasts.
    $('.drop-result', card)?.remove();
    const result = document.createElement('div');
    result.className = 'drop-result';
    result.setAttribute('role', 'status');
    result.textContent = message;
    card.appendChild(result);
    window.setTimeout(() => {
      result.remove();
      icons.forEach((icon) => icon.classList.remove('just-dropped'));
    }, paths.length ? 1800 : 3200);
  }

  async function handleDesktopFileDrop(event) {
    event.preventDefault();
    setFileDropTarget(null);
    const categoryId = fileDropCategoryAt(event);
    if (!categoryId) return;

    state.fileDropBusy = true;
    try {
      const files = Array.from(event.dataTransfer.files);
      if (!files.length) throw new Error('请拖入桌面上的文件、文件夹或快捷方式');
      const paths = await readDroppedPaths(files);
      const [snapshot, icons] = await invoke('drop_desktop_icons', { paths, categoryId });
      applySnapshot(snapshot);
      showDropResult(categoryId, `已放入 ${icons.length} 个图标`, icons);
    } catch (error) {
      showDropResult(categoryId, errorText(error));
    } finally {
      state.fileDropBusy = false;
    }
  }

  function bindDesktopFileDrop() {
    document.addEventListener('dragover', (event) => {
      event.preventDefault();
      const categoryId = fileDropCategoryAt(event);
      event.dataTransfer.dropEffect = categoryId ? 'copy' : 'none';
      setFileDropTarget(categoryId);
    });
    document.addEventListener('dragleave', (event) => {
      if (!event.relatedTarget) setFileDropTarget(null);
    });
    document.addEventListener('drop', handleDesktopFileDrop);
  }

  function startCardDrag(event, card) {
    if (event.button !== 0 || event.target.closest('button, input, .widget-resize')) return;
    if (performance.now() < state.suppressClickUntil) return;
    const categoryId = card.dataset.categoryId;
    const cardSize = sizeForCategory(categoryId);
    const position = state.positions[categoryId] || clampPosition({ x: card.offsetLeft, y: card.offsetTop }, cardSize);
    state.drag = {
      categoryId,
      card,
      cardSize,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startLeft: position.x,
      startTop: position.y,
      left: position.x,
      top: position.y,
      moved: false,
      fullscreenHit: false,
    };
    card.classList.add('pending-drag');
    // Capture only when the pointer actually moves: capturing on pointerdown
    // retargets the following click/dblclick to the card, so taps on an icon
    // would never reach it.
  }

  function moveCardDrag(event) {
    const drag = state.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    event.preventDefault();

    if (!drag.moved) {
      drag.moved = true;
      drag.card.classList.remove('pending-drag');
      drag.card.classList.add('dragging');
      drag.card.style.zIndex = '40';
      drag.fullscreenHit = true;
      try {
        drag.card.setPointerCapture(drag.pointerId);
      } catch (_) {}
      syncHitRegions(true);
    }

    const position = clampPosition({ x: drag.startLeft + dx, y: drag.startTop + dy }, drag.cardSize);
    drag.left = position.x;
    drag.top = position.y;
    drag.card.style.left = `${Math.round(position.x)}px`;
    drag.card.style.top = `${Math.round(position.y)}px`;
  }

  function finishCardDrag(event, cancelled = false) {
    const drag = state.drag;
    if (!drag) return;
    state.drag = null;
    drag.card.classList.remove('pending-drag', 'dragging');
    drag.card.style.zIndex = '';
    try {
      if (drag.card.hasPointerCapture?.(drag.pointerId)) drag.card.releasePointerCapture(drag.pointerId);
    } catch (_) {}

    if (drag.moved && !cancelled) {
      state.positions[drag.categoryId] = clampPosition({ x: drag.left, y: drag.top }, drag.cardSize);
      state.suppressClickUntil = performance.now() + 320;
      persistPositions();
    } else if (drag.moved && cancelled) {
      state.positions[drag.categoryId] = clampPosition({ x: drag.startLeft, y: drag.startTop }, drag.cardSize);
      drag.card.style.left = `${Math.round(drag.startLeft)}px`;
      drag.card.style.top = `${Math.round(drag.startTop)}px`;
    }

    if (drag.fullscreenHit) scheduleHitRegionSync(18);
  }

  function startIconDrag(event, iconElement) {
    if (event.button !== 0 || state.modalActive || state.iconDrag) return;
    if (event.target.closest('button, input, .widget-resize')) return;
    if (performance.now() < state.suppressClickUntil) return;
    const card = iconElement.closest('.desktop-widget');
    const path = iconElement.dataset.openItem;
    const fromCategory = card?.dataset.categoryId;
    if (!path || !fromCategory) return;
    state.iconDrag = {
      pointerId: event.pointerId,
      path,
      fromCategory,
      source: iconElement,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      targetCategory: null,
      ghost: null,
    };
  }

  function cardUnderPoint(x, y) {
    return document.elementFromPoint(x, y)?.closest?.('.desktop-widget')?.dataset.categoryId || null;
  }

  function highlightIconDropTarget(categoryId) {
    const drag = state.iconDrag;
    if (!drag) return;
    const next = categoryId && categoryId !== drag.fromCategory ? categoryId : null;
    if (drag.targetCategory === next) return;
    if (drag.targetCategory) {
      $(`.desktop-widget[data-category-id="${CSS.escape(drag.targetCategory)}"]`)
        ?.classList.remove('drop-target');
    }
    drag.targetCategory = next;
    if (next) {
      $(`.desktop-widget[data-category-id="${CSS.escape(next)}"]`)?.classList.add('drop-target');
    }
  }

  function moveIconDrag(event) {
    const drag = state.iconDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    event.preventDefault();
    if (!drag.moved) {
      drag.moved = true;
      drag.source.classList.add('dragging');
      try {
        drag.source.setPointerCapture(drag.pointerId);
      } catch (_) {}
      // 让整块桌面窗口都能接收指针，拖到其他卡片上时不会丢失移动事件。
      syncHitRegions(true);
      const ghost = drag.source.cloneNode(true);
      ghost.classList.add('icon-ghost');
      ghost.removeAttribute('data-open-item');
      document.body.appendChild(ghost);
      drag.ghost = ghost;
    }
    if (drag.ghost) {
      drag.ghost.style.left = `${event.clientX + 14}px`;
      drag.ghost.style.top = `${event.clientY + 12}px`;
    }
    highlightIconDropTarget(cardUnderPoint(event.clientX, event.clientY));
  }

  async function finishIconDrag(event, cancelled = false) {
    const drag = state.iconDrag;
    if (!drag) return;
    state.iconDrag = null;
    drag.source.classList.remove('dragging');
    drag.ghost?.remove();
    if (drag.targetCategory) {
      $(`.desktop-widget[data-category-id="${CSS.escape(drag.targetCategory)}"]`)
        ?.classList.remove('drop-target');
    }
    try {
      if (drag.source.hasPointerCapture?.(drag.pointerId)) {
        drag.source.releasePointerCapture(drag.pointerId);
      }
    } catch (_) {}

    if (!drag.moved) return;
    state.suppressClickUntil = performance.now() + 320;
    scheduleHitRegionSync(18);
    if (cancelled || !drag.targetCategory) return;
    const category = getCategory(drag.targetCategory);
    if (!category) return;
    try {
      const snapshot = await invoke('assign_item', { path: drag.path, categoryId: drag.targetCategory });
      applySnapshot(snapshot);
      showToast(`已移动到「${category.name}」`);
    } catch (error) {
      showToast(errorText(error), 'error');
    }
  }

  function startCardResize(event, handle) {
    if (event.button !== 0 || state.resize) return;
    const card = handle.closest('.desktop-widget');
    const categoryId = card?.dataset.categoryId;
    if (!card || !categoryId) return;

    const size = normalizeCardSize(state.sizes[categoryId] || defaultCardSize());
    const position = state.positions[categoryId]
      || clampPosition({ x: card.offsetLeft, y: card.offsetTop }, size);
    state.resize = {
      categoryId,
      card,
      handle,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startWidth: size.width,
      startHeight: size.height,
      width: size.width,
      height: size.height,
      position,
      moved: false,
    };
    card.classList.add('resizing');
    card.style.zIndex = '45';
    try {
      handle.setPointerCapture(event.pointerId);
    } catch (_) {}
    syncHitRegions(true);
    event.preventDefault();
    event.stopPropagation();
  }

  function moveCardResize(event) {
    const resize = state.resize;
    if (!resize || event.pointerId !== resize.pointerId) return;
    const dx = event.clientX - resize.startX;
    const dy = event.clientY - resize.startY;
    if (!resize.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    event.preventDefault();
    resize.moved = true;

    const size = clampCardSize({
      width: resize.startWidth + dx,
      height: resize.startHeight + dy,
    }, resize.position);
    resize.width = size.width;
    resize.height = size.height;
    resize.card.style.width = Math.round(size.width) + "px";
    resize.card.style.height = Math.round(size.height) + "px";
  }

  function finishCardResize(event, cancelled = false) {
    const resize = state.resize;
    if (!resize || (event && event.pointerId !== resize.pointerId)) return;
    state.resize = null;
    resize.card.classList.remove('resizing');
    resize.card.style.zIndex = '';
    try {
      if (resize.handle.hasPointerCapture?.(resize.pointerId)) {
        resize.handle.releasePointerCapture(resize.pointerId);
      }
    } catch (_) {}

    if (resize.moved && !cancelled) {
      const size = clampCardSize({
        width: resize.width,
        height: resize.height,
      }, resize.position);
      state.sizes[resize.categoryId] = size;
      resize.card.style.width = Math.round(size.width) + "px";
      resize.card.style.height = Math.round(size.height) + "px";
      resize.card.style.left = Math.round(resize.position.x) + "px";
      resize.card.style.top = Math.round(resize.position.y) + "px";
      persistCardSizes();
    } else {
      state.sizes[resize.categoryId] = {
        width: resize.startWidth,
        height: resize.startHeight,
      };
      resize.card.style.width = Math.round(resize.startWidth) + "px";
      resize.card.style.height = Math.round(resize.startHeight) + "px";
    }

    state.suppressClickUntil = performance.now() + 320;
    scheduleHitRegionSync(18);
  }

  function relayoutForViewport() {
    const revision = ++state.layoutRevision;
    const categories = state.snapshot?.categories || [];
    categories.forEach((category, index) => {
      const savedSize = state.savedSizeIds.has(category.id)
        ? state.snapshot.cardSizes?.[category.id]
        : null;
      const size = savedSize
        ? normalizeCardSize(savedSize)
        : (state.sizes[category.id] || defaultCardSize());
      const saved = state.savedPositionIds.has(category.id)
        ? state.snapshot.cardPositions?.[category.id]
        : null;
      const position = saved ? clampPosition(saved, size) : defaultPosition(index, size);
      const fittedSize = clampCardSize(size, position);
      state.positions[category.id] = position;
      state.sizes[category.id] = fittedSize;
      const card = $(`.desktop-widget[data-category-id="${CSS.escape(category.id)}"]`);
      if (card) {
        card.style.width = `${Math.round(fittedSize.width)}px`;
        card.style.height = `${Math.round(fittedSize.height)}px`;
        card.style.left = `${Math.round(position.x)}px`;
        card.style.top = `${Math.round(position.y)}px`;
      }
    });
    const empty = $('#empty-state');
    if (empty && !empty.hidden) {
      const position = defaultPosition(0);
      empty.style.left = `${position.x}px`;
      empty.style.top = `${position.y}px`;
    }
    window.setTimeout(() => {
      if (revision === state.layoutRevision) scheduleHitRegionSync(20);
    }, 40);
  }

  function bindEvents() {
    $('#empty-add').addEventListener('click', openNewCardFromDesktop);
    $('#editor-form').addEventListener('submit', saveEditor);
    $('#card-name').addEventListener('input', updateEditorPreview);

    $$('#emoji-options button').forEach((button) => button.addEventListener('click', () => {
      state.selectedEmoji = button.dataset.emoji;
      updateEditorPreview();
    }));
    $$('#color-options button').forEach((button) => button.addEventListener('click', () => {
      state.selectedColor = button.dataset.color;
      updateEditorPreview();
    }));
    $$('[data-close-editor]').forEach((button) => button.addEventListener('click', closeEditor));
    $('#editor-layer').addEventListener('mousedown', (event) => {
      if (event.target === $('#editor-layer')) closeEditor();
    });
    $('#delete-card').addEventListener('click', () => {
      if (state.editingCategoryId) requestDeleteCategory(state.editingCategoryId);
    });
    $('#cancel-delete').addEventListener('click', closeDeleteDialog);
    $('#confirm-delete').addEventListener('click', () => {
      if (state.pendingDeleteCategoryId) deleteCategory(state.pendingDeleteCategoryId);
    });
    $('#delete-layer').addEventListener('mousedown', (event) => {
      if (event.target === $('#delete-layer')) closeDeleteDialog();
    });

    $('#close-detail').addEventListener('click', closeDetail);
    $('#detail-layer').addEventListener('mousedown', (event) => {
      if (event.target === $('#detail-layer')) closeDetail();
    });
    $('#detail-open-app').addEventListener('click', () => invoke('open_main_window').catch((error) => showToast(errorText(error), 'error')));
    $('#detail-grid').addEventListener('dblclick', (event) => {
      const item = event.target.closest('[data-open-item]');
      if (item) openItem(item.dataset.openItem);
    });
    $('#detail-grid').addEventListener('keydown', (event) => {
      const item = event.target.closest('[data-open-item]');
      if (item && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        openItem(item.dataset.openItem);
      }
    });

    const canvas = $('#cards-canvas');
    canvas.addEventListener('pointerdown', (event) => {
      const resizeHandle = event.target.closest?.('.widget-resize');
      if (resizeHandle) {
        startCardResize(event, resizeHandle);
        return;
      }
      const icon = event.target.closest?.('.widget-app[data-open-item]');
      if (icon) {
        startIconDrag(event, icon);
        return;
      }
      const card = cardElementFromEvent(event);
      if (card) startCardDrag(event, card);
    });
    canvas.addEventListener('click', (event) => {
      if (event.target.closest('.widget-label-input')) {
        event.stopPropagation();
        return;
      }
      if (event.target.closest('.widget-resize')) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const deleteButton = event.target.closest('[data-delete-category]');
      if (deleteButton) {
        event.preventDefault();
        event.stopPropagation();
        requestDeleteCategory(deleteButton.dataset.deleteCategory);
        return;
      }
      if (performance.now() < state.suppressClickUntil) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const more = event.target.closest('[data-more-category]');
      if (more) {
        event.stopPropagation();
        const rect = more.getBoundingClientRect();
        showCardContext(more.dataset.moreCategory, rect.right - 8, rect.bottom + 5);
        return;
      }
      // 单击卡片只用于拖动和滚动，不打开二级弹层；双击图标直接启动。
    });
    canvas.addEventListener('dblclick', (event) => {
      if (performance.now() < state.suppressClickUntil) {
        event.preventDefault();
        return;
      }
      const item = event.target.closest('[data-open-item]');
      if (!item) return;
      event.preventDefault();
      event.stopPropagation();
      openItem(item.dataset.openItem);
    });
    canvas.addEventListener('keydown', (event) => {
      const renameInput = event.target.closest('.widget-label-input');
      if (renameInput) {
        event.stopPropagation();
        if (event.key === 'Enter') {
          event.preventDefault();
          finishInlineRename(renameInput.dataset.renameCategory);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          finishInlineRename(renameInput.dataset.renameCategory, { cancel: true });
        }
        return;
      }
      const item = event.target.closest('[data-open-item]');
      if (item && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        openItem(item.dataset.openItem);
      }
    });
    canvas.addEventListener('focusout', (event) => {
      const renameInput = event.target.closest?.('.widget-label-input');
      if (renameInput && document.hasFocus()) finishInlineRename(renameInput.dataset.renameCategory);
    });
    canvas.addEventListener('contextmenu', (event) => {
      if (event.target.closest('.widget-label-input')) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const card = cardElementFromEvent(event);
      if (!card) return;
      event.preventDefault();
      event.stopPropagation();
      showCardContext(card.dataset.categoryId, event.clientX, event.clientY);
    });

    $('#card-context').addEventListener('click', (event) => {
      const button = event.target.closest('[data-card-action]');
      if (!button) return;
      const categoryId = state.contextCategoryId;
      const action = button.dataset.cardAction;
      hideContextMenu();
      if (!categoryId) return;
      if (action === 'open') openDetail(categoryId);
      if (action === 'edit') openEditor(getCategory(categoryId));
      if (action === 'open-app') invoke('open_main_window').catch((error) => showToast(errorText(error), 'error'));
      if (action === 'refresh') refreshCards();
      if (action === 'organize') organizeCards();
      if (action === 'delete') requestDeleteCategory(categoryId);
    });

    document.addEventListener('pointermove', (event) => {
      moveCardResize(event);
      moveCardDrag(event);
      moveIconDrag(event);
    }, { passive: false });
    document.addEventListener('pointerup', (event) => {
      finishCardResize(event, false);
      finishCardDrag(event, false);
      finishIconDrag(event, false);
    });
    document.addEventListener('pointercancel', (event) => {
      finishCardResize(event, true);
      finishCardDrag(event, true);
      finishIconDrag(event, true);
    });
    document.addEventListener('click', (event) => {
      if (!event.target.closest('#card-context')) hideContextMenu();
    });
    document.addEventListener('mousedown', (event) => {
      if (!event.target.closest('#card-context')) hideContextMenu();
    });
    window.addEventListener('blur', () => {
      if (state.resize) finishCardResize(null, true);
      if (state.drag?.moved) finishCardDrag(null, true);
      if (state.iconDrag) finishIconDrag(null, true);
      hideContextMenu();
    });
    window.addEventListener('resize', relayoutForViewport);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        if (!$('#card-context').hidden) hideContextMenu();
        else if (!$('#delete-layer').hidden) closeDeleteDialog();
        else if (state.resize) finishCardResize(null, true);
        else if (state.iconDrag) finishIconDrag(null, true);
        else if (state.drag) finishCardDrag(null, true);
        else if (state.renamingCategoryId) finishInlineRename(state.renamingCategoryId, { cancel: true });
        else if (!$('#editor-layer').hidden) closeEditor();
        else if (!$('#detail-layer').hidden) closeDetail();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n' && $('#editor-layer').hidden) {
        event.preventDefault();
        openNewCardFromDesktop();
      }
    });
  }

  function nextLayoutFrame() {
    return new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    });
  }

  async function revealDesktopCards() {
    // 先让浏览器完成首帧绘制并提交真实命中区域，再显示原生窗口。
    // 这样 WebView2 的初始白色背景不会在桌面顶部闪现或被窗口区域裁成白条。
    await nextLayoutFrame();
    await syncHitRegions(false);
    await invoke('show_desktop_cards');
  }

  async function initialize() {
    bindEvents();
    bindDesktopFileDrop();
    window.iconNestOpenNewCard = openNewCardFromDesktop;
    if (typeof hostListen === 'function') {
      hostListen('open-card-editor', openNewCardFromDesktop).catch((error) => {
        showToast(`桌面菜单监听失败：${errorText(error)}`, 'error', 3800);
      });
    }
    await nextLayoutFrame();
    try {
      await loadSnapshot('get_snapshot');
    } catch (_) {
      const canvas = $('#cards-canvas');
      if (canvas) canvas.innerHTML = '<div class="detail-empty"><div><b>暂时无法读取桌面图标</b>请从托盘菜单重新打开图标归巢。</div></div>';
    }
    try {
      await revealDesktopCards();
    } catch (error) {
      showToast(`桌面卡片显示失败：${errorText(error)}`, 'error', 3800);
    }
  }

  initialize();
})();
