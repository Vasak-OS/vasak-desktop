// Core modules
mod app_url;
mod constants;
mod dbus_pool;
mod error;
mod listo;
mod logger;
mod structs;

// Feature modules
mod airplane_mode;
mod applets;
mod artwork;
mod assistant;
mod audio;
mod audio_input;
mod audio_native;
mod bluetooth_audio_profile;
mod bookmarks;
/// La lógica de lectura del calendario desde el almacén local. Vive aparte de
/// `commands/calendar.rs` (el envoltorio fino de Tauri) para que sus funciones
/// y sus pruebas cuenten para la cobertura; ver la cabecera del módulo.
mod calendar_store;
mod clipboard;
mod commands;
mod connect;
mod dbus_service;
pub mod do_not_disturb;
mod eventloops;
pub mod game_mode;
pub mod keep_awake;
pub mod night_light;
/// Where the translations live.
///
/// The i18n plugin resolves them at runtime and only probes paths relative to
/// the executable and the working directory, none of which exist once the
/// binary is installed in /usr/bin — a packaged build would render raw keys.
fn locales_dir() -> Option<String> {
    let candidates = [
        std::path::PathBuf::from("locales"),
        std::path::PathBuf::from("src-tauri/locales"),
        std::path::PathBuf::from("/usr/share/vasak-desktop/locales"),
    ];

    candidates
        .into_iter()
        .find(|path| path.is_dir())
        .map(|path| path.to_string_lossy().into_owned())
}

/// Startup language from the session locale, falling back to Spanish, which is
/// what the shell shipped with before it was translatable.
fn default_locale() -> String {
    let raw = std::env::var("LC_ALL")
        .or_else(|_| std::env::var("LC_MESSAGES"))
        .or_else(|_| std::env::var("LANG"))
        .unwrap_or_default();

    match raw.split(['_', '.', '@']).next().unwrap_or("") {
        "en" => "en".to_string(),
        _ => "es".to_string(),
    }
}

mod desktop_watcher;
mod downloads_watch;
mod gtk_utils;
mod inotify_rafaga;
mod menu_display;
mod menu_manager;
mod menu_watcher;
mod monitor_manager;
mod notifications;
mod panel_autohide;
mod panel_position;
mod screen_time;
mod session_lock;
pub mod system_stats;
mod tray;
mod utils;
mod window_manager;
mod windows_apps;

