use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_updater::UpdaterExt;
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// 动态创建 NSPanel 子类 GrainEverPetPanel：覆盖 canBecomeKeyWindow 返回 true，
/// 这样 nonactivating panel 被点击时也能成为 key window，输入框才能接收键盘输入。
#[cfg(target_os = "macos")]
fn pet_panel_class() -> Option<&'static objc2::runtime::AnyClass> {
    use std::sync::OnceLock;
    static CACHE: OnceLock<usize> = OnceLock::new();
    let ptr = *CACHE.get_or_init(|| unsafe {
        let name = c"GrainEverPetPanel";
        if let Some(existing) = objc2::runtime::AnyClass::get(name) {
            return existing as *const objc2::runtime::AnyClass as usize;
        }
        let Some(superclass) = objc2::runtime::AnyClass::get(c"NSPanel") else {
            return 0;
        };
        let cls = objc2::ffi::objc_allocateClassPair(
            superclass as *const objc2::runtime::AnyClass,
            name.as_ptr(),
            0,
        );
        if cls.is_null() {
            return 0;
        }
        extern "C" fn can_become_key(
            _this: *mut objc2::runtime::AnyObject,
            _cmd: objc2::runtime::Sel,
        ) -> bool {
            true
        }
        extern "C" fn can_become_main(
            _this: *mut objc2::runtime::AnyObject,
            _cmd: objc2::runtime::Sel,
        ) -> bool {
            false
        }
        let Some(key_sel) = objc2::ffi::sel_registerName(c"canBecomeKeyWindow".as_ptr()) else {
            return 0;
        };
        let Some(main_sel) = objc2::ffi::sel_registerName(c"canBecomeMainWindow".as_ptr()) else {
            return 0;
        };
        let key_imp: objc2::runtime::Imp = std::mem::transmute(can_become_key as *const ());
        let main_imp: objc2::runtime::Imp = std::mem::transmute(can_become_main as *const ());
        objc2::ffi::class_addMethod(cls, key_sel, key_imp, c"B@:".as_ptr());
        objc2::ffi::class_addMethod(cls, main_sel, main_imp, c"B@:".as_ptr());
        objc2::ffi::objc_registerClassPair(cls);
        cls as usize
    });
    if ptr == 0 {
        None
    } else {
        unsafe { (ptr as *const objc2::runtime::AnyClass).as_ref() }
    }
}

/// 判断 cls 是否是 target 或其子类（包括 AppKit 自动生成的 NSKVONotifying_ 子类）
#[cfg(target_os = "macos")]
unsafe fn class_is_kind_of(
    mut cls: *const objc2::runtime::AnyClass,
    target: *const objc2::runtime::AnyClass,
) -> bool {
    while !cls.is_null() {
        if cls == target {
            return true;
        }
        cls = objc2::ffi::class_getSuperclass(cls);
    }
    false
}

