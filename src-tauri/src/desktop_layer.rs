use std::sync::atomic::{AtomicBool, Ordering};
use tauri::WebviewWindow;
use webview2_com::{
    take_pwstr,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller, ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
    },
    WebMessageReceivedEventHandler,
};
use windows::core::{w, Interface, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    CombineRgn, CreateRectRgn, DeleteObject, GetMonitorInfoW, InvalidateRect, MonitorFromWindow,
    RedrawWindow, HGDIOBJ, MONITORINFO, MONITOR_DEFAULTTOPRIMARY, RDW_ALLCHILDREN,
    RDW_INVALIDATE, RDW_UPDATENOW, RGN_OR,
};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowW, GetClientRect, GetWindowLongPtrW, SetForegroundWindow, SetWindowLongPtrW,
    SetWindowPos, ShowWindowAsync, GWL_EXSTYLE, GWL_HWNDPARENT, HWND_TOP, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOSIZE, SW_SHOW, SW_SHOWNOACTIVATE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
};
use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

static EDITOR_ACTIVE: AtomicBool = AtomicBool::new(false);

#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HitRegionRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

fn progman() -> HWND {
    unsafe { FindWindowW(w!("Progman"), PCWSTR::null()).unwrap_or_default() }
}

fn workspace_rect(window: &WebviewWindow) -> Option<(i32, i32, i32, i32)> {
    let hwnd = window.hwnd().ok()?;
    unsafe {
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTOPRIMARY);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(monitor, &mut info).as_bool() {
            Some((
                info.rcWork.left,
                info.rcWork.top,
                info.rcWork.right,
                info.rcWork.bottom,
            ))
        } else {
            None
        }
    }
}

// DOM File.name omits the directory. Ask WebView2 for the actual dropped
// paths so a same-named file from outside the desktop cannot be assigned.
fn install_file_drop(controller: ICoreWebView2Controller) -> windows::core::Result<()> {
    #[derive(serde::Deserialize)]
    struct Request {
        icon_nest_drop: u32,
    }
    unsafe {
        let webview = controller.CoreWebView2()?;
        let handler = WebMessageReceivedEventHandler::create(Box::new(|sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else {
                return Ok(());
            };
            let Ok(objects) = args
                .cast::<ICoreWebView2WebMessageReceivedEventArgs2>()
                .and_then(|args| args.AdditionalObjects())
            else {
                return Ok(());
            };
            let mut count = 0;
            objects.Count(&mut count)?;
            if count == 0 {
                return Ok(());
            }
            let mut source = PWSTR::null();
            args.Source(&mut source)?;
            if !matches!(
                take_pwstr(source).as_str(),
                "http://tauri.localhost/desktop.html" | "https://tauri.localhost/desktop.html"
            ) {
                return Ok(());
            }
            let mut json = PWSTR::null();
            args.TryGetWebMessageAsString(&mut json)?;
            let Ok(request) = serde_json::from_str::<Request>(&take_pwstr(json)) else {
                return Ok(());
            };
            let mut paths = Vec::new();
            for index in 0..count {
                let Ok(file) = objects.GetValueAtIndex(index)?.cast::<ICoreWebView2File>() else {
                    continue;
                };
                let mut path = PWSTR::null();
                file.Path(&mut path)?;
                paths.push(take_pwstr(path));
            }
            let reply = serde_json::json!({
                "icon_nest_drop": request.icon_nest_drop,
                "paths": paths,
            });
            sender.PostWebMessageAsJson(&HSTRING::from(reply.to_string()))
        }));
        let mut token = 0;
        webview.add_WebMessageReceived(&handler, &mut token)?;
    }
    Ok(())
}

pub fn install(window: &WebviewWindow) -> Result<(), String> {
    window
        .with_webview(|webview| {
            if let Err(error) = install_file_drop(webview.controller()) {
                eprintln!("注册桌面文件拖放失败：{error}");
            }
        })
        .map_err(|error| error.to_string())?;
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    let owner = progman();

    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        SetWindowLongPtrW(
            hwnd,
            GWL_EXSTYLE,
            (style | WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) as isize,
        );
        if !owner.0.is_null() {
            SetWindowLongPtrW(hwnd, GWL_HWNDPARENT, owner.0 as isize);
        }

        if let Some((left, top, right, bottom)) = workspace_rect(window) {
            SetWindowPos(
                hwnd,
                Some(HWND_TOP),
                left,
                top,
                (right - left).max(320),
                (bottom - top).max(240),
                SWP_NOACTIVATE,
            )
            .map_err(|error| error.to_string())?;
        }
        // 窗口先保持隐藏，等前端完成首帧布局并写入命中区域后再显示，
        // 避免 WebView2 初始白底在桌面顶部留下闪烁或残影。
    }

    // 先留一个空命中区域。前端渲染出第一张卡片后，会马上提交真实卡片区域。
    set_hit_regions(window, &[], false)?;

    Ok(())
}
pub fn show_cards(window: &WebviewWindow) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    let owner = progman();

    unsafe {
        if !owner.0.is_null() {
            SetWindowLongPtrW(hwnd, GWL_HWNDPARENT, owner.0 as isize);
        }
        let _ = ShowWindowAsync(hwnd, SW_SHOWNOACTIVATE);
        // 首帧显示后强制重绘父窗口和 WebView2 子窗口，清除透明区域旧缓存。
        let _ = RedrawWindow(
            Some(hwnd),
            None,
            None,
            RDW_INVALIDATE | RDW_UPDATENOW | RDW_ALLCHILDREN,
        );
    }

    Ok(())
}

