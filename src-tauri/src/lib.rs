mod desktop;
mod desktop_layer;
#[cfg(windows)]
mod desktop_view;
mod icons;
mod model;
mod organizer;
mod visibility;

use desktop::scan_desktop;
use model::{
    duplicate_key, now_millis, path_key, AppSnapshot, CardPosition, CardSize, Category,
    DesktopItem, Preferences, RuntimeState, StoreData, UsageEntry,
};
use organizer::infer_category;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::{
    window::Color, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tauri_plugin_global_shortcut::ShortcutState;
use visibility::VisibilityManager;

pub struct AppState {
    inner: Mutex<RuntimeState>,
    config_path: PathBuf,
    icon_cache_dir: PathBuf,
    visibility: Mutex<VisibilityManager>,
}

impl AppState {
    fn load(config_path: PathBuf, icon_cache_dir: PathBuf) -> Result<Self, String> {
        if let Some(parent) = config_path.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        if let Some(parent) = icon_cache_dir.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        fs::create_dir_all(&icon_cache_dir).map_err(|error| error.to_string())?;

        let data = if config_path.exists() {
            let content = fs::read_to_string(&config_path).map_err(|error| error.to_string())?;
            match serde_json::from_str::<StoreData>(&content) {
                Ok(mut data) => {
                    if data.categories.is_empty() {
                        data.categories = model::default_categories();
                    }
                    data
                }
                Err(_) => {
                    let backup = config_path.with_extension("corrupt.json");
                    let _ = fs::copy(&config_path, backup);
                    StoreData::default()
                }
            }
        } else {
            StoreData::default()
        };

        let mut visibility =
            VisibilityManager::load(config_path.with_file_name("desktop-visibility.json"))?;
        // 兼容旧版本异常退出时留下的 Hidden 属性。新版本仅调整桌面视图。
        let restored = visibility.restore_all();
        for warning in restored.warnings {
            eprintln!("{warning}");
        }

        Ok(Self {
            inner: Mutex::new(RuntimeState::new(data)),
            config_path,
            icon_cache_dir,
            visibility: Mutex::new(visibility),
        })
    }

    fn save(&self, data: &StoreData) -> Result<(), String> {
        let serialized = serde_json::to_string_pretty(data).map_err(|error| error.to_string())?;
        fs::write(&self.config_path, serialized).map_err(|error| error.to_string())
    }

    fn sync_visibility(&self, runtime: &RuntimeState) -> Result<(), String> {
        let mut visibility = self
            .visibility
            .lock()
            .map_err(|_| "桌面可见性状态暂时不可用".to_string())?;
        let report = visibility.sync(&runtime.scan.items)?;
        for warning in report.warnings {
            eprintln!("{warning}");
        }
        Ok(())
    }

    fn restore_visibility(&self) -> Result<(), String> {
        let mut visibility = self
            .visibility
            .lock()
            .map_err(|_| "桌面可见性状态暂时不可用".to_string())?;
        let report = visibility.restore_all();
        for warning in report.warnings {
            eprintln!("{warning}");
        }
        Ok(())
    }
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, RuntimeState>, String> {
        self.inner
            .lock()
            .map_err(|_| "应用状态暂时不可用".to_string())
    }
}

fn persist_runtime(state: &AppState, runtime: &RuntimeState) -> Result<(), String> {
    state.save(&runtime.data)?;
    if let Err(error) = state.sync_visibility(runtime) {
        eprintln!("{error}");
    }
    Ok(())
}
#[tauri::command]
fn get_snapshot(state: State<'_, AppState>, app: tauri::AppHandle) -> Result<AppSnapshot, String> {
    let mut runtime = state.lock()?;
    if !runtime.has_scanned {
        refresh_runtime(&state, &mut runtime, false)?;
    }
    Ok(make_snapshot(&runtime, &app))
}

#[tauri::command]
fn refresh_desktop(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<AppSnapshot, String> {
    let mut runtime = state.lock()?;
    refresh_runtime(&state, &mut runtime, false)?;
    Ok(make_snapshot(&runtime, &app))
}

#[tauri::command]
fn auto_organize(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    force: bool,
) -> Result<AppSnapshot, String> {
    let mut runtime = state.lock()?;
    if !runtime.has_scanned {
        refresh_runtime(&state, &mut runtime, false)?;
    }

    let known_categories: HashSet<String> = runtime
        .data
        .categories
        .iter()
        .map(|category| category.id.clone())
        .collect();
    let items = runtime.scan.items.clone();

    for item in &items {
        let key = path_key(&item.path);
        let already_assigned = runtime
            .data
            .assignments
            .get(&key)
            .map(|category| known_categories.contains(category))
            .unwrap_or(false);
        if !force && (already_assigned || runtime.data.manual_unassigned.contains(&key)) {
            continue;
        }
        let category = infer_category(item).to_string();
        if known_categories.contains(&category) {
            runtime.data.assignments.insert(key.clone(), category);
            runtime.data.manual_unassigned.remove(&key);
        }
    }

    if force {
        runtime.data.manual_unassigned.clear();
    }

    hydrate_items(&mut runtime);
    runtime.data.preferences.first_run = false;
    persist_runtime(&state, &runtime)?;
    Ok(make_snapshot(&runtime, &app))
}

#[tauri::command]
fn assign_item(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    path: String,
    category_id: Option<String>,
) -> Result<AppSnapshot, String> {
    let mut runtime = state.lock()?;
    apply_assignment(&mut runtime, &path, category_id.as_deref())?;
    hydrate_items(&mut runtime);
    persist_runtime(&state, &runtime)?;
    Ok(make_snapshot(&runtime, &app))
}

#[tauri::command]
fn bulk_assign(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    paths: Vec<String>,
    category_id: Option<String>,
) -> Result<AppSnapshot, String> {
    let mut runtime = state.lock()?;
    for path in paths {
        apply_assignment(&mut runtime, &path, category_id.as_deref())?;
    }
    hydrate_items(&mut runtime);
    persist_runtime(&state, &runtime)?;
    Ok(make_snapshot(&runtime, &app))
}

// The webview only shows the representative of each duplicate group. Explorer
// can drag either the public or the personal shortcut, including both at once.
fn dropped_icons(items: &[DesktopItem], paths: &[String]) -> Vec<String> {
    let by_path: HashMap<_, _> = items
        .iter()
        .map(|item| (path_key(&item.path), item))
        .collect();
    let mut seen = HashSet::new();
    paths
        .iter()
        .filter_map(|path| by_path.get(&path_key(path)))
        .map(|item| item.duplicate_of.as_ref().unwrap_or(&item.path))
        .filter(|path| seen.insert(path_key(path)))
        .cloned()
        .collect()
}

#[tauri::command]
fn drop_desktop_icons(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    paths: Vec<String>,
    category_id: String,
) -> Result<(AppSnapshot, Vec<String>), String> {
    let mut runtime = state.lock()?;
    let known: HashSet<_> = runtime
        .scan
        .items
        .iter()
        .map(|item| path_key(&item.path))
        .collect();
    if paths.iter().any(|path| !known.contains(&path_key(path))) {
        refresh_runtime(&state, &mut runtime, false)?;
    }
    let icons = dropped_icons(&runtime.scan.items, &paths);
    if icons.is_empty() {
        return Err("请拖入桌面上的文件、文件夹或快捷方式".into());
    }
    for path in &icons {
        apply_assignment(&mut runtime, path, Some(&category_id))?;
    }
    hydrate_items(&mut runtime);
    persist_runtime(&state, &runtime)?;
    let snapshot = make_snapshot(&runtime, &app);
    drop(runtime);
    let _ = app.emit_to("main", "desktop-icons-assigned", ());
    Ok((snapshot, icons))
}

#[tauri::command]
fn create_category(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    name: String,
    color: String,
    emoji: String,
) -> Result<AppSnapshot, String> {
    let mut runtime = state.lock()?;
    if runtime.data.categories.len() >= 24 {
        return Err("智能文件夹最多创建 24 个".into());
    }
    let name = validate_category_name(&name)?;
    let category = Category {
        id: format!("custom-{}", now_millis()),
        name,
        color: validate_color(&color)?,
        emoji: validate_emoji(&emoji),
        created_at: now_millis(),
    };
    runtime.data.categories.push(category);
    state.save(&runtime.data)?;
    Ok(make_snapshot(&runtime, &app))
}

#[tauri::command]
fn update_category(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    id: String,
    name: String,
    color: String,
    emoji: String,
) -> Result<AppSnapshot, String> {
    let mut runtime = state.lock()?;
    let category = runtime
        .data
        .categories
        .iter_mut()
        .find(|category| category.id == id)
        .ok_or_else(|| "找不到这个智能文件夹".to_string())?;
    category.name = validate_category_name(&name)?;
    category.color = validate_color(&color)?;
    category.emoji = validate_emoji(&emoji);
    state.save(&runtime.data)?;
    Ok(make_snapshot(&runtime, &app))
}

#[tauri::command]
fn delete_category(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    id: String,
) -> Result<AppSnapshot, String> {
    let mut runtime = state.lock()?;
    let exists = runtime
        .data
        .categories
        .iter()
        .any(|category| category.id == id);
    if !exists {
        return Err("找不到这个智能文件夹".into());
    }

    runtime.data.categories.retain(|category| category.id != id);
    runtime.data.card_positions.remove(&id);
    runtime.data.card_sizes.remove(&id);
    let affected: Vec<String> = runtime
        .data
        .assignments
        .iter()
        .filter(|(_, category_id)| category_id.as_str() == id)
        .map(|(path, _)| path.clone())
        .collect();
    for key in affected {
        runtime.data.assignments.remove(&key);
        runtime.data.manual_unassigned.insert(key);
    }
    hydrate_items(&mut runtime);
    persist_runtime(&state, &runtime)?;
    Ok(make_snapshot(&runtime, &app))
}

#[tauri::command]
fn update_preferences(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    window: WebviewWindow,
    preferences: Preferences,
) -> Result<AppSnapshot, String> {
    let mut runtime = state.lock()?;
    let previous = runtime.data.preferences.clone();

    if previous.start_with_windows != preferences.start_with_windows {
        if preferences.start_with_windows {
            app.autolaunch()
                .enable()
                .map_err(|error| format!("无法开启开机启动：{error}"))?;
        } else {
            app.autolaunch()
                .disable()
                .map_err(|error| format!("无法关闭开机启动：{error}"))?;
        }
    }

    if previous.always_on_top != preferences.always_on_top {
        window
            .set_always_on_top(preferences.always_on_top)
            .map_err(|error| error.to_string())?;
    }

    runtime.data.preferences = preferences;
    state.save(&runtime.data)?;
    Ok(make_snapshot(&runtime, &app))
}

#[tauri::command]
fn open_item(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let source = Path::new(&path);
    if !source.exists() {
        return Err("这个图标已经不在桌面上了".into());
    }
    open::that_detached(source).map_err(|error| format!("无法打开：{error}"))?;

    let mut runtime = state.lock()?;
    let entry = runtime
        .data
        .usage
        .entry(path_key(&path))
        .or_insert(UsageEntry {
            opens: 0,
            last_opened: 0,
        });
    entry.opens = entry.opens.saturating_add(1);
    entry.last_opened = now_millis();
    hydrate_items(&mut runtime);
    state.save(&runtime.data)?;
    Ok(())
}

#[tauri::command]
fn reveal_item(path: String) -> Result<(), String> {
    let source = Path::new(&path);
    if !source.exists() {
        return Err("这个图标已经不在桌面上了".into());
    }
    Command::new("explorer.exe")
        .arg(format!("/select,{}", source.to_string_lossy()))
        .spawn()
        .map_err(|error| format!("无法打开资源管理器：{error}"))?;
    Ok(())
}

#[tauri::command]
fn open_desktop() -> Result<(), String> {
    let desktop = dirs::desktop_dir().ok_or_else(|| "找不到桌面目录".to_string())?;
    open::that_detached(desktop).map_err(|error| error.to_string())
}

#[tauri::command]
fn open_data_dir(state: State<'_, AppState>) -> Result<(), String> {
    let directory = state
        .config_path
        .parent()
        .ok_or_else(|| "找不到应用数据目录".to_string())?;
    open::that_detached(directory).map_err(|error| error.to_string())
}

#[tauri::command]
fn minimize_window(window: WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|error| error.to_string())
}

#[tauri::command]
fn hide_window(window: WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|error| error.to_string())
}