/// macOS：把 Tauri 创建的普通 NSWindow 转成宠物专用 NSPanel 子类（可成为 key + nonactivatingPanel），
/// 这样它才能跨到其他应用（如 VSCode 全屏 Space）上方显示，并且输入框可编辑。
#[cfg(target_os = "macos")]
unsafe fn apply_pet_panel_props(ptr: usize, raise: bool, init_only: bool) -> (bool, usize, isize) {
    let ns_win = ptr as *mut objc2::runtime::AnyObject;
    if ns_win.is_null() {
        return (false, 0, 0);
    }
    let mut is_panel = false;
    if let Some(panel_cls) = pet_panel_class() {
        let cur_cls = objc2::ffi::object_getClass(ns_win);
        // 已经是 GrainEverPetPanel 或 AppKit 的 NSKVONotifying_ 子类时绝对不要再替换类，
        // 否则会破坏 KVO / WebView 对窗口可见性的跟踪。
        if !class_is_kind_of(cur_cls, panel_cls as *const _) {
            let old_name = if cur_cls.is_null() {
                "?".to_string()
            } else {
                std::ffi::CStr::from_ptr(objc2::ffi::object_getClassName(ns_win))
                    .to_string_lossy()
                    .to_string()
            };
            objc2::ffi::object_setClass(ns_win, panel_cls as *const _);
            eprintln!("[grainever] pet window class swapped: {old_name} -> GrainEverPetPanel");
        }
        is_panel = class_is_kind_of(objc2::ffi::object_getClass(ns_win), panel_cls as *const _);
    }
    if !init_only {
        // 再次唤出时只恢复置顶/层级/显示，不再重复改 class 或 styleMask
        let _: () = objc2::msg_send![ns_win, setHidesOnDeactivate: false];
        let behavior: usize = 1 | 16 | 256;
        let _: () = objc2::msg_send![ns_win, setCollectionBehavior: behavior];
        let _: () = objc2::msg_send![ns_win, setLevel: 25isize];
        if raise {
            let _: () = objc2::msg_send![ns_win, orderFrontRegardless];
        }
        let b: usize = objc2::msg_send![ns_win, collectionBehavior];
        let l: isize = objc2::msg_send![ns_win, level];
        return (is_panel, b, l);
    }
    // NSWindowStyleMaskNonactivatingPanel = 1 << 7 = 128
    let mask: usize = objc2::msg_send![ns_win, styleMask];
    let new_mask = mask | 128;
    let _: () = objc2::msg_send![ns_win, setStyleMask: new_mask];
    let _: () = objc2::msg_send![ns_win, setFloatingPanel: true];
    let _: () = objc2::msg_send![ns_win, setBecomesKeyOnlyIfNeeded: false];
    let _: () = objc2::msg_send![ns_win, setWorksWhenModal: true];
    let can_key: bool = objc2::msg_send![ns_win, canBecomeKeyWindow];
    if can_key {
        // 仅用于确认覆盖方法已生效
    }
    // CanJoinAllSpaces (1) | Stationary (16) | FullScreenAuxiliary (256)
    let behavior: usize = 1 | 16 | 256;
    let _: () = objc2::msg_send![ns_win, setCollectionBehavior: behavior];
    let _: () = objc2::msg_send![ns_win, setHidesOnDeactivate: false];
    // NSStatusWindowLevel = 25：高于普通窗口与全屏应用
    let _: () = objc2::msg_send![ns_win, setLevel: 25isize];
    if raise {
        let _: () = objc2::msg_send![ns_win, orderFrontRegardless];
    }
    let b: usize = objc2::msg_send![ns_win, collectionBehavior];
    let l: isize = objc2::msg_send![ns_win, level];
    if !can_key {
        eprintln!("[grainever] WARN pet panel canBecomeKeyWindow is still false");
    }
    (is_panel, b, l)
}

/// macOS：在主线程上配置宠物 NSPanel（跨桌面 / 全屏应用置顶）
#[cfg(target_os = "macos")]
fn configure_pet_floating(win: &tauri::WebviewWindow, raise: bool) {
    if let Ok(ptr) = win.ns_window() {
        if ptr.is_null() {
            return;
        }
        let addr = ptr as usize;
        let handle = win.app_handle().clone();
        let _ = handle.run_on_main_thread(move || unsafe {
            let (is_panel, b, l) = apply_pet_panel_props(addr, raise, false);
            eprintln!(
                "[grainever] pet window raise panel={is_panel} behavior={b} level={l} raise={raise}"
            );
        });
    }
}

/// 在 setup（主线程）里立即把宠物窗口转成 NSPanel
#[cfg(target_os = "macos")]
fn init_pet_panel(win: &tauri::WebviewWindow) {
    if let Ok(ptr) = win.ns_window() {
        if !ptr.is_null() {
            let (is_panel, b, l) = unsafe { apply_pet_panel_props(ptr as usize, false, true) };
            eprintln!(
                "[grainever] pet panel init panel={is_panel} behavior={b} level={l}"
            );
        }
    }
}

#[cfg(target_os = "macos")]
mod pet_native {
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct CGPoint {
        pub x: f64,
        pub y: f64,
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventCreate(source: *const c_void) -> *mut c_void;
        fn CGEventGetLocation(event: *mut c_void) -> CGPoint;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: *const c_void);
    }

    /// 全局鼠标位置（主屏左上角为原点，单位 point），与 CGDisplayBounds / CGWindow 坐标一致
    pub fn cursor_cg_points() -> Option<CGPoint> {
        unsafe {
            let ev = CGEventCreate(std::ptr::null());
            if ev.is_null() {
                return None;
            }
            let p = CGEventGetLocation(ev);
            CFRelease(ev as *const c_void);
            Some(p)
        }
    }
}

