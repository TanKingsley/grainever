use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// 切换桌面宠物窗口的显隐
#[tauri::command]
fn toggle_pet(app: AppHandle) {
    let Some(pet) = app.get_webview_window("pet") else {
        eprintln!("[grainever] pet window not found");
        return;
    };
    let visible = pet.is_visible().unwrap_or(false);
    let res = if visible { pet.hide() } else { pet.show() };
    if let Err(e) = res {
        eprintln!("[grainever] toggle_pet failed: {e}");
    }
}

/// 只让宠物像素区域可点击：由前端做射线命中测试，透明区域设置鼠标穿透
#[tauri::command]
fn set_pet_click_through(app: AppHandle, ignore: bool) {
    if let Some(pet) = app.get_webview_window("pet") {
        if let Err(e) = pet.set_ignore_cursor_events(ignore) {
            eprintln!("[grainever] set_ignore_cursor_events failed: {e}");
        }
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

/// 默认的随记保存目录：~/Documents/拾穗随记
#[tauri::command]
fn default_storage_dir(app: AppHandle) -> Result<String, String> {
    let base = app.path().document_dir().map_err(|e| e.to_string())?;
    Ok(base.join("拾穗随记").to_string_lossy().to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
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
                        toggle_pet(app.clone());
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![toggle_pet, set_pet_click_through, write_note_markdown, default_storage_dir])
        .setup(|app| {
            // macOS：不显示 Dock 图标，做成常驻菜单栏小工具
            #[cfg(target_os = "macos")]
            let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);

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
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .visible(false)
            .build()?;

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
        .run(tauri::generate_context!())
        .expect("启动拾穗桌面端失败");
}
