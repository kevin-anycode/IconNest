use base64::Engine;
use file_icon_provider::get_file_icon;
use std::fs;
use std::path::{Path, PathBuf};

const ICON_SIZE: u16 = 64;

pub fn load_icon_data_uri(cache_dir: &Path, source: &Path, modified_at: u64) -> String {
    if !source.exists() {
        return String::new();
    }

    let key = format!(
        "{:016x}",
        fnv1a64(
            format!(
                "{}:{}",
                source.to_string_lossy().to_lowercase(),
                modified_at
            )
            .as_bytes(),
        )
    );
    let cache_path = cache_dir.join(format!("{key}.png"));

    if let Ok(bytes) = fs::read(&cache_path) {
        return encode_data_uri(&bytes);
    }

    let icon = match get_file_icon(source, ICON_SIZE) {
        Ok(icon) => icon,
        Err(_) => return String::new(),
    };

    let mut png_bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, icon.width, icon.height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = match encoder.write_header() {
            Ok(writer) => writer,
            Err(_) => return String::new(),
        };
        if writer.write_image_data(&icon.pixels).is_err() {
            return String::new();
        }
    }

    let _ = fs::create_dir_all(cache_dir);
    let _ = fs::write(&cache_path, &png_bytes);
    encode_data_uri(&png_bytes)
}

pub fn prune_stale_cache(cache_dir: &Path, keep: usize) {
    let Ok(entries) = fs::read_dir(cache_dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, u64)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("png") {
                return None;
            }
            let modified = entry
                .metadata()
                .ok()
                .and_then(|meta| meta.modified().ok())
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_secs())
                .unwrap_or_default();
            Some((path, modified))
        })
        .collect();

    if files.len() <= keep {
        return;
    }

    files.sort_by_key(|(_, modified)| *modified);
    let remove_count = files.len().saturating_sub(keep);
    for (path, _) in files.into_iter().take(remove_count) {
        let _ = fs::remove_file(path);
    }
}

fn encode_data_uri(bytes: &[u8]) -> String {
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash = 0xcbf29ce484222325_u64;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}