/// 获取全局鼠标位置（主屏左上角原点，单位 point，与 CGDisplayBounds 一致）
fn cursor_global_points(_app: &AppHandle) -> Option<(f64, f64)> {
    #[cfg(target_os = "macos")]
    {
        let p = pet_native::cursor_cg_points()?;
        Some((p.x, p.y))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let p = _app.cursor_position().ok()?;
        Some((p.x, p.y))
    }
}

/// 返回鼠标相对宠物窗口左上角的本地坐标（多屏 / 不同缩放比例下都准确）
#[tauri::command]
fn pet_cursor_local(app: AppHandle) -> Option<serde_json::Value> {
    let pet = app.get_webview_window("pet")?;
    let (cx, cy) = cursor_global_points(&app)?;
    let pos = pet.outer_position().ok()?;
    let scale = pet.scale_factor().ok()?.max(0.1);
    let wx = pos.x as f64 / scale;
    let wy = pos.y as f64 / scale;
    Some(serde_json::json!({ "x": cx - wx, "y": cy - wy }))
}

/// 如果宠物窗口不在鼠标所在的显示器上（比如被拖到副屏/侧屏），唤出时把它移到当前显示器右下角附近
/// 返回 true 表示宠物原本不在当前鼠标所在的显示器上（已移动过来）
fn place_pet_on_cursor_monitor(app: &AppHandle, pet: &tauri::WebviewWindow) -> bool {
    let Some((cx, cy)) = cursor_global_points(app) else { return false };
    let Ok(Some(mon)) = app.monitor_from_point(cx, cy) else { return false };
    let mpos = mon.position();
    let msize = mon.size();
    let scale = mon.scale_factor();
    let pet_pos = pet.outer_position().ok();
    let pet_size = pet.outer_size().ok();
    eprintln!(
        "[grainever] pet-place cursor=({:.0},{:.0}) mon=({},{}) {}x{} scale={} pet_pos={:?} pet_size={:?}",
        cx, cy, mpos.x, mpos.y, msize.width, msize.height, scale, pet_pos, pet_size
    );
    // 窗口逻辑尺寸固定为 240x300；用目标显示器缩放换算成物理像素
    let (pw, ph) = ((240.0 * scale) as i32, (300.0 * scale) as i32);
    let (mw, mh) = (msize.width as i32, msize.height as i32);
    let (px, py) = pet_pos.map(|p| (p.x, p.y)).unwrap_or((i32::MIN, i32::MIN));
    // 用窗口中心点判断是否真正在当前显示器内：只露出一点边角（例如切换分辨率后留在屏幕外）也要召回
    let center_x = px + pw / 2;
    let center_y = py + ph / 2;
    let inside = center_x >= mpos.x
        && center_x < mpos.x + mw
        && center_y >= mpos.y
        && center_y < mpos.y + mh;
    let margin = (40.0 * scale) as i32;
    let min_x = mpos.x + margin;
    let max_x = (mpos.x + mw - pw - margin).max(min_x);
    let min_y = mpos.y + margin;
    let max_y = (mpos.y + mh - ph - margin).max(min_y);
    if !inside || px < min_x || px > max_x || py < min_y || py > max_y {
        // 完全不在当前屏幕时放到右下角；部分超出屏幕时夹回可见区域
        let (x, y) = if inside {
            (px.clamp(min_x, max_x), py.clamp(min_y, max_y))
        } else {
            (max_x, max_y)
        };
        eprintln!("[grainever] move pet to cursor monitor at physical {x},{y}");
        let _ = pet.set_position(tauri::PhysicalPosition::new(x, y));
        return true;
    }
    false
}

/// 显示宠物窗口（用于待办到点主动提醒）
#[tauri::command]
fn show_pet(app: AppHandle) {
    let Some(pet) = app.get_webview_window("pet") else {
        return;
    };
    place_pet_on_cursor_monitor(&app, &pet);
    let _ = pet.set_visible_on_all_workspaces(true);
    let _ = pet.set_ignore_cursor_events(false);
    let _ = pet.show();
    let _ = app.emit("pet-visibility", true);
    #[cfg(target_os = "macos")]
    configure_pet_floating(&pet, true);
}

/// 隐藏宠物窗口
#[tauri::command]
fn hide_pet(app: AppHandle) {
    if let Some(pet) = app.get_webview_window("pet") {
        let _ = pet.hide();
        let _ = app.emit("pet-visibility", false);
    }
}

