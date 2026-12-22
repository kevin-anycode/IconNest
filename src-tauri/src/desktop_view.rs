//! Filter the Explorer desktop view without touching the backing files.
use crate::model::path_key;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};
use windows::core::{Interface, Result};
use windows::Win32::Foundation::POINT;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IServiceProvider,
    CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Shell::{
    Common::ITEMIDLIST, IFolderView, IShellBrowser, IShellView, IShellWindows, SHChangeNotify,
    SHGetPathFromIDListEx, SID_STopLevelBrowser, ShellWindows, CSIDL_DESKTOP, GPFIDL_DEFAULT,
    SHCNE_CREATE, SHCNE_DELETE, SHCNF_FLUSHNOWAIT, SHCNF_IDLIST, SVGIO_ALLVIEW, SVSI_POSITIONITEM,
    SWC_DESKTOP, SWFO_NEEDDISPATCH,
};

enum Command {
    Sync(HashSet<String>),
    Restore(Sender<()>),
}

#[derive(Debug)]
pub struct DesktopView(Sender<Command>);

impl DesktopView {
    pub fn start() -> std::result::Result<Self, String> {
        let (tx, rx) = mpsc::channel();
        std::thread::Builder::new()
            .name("desktop-view".into())
            .spawn(move || unsafe {
                if CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok() {
                    run(rx);
                    CoUninitialize();
                }
            })
            .map_err(|err| err.to_string())?;
        Ok(Self(tx))
    }

    pub fn sync(&self, paths: HashSet<String>) -> std::result::Result<(), String> {
        self.0
            .send(Command::Sync(paths))
            .map_err(|_| "无法连接桌面视图".into())
    }

    pub fn restore(self) {
        let (tx, rx) = mpsc::channel();
        if self.0.send(Command::Restore(tx)).is_ok() {
            // Restoring a large desktop paces the notifications and may fall
            // back to a view refresh; give it well over a minute of headroom.
            let _ = rx.recv_timeout(Duration::from_secs(30));
        }
    }
}

fn desktop() -> Result<(IShellView, IFolderView)> {
    unsafe {
        let windows: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_LOCAL_SERVER)?;
        let dispatch = windows.FindWindowSW(
            &VARIANT::from(CSIDL_DESKTOP as i32),
            &VARIANT::default(),
            SWC_DESKTOP,
            &mut 0,
            SWFO_NEEDDISPATCH,
        )?;
        let provider: IServiceProvider = dispatch.cast()?;
        let browser: IShellBrowser = provider.QueryService(&SID_STopLevelBrowser)?;
        let shell: IShellView = browser.QueryActiveShellView()?;
        let folder: IFolderView = shell.cast()?;
        Ok((shell, folder))
    }
}

// Shell notifications are asynchronous (SHCNF_FLUSHNOWAIT) so a whole desktop
// can be filtered without Explorer blocking us per icon. Explorer silently
// drops a flood of them, though, and keeps up with roughly one every 12 ms, so
// they are spaced at that rate: ~130 icons are filtered in ~1.7 s in reading
// order, which reads as a sweep instead of a flicker.
const NOTIFY_GAP: Duration = Duration::from_millis(12);
// Explorer sometimes swallows part of a spaced batch and only applies it once
// a repeat arrives; stay quiet for a moment after a batch, then send whatever
// is still visible again.
const HIDE_COOLDOWN: Duration = Duration::from_millis(1200);
// A restored icon that has not appeared after this long means the shell lost
// the notification; the whole view is rebuilt instead.
const RESTORE_GRACE: Duration = Duration::from_millis(1500);

// Holding a 1 ms timer resolution makes the pacing above accurate instead of
// rounding every sleep up to the default 15.6 ms tick.
struct TimerResolution(bool);

impl TimerResolution {
    fn acquire() -> Self {
        Self(unsafe { windows::Win32::Media::timeBeginPeriod(1) } == 0)
    }
}

