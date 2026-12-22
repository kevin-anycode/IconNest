/* global window, document, structuredClone */
'use strict';

(function () {

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const hostInvoke = window.__TAURI__?.core?.invoke?.bind(window.__TAURI__.core);
const isTauri = typeof hostInvoke === 'function';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const state = {
  snapshot: null,
  loading: true,
  view: 'all',
  categoryId: null,
  query: '',
  selected: new Set(),
  focusedPath: null,
  visibleLimit: 48,
  editingCategoryId: null,
  confirmResolver: null,
  menuContext: null,
  draggingPaths: [],
  demo: !isTauri,
};

const byId = (id) => document.getElementById(id);
const ui = {};

const KIND_LABELS = {
  app: '应用程序', shortcut: '快捷方式', folder: '文件夹', document: '文档',
  media: '媒体文件', other: '文件',
};

const ICONS = {
  open: '<svg viewBox="0 0 24 24"><path d="M5 5h6M5 5v14h14v-6"/><path d="m13 11 6-6M14 5h5v5"/></svg>',
  reveal: '<svg viewBox="0 0 24 24"><path d="M4 7h6l2-2h8v14H4z"/><path d="m10 13 6-6M12 7h4v4"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="m6 12 4 4 8-9"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="m4 20 4.2-1 10.9-10.9a2.1 2.1 0 0 0-3-3L5.2 16z"/><path d="m14.8 6.4 3 3"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="m12 3 1.15 4.1L17 8.5l-3.85 1.4L12 14l-1.15-4.1L7 8.5l3.85-1.4z"/><path d="m18.5 14 .65 2.35L21.5 17l-2.35.65L18.5 20l-.65-2.35L15.5 17l2.35-.65z"/></svg>',
  select: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8 12 2.5 2.5L16.5 8"/></svg>',
  unassign: '<svg viewBox="0 0 24 24"><path d="M4 7h6l2-2h8v14H4z"/><path d="m9 13 6-6M11 7h4v4"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M4 7h6l2-2h8v14H4z"/></svg>',
};

const FALLBACK_COLORS = {
  app: ['#6f9cff', '#486fd0'], shortcut: ['#84c9ff', '#4b7be0'],
  folder: ['#ffcb72', '#e39437'], document: ['#ffad79', '#dc6e4e'],
  media: ['#ff8eb4', '#b75bd8'], other: ['#c5d1e5', '#718097'],
};

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

function colorWithAlpha(hex, alpha) {
  const normalized = String(hex).replace('#', '');
  if (normalized.length !== 6) return `rgba(111,156,255,${alpha})`;
  const value = Number.parseInt(normalized, 16);
  return `rgba(${(value >> 16) & 255},${(value >> 8) & 255},${value & 255},${alpha})`;
}

function formatRelativeTime(timestamp) {
  if (!timestamp) return '从未使用';
  const diff = Math.max(0, Date.now() - timestamp);
  const minute = 60_000;
  if (diff < minute) return '刚刚';
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`;
  if (diff < 7 * 24 * 60 * minute) return `${Math.floor(diff / (24 * 60 * minute))} 天前`;
  return new Date(timestamp).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}

function formatCount(value) {
  return new Intl.NumberFormat('zh-CN').format(value || 0);
}

function makeFallbackIcon(item, size = 54) {
  const [start, end] = FALLBACK_COLORS[item.kind] || FALLBACK_COLORS.other;
  const glyph = item.kind === 'folder'
    ? '<path d="M14 23h23l6 6h17v25H14z" fill="rgba(255,255,255,.9)"/><path d="M14 29h46" stroke="rgba(80,55,25,.18)" stroke-width="2"/>'
    : item.kind === 'document'
      ? '<path d="M16 13h20l11 11v27H16z" fill="rgba(255,255,255,.93)"/><path d="M36 13v12h11M23 33h17M23 39h17M23 45h12" fill="none" stroke="rgba(110,64,51,.55)" stroke-width="2.2" stroke-linecap="round"/>'
      : item.kind === 'media'
        ? '<rect x="13" y="17" width="37" height="30" rx="8" fill="rgba(255,255,255,.92)"/><path d="m28 26 12 7-12 7z" fill="rgba(164,66,127,.7)"/>'
        : '<rect x="15" y="13" width="34" height="38" rx="9" fill="rgba(255,255,255,.91)"/><circle cx="32" cy="29" r="8" fill="none" stroke="rgba(68,89,126,.55)" stroke-width="2.5"/><path d="M27 44h10" stroke="rgba(68,89,126,.4)" stroke-width="2.2" stroke-linecap="round"/>';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${start}"/><stop offset="1" stop-color="${end}"/></linearGradient></defs><rect x="2" y="2" width="60" height="60" rx="15" fill="url(#g)"/><rect x="2.8" y="2.8" width="58.4" height="58.4" rx="14.2" fill="none" stroke="rgba(255,255,255,.28)"/>${glyph}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function demoSnapshot() {
  const categories = [
    { id: 'work', name: '工作协同', color: '#6F9CFF', emoji: '💼', createdAt: 1 },
    { id: 'documents', name: '文档资料', color: '#FFB45E', emoji: '📄', createdAt: 2 },
    { id: 'tools', name: '系统工具', color: '#9B8CFF', emoji: '🧰', createdAt: 3 },
    { id: 'creative', name: '设计影音', color: '#FF7FA5', emoji: '🎨', createdAt: 4 },
    { id: 'entertainment', name: '休闲娱乐', color: '#55D6BE', emoji: '🎮', createdAt: 5 },
    { id: 'inbox', name: '临时收纳', color: '#93A1B8', emoji: '📦', createdAt: 6 },
  ];
  const now = Date.now();
  const seeds = [
    ['企业微信', 'shortcut', 'lnk', 'work', 18, now - 12 * 60000],
    ['腾讯会议', 'shortcut', 'lnk', 'work', 7, now - 2 * 3600000],
    ['钉钉', 'shortcut', 'lnk', 'work', 32, now - 86400000],
    ['项目周报.docx', 'document', 'docx', 'documents', 5, now - 28 * 60000],
    ['产品需求说明.pdf', 'document', 'pdf', 'documents', 11, now - 5 * 3600000],
    ['合同模板.xlsx', 'document', 'xlsx', 'documents', 2, now - 2 * 86400000],
    ['销售数据汇总.xlsx', 'document', 'xlsx', 'documents', 0, 0],
    ['PowerToys', 'app', 'exe', 'tools', 9, now - 4 * 3600000],
    ['7-Zip File Manager', 'shortcut', 'lnk', 'tools', 14, now - 6 * 3600000],
    ['控制面板', 'shortcut', 'lnk', 'tools', 3, now - 5 * 86400000],
    ['Figma', 'shortcut', 'lnk', 'creative', 23, now - 25 * 60000],
    ['设计灵感.png', 'media', 'png', 'creative', 6, now - 7 * 3600000],
    ['会议录屏.mp4', 'media', 'mp4', 'creative', 1, now - 3 * 86400000],
    ['网易云音乐', 'shortcut', 'lnk', 'entertainment', 42, now - 45 * 60000],
    ['Steam', 'shortcut', 'lnk', 'entertainment', 17, now - 2 * 86400000],
    ['哔哩哔哩', 'shortcut', 'lnk', 'entertainment', 28, now - 8 * 3600000],
    ['临时截图_1221.png', 'media', 'png', 'inbox', 0, 0],
    ['下载说明.txt', 'document', 'txt', 'inbox', 0, 0],
    ['新快捷方式.lnk', 'shortcut', 'lnk', null, 0, 0],
    ['客户反馈记录.md', 'document', 'md', null, 0, 0],
    ['归档资料', 'folder', '', null, 0, 0],
  ];
  const items = seeds.map((seed, index) => {
    const [name, kind, extension, categoryId, opens, lastOpened] = seed;
    return {
      path: `C:\\Users\\Demo\\Desktop\\${name}${extension ? `.${extension}` : ''}`,
      name, kind, extension, icon: '', categoryId, isShortcut: kind === 'shortcut',
      modifiedAt: now - index * 86400000, size: kind === 'folder' ? 0 : 14500 + index * 12800,
      opens, lastOpened,
    };
  });
  const usage = {};
  items.forEach((item) => { usage[item.path.toLowerCase()] = { opens: item.opens, lastOpened: item.lastOpened }; });
  return {
    items, categories,
    preferences: { showLabels: true, compactMode: false, reduceMotion: false, startWithWindows: false, alwaysOnTop: false, firstRun: false },
    usage, desktopPaths: ['C:\\Users\\Demo\\Desktop', 'C:\\Users\\Public\\Desktop'],
    hiddenCount: 3, scannedAt: now, autostartEnabled: false, version: '0.1.0 · 演示',
  };
}

let demoState = demoSnapshot();

function demoAssign(paths, categoryId) {
  const keys = new Set(paths.map((path) => path.toLowerCase()));
  demoState.items.forEach((item) => {
    if (keys.has(item.path.toLowerCase())) item.categoryId = categoryId;
  });
}

async function mockInvoke(command, args = {}) {
  await delay(command === 'get_snapshot' ? 460 : 120);
  switch (command) {
    case 'get_snapshot':
    case 'refresh_desktop':
      return structuredClone(demoState);
    case 'auto_organize': {
      demoState.items.forEach((item) => {
        if (!item.categoryId || args.force) {
          if (item.kind === 'folder') item.categoryId = 'documents';
          else if (item.kind === 'document') item.categoryId = 'documents';
          else if (item.kind === 'media') item.categoryId = 'creative';
          else if (item.kind === 'app') item.categoryId = 'tools';
          else item.categoryId = 'inbox';
        }
      });
      return structuredClone(demoState);
    }
    case 'assign_item':
      demoAssign([args.path], args.categoryId ?? null);
      return structuredClone(demoState);
    case 'bulk_assign':
      demoAssign(args.paths || [], args.categoryId ?? null);
      return structuredClone(demoState);
    case 'create_category': {
      const category = { id: `custom-${Date.now()}`, name: args.name, color: args.color, emoji: args.emoji, createdAt: Date.now() };
      demoState.categories.push(category);
      return structuredClone(demoState);
    }
    case 'update_category': {
      const category = demoState.categories.find((entry) => entry.id === args.id);
      if (category) Object.assign(category, { name: args.name, color: args.color, emoji: args.emoji });
      return structuredClone(demoState);
    }
    case 'delete_category': {
      demoState.categories = demoState.categories.filter((entry) => entry.id !== args.id);
      demoState.items.forEach((item) => { if (item.categoryId === args.id) item.categoryId = null; });
      return structuredClone(demoState);
    }
    case 'update_preferences':
      demoState.preferences = structuredClone(args.preferences);
      return structuredClone(demoState);
    case 'open_item': {
      const item = demoState.items.find((entry) => entry.path === args.path);
      if (item) { item.opens += 1; item.lastOpened = Date.now(); }
      return null;
    }
    case 'reveal_item':
    case 'open_desktop':
    case 'open_data_dir':
    case 'minimize_window':
    case 'hide_window':
    case 'quit_app':
      return null;
    default:
      throw new Error(`演示模式不支持命令：${command}`);
  }
}

async function invokeApp(command, args = {}) {
  if (isTauri) return hostInvoke(command, args);
  return mockInvoke(command, args);
}

function cacheUI() {
  Object.assign(ui, {
    searchInput: byId('search-input'),
    searchBox: $('.search-box'),
    searchClear: byId('search-clear'),
    main: byId('main-scroll'),
    categoryNav: byId('category-nav'),
    content: byId('content-area'),
    bulkBar: byId('bulk-bar'),
    bulkCount: byId('bulk-count'),
    bulkSelect: byId('bulk-category-select'),
    bulkMove: byId('bulk-move'),
    bulkClear: byId('bulk-clear'),
    contextMenu: byId('context-menu'),
    modalLayer: byId('modal-layer'),
    folderModal: byId('folder-modal'),
    settingsModal: byId('settings-modal'),
    confirmModal: byId('confirm-modal'),
    folderForm: byId('folder-form'),
    folderId: byId('folder-id'),
    folderName: byId('folder-name'),
    emojiOptions: byId('emoji-options'),
    colorOptions: byId('color-options'),
    folderPreview: byId('folder-live-preview'),
    toastStack: byId('toast-stack'),
  });
}

function getCategory(id) {
  return state.snapshot?.categories.find((category) => category.id === id) || null;
}

function getItem(path) {
  return state.snapshot?.items.find((item) => item.path === path) || null;
}

function recentItems() {
  return (state.snapshot?.items || [])
    .filter((item) => item.lastOpened > 0 || item.opens > 0)
    .sort((left, right) => (right.lastOpened - left.lastOpened) || (right.opens - left.opens));
}

function unassignedItems() {
  return (state.snapshot?.items || []).filter((item) => !item.categoryId);
}

function itemsForCategory(categoryId) {
  return (state.snapshot?.items || []).filter((item) => item.categoryId === categoryId);
}

function currentBaseItems() {
  if (!state.snapshot) return [];
  if (state.query) return state.snapshot.items;
  if (state.view === 'recent') return recentItems();
  if (state.view === 'unassigned') return unassignedItems();
  if (state.view === 'category') return itemsForCategory(state.categoryId);
  return state.snapshot.items;
}

function searchItems(items) {
  const query = state.query.trim().toLocaleLowerCase('zh-CN');
  if (!query) return items;
  return items.filter((item) => `${item.name} ${item.path} ${item.extension} ${KIND_LABELS[item.kind] || ''}`.toLocaleLowerCase('zh-CN').includes(query));
}

function render() {
  if (!state.snapshot) return;
  applyPreferenceClasses(state.snapshot.preferences);
  renderNav();
  renderStats();
  renderHero();
  renderContent();
  renderBulkBar();
  renderSearchState();
  byId('version-label').textContent = `IconNest ${state.snapshot.version}${state.demo ? ' · 浏览器演示' : ''}`;
}

function applyPreferenceClasses(preferences) {
  document.body.classList.toggle('compact-mode', Boolean(preferences.compactMode));
  document.body.classList.toggle('hide-labels', !preferences.showLabels);
  document.body.classList.toggle('reduce-motion', Boolean(preferences.reduceMotion));
}

function renderNav() {
  const snapshot = state.snapshot;
  if (!snapshot) return;
  const noSelection = Boolean(state.query);
  $$('.nav-item[data-view="all"], .nav-item[data-view="recent"], .nav-item[data-view="unassigned"]').forEach((button) => {
    button.classList.toggle('active', !noSelection && state.view === button.dataset.view);
  });

  const counts = new Map(snapshot.categories.map((category) => [category.id, itemsForCategory(category.id).length]));
  ui.categoryNav.innerHTML = snapshot.categories.map((category) => `
    <button class="nav-item${!noSelection && state.view === 'category' && state.categoryId === category.id ? ' active' : ''}"
      type="button" data-view="category" data-category-id="${escapeHTML(category.id)}"
      data-drop-category="${escapeHTML(category.id)}" style="--accent:${escapeHTML(category.color)}"
      title="${escapeHTML(category.name)}">
      <span class="nav-icon">${escapeHTML(category.emoji)}</span>
      <span>${escapeHTML(category.name)}</span>
      <span class="nav-count">${formatCount(counts.get(category.id) || 0)}</span>
    </button>`).join('');

  const allCount = snapshot.items.length;
  const recentCount = recentItems().length;
  const unassignedCount = unassignedItems().length;
  byId('all-count').textContent = formatCount(allCount);
  byId('recent-count').textContent = formatCount(recentCount);
  const unassignedNode = byId('unassigned-count');
  unassignedNode.textContent = formatCount(unassignedCount);
  unassignedNode.dataset.count = String(unassignedCount);
}

function renderStats() {
  const snapshot = state.snapshot;
  if (!snapshot) return;
  const assigned = snapshot.items.filter((item) => item.categoryId).length;
  const percent = snapshot.items.length ? Math.round((assigned / snapshot.items.length) * 100) : 0;
  byId('stat-items').textContent = formatCount(snapshot.items.length);
  byId('stat-folders').textContent = formatCount(snapshot.categories.length);
  byId('stat-saved').textContent = formatCount(assigned);
  byId('tidy-percent').textContent = `${percent}%`;
  byId('tidy-bar').style.width = `${percent}%`;
  const hidden = snapshot.hiddenCount ? ` · 已忽略 ${snapshot.hiddenCount} 个系统项` : '';
  byId('tidy-note').textContent = percent === 100
    ? `桌面图标已全部归位${hidden}`
    : `还有 ${snapshot.items.length - assigned} 个图标等待归位${hidden}`;
}

function renderHero() {
  if (!state.snapshot) return;
  const title = byId('hero-title');
  const subtitle = byId('hero-subtitle');
  const eyebrow = byId('eyebrow-text');
  const organizeLabel = $('#smart-organize span');
  const category = state.view === 'category' ? getCategory(state.categoryId) : null;

  if (state.query) {
    eyebrow.textContent = 'SEARCH DESKTOP';
    title.innerHTML = `搜索桌面，<span>结果即刻出现。</span>`;
    subtitle.textContent = `正在搜索“${state.query.trim()}”，支持匹配名称、类型与路径。`;
    organizeLabel.textContent = '智能整理';
    return;
  }
  if (category) {
    eyebrow.textContent = 'SMART FOLDER';
    title.innerHTML = `${escapeHTML(category.emoji)} ${escapeHTML(category.name)}，<span>都在这里。</span>`;
    const categoryItems = itemsForCategory(category.id);
    const recent = categoryItems.filter((item) => item.lastOpened > 0).length;
    subtitle.textContent = `${categoryItems.length} 个图标已归入此文件夹${recent ? `，其中 ${recent} 个最近使用过` : ''}。这里只做虚拟归类，不会移动真实文件。`;
    organizeLabel.textContent = '重新智能归类';
    return;
  }
  if (state.view === 'recent') {
    eyebrow.textContent = 'PICK UP WHERE YOU LEFT OFF';
    title.innerHTML = `最近使用，<span>继续手头的事。</span>`;
    subtitle.textContent = '按打开时间排列最近用过的应用与文件，常用入口始终就在手边。';
    organizeLabel.textContent = '智能整理';
    return;
  }
  if (state.view === 'unassigned') {
    const count = unassignedItems().length;
    eyebrow.textContent = 'INBOX · NEEDS ATTENTION';
    title.innerHTML = count ? `还有 ${count} 个图标，<span>没有归位。</span>` : `桌面清爽，<span>一切井然有序。</span>`;
    subtitle.textContent = count ? '可以拖动图标到左侧智能文件夹，或者勾选多个后批量归位。' : '当前所有桌面图标都已有归属。新的图标会先进入这里等待整理。';
    organizeLabel.textContent = '一键归位';
    return;
  }

  eyebrow.textContent = 'YOUR DESKTOP, BEAUTIFULLY ORGANIZED';
  title.innerHTML = `桌面很乱，<span>找东西不该很难。</span>`;
  subtitle.textContent = `已读取 ${state.snapshot.items.length} 个桌面图标。双击打开；拖动归类；按 Ctrl K 随时搜索。`;
  organizeLabel.textContent = '智能整理';
}

function sectionHeading(kicker, title, subtitle = '', actions = '') {
  return `<section class="section-heading">
    <div><span class="section-kicker">${escapeHTML(kicker)}</span><h2>${escapeHTML(title)}</h2>${subtitle ? `<p>${escapeHTML(subtitle)}</p>` : ''}</div>
    ${actions ? `<div class="section-actions">${actions}</div>` : ''}
  </section>`;
}

function renderContent() {
  if (!state.snapshot) return;
  if (state.loading) {
    ui.content.innerHTML = `${sectionHeading('SMART GROUPS', '智能文件夹')}
      <div class="folder-grid skeleton-grid"><div class="skeleton-card"></div><div class="skeleton-card"></div><div class="skeleton-card"></div><div class="skeleton-card"></div></div>`;
    return;
  }

  if (state.query) {
    const results = searchItems(state.snapshot.items);
    const actions = results.length ? selectAllButton(results) : '';
    ui.content.innerHTML = `${sectionHeading('SEARCH RESULTS', `${results.length} 个匹配结果`, `搜索“${state.query.trim()}”`, actions)}
      ${results.length ? renderItemGrid(results) : renderEmptyState('search')}`;
    return;
  }

  if (state.view === 'category') {
    const category = getCategory(state.categoryId);
    if (!category) {
      state.view = 'all';
      state.categoryId = null;
      renderContent();
      return;
    }
    const items = itemsForCategory(category.id);
    const actions = items.length ? `${selectAllButton(items)}<button class="text-button" type="button" data-edit-category="${escapeHTML(category.id)}">${ICONS.edit}编辑文件夹</button>` : '';
    ui.content.innerHTML = `
      <div class="category-detail-head" style="--accent:${escapeHTML(category.color)}">
        <span class="category-detail-icon">${escapeHTML(category.emoji)}</span>
        <div class="category-detail-copy"><strong>${escapeHTML(category.name)}</strong><small>${items.length} 个图标 · 虚拟归类，不移动原文件</small></div>
        <span class="insight-chip"><i></i>${items.filter((item) => item.opens > 0).length} 个曾使用</span>
        <div class="section-actions">${actions}</div>
      </div>
      ${items.length ? renderItemGrid(items) : renderEmptyState('category', category)}
      ${renderDropInstruction(items.length)}`;
    return;
  }

  if (state.view === 'recent' || state.view === 'unassigned') {
    const items = currentBaseItems();
    const title = state.view === 'recent' ? '最近使用' : '尚未归类';
    const kicker = state.view === 'recent' ? 'RECENTLY OPENED' : 'UNSORTED INBOX';
    const subtitle = state.view === 'recent' ? '按最近打开时间排列' : '拖动或勾选后放入智能文件夹';
    const actions = items.length ? `${selectAllButton(items)}${state.view === 'unassigned' ? `<button class="text-button" type="button" data-empty-action="auto">${ICONS.star}一键归位</button>` : ''}` : '';
    ui.content.innerHTML = `${sectionHeading(kicker, title, subtitle, actions)}
      ${items.length ? renderItemGrid(items) : renderEmptyState(state.view)}`;
    return;
  }

  const allItems = state.snapshot.items;
  const folderActions = `<button class="text-button" type="button" data-empty-action="new-folder">${ICONS.folder}新建文件夹</button>`;
  const itemActions = allItems.length ? selectAllButton(allItems) : '';
  ui.content.innerHTML = `
    ${sectionHeading('SMART GROUPS', '智能文件夹', `${state.snapshot.categories.length} 个分类 · 拖动图标即可归位`, folderActions)}
    ${renderFolderGrid()}
    ${sectionHeading('ALL DESKTOP ICONS', '全部图标', `共 ${allItems.length} 个桌面入口`, itemActions)}
    ${allItems.length ? renderItemGrid(allItems) : renderEmptyState('all')}`;
}

function selectAllButton(items) {
  const allSelected = items.length > 0 && items.every((item) => state.selected.has(item.path));
  return `<button class="text-button" type="button" data-action="select-all" data-scope="${escapeHTML(state.query ? 'search' : state.view)}">
    ${ICONS.select}${allSelected ? '取消全选' : '全选'}</button>`;
}

function renderFolderGrid() {
  if (!state.snapshot.categories.length) {
    return renderEmptyState('folders');
  }
  return `<div class="folder-grid">${state.snapshot.categories.map(renderFolderCard).join('')}</div>`;
}

function renderFolderCard(category) {
  const items = itemsForCategory(category.id);
  const preview = items.slice(0, 6);
  const icons = preview.map((item) => `<img class="folder-mini-icon" src="${escapeHTML(item.icon || makeFallbackIcon(item, 28))}" alt="" draggable="false">`).join('');
  const empty = preview.length ? '' : `<span class="folder-empty-emoji">${escapeHTML(category.emoji)}</span>`;
  return `<article class="folder-card-wrap" tabindex="0" role="button" data-open-category="${escapeHTML(category.id)}"
      data-drop-category="${escapeHTML(category.id)}" style="--accent:${escapeHTML(category.color)}" aria-label="打开${escapeHTML(category.name)}">
    <div class="folder-card">
      <span class="folder-badge" data-count="${items.length}">${formatCount(items.length)}</span>
      <div class="folder-glass">
        ${empty}<div class="folder-mini-grid">${icons}</div>
      </div>
      <div class="folder-meta">
        <span class="folder-emoji">${escapeHTML(category.emoji)}</span>
        <strong>${escapeHTML(category.name)}</strong>
        <small>${formatCount(items.length)} 项</small>
        <button class="folder-more" type="button" data-category-menu="${escapeHTML(category.id)}" title="文件夹操作" aria-label="文件夹操作">
          <svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
        </button>
      </div>
    </div>
  </article>`;
}

function renderItemGrid(items) {
  const visible = items.slice(0, state.visibleLimit);
  const remaining = items.length - visible.length;
  return `<div class="item-grid">${visible.map(renderItem).join('')}</div>
    ${remaining > 0 ? `<div class="load-more-wrap"><button class="secondary-button small" type="button" data-load-more>显示更多 · 还有 ${formatCount(remaining)} 个</button></div>` : ''}`;
}

function renderItem(item) {
  const selected = state.selected.has(item.path);
  const focused = state.focusedPath === item.path;
  const category = item.categoryId ? getCategory(item.categoryId) : null;
  const title = `${item.name} · ${KIND_LABELS[item.kind] || '文件'}${category ? ` · ${category.name}` : ' · 尚未归类'}`;
  return `<div class="desktop-item${selected ? ' selected' : ''}${focused ? ' is-focused' : ''}"
      role="button" tabindex="0" draggable="true" data-item-path="${escapeHTML(item.path)}"
      title="${escapeHTML(title)}" aria-label="${escapeHTML(title)}">
    <button class="item-check" type="button" data-select-path="${escapeHTML(item.path)}" title="${selected ? '取消选择' : '选择此项'}" aria-label="${selected ? '取消选择' : '选择此项'}">${ICONS.check}</button>
    ${item.opens ? `<span class="item-opens">${item.opens} 次</span>` : ''}
    <span class="item-icon-shell">
      ${item.icon
        ? `<img class="item-icon" src="${escapeHTML(item.icon)}" alt="" draggable="false">`
        : `<span class="item-fallback" style="color:${escapeHTML(FALLBACK_COLORS[item.kind]?.[0] || '#c5d1e5')}">${fallbackGlyph(item)}</span>`}
    </span>
    <span class="item-name">${escapeHTML(item.name)}</span>
  </div>`;
}

function fallbackGlyph(item) {
  if (item.kind === 'folder') return `<svg viewBox="0 0 24 24"><path d="M3.5 6.5h6l2-2h9v15h-17z"/><path d="M3.5 9h17"/></svg>`;
  if (item.kind === 'document') return `<svg viewBox="0 0 24 24"><path d="M6 3.5h8l4 4v13H6z"/><path d="M14 3.5v4h4M9 12h6M9 15.5h6"/></svg>`;
  if (item.kind === 'media') return `<svg viewBox="0 0 24 24"><rect x="3.5" y="5.5" width="17" height="13" rx="3"/><path d="m10 9 5 3-5 3z"/></svg>`;
  if (item.kind === 'shortcut') return `<svg viewBox="0 0 24 24"><path d="M9 6H5v14h14v-4"/><path d="M13 5h6v6M19 5l-8 8"/></svg>`;
  return `<svg viewBox="0 0 24 24"><rect x="5" y="3.5" width="14" height="17" rx="3"/><circle cx="12" cy="10" r="3"/><path d="M9 17h6"/></svg>`;
}

function renderEmptyState(type, category = null) {
  const presets = {
    search: ['没有找到匹配项', '换一个关键词，或清空搜索查看全部桌面图标。', `<button class="ghost-button small" data-empty-action="clear-search">清空搜索</button>`],
    recent: ['还没有使用记录', '从“全部图标”里双击打开一个应用，它会自动出现在这里。', `<button class="primary-button small" data-empty-action="show-all">浏览全部图标</button>`],
    unassigned: ['所有图标都已归位', '桌面状态很清爽。新放到桌面的文件会在这里等待归类。', `<button class="ghost-button small" data-empty-action="show-all">查看全部图标</button>`],
    category: ['这个文件夹还是空的', '把图标拖到左侧同名文件夹，或浏览全部图标后勾选归位。', `<button class="primary-button small" data-empty-action="show-all">浏览全部图标</button>`],
    all: ['桌面现在很干净', '没有发现可管理的桌面图标。刷新后再看看。', `<button class="primary-button small" data-empty-action="refresh">刷新桌面</button>`],
    folders: ['创建第一个智能文件夹', '按你的工作方式自由分类，图标只会虚拟归位，不会移动原文件。', `<button class="primary-button small" data-empty-action="new-folder">新建文件夹</button>`],
  };
  const [title, message, action] = presets[type] || presets.all;
  const accent = category ? `style="--accent:${escapeHTML(category.color)}"` : '';
  return `<div class="empty-state" ${accent}>
    <div class="empty-visual"><span class="empty-folder"></span><span class="empty-orb"></span></div>
    <h3>${escapeHTML(title)}</h3><p>${escapeHTML(message)}</p>${action}
  </div>`;
}

function renderDropInstruction(itemCount) {
  if (!itemCount) return '';
  return `<div class="drop-hint" style="margin-top:14px;color:rgba(211,221,240,.33);font-size:8px;text-align:center;opacity:.65">
    提示：勾选多个图标后，拖动其中任意一个，即可批量放入另一个智能文件夹。
  </div>`;
}
function errorText(error) {
  if (typeof error === 'string') return error;
  return error?.message || '操作没有完成，请稍后重试。';
}

function showToast(message, type = 'success', duration = 2800) {
  if (!ui.toastStack) return;
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  ui.toastStack.appendChild(toast);
  window.setTimeout(() => {
    toast.classList.add('leaving');
    window.setTimeout(() => toast.remove(), 220);
  }, duration);
}

function setBusy(button, busy) {
  if (!button) return;
  button.disabled = busy;
  button.classList.toggle('is-busy', busy);
  button.setAttribute('aria-busy', String(busy));
}

function renderContentError(message) {
  if (!ui.content) return;
  ui.content.innerHTML = `<div class="empty-state">
    <div class="empty-visual"><span class="empty-folder"></span><span class="empty-orb"></span></div>
    <h3>暂时读不到桌面图标</h3>
    <p>${escapeHTML(message)}</p>
    <button class="primary-button small" type="button" data-empty-action="retry">重新读取</button>
  </div>`;
}

function syncBulkOptions() {
  if (!ui.bulkSelect) return;
  const categories = state.snapshot?.categories || [];
  const previous = ui.bulkSelect.value;
  const signature = categories.map((category) => `${category.id}:${category.name}`).join('|');
  if (ui.bulkSelect.dataset.signature === signature) return;
  ui.bulkSelect.dataset.signature = signature;
  ui.bulkSelect.innerHTML = `<option value="">选择目标文件夹</option>${categories.map((category) => (
    `<option value="${escapeHTML(category.id)}">${escapeHTML(category.emoji)} ${escapeHTML(category.name)}</option>`
  )).join('')}<option value="__unassigned">移出智能文件夹</option>`;
  if (categories.some((category) => category.id === previous) || previous === '__unassigned') {
    ui.bulkSelect.value = previous;
  }
}

function renderBulkBar() {
  if (!ui.bulkBar) return;
  syncBulkOptions();
  const count = state.selected.size;
  ui.bulkBar.hidden = count === 0;
  ui.bulkCount.textContent = `已选择 ${formatCount(count)} 个图标`;
  setBusy(ui.bulkMove, false);
}

function renderSearchState() {
  if (!ui.searchBox || !ui.searchClear) return;
  const hasValue = Boolean(state.query);
  ui.searchBox.classList.toggle('has-value', hasValue);
  ui.searchClear.hidden = !hasValue;
}

function applySnapshot(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.items) || !Array.isArray(snapshot.categories)) {
    throw new Error('桌面数据格式不正确');
  }
  state.snapshot = snapshot;
  state.loading = false;
  const knownPaths = new Set(snapshot.items.map((item) => item.path));
  state.selected.forEach((path) => {
    if (!knownPaths.has(path)) state.selected.delete(path);
  });
  if (state.focusedPath && !knownPaths.has(state.focusedPath)) state.focusedPath = null;
  if (state.view === 'category' && !getCategory(state.categoryId)) {
    state.view = 'all';
    state.categoryId = null;
  }
  render();
}

async function loadSnapshot(command = 'get_snapshot', options = {}) {
  const { initial = false, announce = false } = options;
  if (initial || !state.snapshot) state.loading = true;
  try {
    const snapshot = await invokeApp(command);
    applySnapshot(snapshot);
    if (announce) {
      const hidden = snapshot.hiddenCount ? `，已忽略 ${snapshot.hiddenCount} 个系统项` : '';
      showToast(`扫描完成：找到 ${snapshot.items.length} 个桌面入口${hidden}`, 'success', 3200);
    }
    return snapshot;
  } catch (error) {
    state.loading = false;
    if (state.snapshot) {
      render();
      showToast(errorText(error), 'error', 4200);
    } else {
      renderContentError(errorText(error));
      byId('version-label').textContent = 'IconNest · 读取失败';
      showToast(errorText(error), 'error', 4600);
    }
    return null;
  }
}

async function refreshDesktop() {
  const quick = byId('quick-refresh');
  setBusy(quick, true);
  setBusy(byId('scan-button'), true);
  document.body.classList.add('is-scanning');
  showToast('正在重新扫描桌面图标…', 'info', 1500);
  try {
    await loadSnapshot('refresh_desktop', { announce: true });
  } finally {
    setBusy(quick, false);
    setBusy(byId('scan-button'), false);
    document.body.classList.remove('is-scanning');
  }
}

async function autoOrganize(force = false) {
  if (force) {
    const accepted = await askConfirm({
      title: '重新智能归类？',
      message: '这会重新评估所有已归类图标，包括你手动调整过的分类。虚拟文件夹配置会保留。',
      acceptLabel: '重新整理',
    });
    if (!accepted) return;
  }
  const button = byId('smart-organize');
  setBusy(button, true);
  try {
    const snapshot = await invokeApp('auto_organize', { force });
    applySnapshot(snapshot);
    const assigned = snapshot.items.filter((item) => item.categoryId).length;
    showToast(`智能整理完成：${assigned} 个图标已归位`, 'success', 3000);
  } catch (error) {
    showToast(errorText(error), 'error', 4200);
  } finally {
    setBusy(button, false);
  }
}

function navigate(view, categoryId = null) {
  state.view = view;
  state.categoryId = view === 'category' ? categoryId : null;
  state.query = '';
  state.focusedPath = null;
  state.visibleLimit = 48;
  ui.searchInput.value = '';
  closeContextMenu();
  render();
  ui.main.scrollTo({ top: 0, behavior: state.snapshot?.preferences.reduceMotion ? 'auto' : 'smooth' });
}

function visibleCurrentItems() {
  if (!state.snapshot) return [];
  return state.query ? searchItems(state.snapshot.items) : currentBaseItems();
}

function toggleSelection(path) {
  if (state.selected.has(path)) state.selected.delete(path);
  else state.selected.add(path);
  syncSelectionUI();
  renderBulkBar();
}

function syncSelectionUI() {
  $$('.desktop-item[data-item-path]').forEach((node) => {
    const selected = state.selected.has(node.dataset.itemPath);
    node.classList.toggle('selected', selected);
    const button = $('.item-check', node);
    if (button) {
      button.title = selected ? '取消选择' : '选择此项';
      button.setAttribute('aria-label', selected ? '取消选择' : '选择此项');
    }
  });
}

function selectAllVisible() {
  const items = visibleCurrentItems();
  const allSelected = items.length > 0 && items.every((item) => state.selected.has(item.path));
  items.forEach((item) => {
    if (allSelected) state.selected.delete(item.path);
    else state.selected.add(item.path);
  });
  renderContent();
  renderBulkBar();
}

async function movePathsToCategory(paths, categoryId, successMessage = '') {
  const uniquePaths = Array.from(new Set(paths.filter(Boolean)));
  if (!uniquePaths.length) return;
  if (!categoryId) {
    showToast('请先选择一个目标智能文件夹', 'info', 2400);
    return;
  }
  const targetId = categoryId === '__unassigned' ? null : categoryId;
  try {
    const snapshot = await invokeApp('bulk_assign', { paths: uniquePaths, categoryId: targetId });
    const removed = new Set(uniquePaths);
    state.selected.forEach((path) => { if (removed.has(path)) state.selected.delete(path); });
    applySnapshot(snapshot);
    showToast(successMessage || `已移动 ${uniquePaths.length} 个图标`, 'success', 2600);
  } catch (error) {
    showToast(errorText(error), 'error', 4200);
  }
}

async function openItem(path) {
  const item = getItem(path);
  if (!item) return;
  try {
    await invokeApp('open_item', { path });
    await loadSnapshot('get_snapshot');
    state.focusedPath = path;
    if (state.view === 'recent') render();
    showToast(`已打开 ${item.name}`, 'success', 1700);
  } catch (error) {
    showToast(errorText(error), 'error', 4200);
  }
}

async function revealItem(path) {
  try {
    await invokeApp('reveal_item', { path });
  } catch (error) {
    showToast(errorText(error), 'error', 4200);
  }
}
function closeContextMenu() {
  if (!ui.contextMenu) return;
  ui.contextMenu.hidden = true;
  ui.contextMenu.innerHTML = '';
  state.menuContext = null;
}

function positionContextMenu(x, y) {
  const menu = ui.contextMenu;
  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  const left = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - rect.width - 8));
  const top = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - rect.height - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function showItemContext(path, x, y) {
  const item = getItem(path);
  if (!item) return;
  state.menuContext = { type: 'item', path };
  const category = item.categoryId ? getCategory(item.categoryId) : null;
  const assignments = state.snapshot.categories.map((entry) => `
    <button type="button" data-menu-action="assign" data-category-id="${escapeHTML(entry.id)}">
      <span class="menu-color-dot" style="--dot:${escapeHTML(entry.color)}"></span>
      <span>${escapeHTML(entry.emoji)} ${escapeHTML(entry.name)}</span>
      ${entry.id === item.categoryId ? '<span class="menu-shortcut">当前</span>' : ''}
    </button>`).join('');
  ui.contextMenu.innerHTML = `
    <div class="menu-label">${escapeHTML(item.name)}</div>
    <button type="button" data-menu-action="open">${ICONS.open}<span>打开</span><span class="menu-shortcut">Enter</span></button>
    <button type="button" data-menu-action="reveal">${ICONS.reveal}<span>在资源管理器中定位</span></button>
    <button type="button" data-menu-action="select">${ICONS.select}<span>${state.selected.has(path) ? '取消选择' : '选择此图标'}</span></button>
    <div class="menu-separator"></div>
    <div class="menu-label">移动到智能文件夹</div>
    ${assignments}
    ${category ? `<button type="button" data-menu-action="assign" data-category-id="__unassigned">${ICONS.unassign}<span>移出当前文件夹</span></button>` : ''}
    ${category ? `<div class="menu-separator"></div><button type="button" data-menu-action="edit-category" data-category-id="${escapeHTML(category.id)}">${ICONS.edit}<span>编辑“${escapeHTML(category.name)}”</span></button>` : ''}`;
  positionContextMenu(x, y);
}

function showCategoryContext(categoryId, x, y) {
  const category = getCategory(categoryId);
  if (!category) return;
  state.menuContext = { type: 'category', categoryId };
  ui.contextMenu.innerHTML = `
    <div class="menu-label">${escapeHTML(category.emoji)} ${escapeHTML(category.name)}</div>
    <button type="button" data-menu-action="open-category">${ICONS.folder}<span>打开智能文件夹</span></button>
    <button type="button" data-menu-action="edit-category">${ICONS.edit}<span>编辑文件夹</span></button>
    <div class="menu-separator"></div>
    <button type="button" class="danger" data-menu-action="delete-category">${ICONS.trash}<span>删除文件夹</span></button>`;
  positionContextMenu(x, y);
}

function setChoice(container, attribute, value) {
  $$(`button[${attribute}]`, container).forEach((button) => {
    button.classList.toggle('selected', button.getAttribute(attribute) === value);
  });
}

function selectedChoice(container, attribute, fallback) {
  return $(`button[${attribute}].selected`, container)?.getAttribute(attribute) || fallback;
}

function updateFolderPreview() {
  if (!ui.folderPreview) return;
  const emoji = selectedChoice(ui.emojiOptions, 'data-emoji', '📁');
  const color = selectedChoice(ui.colorOptions, 'data-color', '#6F9CFF');
  const name = ui.folderName.value.trim() || '新文件夹';
  ui.folderPreview.style.setProperty('--accent', color);
  ui.folderPreview.innerHTML = `<i>${escapeHTML(emoji)}</i><b>${escapeHTML(name)}</b>`;
}

function openFolderEditor(categoryId = null) {
  const category = categoryId ? getCategory(categoryId) : null;
  if (categoryId && !category) return;
  if (!category && state.snapshot.categories.length >= 24) {
    showToast('智能文件夹最多创建 24 个', 'info', 2600);
    return;
  }
  closeContextMenu();
  state.editingCategoryId = category?.id || null;
  ui.folderId.value = category?.id || '';
  ui.folderName.value = category?.name || '';
  byId('folder-modal-title').textContent = category ? '编辑智能文件夹' : '新建智能文件夹';
  byId('folder-submit-label').textContent = category ? '保存修改' : '创建文件夹';
  byId('delete-folder-button').hidden = !category;
  setChoice(ui.emojiOptions, 'data-emoji', category?.emoji || '📁');
  setChoice(ui.colorOptions, 'data-color', category?.color || '#6F9CFF');
  updateFolderPreview();
  openModal(ui.folderModal);
  window.setTimeout(() => {
    ui.folderName.focus();
    ui.folderName.select();
  }, 80);
}

async function submitFolderEditor(event) {
  event.preventDefault();
  const name = ui.folderName.value.trim();
  if (!name) {
    showToast('请给智能文件夹起个名字', 'info', 2400);
    ui.folderName.focus();
    return;
  }
  const color = selectedChoice(ui.colorOptions, 'data-color', '#6F9CFF');
  const emoji = selectedChoice(ui.emojiOptions, 'data-emoji', '📁');
  const submit = $('button[type="submit"]', ui.folderForm);
  setBusy(submit, true);
  try {
    if (state.editingCategoryId) {
      const snapshot = await invokeApp('update_category', { id: state.editingCategoryId, name, color, emoji });
      applySnapshot(snapshot);
      closeModal();
      showToast(`“${name}”已更新`, 'success', 2300);
    } else {
      const oldIds = new Set(state.snapshot.categories.map((category) => category.id));
      const snapshot = await invokeApp('create_category', { name, color, emoji });
      const created = snapshot.categories.find((category) => !oldIds.has(category.id));
      applySnapshot(snapshot);
      closeModal();
      if (created) navigate('category', created.id);
      showToast(`“${name}”已创建`, 'success', 2300);
    }
  } catch (error) {
    showToast(errorText(error), 'error', 4200);
  } finally {
    setBusy(submit, false);
  }
}

async function deleteCurrentCategory() {
  const category = getCategory(state.editingCategoryId);
  if (!category) return;
  const accepted = await askConfirm({
    title: `删除“${category.name}”？`,
    message: '文件夹中的图标不会被删除，只会回到“尚未归类”，你可以随时重新归类。',
    acceptLabel: '删除文件夹',
  });
  if (!accepted) return;
  try {
    const snapshot = await invokeApp('delete_category', { id: category.id });
    applySnapshot(snapshot);
    state.view = 'all';
    state.categoryId = null;
    closeModal();
    render();
    showToast(`“${category.name}”已删除`, 'success', 2500);
  } catch (error) {
    showToast(errorText(error), 'error', 4200);
  }
}

function askConfirm({ title, message, acceptLabel = '确认' }) {
  if (state.confirmResolver) {
    state.confirmResolver(false);
    state.confirmResolver = null;
  }
  byId('confirm-title').textContent = title;
  byId('confirm-message').textContent = message;
  byId('confirm-accept').textContent = acceptLabel;
  openModal(ui.confirmModal);
  window.setTimeout(() => byId('confirm-accept').focus(), 60);
  return new Promise((resolve) => {
    state.confirmResolver = resolve;
  });
}

function resolveConfirm(accepted) {
  const resolver = state.confirmResolver;
  state.confirmResolver = null;
  closeModal();
  resolver?.(accepted);
}

function clearDropTargets(except = null) {
  $$('.drag-over').forEach((node) => {
    if (node !== except) node.classList.remove('drag-over');
  });
}

function handleDragStart(event) {
  const item = event.target.closest('.desktop-item[data-item-path]');
  if (!item || event.target.closest('.item-check')) return;
  const path = item.dataset.itemPath;
  const paths = state.selected.has(path) && state.selected.size > 1
    ? Array.from(state.selected)
    : [path];
  state.draggingPaths = paths;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', paths.join('\n'));
  event.dataTransfer.setData('application/x-iconnest-paths', JSON.stringify(paths));
  document.body.classList.add('is-dragging');
  $$('.desktop-item[data-item-path]').forEach((node) => {
    if (paths.includes(node.dataset.itemPath)) node.classList.add('dragging');
  });
}

function handleDragOver(event) {
  if (!state.draggingPaths.length) return;
  const zone = event.target.closest('[data-drop-category]');
  if (!zone) return;
  event.preventDefault();
  event.stopPropagation();
  event.dataTransfer.dropEffect = 'move';
  clearDropTargets(zone);
  zone.classList.add('drag-over');
}

function handleDragLeave(event) {
  const zone = event.target.closest('[data-drop-category]');
  if (!zone || (event.relatedTarget && zone.contains(event.relatedTarget))) return;
  zone.classList.remove('drag-over');
}

async function handleDrop(event) {
  const zone = event.target.closest('[data-drop-category]');
  if (!zone) return;
  event.preventDefault();
  event.stopPropagation();
  let paths = state.draggingPaths;
  if (!paths.length) {
    try {
      paths = JSON.parse(event.dataTransfer.getData('application/x-iconnest-paths') || '[]');
    } catch {
      paths = event.dataTransfer.getData('text/plain').split(/\r?\n/).filter(Boolean);
    }
  }
  const category = getCategory(zone.dataset.dropCategory);
  clearDropTargets();
  handleDragEnd();
  if (category && paths.length) {
    await movePathsToCategory(paths, category.id, `已放入“${category.name}”`);
  }
}

function handleDragEnd() {
  state.draggingPaths = [];
  clearDropTargets();
  document.body.classList.remove('is-dragging');
  $$('.desktop-item.dragging').forEach((node) => node.classList.remove('dragging'));
}

function handleKeyboardNavigation(event) {
  const item = event.target.closest('.desktop-item[data-item-path]');
  const card = event.target.closest('[data-open-category]');
  if (item) {
    const path = item.dataset.itemPath;
    if (event.key === 'Enter') {
      event.preventDefault();
      openItem(path);
    } else if (event.key === ' ') {
      event.preventDefault();
      toggleSelection(path);
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const items = $$('.desktop-item[data-item-path]', ui.content);
      const index = items.indexOf(item);
      const grid = item.closest('.item-grid');
      const columns = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').length);
      const offset = event.key === 'ArrowLeft' ? -1
        : event.key === 'ArrowRight' ? 1
          : event.key === 'ArrowUp' ? -columns : columns;
      const target = items[Math.max(0, Math.min(items.length - 1, index + offset))];
      if (target) {
        item.classList.remove('is-focused');
        target.classList.add('is-focused');
        state.focusedPath = target.dataset.itemPath;
        target.focus();
      }
    }
  } else if (card && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    navigate('category', card.dataset.openCategory);
  }
}
function openModal(modal) {
  [ui.folderModal, ui.settingsModal, ui.confirmModal].forEach((node) => { node.hidden = node !== modal; });
  ui.modalLayer.hidden = false;
}

function closeModal() {
  const resolver = state.confirmResolver;
  const wasConfirm = ui.confirmModal && !ui.confirmModal.hidden;
  state.confirmResolver = null;
  ui.modalLayer.hidden = true;
  [ui.folderModal, ui.settingsModal, ui.confirmModal].forEach((node) => { node.hidden = true; });
  if (wasConfirm && resolver) resolver(false);
}

function openSettings() {
  const preferences = state.snapshot?.preferences;
  if (!preferences) return;
  byId('pref-show-labels').checked = preferences.showLabels;
  byId('pref-compact').checked = preferences.compactMode;
  byId('pref-on-top').checked = preferences.alwaysOnTop;
  byId('pref-autostart').checked = preferences.startWithWindows || Boolean(state.snapshot.autostartEnabled);
  byId('pref-reduce-motion').checked = preferences.reduceMotion;
  openModal(ui.settingsModal);
}

async function saveSettings() {
  if (!state.snapshot) return;
  const button = byId('save-settings');
  const preferences = {
    ...state.snapshot.preferences,
    showLabels: byId('pref-show-labels').checked,
    compactMode: byId('pref-compact').checked,
    alwaysOnTop: byId('pref-on-top').checked,
    startWithWindows: byId('pref-autostart').checked,
    reduceMotion: byId('pref-reduce-motion').checked,
  };
  setBusy(button, true);
  try {
    const snapshot = await invokeApp('update_preferences', { preferences });
    applySnapshot(snapshot);
    closeModal();
    showToast('偏好设置已保存', 'success', 2300);
  } catch (error) {
    showToast(errorText(error), 'error', 4400);
  } finally {
    setBusy(button, false);
  }
}

async function assignSingleItem(path, categoryId) {
  try {
    const snapshot = await invokeApp('assign_item', { path, categoryId: categoryId || null });
    applySnapshot(snapshot);
    const category = categoryId ? getCategory(categoryId) : null;
    showToast(category ? `已放入“${category.name}”` : '已移出智能文件夹', 'success', 2300);
  } catch (error) {
    showToast(errorText(error), 'error', 4200);
  }
}

function handleContentClick(event) {
  const selectButton = event.target.closest('[data-select-path]');
  if (selectButton) {
    event.preventDefault();
    event.stopPropagation();
    toggleSelection(selectButton.dataset.selectPath);
    return;
  }

  const folderMenu = event.target.closest('[data-category-menu]');
  if (folderMenu) {
    event.preventDefault();
    event.stopPropagation();
    const rect = folderMenu.getBoundingClientRect();
    showCategoryContext(folderMenu.dataset.categoryMenu, rect.right - 4, rect.bottom + 5);
    return;
  }

  const editCategory = event.target.closest('[data-edit-category]');
  if (editCategory) {
    event.preventDefault();
    event.stopPropagation();
    openFolderEditor(editCategory.dataset.editCategory);
    return;
  }

  const selectAll = event.target.closest('[data-action="select-all"]');
  if (selectAll) {
    event.preventDefault();
    selectAllVisible();
    return;
  }

  if (event.target.closest('[data-load-more]')) {
    state.visibleLimit += 48;
    renderContent();
    return;
  }

  const emptyAction = event.target.closest('[data-empty-action]');
  if (emptyAction) {
    const action = emptyAction.dataset.emptyAction;
    if (action === 'clear-search') {
      state.query = '';
      ui.searchInput.value = '';
      render();
      ui.searchInput.focus();
    } else if (action === 'show-all') {
      navigate('all');
    } else if (action === 'refresh' || action === 'retry') {
      if (action === 'retry' && !state.snapshot) loadSnapshot('refresh_desktop', { initial: true, announce: true });
      else refreshDesktop();
    } else if (action === 'auto') {
      autoOrganize(false);
    } else if (action === 'new-folder') {
      openFolderEditor();
    }
    return;
  }

  const categoryCard = event.target.closest('[data-open-category]');
  if (categoryCard) {
    navigate('category', categoryCard.dataset.openCategory);
    return;
  }

  const item = event.target.closest('.desktop-item[data-item-path]');
  if (item) {
    const path = item.dataset.itemPath;
    state.focusedPath = path;
    $$('.desktop-item.is-focused', ui.content).forEach((node) => node.classList.remove('is-focused'));
    item.classList.add('is-focused');
    if (event.ctrlKey || event.metaKey) toggleSelection(path);
  }
}

function handleContentDoubleClick(event) {
  if (event.target.closest('[data-select-path]')) return;
  const item = event.target.closest('.desktop-item[data-item-path]');
  if (item) {
    event.preventDefault();
    openItem(item.dataset.itemPath);
  }
}

function handleContentContextMenu(event) {
  const item = event.target.closest('.desktop-item[data-item-path]');
  if (item) {
    event.preventDefault();
    event.stopPropagation();
    state.focusedPath = item.dataset.itemPath;
    showItemContext(item.dataset.itemPath, event.clientX, event.clientY);
    return;
  }
  const card = event.target.closest('[data-open-category]');
  if (card) {
    event.preventDefault();
    event.stopPropagation();
    showCategoryContext(card.dataset.openCategory, event.clientX, event.clientY);
  }
}

async function handleContextAction(event) {
  const button = event.target.closest('[data-menu-action]');
  if (!button) return;
  event.preventDefault();
  event.stopPropagation();
  const action = button.dataset.menuAction;
  const context = state.menuContext;
  if (!context) return;
  closeContextMenu();

  if (action === 'open' && context.path) await openItem(context.path);
  if (action === 'reveal' && context.path) await revealItem(context.path);
  if (action === 'select' && context.path) toggleSelection(context.path);
  if (action === 'assign' && context.path) await assignSingleItem(context.path, button.dataset.categoryId);
  if (action === 'open-category') navigate('category', context.categoryId);
  if (action === 'edit-category') openFolderEditor(button.dataset.categoryId || context.categoryId);
  if (action === 'delete-category') {
    openFolderEditor(context.categoryId);
    window.setTimeout(deleteCurrentCategory, 80);
  }
}

function bindEvents() {
  byId('quick-refresh').addEventListener('click', refreshDesktop);
  byId('scan-button').addEventListener('click', refreshDesktop);
  byId('smart-organize').addEventListener('click', () => autoOrganize(state.view === 'category'));
  byId('minimize-button').addEventListener('click', () => invokeApp('minimize_window').catch(() => {}));
  byId('hide-button').addEventListener('click', () => invokeApp('hide_window').catch(() => {}));
  byId('new-folder-button').addEventListener('click', () => openFolderEditor());
  byId('settings-button').addEventListener('click', openSettings);
  byId('open-desktop-button').addEventListener('click', () => invokeApp('open_desktop').catch((error) => showToast(errorText(error), 'error')));
  byId('tray-hint').addEventListener('click', () => showToast('按 Ctrl + Shift + Space 可从任意窗口呼出或隐藏', 'info', 3600));
  byId('open-data-button').addEventListener('click', () => invokeApp('open_data_dir').catch((error) => showToast(errorText(error), 'error')));
  byId('save-settings').addEventListener('click', saveSettings);

  $('.sidebar').addEventListener('click', (event) => {
    const nav = event.target.closest('.nav-item[data-view]');
    if (!nav) return;
    navigate(nav.dataset.view, nav.dataset.categoryId || null);
  });

  ui.categoryNav.addEventListener('contextmenu', (event) => {
    const nav = event.target.closest('[data-category-id]');
    if (!nav) return;
    event.preventDefault();
    event.stopPropagation();
    showCategoryContext(nav.dataset.categoryId, event.clientX, event.clientY);
  });

  ui.content.addEventListener('click', handleContentClick);
  ui.content.addEventListener('dblclick', handleContentDoubleClick);
  ui.content.addEventListener('contextmenu', handleContentContextMenu);
  ui.content.addEventListener('keydown', handleKeyboardNavigation);

  ui.searchInput.addEventListener('input', () => {
    state.query = ui.searchInput.value;
    state.visibleLimit = 48;
    state.focusedPath = null;
    render();
  });
  ui.searchClear.addEventListener('click', () => {
    state.query = '';
    ui.searchInput.value = '';
    render();
    ui.searchInput.focus();
  });

  ui.bulkMove.addEventListener('click', () => movePathsToCategory(Array.from(state.selected), ui.bulkSelect.value));
  ui.bulkClear.addEventListener('click', () => {
    state.selected.clear();
    renderContent();
    renderBulkBar();
  });

  ui.emojiOptions.addEventListener('click', (event) => {
    const button = event.target.closest('[data-emoji]');
    if (!button) return;
    setChoice(ui.emojiOptions, 'data-emoji', button.dataset.emoji);
    updateFolderPreview();
  });
  ui.colorOptions.addEventListener('click', (event) => {
    const button = event.target.closest('[data-color]');
    if (!button) return;
    setChoice(ui.colorOptions, 'data-color', button.dataset.color);
    updateFolderPreview();
  });
  ui.folderName.addEventListener('input', updateFolderPreview);
  ui.folderForm.addEventListener('submit', submitFolderEditor);
  byId('delete-folder-button').addEventListener('click', deleteCurrentCategory);

  $$('[data-close-modal]').forEach((button) => button.addEventListener('click', closeModal));
  ui.modalLayer.addEventListener('click', (event) => {
    if (event.target === ui.modalLayer) closeModal();
  });
  byId('confirm-cancel').addEventListener('click', () => resolveConfirm(false));
  byId('confirm-accept').addEventListener('click', () => resolveConfirm(true));

  ui.contextMenu.addEventListener('click', handleContextAction);
  document.addEventListener('click', (event) => {
    if (!ui.contextMenu.hidden && !event.target.closest('#context-menu')) closeContextMenu();
  });
  document.addEventListener('contextmenu', (event) => {
    if (!event.target.closest('#context-menu') && !event.target.closest(ui.content) && !event.target.closest(ui.categoryNav)) {
      closeContextMenu();
    }
  });

  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      ui.searchInput.focus();
      ui.searchInput.select();
      return;
    }
    if (event.key !== 'Escape') return;
    if (!ui.contextMenu.hidden) {
      closeContextMenu();
    } else if (!ui.modalLayer.hidden) {
      closeModal();
    } else if (state.query) {
      state.query = '';
      ui.searchInput.value = '';
      render();
    } else if (state.selected.size) {
      state.selected.clear();
      renderContent();
      renderBulkBar();
    }
  });

  document.addEventListener('dragstart', handleDragStart);
  document.addEventListener('dragover', handleDragOver);
  document.addEventListener('dragleave', handleDragLeave);
  document.addEventListener('drop', handleDrop);
  document.addEventListener('dragend', handleDragEnd);
  window.addEventListener('blur', closeContextMenu);
}

function bindTauriEvents() {
  const listen = window.__TAURI__?.event?.listen;
  if (typeof listen !== 'function') return;
  listen('desktop-icons-assigned', () => loadSnapshot('get_snapshot'))
    .catch((error) => console.warn('监听桌面归类失败', error));
  listen('refresh-requested', () => refreshDesktop()).catch((error) => {
    showToast(`托盘刷新监听失败：${errorText(error)}`, 'error', 3600);
  });
}

function init() {
  cacheUI();
  bindEvents();
  bindTauriEvents();
  state.loading = true;
  loadSnapshot('get_snapshot', { initial: true });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}

if (!isTauri) {
  window.state = state;
  window.render = render;
}
})();