/// 显示并聚焦主窗口（宠物提醒点击等场景）
#[tauri::command]
fn show_main_window(app: AppHandle) {
    show_main(&app);
}

/// 切换桌面宠物窗口的显隐
#[tauri::command]
fn toggle_pet(app: AppHandle) {
    let Some(pet) = app.get_webview_window("pet") else {
        eprintln!("[grainever] pet window not found");
        return;
    };
    let visible = pet.is_visible().unwrap_or(false);
    // 如果宠物在别的显示器上，按快捷键时先把它召回到当前显示器，而不是直接隐藏
    let moved = place_pet_on_cursor_monitor(&app, &pet);
    eprintln!("[grainever] toggle_pet visible={visible} moved={moved}");
    let res = if visible && !moved {
        let r = pet.hide();
        let _ = app.emit("pet-visibility", false);
        r
    } else {
        let _ = pet.set_visible_on_all_workspaces(true);
        // 唤出时先恢复可交互，随后由前端射线检测决定透明区域是否穿透
        let _ = pet.set_ignore_cursor_events(false);
        let shown = pet.show();
        let _ = app.emit("pet-visibility", true);
        #[cfg(target_os = "macos")]
        configure_pet_floating(&pet, true);
        shown
    };
    if let Err(e) = res {
        eprintln!("[grainever] toggle_pet failed: {e}");
    }
}

/// 只让宠物像素区域可点击：由前端做射线命中测试，透明区域设置鼠标穿透
#[tauri::command]
fn set_pet_global_shortcut(app: AppHandle, shortcut: String) -> Result<(), String> {
    let next = shortcut.trim();
    if next.is_empty() {
        return Err("快捷键不能为空".into());
    }
    app.global_shortcut()
        .unregister_all()
        .map_err(|e| format!("取消旧快捷键失败: {e}"))?;
    if let Err(e) = app.global_shortcut().register(next) {
        // 注册失败时尽量恢复默认全局快捷键，避免彻底丢失唤宠入口
        let _ = app.global_shortcut().register("Alt+Space");
        return Err(format!("注册快捷键失败: {e}"));
    }
    eprintln!("[grainever] global pet shortcut updated to {next}");
    Ok(())
}

#[tauri::command]
fn set_pet_click_through(app: AppHandle, ignore: bool) {
    if let Some(pet) = app.get_webview_window("pet") {
        match pet.set_ignore_cursor_events(ignore) {
            Ok(()) => eprintln!("[grainever] click_through ignore={ignore}"),
            Err(e) => eprintln!("[grainever] set_ignore_cursor_events failed: {e}"),
        }
    }
}

/// 前端宠物调试日志（写入 stderr 便于排查）
#[tauri::command]
fn log_pet(msg: String) {
    eprintln!("[grainever] pet-debug: {msg}");
}

/// 宠物气泡打开编辑时临时降低窗口层级，让输入法候选窗能显示在宠物之上；关闭后恢复置顶
#[tauri::command]
fn set_pet_editing(app: AppHandle, editing: bool) {
    #[cfg(target_os = "macos")]
    {
        let Some(pet) = app.get_webview_window("pet") else { return };
        let Ok(ptr) = pet.ns_window() else { return };
        if ptr.is_null() {
            return;
        }
        let addr = ptr as usize;
        let visible = pet.is_visible().unwrap_or(false);
        let _ = app.run_on_main_thread(move || unsafe {
            use objc2::runtime::AnyObject;
            let ns_win = addr as *mut AnyObject;
            // 编辑时降到普通窗口之上最低层（1），让输入法候选窗可以浮在宠物之上；
            // 注意 collectionBehavior 不能混用 CanJoinAllSpaces 与 MoveToActiveSpace，
            // 否则 AppKit 会在重新唤出时触发断言崩溃。
            let level: isize = if editing { 1 } else { 25 };
            let _: () = objc2::msg_send![ns_win, setLevel: level];
            let behavior: usize = 1 | 16 | 256;
            let _: () = objc2::msg_send![ns_win, setCollectionBehavior: behavior];
            // 只有宠物当前可见时才置前；否则会把启动时默认隐藏的宠物窗口强行显示出来
            if visible {
                let _: () = objc2::msg_send![ns_win, orderFrontRegardless];
            }
            eprintln!("[grainever] pet level={level} editing={editing} visible={visible}");
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, editing);
    }
}

/// 读取系统剪贴板纯文本（macOS NSPasteboard；仅本地内存使用，不写日志）
#[tauri::command]
fn read_clipboard_text() -> Option<String> {
    #[cfg(target_os = "macos")]
    unsafe {
        use objc2::runtime::AnyObject;
        use objc2::{class, msg_send};
        let pb: *mut AnyObject = msg_send![class!(NSPasteboard), generalPasteboard];
        if pb.is_null() {
            return None;
        }
        let ns_type: *mut AnyObject = msg_send![
            class!(NSString),
            stringWithUTF8String: c"public.utf8-plain-text".as_ptr()
        ];
        if ns_type.is_null() {
            return None;
        }
        let s: *mut AnyObject = msg_send![pb, stringForType: ns_type];
        if s.is_null() {
            return None;
        }
        let utf8: *const std::ffi::c_char = msg_send![s, UTF8String];
        if utf8.is_null() {
            return None;
        }
        let text = std::ffi::CStr::from_ptr(utf8).to_string_lossy().to_string();
        if text.is_empty() {
            None
        } else {
            Some(text)
        }
    }
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        let mut clipboard = arboard::Clipboard::new().ok()?;
        let text = clipboard.get_text().ok()?;
        if text.trim().is_empty() {
            None
        } else {
            Some(text)
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        None
    }
}

fn show_main(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.set_focus();
    }
}


