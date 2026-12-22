use crate::icons::{load_icon_data_uri, prune_stale_cache};
use crate::model::{duplicate_key, now_millis, path_key, DesktopItem, ScanResult};
use rayon::prelude::*;
use std::collections::{HashMap, HashSet};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub fn scan_desktop(icon_cache_dir: &Path, managed_paths: &HashSet<String>) -> ScanResult {
    let directories = desktop_directories();
    let mut items = Vec::new();
    let mut hidden_count = 0_usize;
    let mut seen = HashSet::new();

    for directory in &directories {
        let Ok(entries) = fs::read_dir(directory) else {
            continue;
        };

        for entry in entries.flatten() {
            let path = entry.path();
            let path_string = path.to_string_lossy().to_string();
            let name = entry.file_name().to_string_lossy().to_string();

            if should_skip_name(&name) {
                hidden_count += 1;
                continue;
            }

            let metadata = match entry.metadata() {
                Ok(metadata) => metadata,
                Err(_) => continue,
            };

            // 本工具为了归类而添加的 Hidden 位不能反过来让卡片丢失该项目。
            if is_hidden(&metadata) && !managed_paths.contains(&path_key(&path_string)) {
                hidden_count += 1;
                continue;
            }

            let normalized = path_key(&path_string);
            if !seen.insert(normalized) {
                continue;
            }

            let extension = path
                .extension()
                .map(|value| value.to_string_lossy().to_lowercase())
                .unwrap_or_default();

            let kind = classify_kind(metadata.is_dir(), &extension);
            let display_name = display_name(&path, &name, &extension);
            let modified_at = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or_default();
            let size = if metadata.is_file() {
                metadata.len()
            } else {
                0
            };

            items.push(DesktopItem {
                path: path_string,
                name: display_name,
                kind: kind.to_string(),
                extension,
                icon: String::new(),
                category_id: None,
                duplicate_of: None,
                is_shortcut: matches!(kind, "shortcut"),
                modified_at,
                size,
                opens: 0,
                last_opened: 0,
            });
        }
    }

    // 用户桌面先于公共桌面扫描，因此同名项目优先用用户桌面的入口作为代表项。
    mark_duplicate_items(&mut items);

    items.par_iter_mut().for_each(|item| {
        item.icon = load_icon_data_uri(icon_cache_dir, Path::new(&item.path), item.modified_at);
    });

    items.sort_by(|left, right| {
        kind_rank(&left.kind)
            .cmp(&kind_rank(&right.kind))
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });

    prune_stale_cache(icon_cache_dir, 600);

    ScanResult {
        items,
        desktop_paths: directories
            .iter()
            .map(|path| path.to_string_lossy().to_string())
            .collect(),
        hidden_count,
        scanned_at: now_millis(),
    }
}

fn mark_duplicate_items(items: &mut [DesktopItem]) {
    let mut representatives: HashMap<String, String> = HashMap::new();
    for item in items {
        let key = duplicate_key(&item.name);
        if let Some(representative) = representatives.get(&key) {
            item.duplicate_of = Some(representative.clone());
        } else {
            representatives.insert(key, item.path.clone());
        }
    }
}

pub fn desktop_directories() -> Vec<PathBuf> {
    let mut directories = Vec::new();
    let mut seen = HashSet::new();

    if let Some(desktop) = dirs::desktop_dir() {
        if desktop.exists() {
            let key = desktop.to_string_lossy().to_lowercase();
            if seen.insert(key) {
                directories.push(desktop);
            }
        }
    }

    if let Some(public_root) = env::var_os("PUBLIC") {
        let public_desktop = PathBuf::from(public_root).join("Desktop");
        if public_desktop.exists() {
            let key = public_desktop.to_string_lossy().to_lowercase();
            if seen.insert(key) {
                directories.push(public_desktop);
            }
        }
    }

    directories
}

fn should_skip_name(name: &str) -> bool {
    name.eq_ignore_ascii_case("desktop.ini") || name.starts_with("~$")
}

fn display_name(path: &Path, raw_name: &str, extension: &str) -> String {
    match extension {
        "lnk" | "url" | "exe" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "pdf"
        | "txt" | "md" | "png" | "jpg" | "jpeg" | "mp4" => path
            .file_stem()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| raw_name.to_string()),
        _ => raw_name.to_string(),
    }
}

fn classify_kind(is_dir: bool, extension: &str) -> &'static str {
    if is_dir {
        return "folder";
    }
    match extension {
        "lnk" | "url" => "shortcut",
        "exe" | "msi" | "bat" | "cmd" | "ps1" => "app",
        "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "pdf" | "txt" | "md" | "csv" | "rtf"
        | "wps" => "document",
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "mp4" | "mov" | "mkv" | "mp3" | "wav" => {
            "media"
        }
        _ => "other",
    }
}

fn kind_rank(kind: &str) -> u8 {
    match kind {
        "app" | "shortcut" => 0,
        "folder" => 1,
        "document" => 2,
        "media" => 3,
        _ => 4,
    }
}

#[cfg(target_os = "windows")]
fn is_hidden(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    metadata.file_attributes() & 0x2 != 0
}

#[cfg(not(target_os = "windows"))]
fn is_hidden(_metadata: &fs::Metadata) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(path: &str, name: &str) -> DesktopItem {
        DesktopItem {
            path: path.into(),
            name: name.into(),
            kind: "shortcut".into(),
            extension: "lnk".into(),
            icon: String::new(),
            category_id: None,
            duplicate_of: None,
            is_shortcut: true,
            modified_at: 0,
            size: 0,
            opens: 0,
            last_opened: 0,
        }
    }

    #[test]
    fn same_visible_name_keeps_one_representative() {
        let mut items = vec![
            item(r"C:\Users\alice\Desktop\虎盾.lnk", "虎盾"),
            item(r"C:\Users\Public\Desktop\虎盾.lnk", "虎盾"),
            item(r"C:\Users\Public\Desktop\LIBREOFFICE.lnk", "LibreOffice"),
            item(r"C:\Users\alice\Desktop\libreoffice.lnk", "LibreOffice"),
        ];

        mark_duplicate_items(&mut items);

        assert!(items[0].duplicate_of.is_none());
        assert_eq!(
            items[1].duplicate_of.as_deref(),
            Some(r"C:\Users\alice\Desktop\虎盾.lnk")
        );
        assert!(items[2].duplicate_of.is_none());
        assert_eq!(
            items[3].duplicate_of.as_deref(),
            Some(r"C:\Users\Public\Desktop\LIBREOFFICE.lnk")
        );
    }
}