#[tauri::command]
fn restore_desktop_items(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        if let Err(error) = state.restore_visibility() {
            eprintln!("{error}");
        }
    }
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    shutdown(&app);
}

// Hide the windows first: restoring hundreds of icons takes a moment and the
// user should see the desktop come back instead of a frozen card.
fn shutdown(app: &tauri::AppHandle) {
    for label in ["main", "desktop-cards"] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.hide();
        }
    }
    restore_desktop_items(app);
    app.exit(0);
}

#[tauri::command]
fn open_main_window(app: tauri::AppHandle) {
    show_main_window(&app);
}

#[tauri::command]
fn save_card_positions(
    state: State<'_, AppState>,
    positions: HashMap<String, CardPosition>,
) -> Result<(), String> {
    let mut runtime = state.lock()?;
    let known_categories: HashSet<String> = runtime
        .data
        .categories
        .iter()
        .map(|category| category.id.clone())
        .collect();
    runtime.data.card_positions = positions
        .into_iter()
        .filter(|(category_id, _)| known_categories.contains(category_id))
        .collect();
    state.save(&runtime.data)
}

#[tauri::command]
fn save_card_sizes(
    state: State<'_, AppState>,
    sizes: HashMap<String, CardSize>,
) -> Result<(), String> {
    let mut runtime = state.lock()?;
    let known_categories: HashSet<String> = runtime
        .data
        .categories
        .iter()
        .map(|category| category.id.clone())
        .collect();
    runtime.data.card_sizes = sizes
        .into_iter()
        .filter(|(category_id, size)| {
            known_categories.contains(category_id) && size.width > 0.0 && size.height > 0.0
        })
        .collect();
    state.save(&runtime.data)
}