pub fn set_hit_regions(
    window: &WebviewWindow,
    rects: &[HitRegionRect],
    fullscreen: bool,
) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    unsafe {
        let region = if fullscreen {
            // GetClientRect 已返回物理像素，编辑器全屏模式不需要再次缩放。
            let mut client = RECT::default();
            GetClientRect(hwnd, &mut client).map_err(|error| error.to_string())?;
            CreateRectRgn(client.left, client.top, client.right, client.bottom)
        } else {
            // 前端使用 CSS 逻辑像素，而 SetWindowRgn 使用窗口物理像素。
            let dpi = GetDpiForWindow(hwnd);
            let scale = |value: i32| {
                if dpi == 0 {
                    value
                } else {
                    (value as f64 * dpi as f64 / 96.0).round() as i32
                }
            };
            let union = CreateRectRgn(0, 0, 0, 0);
            for rect in rects {
                if rect.width <= 0 || rect.height <= 0 {
                    continue;
                }
                let left = scale(rect.x);
                let top = scale(rect.y);
                let right = scale(rect.x.saturating_add(rect.width));
                let bottom = scale(rect.y.saturating_add(rect.height));
                let piece = CreateRectRgn(left, top, right, bottom);
                CombineRgn(Some(union), Some(union), Some(piece), RGN_OR);
                let _ = DeleteObject(HGDIOBJ(piece.0));
            }
            union
        };
        // SetWindowRgn 接管 region 所有权，成功后不要再 DeleteObject。
        let result = windows::Win32::Graphics::Gdi::SetWindowRgn(hwnd, Some(region), true);
        if result == 0 {
            return Err("无法更新桌面卡片命中区域".into());
        }
        // 调整区域后旧的窗口表面会留在新区域里（卡片顶部出现白色残条），
        // 主动失效并重绘，让 WebView2 的透明内容覆盖整块区域。
        let _ = InvalidateRect(Some(hwnd), None, true);
        let _ = RedrawWindow(
            Some(hwnd),
            None,
            None,
            RDW_INVALIDATE | RDW_UPDATENOW | RDW_ALLCHILDREN,
        );
    }
    Ok(())
}
pub fn set_editor_mode(window: &WebviewWindow, active: bool) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    let owner = progman();

    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        if active {
            EDITOR_ACTIVE.store(true, Ordering::Relaxed);
            let next = style & !WS_EX_NOACTIVATE.0;
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next as isize);
            set_hit_regions(window, &[], true)?;
            let _ = ShowWindowAsync(hwnd, SW_SHOW);
            let _ = SetForegroundWindow(hwnd);
            let _ = window.set_focus();
        } else {
            let next = style | WS_EX_NOACTIVATE.0;
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next as isize);
            if !owner.0.is_null() {
                SetWindowLongPtrW(hwnd, GWL_HWNDPARENT, owner.0 as isize);
            }
            SetWindowPos(
                hwnd,
                Some(HWND_TOP),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            )
            .map_err(|error| error.to_string())?;
            EDITOR_ACTIVE.store(false, Ordering::Relaxed);
        }
    }

    Ok(())
}

pub fn bring_to_front(window: &WebviewWindow) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    let _ = window.show();
    unsafe {
        let _ = SetForegroundWindow(hwnd);
    }
    let _ = window.set_focus();
    Ok(())
}

pub fn register_desktop_context_menu() -> Result<(), String> {
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    let executable = executable.to_string_lossy();
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (key, _) = hkcu
        .create_subkey(r"Software\Classes\DesktopBackground\Shell\IconNestNewCard")
        .map_err(|error| format!("无法注册桌面右键菜单：{error}"))?;
    key.set_value("", &"用图标归巢新建分类卡片")
        .map_err(|error| format!("无法注册桌面右键菜单：{error}"))?;
    key.set_value("MUIVerb", &"用图标归巢新建分类卡片")
        .map_err(|error| format!("无法注册桌面右键菜单：{error}"))?;
    key.set_value("Icon", &format!("\"{executable}\",0"))
        .map_err(|error| format!("无法注册桌面右键菜单：{error}"))?;
    key.set_value("MultiSelectModel", &"Single")
        .map_err(|error| format!("无法注册桌面右键菜单：{error}"))?;
    let (command, _) = key
        .create_subkey("command")
        .map_err(|error| format!("无法注册桌面右键菜单：{error}"))?;
    command
        .set_value("", &format!("\"{executable}\" --new-card"))
        .map_err(|error| format!("无法注册桌面右键菜单：{error}"))?;
    Ok(())
}