impl Drop for TimerResolution {
    fn drop(&mut self) {
        if self.0 {
            unsafe { windows::Win32::Media::timeEndPeriod(1) };
        }
    }
}

fn pace() {
    std::thread::sleep(NOTIFY_GAP);
}

// Owned desktop-relative PIDL returned by IFolderView::Item. It stays on
// the shell thread, including across a refresh of the view.
struct Icon {
    id: *mut ITEMIDLIST,
    position: Option<POINT>,
}

impl Drop for Icon {
    fn drop(&mut self) {
        unsafe { CoTaskMemFree(Some(self.id.cast())) }
    }
}

impl Icon {
    fn notify(&self, visible: bool) {
        // Only send a shell view notification for the desktop child PIDL.
        // Never delete a file, change its attributes, or change Explorer settings.
        unsafe {
            SHChangeNotify(
                if visible { SHCNE_CREATE } else { SHCNE_DELETE },
                SHCNF_IDLIST | SHCNF_FLUSHNOWAIT,
                Some(self.id.cast()),
                None,
            );
        }
    }
}

#[derive(Default)]
struct Filter {
    desired: HashSet<String>,
    hidden: HashMap<String, Icon>,
    // PIDs replaced while retrying: kept alive because Explorer may still hold
    // a queued notification that references them.
    retired: Vec<Icon>,
    // Restored paths waiting to show up in the view again.
    restored: HashMap<String, Instant>,
    count: Option<i32>,
    // Set when Explorer lost a restore notification; the runner refreshes the
    // view (which re-adds every existing icon) and then reconciles again.
    refresh_requested: bool,
    // No new hide batch before this instant; Explorer needs silence to work.
    next_hide: Option<Instant>,
}

impl Filter {
    fn restore_missing(&mut self, view: Option<&IFolderView>) -> usize {
        let stale: Vec<String> = self
            .hidden
            .keys()
            .filter(|key| !self.desired.contains(*key))
            .cloned()
            .collect();
        let mut restorable = Vec::new();
        for key in stale {
            let Some(icon) = self.hidden.remove(&key) else {
                continue;
            };
            if Path::new(key.as_str()).exists() {
                restorable.push((key, icon));
            }
        }
        let count = restorable.len();
        let timer = (count > 3).then(TimerResolution::acquire);
        let mut first = true;
        for (key, icon) in &restorable {
            if !first {
                pace();
            }
            first = false;
            icon.notify(true);
            self.restored.insert(key.clone(), Instant::now());
        }
        if count > 0 {
            // Let the shell re-create the items before moving them.
            std::thread::sleep(Duration::from_millis(250));
        }
        if let Some(view) = view {
            // Put the icons back where they were; auto-arrange would otherwise
            // repack them as they reappear.
            let mut ids: Vec<*const ITEMIDLIST> = Vec::new();
            let mut points: Vec<POINT> = Vec::new();
            for (_, icon) in &restorable {
                if let Some(point) = icon.position {
                    ids.push(icon.id.cast_const());
                    points.push(point);
                }
            }
            if !ids.is_empty() {
                let _ = unsafe {
                    view.SelectAndPositionItems(
                        ids.len() as u32,
                        ids.as_ptr(),
                        Some(points.as_ptr()),
                        SVSI_POSITIONITEM.0 as u32,
                    )
                };
            }
        }
        drop(timer);
        count
    }

    // Confirm that restored icons actually reappeared. If Explorer dropped a
    // create notification the icon stays invisible until the view is rebuilt.
    fn verify_restored(&mut self, view: &IFolderView) {
        if self.restored.is_empty() {
            return;
        }
        let Ok(present) = view_paths(view) else {
            return;
        };
        self.restored.retain(|path, _| !present.contains(path));
        if self.restored.values().any(|at| at.elapsed() >= RESTORE_GRACE) {
            self.restored.clear();
            self.refresh_requested = true;
        }
    }