#[tauri::command]
fn set_desktop_cards_hit_regions(
    window: WebviewWindow,
    rects: Vec<desktop_layer::HitRegionRect>,
    fullscreen: bool,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        desktop_layer::set_hit_regions(&window, &rects, fullscreen)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, rects, fullscreen);
        Ok(())
    }
}

#[tauri::command]
fn show_desktop_cards(window: WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        desktop_layer::show_cards(&window)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
        Ok(())
    }
}

#[tauri::command]
fn set_desktop_editor_mode(window: WebviewWindow, active: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        desktop_layer::set_editor_mode(&window, active)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, active);
        Ok(())
    }
}

fn refresh_runtime(
    state: &AppState,
    runtime: &mut RuntimeState,
    force_auto: bool,
) -> Result<(), String> {
    // 扫描时允许读取本工具自己设置 Hidden 的已归类入口，且不能把它们计入隐藏文件。
    let managed_paths = {
        state
            .visibility
            .lock()
            .map_err(|_| "桌面可见性状态暂时不可用".to_string())?
            .managed_paths()
    };
    let mut scan = scan_desktop(&state.icon_cache_dir, &managed_paths);
    let known_categories: HashSet<String> = runtime
        .data
        .categories
        .iter()
        .map(|category| category.id.clone())
        .collect();

    if force_auto || runtime.data.preferences.first_run {
        for item in &mut scan.items {
            let key = path_key(&item.path);
            if runtime.data.manual_unassigned.contains(&key) {
                continue;
            }
            let category = infer_category(item).to_string();
            if known_categories.contains(&category) {
                runtime.data.assignments.insert(key, category);
            }
        }
        runtime.data.preferences.first_run = false;
    }

    runtime.scan = scan;
    hydrate_items(runtime);
    persist_runtime(state, runtime)?;
    runtime.has_scanned = true;
    Ok(())
}
#[derive(Debug, Default, Clone)]
struct DuplicateGroupResolution {
    category_id: Option<String>,
    manual_unassigned: bool,
    resolved: bool,
}