/// macOS「服务」菜单集成：其他应用选中文字 → 右键 → 服务 → 发送至拾穗
/// 由 Info.plist 的 NSServices 声明 NSPortName=GrainEver / NSMessage=sendToGrainever；
/// 运行时给 NSApp delegate 动态添加 `sendToGrainever:userData:error:` 方法，读取剪贴板选中文本并通知前端。
#[cfg(target_os = "macos")]
mod macos_service {
    use std::ffi::{c_char, CStr};
    use std::sync::OnceLock;

    use objc2::ffi::{class_addMethod, object_getClass, sel_registerName};
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{class, msg_send};
    use tauri::{AppHandle, Emitter};

    static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

    extern "C" fn service_handler(
        _this: *mut AnyObject,
        _cmd: Sel,
        pboard: *mut AnyObject,
        _user_data: *mut AnyObject,
        _error: *mut *mut AnyObject,
    ) {
        eprintln!("[grainever] service invoked, pboard={:?}", pboard);
        let Some(text) = (unsafe { pasteboard_string(pboard) }) else {
            eprintln!("[grainever] service: no text on pasteboard");
            return;
        };
        let text = text.trim().to_string();
        eprintln!("[grainever] service received {} chars", text.chars().count());
        if text.is_empty() {
            return;
        }
        if let Some(handle) = APP_HANDLE.get() {
            match handle.emit("send-selected-text", text) {
                Ok(()) => eprintln!("[grainever] service emitted send-selected-text"),
                Err(e) => eprintln!("[grainever] service emit failed: {e}"),
            }
        } else {
            eprintln!("[grainever] service: APP_HANDLE not set");
        }
    }

    unsafe fn pasteboard_string(pboard: *mut AnyObject) -> Option<String> {
        if pboard.is_null() {
            return None;
        }
        let type_str: *mut AnyObject = msg_send![
            class!(NSString),
            stringWithUTF8String: c"public.utf8-plain-text".as_ptr()
        ];
        if type_str.is_null() {
            return None;
        }
        let ns_string: *mut AnyObject =
            msg_send![pboard, stringForType: type_str];
        if ns_string.is_null() {
            return None;
        }
        let utf8: *const c_char = msg_send![ns_string, UTF8String];
        if utf8.is_null() {
            return None;
        }
        Some(CStr::from_ptr(utf8).to_string_lossy().to_string())
    }

