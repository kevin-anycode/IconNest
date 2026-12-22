use crate::model::{path_key, DesktopItem};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VisibilityEntry {
    path: String,
    original_attributes: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VisibilityFile {
    schema_version: u32,
    entries: HashMap<String, VisibilityEntry>,
}

impl Default for VisibilityFile {
    fn default() -> Self {
        Self {
            schema_version: 1,
            entries: HashMap::new(),
        }
    }
}

#[derive(Debug)]
pub struct VisibilityManager {
    #[cfg(windows)]
    view: Option<crate::desktop_view::DesktopView>,
    // Only used to restore Hidden attributes left by earlier versions.
    ledger_path: PathBuf,
    entries: HashMap<String, VisibilityEntry>,
}

#[derive(Debug, Default)]
pub struct VisibilityReport {
    pub restored: usize,
    pub warnings: Vec<String>,
}

impl VisibilityManager {
    pub fn load(ledger_path: PathBuf) -> Result<Self, String> {
        let entries = if ledger_path.exists() {
            let content = fs::read_to_string(&ledger_path)
                .map_err(|error| format!("无法读取桌面可见性账本：{error}"))?;
            match serde_json::from_str::<VisibilityFile>(&content) {
                Ok(file) => file.entries,
                Err(error) => {
                    let backup = ledger_path.with_extension("corrupt.json");
                    let _ = fs::copy(&ledger_path, backup);
                    return Err(format!(
                        "桌面可见性账本损坏，已保留副本，请先恢复桌面文件的隐藏属性：{error}"
                    ));
                }
            }
        } else {
            HashMap::new()
        };

        Ok(Self {
            #[cfg(windows)]
            view: None,
            ledger_path,
            entries,
        })
    }

    pub fn managed_paths(&self) -> HashSet<String> {
        self.entries
            .values()
            .map(|entry| path_key(&entry.path))
            .collect()
    }

    pub fn restore_all(&mut self) -> VisibilityReport {
        #[cfg(windows)]
        if let Some(view) = self.view.take() {
            view.restore();
        }
        let mut report = VisibilityReport::default();
        let keys: Vec<String> = self.entries.keys().cloned().collect();

        for key in keys {
            let Some(entry) = self.entries.get(&key).cloned() else {
                continue;
            };
            match restore_entry(&entry) {
                Ok(restored) => {
                    if restored {
                        report.restored += 1;
                    }
                    self.entries.remove(&key);
                }
                Err(error) => report.warnings.push(error),
            }
        }

        if let Err(error) = self.persist() {
            report.warnings.push(error);
        }
        report
    }

    pub fn sync(&mut self, items: &[DesktopItem]) -> Result<VisibilityReport, String> {
        #[cfg(windows)]
        {
            let desired = assigned_paths(items);
            if self.view.is_none() {
                self.view = Some(crate::desktop_view::DesktopView::start()?);
            }
            if let Some(view) = &self.view {
                view.sync(desired)?;
            }
        }
        Ok(VisibilityReport::default())
    }

    fn persist(&self) -> Result<(), String> {
        if self.entries.is_empty() {
            if self.ledger_path.exists() {
                fs::remove_file(&self.ledger_path)
                    .map_err(|error| format!("无法清理桌面可见性账本：{error}"))?;
            }
            return Ok(());
        }

        if let Some(parent) = self.ledger_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建桌面可见性账本目录：{error}"))?;
        }
        let file = VisibilityFile {
            schema_version: 1,
            entries: self.entries.clone(),
        };
        let serialized = serde_json::to_string_pretty(&file)
            .map_err(|error| format!("无法序列化桌面可见性账本：{error}"))?;
        let temporary = self.ledger_path.with_extension("json.tmp");
        fs::write(&temporary, serialized)
            .map_err(|error| format!("无法写入桌面可见性账本：{error}"))?;
        if let Ok(handle) = fs::File::open(&temporary) {
            let _ = handle.sync_all();
        }
        replace_file(&temporary, &self.ledger_path)
            .map_err(|error| format!("无法提交桌面可见性账本：{error}"))?;
        Ok(())
    }
}

#[cfg(target_os = "windows")]
fn replace_file(existing: &Path, replacement: &Path) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    let existing: Vec<u16> = OsStr::new(existing).encode_wide().chain(Some(0)).collect();
    let replacement: Vec<u16> = OsStr::new(replacement)
        .encode_wide()
        .chain(Some(0))
        .collect();
    unsafe {
        MoveFileExW(
            PCWSTR(existing.as_ptr()),
            PCWSTR(replacement.as_ptr()),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    }
    .map_err(|error| format!("无法提交桌面可见性账本：{error}"))
}

#[cfg(not(target_os = "windows"))]
fn replace_file(existing: &Path, replacement: &Path) -> Result<(), String> {
    fs::rename(existing, replacement).map_err(|error| format!("无法提交桌面可见性账本：{error}"))
}

#[cfg(target_os = "windows")]
const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
#[cfg(target_os = "windows")]
const INVALID_FILE_ATTRIBUTES: u32 = u32::MAX;