    fn reconcile(&mut self, view: &IFolderView) -> Result<()> {
        self.verify_restored(view);
        let _ = self.restore_missing(Some(view));
        if self.desired.is_empty() {
            return Ok(());
        }
        let count = unsafe { view.ItemCount(SVGIO_ALLVIEW)? };
        if self.count == Some(count) {
            return Ok(());
        }
        // Stay quiet after a batch until the cooldown passes, then look at
        // what is still visible and finish the job.
        if let Some(at) = self.next_hide {
            if Instant::now() < at {
                return Ok(());
            }
        }
        let mut visible = self.collect_visible(view)?;
        // Do not mutate the desktop while enumerating its indices.
        if visible.is_empty() {
            // A view that was just obtained (or is being rebuilt after a
            // refresh) can enumerate nothing for a moment even though the
            // icons are still on screen. Poll briefly before trusting it.
            for _ in 0..6 {
                std::thread::sleep(Duration::from_millis(100));
                visible = self.collect_visible(view)?;
                if !visible.is_empty() {
                    break;
                }
            }
            if visible.is_empty() {
                self.count = Some(count);
                return Ok(());
            }
        }
        let timer = (visible.len() > 3).then(TimerResolution::acquire);
        let mut attempts = 0;
        let mut settled = false;
        loop {
            attempts += 1;
            // Reading order, so the desktop clears as a sweep instead of flickering.
            visible.sort_by_key(|(_, icon)| {
                icon.position
                    .map(|point| (point.y, point.x))
                    .unwrap_or((i32::MAX, i32::MAX))
            });
            let mut sends = 0usize;
            for (key, icon) in visible.drain(..) {
                if sends > 0 {
                    pace();
                }
                sends += 1;
                if let Some(existing) = self.hidden.get_mut(&key) {
                    // The stored PIDL may be from before an Explorer refresh;
                    // resend with the freshly enumerated one.
                    icon.notify(false);
                    let old = std::mem::replace(existing, icon);
                    self.retired.push(old);
                } else {
                    icon.notify(false);
                    self.hidden.insert(key, icon);
                }
            }
            // Explorer sometimes swallows part of a batch. Watch the count:
            // while it keeps falling the batch is being applied; once it
            // stalls, repeat whatever is still visible.
            let target = count - sends as i32;
            let deadline = Instant::now() + Duration::from_millis(1500);
            let mut last = i32::MIN;
            let mut stalled = 0;
            loop {
                std::thread::sleep(Duration::from_millis(140));
                let now = unsafe { view.ItemCount(SVGIO_ALLVIEW)? };
                if now <= target {
                    break;
                }
                if now == last {
                    stalled += 1;
                    if stalled >= 2 {
                        break;
                    }
                } else {
                    stalled = 0;
                    last = now;
                }
                if Instant::now() >= deadline {
                    break;
                }
            }
            if attempts >= 3 {
                break;
            }
            visible = self.collect_visible(view)?;
            if visible.is_empty() {
                settled = true;
                break;
            }
        }
        drop(timer);
        if settled {
            self.count = Some(unsafe { view.ItemCount(SVGIO_ALLVIEW)? });
            self.next_hide = None;
        } else {
            // Give Explorer a moment of silence before the next attempt.
            self.count = None;
            self.next_hide = Some(Instant::now() + HIDE_COOLDOWN);
        }
        Ok(())
    }

    fn collect_visible(&self, view: &IFolderView) -> Result<Vec<(String, Icon)>> {
        let count = unsafe { view.ItemCount(SVGIO_ALLVIEW)? };
        let mut path = vec![0u16; 32768];
        let mut found = Vec::new();
        for index in 0..count {
            let id = unsafe { view.Item(index)? };
            if id.is_null() {
                continue;
            }
            let mut icon = Icon {
                id,
                position: None,
            };
            if !unsafe { SHGetPathFromIDListEx(id, &mut path, GPFIDL_DEFAULT) }.as_bool() {
                continue;
            }
            let end = path.iter().position(|c| *c == 0).unwrap_or(path.len());
            let key = path_key(&String::from_utf16_lossy(&path[..end]));
            if self.desired.contains(&key) {
                icon.position = self
                    .hidden
                    .get(&key)
                    .and_then(|old| old.position)
                    .or_else(|| unsafe { view.GetItemPosition(id).ok() });
                found.push((key, icon));
            }
        }
        Ok(found)
    }
}