    pub fn register(app: &AppHandle) {
        let _ = APP_HANDLE.set(app.clone());
        unsafe {
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            if ns_app.is_null() {
                eprintln!("[grainever] macOS service: NSApplication unavailable");
                return;
            }
            let delegate: *mut AnyObject = msg_send![ns_app, delegate];
            if delegate.is_null() {
                eprintln!("[grainever] macOS service: NSApp delegate is null, skip");
                return;
            }
            // 服务消息会发给 NSApp 的 servicesProvider（默认可能是 delegate，显式设置更稳）
            let provider: *mut AnyObject = msg_send![ns_app, servicesProvider];
            eprintln!("[grainever] servicesProvider before: {provider:?}");
            let _: () = msg_send![ns_app, setServicesProvider: delegate];
            let cls = object_getClass(delegate) as *mut AnyClass;
            let Some(sel) = sel_registerName(c"sendToGrainever:userData:error:".as_ptr()) else {
                return;
            };
            let imp: Imp = std::mem::transmute(service_handler as *const ());
            let ok = class_addMethod(cls, sel, imp, c"v@:@@^@".as_ptr());
            eprintln!("[grainever] macOS service handler registered: {}", ok.as_bool());
        }
    }
}

/// 把一条随记以 Markdown 写入用户指定的目录（同名覆盖）
#[tauri::command]
fn write_note_markdown(dir: String, filename: String, content: String) -> Result<String, String> {
    let safe_name: String = filename
        .chars()
        .map(|c| if c == '/' || c == '\\' || c == ':' || c == '\0' { '_' } else { c })
        .collect();
    let path = std::path::Path::new(&dir);
    std::fs::create_dir_all(path).map_err(|e| e.to_string())?;
    let file = path.join(safe_name);
    std::fs::write(&file, content).map_err(|e| e.to_string())?;
    Ok(file.to_string_lossy().to_string())
}

/// 导出文件到保存目录下的相对路径（支持日记/、报告/ 等子目录；禁止绝对路径和 .. 越界）
#[tauri::command]
fn write_export_file(dir: String, relative_path: String, content: String) -> Result<String, String> {
    use std::path::Component;
    let rel = std::path::Path::new(&relative_path);
    if rel.is_absolute()
        || rel.components().any(|c| {
            matches!(
                c,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err("非法的导出路径".into());
    }
    let base = std::path::Path::new(&dir);
    std::fs::create_dir_all(base).map_err(|e| e.to_string())?;
    let file = base.join(rel);
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&file, content).map_err(|e| e.to_string())?;
    Ok(file.to_string_lossy().to_string())
}

/// 默认的随记保存目录：~/Documents/拾穗随记
#[tauri::command]
fn default_storage_dir(app: AppHandle) -> Result<String, String> {
    let base = app.path().document_dir().map_err(|e| e.to_string())?;
    Ok(base.join("拾穗随记").to_string_lossy().to_string())
}

/// 保存前端生成的数据 URL（PNG data:image/png;base64,...）到用户选择的路径
#[tauri::command]
fn save_png_file(path: String, data: String) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let b64 = data
        .split_once(',')
        .map(|(_, rest)| rest)
        .unwrap_or(data.as_str());
    let bytes = STANDARD
        .decode(b64.trim())
        .map_err(|e| format!("PNG 数据解码失败：{e}"))?;
    if let Some(parent) = std::path::Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path)
}

fn find_local_chrome() -> Option<String> {
    if let Ok(p) = std::env::var("CHROME_PATH") {
        if std::path::Path::new(&p).exists() {
            return Some(p);
        }
    }
    #[cfg(target_os = "macos")]
    let candidates = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    ];
    #[cfg(target_os = "windows")]
    let candidates = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Chromium\Application\chrome.exe",
        r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe",
    ];
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let candidates: [&str; 0] = [];
    for p in candidates {
        if std::path::Path::new(p).exists() {
            return Some(p.to_string());
        }
    }
    #[cfg(target_os = "linux")]
    {
        // Linux：候选路径之外，再探测 PATH 上的常见浏览器可执行文件
        for name in [
            "google-chrome",
            "google-chrome-stable",
            "chromium",
            "chromium-browser",
            "microsoft-edge",
        ] {
            if command_on_path(name) {
                return Some(name.to_string());
            }
        }
    }
    None
}

/// 判断某个命令是否位于 PATH 上（用于 Linux 下查找浏览器可执行文件）
#[cfg(target_os = "linux")]
fn command_on_path(name: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|dir| dir.join(name).is_file()))
        .unwrap_or(false)
}