use assistant::{
    assistant_available, assistant_cancel_action, assistant_capabilities, assistant_chat_turn,
    assistant_confirm_action, assistant_history, assistant_new_conversation, assistant_status,
};
use commands::{
    allow_wallpaper_asset, batch_invoke, battery_exists, battery_fetch_info, calendar_locations,
    calendar_occurrences, calendar_tasks, clear_notifications, delete_notification,
    detect_display_server, dismiss_applet, dismiss_popups, equalizer_set_enabled,
    equalizer_set_gain, equalizer_set_preset, equalizer_state, get_airplane_mode,
    get_all_notifications, get_audio_devices, get_audio_input_devices, get_audio_outputs,
    get_audio_volume, get_battery_info, get_do_not_disturb, get_game_mode, get_keep_awake,
    get_keyboard_layout, get_last_log_lines, get_launcher_entries, get_log_file_path,
    get_menu_items, get_microphone, get_tray_items, get_tray_menu, get_tray_popup_data,
    get_windows, get_workspaces, hide_assistant, hide_clipboard, hide_control_center,
    hide_wallpaper_picker, init_sni_watcher, invoke_notification_action, list_bookmarks,
    log_from_frontend, logout, music_artwork, music_next_track, music_now_playing,
    music_play_pause, music_players, music_previous_track, music_raise, music_select_player,
    music_set_loop, music_set_position, music_set_shuffle, music_set_volume, music_stop,
    next_keyboard_layout, open_app, open_bookmark, open_calendar, open_settings,
    open_settings_section, open_tray_popup, phoenix_authorize, phoenix_info, prepare_wallpaper,
    present_window, privacy_in_use, privacy_stop_screen, read_log_file, reboot,
    request_calendar_access_again, send_notify, set_airplane_mode, set_audio_device,
    set_audio_input_device, set_audio_output, set_audio_volume, set_clipboard_escape_claim,
    set_do_not_disturb, set_game_mode, set_keep_awake, set_menu_button, set_microphone_volume,
    set_panel_input_region, show_osd, show_panel, shutdown, surface_is_shown, suspend,
    switch_workspace, toggle_applet, toggle_assistant, toggle_audio_mute, toggle_clipboard,
    toggle_connect_menu, toggle_control_center, toggle_menu, toggle_microphone_mute,
    toggle_session_popup, toggle_wallpaper_picker, toggle_window, tray_item_activate,
    tray_item_secondary_activate, tray_menu_item_click, tray_popup_click, unblock_radios,
    wallpaper_catalog, wallpaper_pixels, weather_cached, weather_claim, weather_invalidate,
    weather_place, weather_release, weather_store, WeatherCache,
};
use connect::{
    connect_confirm_pairing, connect_enable_input, connect_launch_app, connect_list_apps,
    connect_list_cameras, connect_list_devices, connect_list_peers, connect_list_running,
    connect_peer_input_access, connect_pending_pairing, connect_request_pairing,
    connect_revoke_input, connect_second_screen_state, connect_start_second_screen,
    connect_start_webcam, connect_stop_app, connect_stop_second_screen, connect_stop_webcam,
    connect_webcam_state,
};
use dbus_pool::DbusPool;
use eventloops::{setup_dbus_service, setup_windows_monitoring};
use monitor_manager::watch_monitor_changes;
use std::sync::{Arc, RwLock};
use structs::SystrayPopupState;
use structs::WMState;
use tauri::{Listener, Manager};
use tokio::sync::watch;
use tray::create_tray_manager;
use window_manager::WindowManager;
use windows_apps::{
    create_assistant_window, create_clipboard_window, create_control_center_window,
    create_desktops, create_panels, relocate_assistant, relocate_control_center, relocate_panel,
};

/// Shared latch signaled by the frontend when the panel has painted.
/// Registered *before* `create_panels` so no events are missed.
pub(crate) struct PanelReadyLatch(pub(crate) watch::Sender<bool>);