fn hydrate_items(runtime: &mut RuntimeState) {
    let known_categories: HashSet<String> = runtime
        .data
        .categories
        .iter()
        .map(|category| category.id.clone())
        .collect();
    let mut groups: HashMap<String, DuplicateGroupResolution> = HashMap::new();

    // 代表项优先：用户桌面入口的分类意志覆盖公共桌面的同名副本。
    for item in &runtime.scan.items {
        if item.duplicate_of.is_some() {
            continue;
        }
        let key = path_key(&item.path);
        let category_id = runtime
            .data
            .assignments
            .get(&key)
            .filter(|category| known_categories.contains(*category))
            .cloned();
        let manual_unassigned = runtime.data.manual_unassigned.contains(&key);
        if category_id.is_some() || manual_unassigned {
            groups.insert(
                duplicate_key(&item.name),
                DuplicateGroupResolution {
                    category_id,
                    manual_unassigned,
                    resolved: true,
                },
            );
        }
    }

    // 兼容旧配置：如果代表项没有明确状态，则继承任一同名副本已有的分类。
    for item in &runtime.scan.items {
        if item.duplicate_of.is_none() {
            continue;
        }
        let group_key = duplicate_key(&item.name);
        let resolution = groups.entry(group_key).or_default();
        if resolution.resolved {
            continue;
        }
        let key = path_key(&item.path);
        let category_id = runtime
            .data
            .assignments
            .get(&key)
            .filter(|category| known_categories.contains(*category))
            .cloned();
        if runtime.data.manual_unassigned.contains(&key) {
            resolution.category_id = None;
            resolution.manual_unassigned = true;
            resolution.resolved = true;
        } else if category_id.is_some() {
            resolution.category_id = category_id;
            resolution.resolved = true;
        }
    }

    for item in &mut runtime.scan.items {
        let key = path_key(&item.path);
        let resolution = groups
            .get(&duplicate_key(&item.name))
            .cloned()
            .unwrap_or_default();
        if resolution.resolved {
            if resolution.manual_unassigned {
                runtime.data.assignments.remove(&key);
                runtime.data.manual_unassigned.insert(key.clone());
            } else if let Some(category_id) = resolution.category_id.as_ref() {
                runtime
                    .data
                    .assignments
                    .insert(key.clone(), category_id.clone());
                runtime.data.manual_unassigned.remove(&key);
            }
        }
        item.category_id = resolution.category_id;
        if let Some(usage) = runtime.data.usage.get(&key) {
            item.opens = usage.opens;
            item.last_opened = usage.last_opened;
        } else {
            item.opens = 0;
            item.last_opened = 0;
        }
    }
}
fn apply_assignment(
    runtime: &mut RuntimeState,
    path: &str,
    category_id: Option<&str>,
) -> Result<(), String> {
    let target_key = path_key(path);
    let group_key = runtime
        .scan
        .items
        .iter()
        .find(|item| path_key(&item.path) == target_key)
        .map(|item| duplicate_key(&item.name));
    let affected: Vec<String> = match group_key {
        Some(group_key) => runtime
            .scan
            .items
            .iter()
            .filter(|item| duplicate_key(&item.name) == group_key)
            .map(|item| path_key(&item.path))
            .collect(),
        None => vec![target_key],
    };

    match category_id {
        Some(category_id) => {
            if !runtime
                .data
                .categories
                .iter()
                .any(|category| category.id == category_id)
            {
                return Err("找不到目标智能文件夹".into());
            }
            for key in affected {
                runtime
                    .data
                    .assignments
                    .insert(key.clone(), category_id.to_string());
                runtime.data.manual_unassigned.remove(&key);
            }
        }
        None => {
            for key in affected {
                runtime.data.assignments.remove(&key);
                runtime.data.manual_unassigned.insert(key);
            }
        }
    }
    Ok(())
}
fn visible_items(items: &[DesktopItem]) -> Vec<DesktopItem> {
    items
        .iter()
        .filter(|item| item.duplicate_of.is_none())
        .cloned()
        .collect()
}
fn make_snapshot(runtime: &RuntimeState, app: &tauri::AppHandle) -> AppSnapshot {
    AppSnapshot {
        items: visible_items(&runtime.scan.items),
        categories: runtime.data.categories.clone(),
        card_positions: runtime.data.card_positions.clone(),
        card_sizes: runtime.data.card_sizes.clone(),
        preferences: runtime.data.preferences.clone(),
        usage: runtime.data.usage.clone(),
        desktop_paths: runtime.scan.desktop_paths.clone(),
        hidden_count: runtime.scan.hidden_count,
        scanned_at: runtime.scan.scanned_at,
        autostart_enabled: app.autolaunch().is_enabled().unwrap_or(false),
        version: env!("CARGO_PKG_VERSION").into(),
    }
}