/// 用系统默认浏览器打开 http/https 链接（登录页官网入口等）
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let url = url.trim();
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("仅支持打开 http/https 链接".into());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", url])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 用本地无头 Chrome/Chromium 把完整刊物 HTML 打印成 PDF（A4，保留纸面配色）
#[tauri::command]
fn export_report_pdf(path: String, html: String) -> Result<String, String> {
    use std::process::Command;
    use std::time::{SystemTime, UNIX_EPOCH};

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_dir = std::env::temp_dir().join(format!("grainever-pdf-{stamp}"));
    std::fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;
    let html_path = tmp_dir.join("report.html");
    std::fs::write(&html_path, html).map_err(|e| e.to_string())?;

    let out_path = std::path::PathBuf::from(&path);
    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let _ = std::fs::remove_file(&out_path);

    let chrome = find_local_chrome().unwrap_or_else(|| "google-chrome".to_string());
    let profile_dir = tmp_dir.join("profile");
    let pdf_arg = format!("--print-to-pdf={}", out_path.display());
    let file_url = format!(
        "file://{}",
        html_path.to_string_lossy().replace(' ', "%20")
    );
    let output = Command::new(&chrome)
        .args([
            "--headless=new",
            "--disable-gpu",
            "--no-pdf-header-footer",
            "--print-to-pdf-no-header",
            "--run-all-compositor-stages-before-draw",
            "--virtual-time-budget=1500",
        ])
        .arg(format!("--user-data-dir={}", profile_dir.display()))
        .arg(&pdf_arg)
        .arg(&file_url)
        .output();

    let res = match output {
        Ok(o) if o.status.success() && out_path.exists() => Ok(path.clone()),
        Ok(o) => {
            let stderr = String::from_utf8_lossy(&o.stderr);
            let tail: String = stderr.chars().rev().take(600).collect::<String>().chars().rev().collect();
            Err(format!("PDF 导出失败（{}）：{}", o.status, tail.trim()))
        }
        Err(e) => Err(format!(
            "无法启动本地 Chrome/Chromium 导出 PDF（{}）：{}；可通过环境变量 CHROME_PATH 指定浏览器路径",
            chrome, e
        )),
    };
    let _ = std::fs::remove_dir_all(&tmp_dir);
    res
}

/// 返回当前桌面端版本号（用于账户弹窗显示）
#[tauri::command]
fn get_app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[derive(serde::Serialize)]
struct UpdateCheckResult {
    available: bool,
    version: String,
    current_version: String,
    notes: Option<String>,
    date: Option<String>,
}

/// 检查桌面端是否有新版本（Tauri updater，走 latest.json）
#[tauri::command]
async fn check_update(app: AppHandle) -> Result<UpdateCheckResult, String> {
    let current = app.package_info().version.to_string();
    let updater = app
        .updater()
        .map_err(|e| format!("更新服务尚未配置：{e}"))?;
    match updater
        .check()
        .await
        .map_err(|e| format!("检查更新失败：{e}"))?
    {
        Some(update) => Ok(UpdateCheckResult {
            available: true,
            version: update.version.clone(),
            current_version: update.current_version.clone(),
            notes: update.body.clone(),
            date: update.date.map(|d| d.to_string()),
        }),
        None => Ok(UpdateCheckResult {
            available: false,
            version: current.clone(),
            current_version: current,
            notes: None,
            date: None,
        }),
    }
}