#[cfg(target_os = "windows")]
fn file_attributes(path: &str) -> Option<u32> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetFileAttributesW;

    let wide: Vec<u16> = OsStr::new(path).encode_wide().chain(Some(0)).collect();
    let attributes = unsafe { GetFileAttributesW(PCWSTR(wide.as_ptr())) };
    (attributes != INVALID_FILE_ATTRIBUTES).then_some(attributes)
}

#[cfg(target_os = "windows")]
fn set_file_attributes(path: &str, attributes: u32) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{SetFileAttributesW, FILE_FLAGS_AND_ATTRIBUTES};

    let wide: Vec<u16> = OsStr::new(path).encode_wide().chain(Some(0)).collect();
    unsafe { SetFileAttributesW(PCWSTR(wide.as_ptr()), FILE_FLAGS_AND_ATTRIBUTES(attributes)) }
        .map_err(|error| format!("无法更新桌面项目属性 {path}：{error}"))?;
    notify_shell_attributes_changed(&wide);
    Ok(())
}

#[cfg(target_os = "windows")]
fn notify_shell_attributes_changed(wide_path: &[u16]) {
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ATTRIBUTES, SHCNF_PATHW};

    unsafe {
        SHChangeNotify(
            SHCNE_ATTRIBUTES,
            SHCNF_PATHW,
            Some(wide_path.as_ptr().cast()),
            None,
        );
    }
}

fn assigned_paths(items: &[DesktopItem]) -> HashSet<String> {
    items
        .iter()
        .filter(|item| item.category_id.is_some())
        .map(|item| path_key(&item.path))
        .collect()
}

#[cfg(target_os = "windows")]
fn restore_entry(entry: &VisibilityEntry) -> Result<bool, String> {
    let Some(attributes) = file_attributes(&entry.path) else {
        return Ok(false);
    };
    let original_hidden = entry.original_attributes & FILE_ATTRIBUTE_HIDDEN;
    let restored_attributes = (attributes & !FILE_ATTRIBUTE_HIDDEN) | original_hidden;
    if attributes == restored_attributes {
        return Ok(false);
    }
    set_file_attributes(&entry.path, restored_attributes)?;
    Ok(true)
}

#[cfg(not(target_os = "windows"))]
fn restore_entry(_entry: &VisibilityEntry) -> Result<bool, String> {
    Ok(false)
}

#[cfg(not(target_os = "windows"))]
fn file_attributes(_path: &str) -> Option<u32> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::now_millis;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn test_directory(label: &str) -> PathBuf {
        let unique = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        let timestamp = now_millis();
        std::env::temp_dir().join(format!(
            "iconnest-{label}-{}-{timestamp}-{unique}",
            std::process::id()
        ))
    }

    fn sample_item(item_path: &Path, category_id: Option<&str>) -> DesktopItem {
        DesktopItem {
            path: item_path.to_string_lossy().to_string(),
            name: "sample".into(),
            kind: "document".into(),
            extension: "txt".into(),
            icon: String::new(),
            category_id: category_id.map(str::to_string),
            duplicate_of: None,
            is_shortcut: false,
            modified_at: 0,
            size: 0,
            opens: 0,
            last_opened: 0,
        }
    }

    #[test]
    fn only_assigned_desktop_paths_are_filtered() {
        let mut items = [
            sample_item(Path::new("C:/Desktop/My.txt"), Some("documents")),
            sample_item(Path::new("C:/Public/Desktop/My.txt"), Some("documents")),
            sample_item(Path::new("C:/Desktop/Keep.txt"), None),
        ];
        let paths = assigned_paths(&items);
        assert_eq!(paths.len(), 2);
        assert!(paths.contains(&path_key("c:/desktop/my.txt")));
        assert!(paths.contains(&path_key("c:/public/desktop/my.txt")));
        for item in &mut items {
            item.category_id = None;
        }
        assert!(assigned_paths(&items).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn restores_legacy_attributes_after_upgrade() {
        let directory = test_directory("visibility-upgrade");
        fs::create_dir_all(&directory).unwrap();
        let item_path = directory.join("recover.txt");
        fs::write(&item_path, b"iconnest").unwrap();
        let path = item_path.to_string_lossy().to_string();
        let original_attributes = file_attributes(&path).unwrap();
        let ledger_path = directory.join("visibility.json");
        let mut legacy = VisibilityManager::load(ledger_path.clone()).unwrap();
        legacy.entries.insert(
            path_key(&path),
            VisibilityEntry {
                path: path.clone(),
                original_attributes,
            },
        );
        legacy.persist().unwrap();
        set_file_attributes(&path, original_attributes | FILE_ATTRIBUTE_HIDDEN).unwrap();
        let mut recovered = VisibilityManager::load(ledger_path.clone()).unwrap();
        assert_eq!(recovered.restore_all().restored, 1);
        assert_eq!(file_attributes(&path).unwrap(), original_attributes);
        assert_eq!(fs::read(&item_path).unwrap(), b"iconnest");
        assert!(!ledger_path.exists());
        fs::remove_dir_all(directory).unwrap();
    }
}