fn validate_category_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("请给智能文件夹起个名字".into());
    }
    if name.chars().count() > 18 {
        return Err("文件夹名称最多 18 个字符".into());
    }
    Ok(name.to_string())
}

fn validate_color(color: &str) -> Result<String, String> {
    if color.len() != 7
        || !color.starts_with('#')
        || !color[1..].chars().all(|value| value.is_ascii_hexdigit())
    {
        return Err("文件夹颜色格式不正确".into());
    }
    Ok(color.to_uppercase())
}

fn validate_emoji(emoji: &str) -> String {
    let trimmed = emoji.trim();
    if trimmed.is_empty() {
        "📁".into()
    } else {
        trimmed.chars().take(2).collect()
    }
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn open_card_editor(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("desktop-cards") else {
        return;
    };
    #[cfg(target_os = "windows")]
    {
        let _ = desktop_layer::set_editor_mode(&window, true);
        let _ = desktop_layer::bring_to_front(&window);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window.show();
        let _ = window.set_focus();
    }
    let _ = app.emit_to("desktop-cards", "open-card-editor", ());
    std::thread::spawn(move || {
        for _ in 0..8 {
            std::thread::sleep(std::time::Duration::from_millis(220));
            let _ = window.eval("window.iconNestOpenNewCard && window.iconNestOpenNewCard()");
        }
    });
}

fn toggle_main_window(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let is_visible = window.is_visible().unwrap_or(false);
    let is_focused = window.is_focused().unwrap_or(false);
    if is_visible && is_focused {
        let _ = window.hide();
    } else {
        show_main_window(app);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if argv.iter().any(|argument| argument == "--new-card") {
                open_card_editor(app);
            } else {
                show_main_window(app);
            }
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_shortcut("ctrl+shift+space")
                .expect("valid global shortcut")
                .with_handler(|app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        toggle_main_window(app);
                    }
                })
                .build(),
        )
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .args(["--minimized"])
                .app_name("图标归巢")
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            refresh_desktop,
            auto_organize,
            assign_item,
            bulk_assign,
            drop_desktop_icons,
            create_category,
            update_category,
            delete_category,
            update_preferences,
            open_item,
            reveal_item,
            open_desktop,
            open_data_dir,
            minimize_window,
            hide_window,
            quit_app,
            open_main_window,
            show_desktop_cards,
            set_desktop_editor_mode,
            save_card_positions,
            save_card_sizes,
            set_desktop_cards_hit_regions
        ])
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|error| std::io::Error::other(error.to_string()))?;
            let state = AppState::load(data_dir.join("config.json"), data_dir.join("icon-cache"))
                .map_err(std::io::Error::other)?;
            app.manage(state);

            let new_card_requested = std::env::args().any(|argument| argument == "--new-card");
            let cards_window = WebviewWindowBuilder::new(
                app,
                "desktop-cards",
                WebviewUrl::App("desktop.html".into()),
            )
            .title("图标归巢 · 桌面分类卡片")
            // Let WebView2 deliver Explorer drops directly to the card under the pointer.
            .drag_and_drop(false)
            .disable_drag_drop_handler()
            .inner_size(672.0, 824.0)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .background_color(Color(0, 0, 0, 0))
            .shadow(false)
            .skip_taskbar(true)
            .focused(false)
            .visible(false)
            .build()?;

            #[cfg(target_os = "windows")]
            {
                desktop_layer::install(&cards_window).map_err(std::io::Error::other)?;
                if let Err(error) = desktop_layer::register_desktop_context_menu() {
                    eprintln!("{error}");
                }
            }

            let window = app
                .get_webview_window("main")
                .ok_or_else(|| std::io::Error::other("main window missing"))?;

            let window_for_close = window.clone();
            window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window_for_close.hide();
                }
            });

            let new_card_item =
                MenuItem::with_id(app, "new-card", "新建桌面分类卡片", true, None::<&str>)?;
            let show_item = MenuItem::with_id(app, "show", "打开图标归巢", true, None::<&str>)?;
            let refresh_item =
                MenuItem::with_id(app, "refresh", "重新扫描桌面", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &new_card_item,
                    &show_item,
                    &refresh_item,
                    &separator,
                    &quit_item,
                ],
            )?;

            let mut tray = TrayIconBuilder::new()
                .tooltip("图标归巢 · Ctrl+Shift+Space")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "new-card" => open_card_editor(app),
                    "show" => show_main_window(app),
                    "refresh" => {
                        show_main_window(app);
                        let _ = app.emit("refresh-requested", ());
                    }
                    "quit" => {
                        shutdown(app);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            let minimized = std::env::args().any(|argument| argument == "--minimized");
            if new_card_requested {
                let app_handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(760));
                    open_card_editor(&app_handle);
                });
            } else {
                // 日常启动保持桌面优先：仅显示桌面分类卡片，管理窗口从托盘或快捷键打开。
                let _ = minimized;
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building IconNest")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                restore_desktop_items(app);
            }
        });
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Category;

    fn item(path: &str, name: &str, duplicate_of: Option<&str>) -> DesktopItem {
        DesktopItem {
            path: path.into(),
            name: name.into(),
            kind: "shortcut".into(),
            extension: "lnk".into(),
            icon: String::new(),
            category_id: None,
            duplicate_of: duplicate_of.map(str::to_string),
            is_shortcut: true,
            modified_at: 0,
            size: 0,
            opens: 0,
            last_opened: 0,
        }
    }

    fn runtime_with_duplicates() -> RuntimeState {
        let mut runtime = RuntimeState::new(StoreData::default());
        runtime.data.categories = vec![
            Category {
                id: "work".into(),
                name: "工作".into(),
                color: "#6F9CFF".into(),
                emoji: "💼".into(),
                created_at: 0,
            },
            Category {
                id: "documents".into(),
                name: "文档".into(),
                color: "#FFB45E".into(),
                emoji: "📄".into(),
                created_at: 0,
            },
        ];
        runtime.scan.items = vec![
            item(r"C:\Users\alice\Desktop\虎盾.lnk", "虎盾", None),
            item(
                r"C:\Users\Public\Desktop\虎盾.lnk",
                "虎盾",
                Some(r"C:\Users\alice\Desktop\虎盾.lnk"),
            ),
        ];
        runtime
    }

    #[test]
    fn drop_resolves_public_shortcut_once_and_ignores_non_desktop_paths() {
        let runtime = runtime_with_duplicates();
        let items = &runtime.scan.items;
        let public = items[1].path.replace('\\', "/").to_uppercase();
        let external = String::from(r"C:\Downloads\虎盾.lnk");
        assert!(dropped_icons(items, std::slice::from_ref(&external)).is_empty());
        assert_eq!(
            dropped_icons(items, &[public, external, items[0].path.clone()]),
            vec![items[0].path.clone()]
        );
    }

    #[test]
    fn legacy_assignment_on_duplicate_is_shared_with_representative() {
        let mut runtime = runtime_with_duplicates();
        runtime
            .data
            .assignments
            .insert(path_key(r"C:\Users\Public\Desktop\虎盾.lnk"), "work".into());

        hydrate_items(&mut runtime);

        assert!(runtime
            .scan
            .items
            .iter()
            .all(|item| item.category_id.as_deref() == Some("work")));
        assert_eq!(
            runtime
                .data
                .assignments
                .get(&path_key(r"C:\Users\alice\Desktop\虎盾.lnk"))
                .map(String::as_str),
            Some("work")
        );
        assert_eq!(visible_items(&runtime.scan.items).len(), 1);
    }

    #[test]
    fn duplicate_group_moves_in_and_out_together() {
        let mut runtime = runtime_with_duplicates();
        let representative = r"C:\Users\alice\Desktop\虎盾.lnk";
        let duplicate = r"C:\Users\Public\Desktop\虎盾.lnk";
        runtime
            .data
            .assignments
            .insert(path_key(representative), "work".into());
        runtime
            .data
            .assignments
            .insert(path_key(duplicate), "documents".into());

        hydrate_items(&mut runtime);
        assert!(runtime
            .scan
            .items
            .iter()
            .all(|item| item.category_id.as_deref() == Some("work")));

        apply_assignment(&mut runtime, representative, None).unwrap();
        hydrate_items(&mut runtime);
        assert!(runtime
            .scan
            .items
            .iter()
            .all(|item| item.category_id.is_none()));
        assert!(runtime
            .data
            .manual_unassigned
            .contains(&path_key(representative)));
        assert!(runtime
            .data
            .manual_unassigned
            .contains(&path_key(duplicate)));

        apply_assignment(&mut runtime, representative, Some("documents")).unwrap();
        hydrate_items(&mut runtime);
        assert!(runtime
            .scan
            .items
            .iter()
            .all(|item| item.category_id.as_deref() == Some("documents")));
    }
}