use applets::{
    audio::AudioApplet,
    battery::BatteryApplet,
    bluetooth::BluetoothApplet,
    brightness::BrightnessApplet,
    compositor::CompositorApplet,
    connect::ConnectApplet,
    equalizer::EqualizerApplet,
    keyboard_leds::KeyboardLedsApplet,
    manager::{AppletManager, AppletPriority},
    music::MusicApplet,
    network::NetworkApplet,
    network_rate::NetworkRateApplet,
    notifications::NotificationApplet,
    privacidad::PrivacidadApplet,
    system_resources::SystemResourcesApplet,
    tray::TrayApplet,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Antes que nada: desde acá el registro se vuelca solo cada pocos segundos.
    //
    // Va primero porque lo que viene después —construir Tauri, arrancar los
    // plugins— es justo el tramo que no llegaba al archivo cuando el proceso
    // moría, y es el que se quiere leer cuando el escritorio no aparece.
    logger::volcar_cada_tanto();
    logger::log_info("Vasak Desktop iniciando...");

    let window_manager = Arc::new(RwLock::new(
        WindowManager::new().expect("Failed to initialize window manager"),
    ));

    let cached_windows = Arc::new(parking_lot::RwLock::new(None));

    let wm_state = WMState {
        window_manager: window_manager.clone(),
        cached_windows: Arc::clone(&cached_windows),
    };

    let tray_manager = create_tray_manager();

    tauri::Builder::default()
        .manage(wm_state)
        .manage(tray_manager)
        .manage(tray::launcher_entry::create_launcher_entry_store())
        .manage(SystrayPopupState(std::sync::Mutex::new(None)))
        .manage(WeatherCache::default())
        .manage(connect::PendingPairing::default())
        .plugin(tauri_plugin_positioner::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_config_manager::init())
        .plugin(tauri_plugin_user_data::init())
        .plugin(tauri_plugin_network_manager::init())
        .plugin(tauri_plugin_bluetooth_manager::init())
        // Brillo por monitor y configuración de la luz nocturna
        // (vasak-desktop#178, #189). Con `prefetch_ddc`: los monitores externos
        // se buscan una vez al iniciar la sesión, en segundo plano, y quedan
        // guardados hasta que el kernel avisa que se conectó o desconectó uno.
        // Así abrir el centro nunca espera a `ddcutil`: lee lo guardado. Sin
        // monitores externos no se llama a `ddcutil` en absoluto.
        .plugin(
            tauri_plugin_display_manager::Builder::new()
                .prefetch_ddc(true)
                .build(),
        )
        // El perfil de energía de power-profiles-daemon (vasak-desktop#189). El
        // plugin guarda una copia que mantienen las señales de D-Bus: leerlo no
        // va al bus, y nada sondea. Sin el demonio queda «no disponible».
        .plugin(tauri_plugin_power_profiles::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_vicons::init())
        .plugin(tauri_plugin_i18n_vsk::init_with_path(
            Some(default_locale()),
            locales_dir(),
        ))
        .plugin(tauri_plugin_opener::init())
        // El diario del sistema, con el nombre de esta aplicación. Va **primero**
        // de todos los plugins: instala el gancho de pánico, y un pánico mientras
        // arranca otro plugin es de los más probables y de los que menos rastro
        // dejan — sin esto sólo queda un volcado de núcleo sin símbolos.
        .plugin(tauri_plugin_vsk_journal::init())
        .plugin(tauri_plugin_vsk_contextual_menu::init())
        // El almacén del sistema: los eventos del panel, del centro de control
        // y de los widgets, con el dueño del sincronizador comprobado, y el
        // aviso de lo nuevo del calendario para todas las ventanas.
        .plugin(tauri_plugin_vsk_store::init(&["calendar"]))
        .invoke_handler(tauri::generate_handler![
            batch_invoke,
            privacy_in_use,
            privacy_stop_screen,
            toggle_applet,
            dismiss_applet,
            dismiss_popups,
            system_stats::system_stats,
            weather_cached,
            weather_claim,
            weather_invalidate,
            weather_place,
            weather_release,
            weather_store,
            get_windows,
            toggle_window,
            present_window,
            open_app,
            open_settings,
            open_settings_section,
            open_calendar,
            calendar_occurrences,
            calendar_tasks,
            calendar_locations,
            list_bookmarks,
            open_bookmark,
            request_calendar_access_again,
            phoenix_info,
            phoenix_authorize,
            wallpaper_pixels,
            show_osd,
            toggle_session_popup,
            logout,
            shutdown,
            reboot,
            suspend,
            session_lock::lock_screen,
            session_lock::lock_screen_available,
            detect_display_server,
            get_menu_items,
            toggle_menu,
            set_menu_button,
            show_panel,
            set_panel_input_region,
            get_workspaces,
            switch_workspace,
            get_keyboard_layout,
            next_keyboard_layout,
            get_audio_volume,
            bluetooth_audio_profile::get_bluetooth_audio_profile,
            set_audio_volume,
            toggle_audio_mute,
            get_audio_devices,
            set_audio_device,
            get_audio_outputs,
            set_audio_output,
            get_microphone,
            set_microphone_volume,
            toggle_microphone_mute,
            get_audio_input_devices,
            set_audio_input_device,
            send_notify,
            clear_notifications,
            get_all_notifications,
            delete_notification,
            invoke_notification_action,
            get_do_not_disturb,
            set_do_not_disturb,
            get_game_mode,
            set_game_mode,
            night_light::get_night_light_state,
            night_light::set_night_light_enabled,
            night_light::apply_night_light,
            get_airplane_mode,
            set_airplane_mode,
            unblock_radios,
            get_keep_awake,
            set_keep_awake,
            toggle_control_center,
            hide_control_center,
            toggle_assistant,
            hide_assistant,
            assistant_available,
            assistant_status,
            assistant_capabilities,
            assistant_new_conversation,
            assistant_history,
            assistant_chat_turn,
            assistant_confirm_action,
            assistant_cancel_action,
            toggle_clipboard,
            hide_clipboard,
            set_clipboard_escape_claim,
            surface_is_shown,
            clipboard::clipboard_history,
            clipboard::clipboard_pick,
            clipboard::clipboard_set_pinned,
            clipboard::clipboard_delete,
            clipboard::clipboard_clear,
            toggle_wallpaper_picker,
            hide_wallpaper_picker,
            wallpaper_catalog,
            prepare_wallpaper,
            allow_wallpaper_asset,
            init_sni_watcher,
            get_tray_items,
            get_launcher_entries,
            tray_item_activate,
            tray_item_secondary_activate,
            get_tray_menu,
            tray_menu_item_click,
            open_tray_popup,
            get_tray_popup_data,
            tray_popup_click,
            music_play_pause,
            music_next_track,
            music_previous_track,
            music_now_playing,
            music_stop,
            music_raise,
            music_set_position,
            music_set_volume,
            music_set_shuffle,
            music_set_loop,
            music_players,
            music_select_player,
            music_artwork,
            equalizer_state,
            equalizer_set_gain,
            equalizer_set_preset,
            equalizer_set_enabled,
            battery_exists,
            battery_fetch_info,
            get_battery_info,
            log_from_frontend,
            get_log_file_path,
            read_log_file,
            get_last_log_lines,
            connect_list_devices,
            connect_list_apps,
            connect_launch_app,
            connect_stop_app,
            connect_list_running,
            connect_list_cameras,
            connect_start_webcam,
            connect_stop_webcam,
            connect_webcam_state,
            connect_second_screen_state,
            connect_stop_second_screen,
            connect_start_second_screen,
            connect_list_peers,
            connect_request_pairing,
            connect_confirm_pairing,
            connect_pending_pairing,
            connect_peer_input_access,
            connect_enable_input,
            connect_revoke_input,
            toggle_connect_menu,
            screen_time::screen_time_range,
            screen_time::screen_time_clear,
            downloads_watch::active_downloads
        ])
        .setup(move |app| {
            // El puente de `log` se instala **acá**, después de los plugins, y
            // no antes de construir Tauri.
            //
            // `tauri-plugin-bluetooth-manager` instala su propio
            // `tracing-subscriber` con `.init()`, que reclama el mismo slot
            // global de `log` y **paniquea** si ya está tomado: con el puente
            // primero, el escritorio no arrancaba —«failed to set global default
            // subscriber»— y eso llegó a main sin que nadie lo notara, porque
            // lanzar el shell para probarlo se lleva puesta la sesión.
            //
            // Instalándolo después gana el plugin y el puente queda inerte sin
            // romper nada.
            //
            // Ojo con lo que **no** arregla el `try_init` del plugin: ese cambio
            // sólo evita el panic, no cambia el orden. Mientras esta llamada
            // siga acá, el plugin inicializa primero y se queda con el slot
            // igual. Para que vuelva a ganar el puente —y los mensajes de `log`
            // terminen en el registro de la aplicación en lugar del del
            // plugin— hay que mover esta línea de vuelta antes de
            // `tauri::Builder::default()`, y eso sólo es seguro una vez que la
            // versión del plugin con `try_init` esté publicada.
            logger::install_log_bridge();

            let setup_start = std::time::Instant::now();
            logger::log_info("Configurando aplicación Tauri...");

            // Suprimir Gdk-CRITICAL de inicialización Wayland (internos de GDK,
            // inofensivos pero ruidosos).
            glib::log_set_handler(
                Some("Gdk"),
                glib::LogLevels::LEVEL_CRITICAL,
                false,  // fatal
                false,  // recursion
                |_domain, _level, _message| {},
            );

            // Initialize shared D-Bus connection pool before applets.
            // Each bus (session/system) is tried independently; failures are logged
            // but stored as None so the pool is always available.
            let dbus_pool = tauri::async_runtime::block_on(DbusPool::init());
            app.manage(dbus_pool);

            // Register panel-ready listener BEFORE creating the panel, so the
            // readiness signal is available even if the frontend emits before
            // the deferred-applet task registers its own listener.
            let (ready_tx, _) = watch::channel(false);
            let ready_tx_clone = ready_tx.clone();

            // Y el mismo evento es el que le avisa a systemd. El escritorio es
            // una unidad `Type=notify` ordenada delante del inicio automático:
            // hasta que no diga que está listo, no arranca nada más. `panel-ready`
            // es la señal correcta porque la emite el panel **cuando pintó**, no
            // cuando se lo creó.
            //
            // Una sola vez: el evento puede repetirse si el panel se recrea —al
            // cambiar de monitores, por ejemplo— y avisar de nuevo no aporta
            // nada. `Ordering::SeqCst` y no `Relaxed` porque acá lo barato es la
            // garantía y lo caro sería depurar un aviso perdido.
            let ya_aviso = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let ya_aviso_panel = ya_aviso.clone();

            app.listen("panel-ready", move |_| {
                let _ = ready_tx_clone.send(true);
                if !ya_aviso_panel.swap(true, std::sync::atomic::Ordering::SeqCst) {
                    listo::avisar_que_esta_listo();
                    logger::log_info("Listo: el panel pintó, se avisó a systemd");
                }
            });
            app.manage(PanelReadyLatch(ready_tx));

            // El respaldo. Un `Type=notify` que nunca avisa es una unidad que
            // systemd da por fallida y mata a los treinta segundos: sería
            // cambiar «el fondo tarda» por «no hay escritorio». Si el panel no
            // reportó en este plazo se avisa igual y queda anotado por qué.
            //
            // Veinte segundos: el arranque medido con el sistema tranquilo es de
            // 467 ms, así que llegar acá ya significa que algo anda mal. El tope
            // de la unidad está por encima para que este camino gane siempre.
            {
                let ya_aviso = ya_aviso.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(20)).await;
                    if !ya_aviso.swap(true, std::sync::atomic::Ordering::SeqCst) {
                        listo::avisar_que_esta_listo();
                        logger::log_warning(
                            "Listo: el panel no reportó en 20 s; se avisa a systemd igual \
                             para no dejar la sesión sin abrir nada",
                        );
                    }
                });
            }

            let handle = app.handle().clone();
            let _ = create_desktops(&handle);
            let _ = create_panels(&handle);
            // Built here, on the GTK main thread, and hidden until asked for.
            // Creating it later from an async task meant touching GTK from a
            // Tokio worker, which is not thread-safe and took the whole process
            // down the first time the button was pressed.
            if let Err(error) = create_control_center_window(&handle) {
                crate::logger::log_error(&format!("[control_center] no se pudo crear: {error}"));
            }
            // La superficie de chat de Lince (vasak-assistant): residente,
            // escondida hasta que se la abre, en el hilo principal como el centro
            // de control. Su proceso de WebKit se mata mientras está escondida.
            if let Err(error) = create_assistant_window(&handle) {
                crate::logger::log_error(&format!("[assistant] no se pudo crear: {error}"));
            }
            // El historial del portapapeles (vasak-desktop#217): la superposición se
            // construye acá, escondida, y el vigía arranca su propio hilo.
            if let Err(error) = create_clipboard_window(&handle) {
                crate::logger::log_error(&format!("[clipboard] no se pudo crear: {error}"));
            }
            clipboard::start(&handle);
            watch_monitor_changes(&handle);
            // El modo juego no se recuerda; si el escritorio anterior se cayó con
            // él puesto, se deshace lo que dejó.
            game_mode::start(handle.clone());
            // El modo avión sigue los eventos de /dev/rfkill: sólo despierta
            // cuando una radio cambia.
            airplane_mode::start(handle.clone());
            follow_panel_position(app.handle().clone());
            // El tiempo de pantalla por aplicación (`screen_time/`): un hilo que
            // mira el foco cada dos segundos y guarda por día.
            screen_time::start(app.handle());
            menu_watcher::watch_application_dirs(&handle);
            // La carpeta del escritorio, para que el widget de archivos deje de
            // releerla cada diez segundos sin motivo.
            desktop_watcher::watch_desktop_dir(&handle);
            // Las descargas del navegador, por el parcial que crece en la carpeta
            // de descargas (no publican LauncherEntry).
            downloads_watch::watch_downloads(&handle);

            // Retry in the background instead of aborting startup.
            //
            // This used to propagate with `?`, so if the Wayfire IPC socket was
            // not answering within its five second connect deadline — starting
            // a moment too early, or Wayfire still coming up — the entire shell
            // failed to launch. A compositor that is slow to appear should cost
            // a late taskbar, not the whole desktop.
            {
                let wm = window_manager.clone();
                let handle = app.handle().clone();
                let cached = cached_windows.clone();

                if let Err(error) = setup_windows_monitoring(wm.clone(), handle.clone(), cached.clone()) {
                    log::warn!("Wayfire IPC no disponible todavía ({error}); reintentando en segundo plano");

                    std::thread::spawn(move || {
                        let mut delay = std::time::Duration::from_secs(2);

                        loop {
                            std::thread::sleep(delay);

                            match setup_windows_monitoring(wm.clone(), handle.clone(), cached.clone()) {
                                Ok(()) => {
                                    log::info!("Wayfire IPC conectado; monitoreo de ventanas activo");
                                    break;
                                }
                                Err(error) => {
                                    log::debug!("Wayfire IPC sigue sin responder: {error}");
                                    delay = (delay * 2).min(std::time::Duration::from_secs(30));
                                }
                            }
                        }
                    });
                }
            }
            setup_dbus_service(app.handle().clone());

            // Initialize AppletManager with priority-based phased startup
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let manager = Arc::new(AppletManager::new());

                // Critical: Audio and Brightness must be ready before others
                manager.register(AudioApplet, AppletPriority::Critical).await;
                manager.register(BrightnessApplet, AppletPriority::Critical).await;

                // Normal: Spawned after critical are ready, without awaiting
                manager.register(BatteryApplet, AppletPriority::Normal).await;
                manager.register(KeyboardLedsApplet, AppletPriority::Normal).await;
                // Los espacios de trabajo y la distribución de teclado del panel.
                manager.register(CompositorApplet, AppletPriority::Normal).await;
                manager.register(MusicApplet, AppletPriority::Normal).await;
                manager.register(TrayApplet, AppletPriority::Normal).await;
                manager.register(NotificationApplet, AppletPriority::Normal).await;

                // Deferred: Started after panel-ready event from frontend
                // El ecualizador de sistema sólo lo mira el reproductor desplegable.
                manager.register(EqualizerApplet, AppletPriority::Deferred).await;
                manager.register(BluetoothApplet, AppletPriority::Deferred).await;
                manager.register(NetworkApplet, AppletPriority::Deferred).await;
                manager.register(NetworkRateApplet, AppletPriority::Deferred).await;
                // CPU, memoria y temperatura al panel (#216): como la tasa de
                // red, no hay nada en la primera pantalla que dependa de ella.
                manager.register(SystemResourcesApplet, AppletPriority::Deferred).await;
                // The phone service: nothing on screen depends on it, and most
                // sessions never plug one in.
                manager.register(ConnectApplet, AppletPriority::Deferred).await;
                // Quién te mira y quién te escucha: nadie abre la cámara en el
                // primer segundo de sesión, y recorrer /proc no tiene por qué
                // competir con lo que dibuja el panel.
                manager.register(PrivacidadApplet, AppletPriority::Deferred).await;

                manager.start_phased(app_handle).await;
                logger::log_info("Todos los applets iniciados correctamente");
            });

            logger::log_info(&format!(
                "Setup callback completed in {:?}",
                setup_start.elapsed()
            ));
            logger::log_info("Aplicación Tauri configurada correctamente");

            // Y acá, a mano, además del volcado periódico: la traza del arranque
            // entera queda en el archivo apenas termina, sin esperar hasta cinco
            // segundos. Es una escritura por sesión.
            //
            // **Después de la última línea del setup, no antes.** Volcar antes
            // deja fuera justamente la que dice que el arranque terminó bien, que
            // es la que distingue «no llegó a configurarse» de «se configuró y
            // murió después».
            logger::flush();
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// Sigue a `panel.position`: mover el panel en Configuración lo mueve en el acto.
///
/// El gestor de configuración vigila el archivo y emite `config-changed` cuando
/// cambia, así que acá sólo hay que volver a leer de qué lado va y acomodar lo
/// que depende de eso: el panel, que se ancla al borde nuevo; el centro de
/// control, que se aparta del panel a mano porque le pasa por encima; y el applet
/// que estuviera abierto, que se cierra porque el botón del que colgaba ya no
/// está donde estaba.
///
/// # Por qué se compara con la anterior
///
/// `config-changed` se emite por **cualquier** cambio del archivo —el tema, la
/// fuente, un interruptor del panel—, y son muchos más que los cambios de
/// posición. Sin la comparación, cada uno reacomodaría las superficies para
/// dejarlas donde ya estaban, y cerraría el applet abierto sin motivo.
///
/// Se sigue también el auto-ocultar (`panel.autohide`), porque prenderlo o
/// apagarlo cambia cuánto reserva la franja (la zona exclusiva) sin mover el
/// panel de lado. Eso se vuelve a aplicar con `relocate_panel`; lo demás —cerrar
/// el applet abierto, apartar el centro de control— sólo hace falta cuando
/// además cambió la posición.
///
/// # Y por qué el trabajo se marshalla al hilo principal
///
/// El evento llega desde una tarea de Tokio, y lo que hay que tocar son objetos
/// de GTK: el registro de superficies es un `thread_local` del hilo principal, y
/// desde cualquier otro se ve vacío. Hacerlo en el hilo equivocado no falla con
/// un error, no hace nada.
fn follow_panel_position(app: tauri::AppHandle) {
    let last = Arc::new(std::sync::Mutex::new((
        panel_position::read(),
        panel_autohide::read(),
    )));
    let listener_app = app.clone();

    app.listen("config-changed", move |_| {
        let current = panel_position::read();
        let current_autohide = panel_autohide::read();

        let position_changed;
        {
            let Ok(mut last) = last.lock() else {
                logger::log_error("[panel] el candado de la posición quedó envenenado");
                return;
            };
            if last.0 == current && last.1 == current_autohide {
                return;
            }
            position_changed = last.0 != current;
            *last = (current, current_autohide);
        }

        logger::log_info(&format!(
            "[panel] la configuración: {}, auto-ocultar {}",
            current.key(),
            current_autohide
        ));

        let app = listener_app.clone();
        unsafe {
            gtk_utils::invoke_on_main(move || {
                // Cerrar el applet y apartar el centro de control sólo hacen falta
                // cuando el panel cambió de lado; el auto-ocultar no mueve nada,
                // sólo cambia lo que reserva, que `relocate_panel` reaplica.
                if position_changed {
                    windows_apps::anchored_applet::close_open_applet(&app);
                }
                relocate_panel(&app, current);
                if position_changed {
                    relocate_control_center(&app, current);
                    // La superficie del asistente se ancla igual al borde
                    // derecho y se aparta del panel a mano, así que se reacomoda
                    // con él.
                    relocate_assistant(&app, current);
                }
            });
        }
    });
}
