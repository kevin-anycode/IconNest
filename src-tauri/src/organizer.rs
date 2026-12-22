use crate::model::DesktopItem;

pub fn infer_category(item: &DesktopItem) -> &'static str {
    let name = item.name.to_lowercase();
    let full = item.path.to_lowercase();
    let extension = item.extension.to_lowercase();
    let searchable = format!("{} {}", name, full);

    const WORK: &[&str] = &[
        "钉钉",
        "企业微信",
        "微信",
        "飞书",
        "腾讯会议",
        "腾讯文档",
        "邮箱",
        "outlook",
        "teams",
        "zoom",
        "slack",
        "notion",
        "welink",
        "蓝信",
    ];
    const TOOLS: &[&str] = &[
        "控制面板",
        "设置",
        "驱动",
        "电脑管家",
        "安全",
        "浏览器",
        "edge",
        "chrome",
        "firefox",
        "终端",
        "powershell",
        "cmd",
        "计算器",
        "截图",
        "everything",
        "7-zip",
        "bandizip",
        "winrar",
        "clash",
        "v2ray",
        "terminal",
        "powertoys",
        "ccleaner",
    ];
    const CREATIVE: &[&str] = &[
        "photoshop",
        "figma",
        "premiere",
        "剪映",
        "canva",
        "obs",
        "blender",
        "美图",
        "illustrator",
        "after effects",
        "capture",
        "snipaste",
    ];
    const FUN: &[&str] = &[
        "哔哩",
        "bilibili",
        "音乐",
        "网易云",
        "qq音乐",
        "steam",
        "wegame",
        "game",
        "游戏",
        "视频",
        "爱奇艺",
        "腾讯视频",
        "优酷",
        "抖音",
        "快手",
        "potplayer",
        "vlc",
    ];
    const DOCUMENTS: &[&str] = &[
        "项目", "合同", "方案", "报告", "资料", "文档", "模板", "表格", "财务", "报销", "审核",
        "清单", "总结", "会议",
    ];

    if contains_any(&searchable, WORK) {
        return "work";
    }
    if contains_any(&searchable, TOOLS) {
        return "tools";
    }
    if contains_any(&searchable, CREATIVE) {
        return "creative";
    }
    if contains_any(&searchable, FUN) {
        return "entertainment";
    }
    if contains_any(&searchable, DOCUMENTS) {
        return "documents";
    }

    match extension.as_str() {
        "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "pdf" | "txt" | "md" | "csv" | "rtf"
        | "odt" | "ods" | "wps" | "et" => "documents",
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "psd" | "ai" | "mp3" | "wav" | "flac"
        | "mp4" | "mov" | "mkv" | "avi" => "creative",
        "exe" | "msi" | "bat" | "cmd" | "ps1" | "reg" => "tools",
        _ if item.kind == "folder" => "documents",
        _ if item.kind == "shortcut" => "work",
        _ => "inbox",
    }
}

fn contains_any(haystack: &str, needles: &[&str]) -> bool {
    needles.iter().any(|needle| haystack.contains(needle))
}