fn view_paths(view: &IFolderView) -> Result<HashSet<String>> {
    let count = unsafe { view.ItemCount(SVGIO_ALLVIEW)? };
    let mut paths = HashSet::new();
    let mut path = vec![0u16; 32768];
    for index in 0..count {
        let id = unsafe { view.Item(index)? };
        if id.is_null() {
            continue;
        }
        if unsafe { SHGetPathFromIDListEx(id, &mut path, GPFIDL_DEFAULT) }.as_bool() {
            let end = path.iter().position(|c| *c == 0).unwrap_or(path.len());
            paths.insert(path_key(&String::from_utf16_lossy(&path[..end])));
        }
        unsafe { CoTaskMemFree(Some(id.cast())) };
    }
    Ok(paths)
}

// Give every icon back by re-creating the tracked icons. A full view refresh
// is only the fallback: it re-adds everything but lets auto-arrange repack the
// icons, which would move the user's layout.
fn finish_restore(filter: &mut Filter, view: &mut Option<(IShellView, IFolderView)>) {
    let desired: Vec<String> = filter.desired.drain().collect();
    if view.is_none() {
        if let Ok(current) = desktop() {
            *view = Some(current);
        }
    }
    let Some((shell, folder)) = view.as_ref() else {
        return;
    };
    let tracked: Vec<String> = filter.hidden.keys().cloned().collect();
    let restored = filter.restore_missing(Some(folder));
    if restored > 0 {
        std::thread::sleep(Duration::from_millis(500));
    }
    let present = view_paths(folder).unwrap_or_default();
    let missing = desired
        .iter()
        .chain(tracked.iter())
        .any(|path| Path::new(path.as_str()).exists() && !present.contains(path));
    if missing {
        let _ = unsafe { shell.Refresh() };
    }
}

fn run(rx: Receiver<Command>) {
    let mut filter = Filter::default();
    let mut view: Option<(IShellView, IFolderView)> = None;
    let mut ticks = 0;
    loop {
        match rx.recv_timeout(Duration::from_millis(400)) {
            Ok(Command::Sync(paths)) => {
                filter.desired = paths;
                filter.count = None;
                filter.next_hide = None;
            }
            Ok(Command::Restore(done)) => {
                finish_restore(&mut filter, &mut view);
                let _ = done.send(());
                break;
            }
            Err(RecvTimeoutError::Disconnected) => {
                finish_restore(&mut filter, &mut view);
                break;
            }
            Err(RecvTimeoutError::Timeout) => {
                if filter.desired.is_empty() && filter.hidden.is_empty() {
                    continue;
                }
                // F5 normally changes the count. Also catch equal-count replacements.
                ticks = (ticks + 1) % 40;
                if ticks == 0 {
                    filter.count = None;
                }
            }
        }
        if view.is_none() {
            let Ok(current) = desktop() else {
                continue;
            };
            // Do not force a refresh here: it re-adds every icon after the
            // hide pass and only catches stale positions left by a crash.
            // A view that lacks the icons already shows the state we want.
            view = Some(current);
            filter.count = None;
            // Let Explorer finish building the view before its first batch;
            // notifications sent while it is still settling are ignored.
            std::thread::sleep(Duration::from_millis(350));
        }
        if let Some((_, folder)) = &view {
            if filter.reconcile(folder).is_err() {
                view = None;
            }
        }
        if filter.refresh_requested {
            filter.refresh_requested = false;
            filter.count = None;
            filter.next_hide = None;
            // A refresh re-adds every icon; the next reconcile hides the
            // assigned ones again.
            if let Some((shell, _)) = &view {
                let _ = unsafe { shell.Refresh() };
            }
        }
    }
}