/// 下载并安装新版本，随后自动重启应用
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<String, String> {
    let updater = app
        .updater()
        .map_err(|e| format!("更新服务尚未配置：{e}"))?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|e| format!("检查更新失败：{e}"))?
    else {
        return Ok("当前已是最新版本".into());
    };
    let version = update.version.clone();
    update
        .download_and_install(|_chunk, _total| {}, || {})
        .await
        .map_err(|e| format!("下载安装更新失败：{e}"))?;
    app.restart();
    #[allow(unreachable_code)]
    Ok(version)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // 单实例：只允许一个拾穗进程（避免出现两只宠物、快捷键被旧实例占用）
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }))
        // 本地 SQLite 缓存（离线时间线 / 待推送队列）
        .plugin(tauri_plugin_sql::Builder::default().build())
        // 开机自启（LaunchAgent），自启时带 --hidden 参数驻留托盘
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        // 自动更新（发布时在 tauri.conf.json 配置 endpoints / pubkey 并签名即可启用）
        .plugin(tauri_plugin_updater::Builder::new().build())
        // 原生目录选择（设置「存储」页选择随记保存位置）
        .plugin(tauri_plugin_dialog::init())
        // 全局快捷键 Alt+Space 唤出/隐藏宠物
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        eprintln!("[grainever] global shortcut Alt+Space pressed");
                        toggle_pet(app.clone());
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            toggle_pet,
            set_pet_global_shortcut,
            show_pet,
            hide_pet,
            show_main_window,
            set_pet_click_through,
            write_note_markdown,
            write_export_file,
            default_storage_dir,
            save_png_file,
            export_report_pdf,
            log_pet,
            pet_cursor_local,
            read_clipboard_text,
            set_pet_editing,
            open_external_url,
            get_app_version,
            check_update,
            install_update
        ])
        .setup(|app| {
            // macOS：保持常规激活策略（显示 Dock 图标）；Accessory 策略会导致主窗口无法正常进入全屏/最大化

            #[cfg(target_os = "macos")]
            macos_service::register(app.handle());

            // 开机自启带 --hidden 参数时不弹出主窗口
            let launched_hidden = std::env::args().any(|a| a == "--hidden");
            if launched_hidden {
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.hide();
                }
            }

            // 宠物窗口：透明、无边框、置顶、不占 Dock / 任务栏，默认隐藏
            WebviewWindowBuilder::new(
                app,
                "pet",
                WebviewUrl::App("index.html?window=pet".into()),
            )
            .title("拾穗")
            .inner_size(240.0, 300.0)
            .transparent(true)
            .decorations(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .visible(false)
            .build()?;
            #[cfg(target_os = "macos")]
            if let Some(pet) = app.get_webview_window("pet") {
                init_pet_panel(&pet);
                // NSPanel 初始化后显式隐藏一次，避免首次启动宠物窗口自动显示
                let _ = pet.hide();
                eprintln!(
                    "[grainever] pet initial visible={:?}",
                    pet.is_visible().unwrap_or(false)
                );
            }
            if let Some(pet) = app.get_webview_window("pet") {
                place_pet_on_cursor_monitor(app.handle(), &pet);
                let _ = pet.hide();
            }
            if std::env::args().any(|a| a == "--show-pet") {
                if let Some(pet) = app.get_webview_window("pet") {
                    let _ = pet.set_visible_on_all_workspaces(true);
                    let _ = pet.set_ignore_cursor_events(false);
                    let _ = pet.show();
                    #[cfg(target_os = "macos")]
                    configure_pet_floating(&pet, true);
                }
            }

            // 托盘图标与菜单
            let add_i = MenuItem::with_id(app, "add", "记一条碎片", true, None::<&str>)?;
            let show_i = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
            let pet_i = MenuItem::with_id(app, "pet", "唤出 / 隐藏宠物", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "退出拾穗", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&add_i, &show_i, &pet_i, &quit_i])?;
            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .show_menu_on_left_click(false)
                .tooltip("拾穗")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "add" => {
                        show_main(app);
                        let _ = app.emit("open-composer", ());
                    }
                    "show" => show_main(app),
                    "pet" => toggle_pet(app.clone()),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon().cloned() {
                tray = tray.icon(icon);
            }
            tray.build(app)?;

            // 全局快捷键 Alt+Space 唤出/隐藏宠物
            let shortcut = Shortcut::new(Some(Modifiers::ALT), Code::Space);
            if let Err(e) = app.global_shortcut().register(shortcut) {
                eprintln!("[grainever] register Alt+Space FAILED: {e}");
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            // 关闭主窗口直接退出应用（不再隐藏到托盘）
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let app = window.app_handle().clone();
                    if window.is_fullscreen().unwrap_or(false) {
                        // 全屏时直接隐藏/退出容易让 macOS 残留全屏 Space 黑屏；
                        // 先退出全屏，等全屏动画结束后再真正退出进程。
                        let win = window.clone();
                        let _ = window.set_fullscreen(false);
                        std::thread::spawn(move || {
                            for _ in 0..15 {
                                std::thread::sleep(std::time::Duration::from_millis(100));
                                if !win.is_fullscreen().unwrap_or(false) {
                                    break;
                                }
                            }
                            app.exit(0);
                        });
                    } else {
                        app.exit(0);
                    }
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("启动拾穗桌面端失败");

    app.run(|app_handle, event| {
        #[cfg(target_os = "macos")]
        {
            if let tauri::RunEvent::Reopen { .. } = event {
                show_main(app_handle);
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (app_handle, event);
        }
    });
}
