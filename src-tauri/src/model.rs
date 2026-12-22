use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub id: String,
    pub name: String,
    pub color: String,
    pub emoji: String,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CardPosition {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardSize {
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    #[serde(default = "default_true")]
    pub show_labels: bool,
    #[serde(default)]
    pub compact_mode: bool,
    #[serde(default)]
    pub reduce_motion: bool,
    #[serde(default)]
    pub start_with_windows: bool,
    #[serde(default)]
    pub always_on_top: bool,
    #[serde(default)]
    pub first_run: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            show_labels: true,
            compact_mode: false,
            reduce_motion: false,
            start_with_windows: false,
            always_on_top: false,
            first_run: true,
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageEntry {
    #[serde(default)]
    pub opens: u32,
    #[serde(default)]
    pub last_opened: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreData {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub categories: Vec<Category>,
    #[serde(default)]
    pub assignments: HashMap<String, String>,
    #[serde(default)]
    pub card_positions: HashMap<String, CardPosition>,
    #[serde(default)]
    pub card_sizes: HashMap<String, CardSize>,
    #[serde(default)]
    pub manual_unassigned: HashSet<String>,
    #[serde(default)]
    pub preferences: Preferences,
    #[serde(default)]
    pub usage: HashMap<String, UsageEntry>,
}

fn default_schema_version() -> u32 {
    1
}

impl Default for StoreData {
    fn default() -> Self {
        Self {
            schema_version: 1,
            categories: default_categories(),
            assignments: HashMap::new(),
            card_positions: HashMap::new(),
            card_sizes: HashMap::new(),
            manual_unassigned: HashSet::new(),
            preferences: Preferences::default(),
            usage: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopItem {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub extension: String,
    pub icon: String,
    pub category_id: Option<String>,
    /// 同名桌面入口的逻辑代表项；重复项仍保留用于同步隐藏和恢复。
    pub duplicate_of: Option<String>,
    pub is_shortcut: bool,
    pub modified_at: u64,
    pub size: u64,
    pub opens: u32,
    pub last_opened: u64,
}

#[derive(Debug, Clone, Default)]
pub struct ScanResult {
    pub items: Vec<DesktopItem>,
    pub desktop_paths: Vec<String>,
    pub hidden_count: usize,
    pub scanned_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSnapshot {
    pub items: Vec<DesktopItem>,
    pub categories: Vec<Category>,
    pub card_positions: HashMap<String, CardPosition>,
    pub card_sizes: HashMap<String, CardSize>,
    pub preferences: Preferences,
    pub usage: HashMap<String, UsageEntry>,
    pub desktop_paths: Vec<String>,
    pub hidden_count: usize,
    pub scanned_at: u64,
    pub autostart_enabled: bool,
    pub version: String,
}

#[derive(Debug, Clone)]
pub struct RuntimeState {
    pub data: StoreData,
    pub scan: ScanResult,
    pub has_scanned: bool,
}

impl RuntimeState {
    pub fn new(data: StoreData) -> Self {
        Self {
            data,
            scan: ScanResult::default(),
            has_scanned: false,
        }
    }
}

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or_default()
}

pub fn duplicate_key(name: &str) -> String {
    // 同一入口常被存成「HBuilder X.lnk」和「HBuilderX.lnk」这类只差空格的写法，
    // 卡片按可见名称去重，避免同一个程序在卡片里出现两次。
    name.chars()
        .filter(|character| !character.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect()
}

pub fn path_key(path: &str) -> String {
    path.replace('/', "\\").to_lowercase()
}

pub fn default_categories() -> Vec<Category> {
    let created_at = now_millis();
    vec![
        Category {
            id: "work".into(),
            name: "工作协同".into(),
            color: "#6f9cff".into(),
            emoji: "💼".into(),
            created_at,
        },
        Category {
            id: "documents".into(),
            name: "文档资料".into(),
            color: "#ffb45e".into(),
            emoji: "📄".into(),
            created_at,
        },
        Category {
            id: "tools".into(),
            name: "系统工具".into(),
            color: "#9b8cff".into(),
            emoji: "🧰".into(),
            created_at,
        },
        Category {
            id: "creative".into(),
            name: "设计影音".into(),
            color: "#ff7fa5".into(),
            emoji: "🎨".into(),
            created_at,
        },
        Category {
            id: "entertainment".into(),
            name: "休闲娱乐".into(),
            color: "#55d6be".into(),
            emoji: "🎮".into(),
            created_at,
        },
        Category {
            id: "inbox".into(),
            name: "临时收纳".into(),
            color: "#93a1b8".into(),
            emoji: "📦".into(),
            created_at,
        },
    ]
}
