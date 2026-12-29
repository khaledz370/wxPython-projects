#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod commands;
mod config;
mod files;
mod images;
mod jobs;
mod langs;
mod mkv;
mod model;
mod process;
mod subtitles;
mod translate;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, RunEvent, WindowEvent};

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .setup(|app| {
            let show_i = MenuItem::with_id(app, "open", "Open MKV Batch", true, None::<&str>)?;
            let sep_i = PredefinedMenuItem::separator(app)?;
            let quit_i = MenuItem::with_id(app, "quit", "Exit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &sep_i, &quit_i])?;

            let icon = app.default_window_icon().cloned().unwrap();
            let _tray = TrayIconBuilder::with_id("tray")
                .icon(icon)
                .tooltip("MKV Batch")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => {
                        app.state::<jobs::JobRegistry>().cancel_all();
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                        }
                    }
                })
                .build(app)?;

            Ok(())
        })
        .manage(config::SettingsState::load())
        .manage(jobs::JobRegistry::default())
        .manage(translate::TranslationService::default())
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::save_settings,
            commands::tool_status,
            commands::languages,
            commands::pick_files,
            commands::pick_folder,
            commands::scan_paths,
            commands::mkv_identify,
            commands::mux_preview,
            commands::preset_parse,
            commands::start_job,
            commands::append_job,
            commands::cancel_job,
            commands::pause_job,
            commands::image_thumb,
            commands::audio_cover,
            commands::crop_preview,
            commands::translation_status,
            commands::load_translation,
            commands::unload_translation,
            commands::download_translation,
            commands::reveal_path,
            commands::minimize_to_tray,
            commands::minimize_window,
            commands::toggle_maximize_window,
            commands::is_window_maximized,
            commands::close_window,
        ])
        .on_window_event(|window, event| {
            // Keep running and paused jobs alive in the tray. An idle window closes normally.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<jobs::JobRegistry>().any_running() {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to start MKV Batch");

    let startup = app.handle().clone();
    std::thread::spawn(move || {
        let settings = startup.state::<config::SettingsState>().get();
        if settings.auto_load_translation {
            let _ = startup
                .state::<translate::TranslationService>()
                .load(&settings.translation_folder);
        }
    });

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            handle.state::<jobs::JobRegistry>().cancel_all();
            handle.state::<translate::TranslationService>().unload();
        }
    });
}

