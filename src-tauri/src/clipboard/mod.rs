//! Historial del portapapeles, estilo ChromeOS (Buscar+V) — vasak-desktop#217.
//!
//! **Sólo texto.** Un vigía (`watcher.rs`) escucha cada copia por data-control y
//! la guarda en un anillo acotado (`store.rs`); al elegir una entrada, el
//! escritorio se hace dueño de la selección y vuelve a servir ese texto
//! (`source.rs`). La exclusión de secretos vive en `store::should_skip`.
//!
//! Por omisión el historial **vive sólo en memoria** y se va con la sesión. Si la
//! persona lo pide (`clipboard.persist` en `vasak.conf`), se persiste a una base
//! SQLite propia con retención configurable (`persist.rs`, `settings.rs`,
//! vasak-desktop#344): al arrancar se recupera y cada cambio se escribe. El
//! filtrado de secretos ocurre aguas arriba, en el vigía, así que lo que un
//! centinela descarta nunca se guarda ni en memoria ni en disco.
//!
//! La superposición que lo muestra es una superficie de capa aparte
//! (`windows_apps/clipboard.rs`), y el atajo llega por D-Bus (`dbus_service.rs`).

mod globals;
mod persist;
mod settings;
pub mod source;
pub mod store;
pub mod watcher;

pub use store::Entry;

use tauri::{AppHandle, Listener, Manager};

/// Arranca el vigía del portapapeles y conecta la persistencia si la persona la
/// pidió. Se llama una vez al iniciar la sesión.
///
/// Se siembra el almacén **antes** de arrancar el vigía, para que una copia que
/// llegue durante el arranque no corra con la carga del disco.
pub fn start(app: &AppHandle) {
    configure_persistence(app);
    watch_config_changes(app);
    watcher::start();
}

/// La base del historial: `<datos locales de la app>/clipboard/history.db`.
fn db_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|dir| dir.join("clipboard").join("history.db"))
}

/// Abre la base del historial, creando su carpeta. `None` si no se pudo (sin
/// carpeta de datos, o la base ilegible): el historial sigue en memoria.
fn open_db(app: &AppHandle) -> Option<persist::Db> {
    let path = db_path(app)?;
    if let Some(parent) = path.parent() {
        if let Err(error) = std::fs::create_dir_all(parent) {
            crate::logger::log_warning(&format!(
                "[portapapeles] no se pudo crear la carpeta de la base: {error}"
            ));
            return None;
        }
    }
    match persist::Db::open(&path) {
        Ok(db) => Some(db),
        Err(error) => {
            crate::logger::log_warning(&format!(
                "[portapapeles] no se pudo abrir la base del historial: {error}"
            ));
            None
        }
    }
}

/// Borra la base y sus archivos auxiliares de SQLite. Se llama al apagar la
/// persistencia: por privacidad, apagarla no deja el historial olvidado en disco.
fn delete_db(app: &AppHandle) {
    let Some(path) = db_path(app) else {
        return;
    };
    for suffix in ["", "-journal", "-wal", "-shm"] {
        let mut raw = path.clone().into_os_string();
        raw.push(suffix);
        let file = std::path::PathBuf::from(raw);
        if file.exists() {
            if let Err(error) = std::fs::remove_file(&file) {
                crate::logger::log_warning(&format!(
                    "[portapapeles] no se pudo borrar {}: {error}",
                    file.display()
                ));
            }
        }
    }
}

/// Deja la persistencia como pida la configuración al arrancar: si está pedida,
/// abre la base, carga el historial y empieza a escribir; si no, borra cualquier
/// base que haya quedado de un opt-in anterior.
fn configure_persistence(app: &AppHandle) {
    let settings = settings::read_settings();
    if !settings.persist {
        store::disable_persistence();
        delete_db(app);
        return;
    }
    let Some(db) = open_db(app) else {
        return;
    };
    let loaded = match db.load() {
        Ok(loaded) => loaded,
        Err(error) => {
            crate::logger::log_warning(&format!(
                "[portapapeles] no se pudo leer la base; se empieza vacío: {error}"
            ));
            persist::Loaded::default()
        }
    };
    store::enable_persistence(db, settings.retention, loaded);
    crate::logger::log_info("[portapapeles] persistencia encendida");
}

/// Reacciona a los cambios de `vasak.conf` sin reiniciar la sesión, como el
/// tiempo de pantalla: prende, apaga o reajusta la retención.
fn watch_config_changes(app: &AppHandle) {
    let handle = app.clone();
    app.listen("config-changed", move |_| {
        let settings = settings::read_settings();
        match (settings.persist, store::is_persisting()) {
            // Se prendió en caliente: adopta lo que ya está en memoria y lo vuelca,
            // en vez de recargar del disco y perder lo recién copiado.
            (true, false) => {
                if let Some(db) = open_db(&handle) {
                    store::adopt_persistence(db, settings.retention);
                    crate::logger::log_info(
                        "[portapapeles] persistencia encendida desde la configuración",
                    );
                }
            }
            // Se apagó: deja de escribir y borra la base.
            (false, true) => {
                store::disable_persistence();
                delete_db(&handle);
                crate::logger::log_info(
                    "[portapapeles] persistencia apagada desde la configuración",
                );
            }
            // Sigue encendida: puede haber cambiado la retención.
            (true, true) => store::set_policy(settings.retention),
            // Sigue apagada: nada que hacer.
            (false, false) => {}
        }
    });
}

/// El historial actual, de lo más reciente a lo más viejo.
#[tauri::command]
pub fn clipboard_history() -> Vec<Entry> {
    store::snapshot()
}

/// Vuelve a poner la entrada `id` en el portapapeles.
///
/// Se la sube al frente del historial en el acto —así la vista queda al día sin
/// esperar a que el vigía vea nuestra propia selección, que de todos modos se
/// deduplica— y se la ofrece como selección.
#[tauri::command]
pub fn clipboard_pick(id: u64) -> Result<(), String> {
    match store::text_of(id) {
        Some(text) => {
            store::remember(text.clone());
            source::serve(text);
            Ok(())
        }
        None => Err(format!("no existe la entrada {id}")),
    }
}

/// Fija o suelta la entrada `id`. Una entrada fijada no se poda por el tope
/// (vasak-desktop#348).
#[tauri::command]
pub fn clipboard_set_pinned(id: u64, pinned: bool) -> Result<(), String> {
    if store::set_pin(id, pinned) {
        Ok(())
    } else {
        Err(format!("no existe la entrada {id}"))
    }
}

/// Borra la entrada `id` del historial y la entierra: no reaparece si la fuente
/// la reofrece mientras dure la sesión (vasak-desktop#348).
#[tauri::command]
pub fn clipboard_delete(id: u64) -> Result<(), String> {
    if store::forget(id) {
        Ok(())
    } else {
        Err(format!("no existe la entrada {id}"))
    }
}

/// Vacía el historial. No toca el portapapeles vivo, sólo lo recordado.
#[tauri::command]
pub fn clipboard_clear() {
    store::clear();
}

#[cfg(test)]
mod command_tests {
    use super::*;
    use std::sync::Mutex;

    /// El historial es global: los tests que lo tocan toman este candado para
    /// correr en serie en vez de pisarse en paralelo.
    static SERIE: Mutex<()> = Mutex::new(());

    fn en_serie() -> std::sync::MutexGuard<'static, ()> {
        SERIE
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[test]
    fn leer_elegir_y_limpiar_el_historial() {
        let _serie = en_serie();
        store::clear();
        assert!(clipboard_history().is_empty());

        store::remember("alfa".into());
        store::remember("beta".into());
        let historial = clipboard_history();
        assert_eq!(historial.len(), 2);
        // La más reciente, al frente.
        assert_eq!(historial[0].text, "beta");

        let id_alfa = historial
            .iter()
            .find(|entry| entry.text == "alfa")
            .expect("alfa está")
            .id;
        // Elegir una entrada que existe la sube al frente y no falla. Servir el
        // portapapeles arranca un hilo aparte que, sin compositor, termina solo.
        assert!(clipboard_pick(id_alfa).is_ok());
        assert_eq!(clipboard_history()[0].text, "alfa");

        // Una entrada que no existe: error, sin tocar el historial.
        assert!(clipboard_pick(999_999).is_err());
        assert_eq!(clipboard_history().len(), 2);

        clipboard_clear();
        assert!(clipboard_history().is_empty());
    }

    fn id_de(texto: &str) -> u64 {
        clipboard_history()
            .iter()
            .find(|entry| entry.text == texto)
            .expect("la entrada está")
            .id
    }

    #[test]
    fn fijar_y_soltar_por_comando_y_error_si_no_existe() {
        let _serie = en_serie();
        store::clear();
        store::remember("alfa".into());
        store::remember("beta".into());
        let alfa = id_de("alfa");

        assert!(clipboard_set_pinned(alfa, true).is_ok());
        assert!(
            clipboard_history()
                .iter()
                .find(|e| e.id == alfa)
                .unwrap()
                .pinned
        );
        // No la reordena: «beta» sigue al frente.
        assert_eq!(clipboard_history()[0].text, "beta");

        assert!(clipboard_set_pinned(alfa, false).is_ok());
        assert!(
            !clipboard_history()
                .iter()
                .find(|e| e.id == alfa)
                .unwrap()
                .pinned
        );

        let error = clipboard_set_pinned(999_999, true).unwrap_err();
        assert!(error.contains("999999"));
        store::clear();
    }

    #[test]
    fn borrar_por_comando_entierra_el_texto_hasta_vaciar_el_historial() {
        let _serie = en_serie();
        store::clear();
        store::remember("alfa".into());
        store::remember("beta".into());
        let alfa = id_de("alfa");
        clipboard_set_pinned(alfa, true).unwrap();

        // Se puede borrar una fijada; ya no está.
        assert!(clipboard_delete(alfa).is_ok());
        assert_eq!(clipboard_history().len(), 1);
        // Borrar dos veces, o un id que no existe: error.
        assert!(clipboard_delete(alfa).is_err());
        assert!(clipboard_delete(999_999).is_err());

        // La fuente reofrece el texto borrado: no reaparece.
        store::remember("alfa".into());
        assert!(!clipboard_history().iter().any(|e| e.text == "alfa"));

        // Vaciar el historial también olvida la tumba.
        clipboard_clear();
        store::remember("alfa".into());
        assert!(clipboard_history().iter().any(|e| e.text == "alfa"));
        store::clear();
    }
}

/// Contra el compositor de verdad, con la sesión andando. Se corre a mano
/// —`cargo test -- --ignored copiar_se_guarda_y_elegir_vuelve`— porque necesita
/// un Wayland que ofrezca data-control, que en una máquina de integración no
/// está. Es la verificación de la parte no rutinaria: el vigía y la fuente,
/// contra `wl-copy`/`wl-paste`, cada uno con su conexión y su hilo.
#[cfg(test)]
mod prueba_en_vivo {
    use super::*;
    use std::time::Duration;

    #[ignore = "necesita una sesión de Wayland con data-control (y wl-clipboard)"]
    #[test]
    fn copiar_se_guarda_y_elegir_vuelve_al_portapapeles() {
        watcher::start();
        std::thread::sleep(Duration::from_millis(500));

        // Otra app copia: tiene que aparecer en el historial.
        let copiado = format!("vasak-clip-copiado-{}", uuid::Uuid::new_v4());
        std::process::Command::new("wl-copy")
            .arg(&copiado)
            .status()
            .expect("wl-copy tiene que estar");
        std::thread::sleep(Duration::from_millis(600));
        assert!(
            store::snapshot().iter().any(|entry| entry.text == copiado),
            "el vigía no guardó lo que copió wl-copy"
        );

        // Elegir una entrada: el escritorio se hace dueño y la sirve.
        let elegido = format!("vasak-clip-elegido-{}", uuid::Uuid::new_v4());
        store::remember(elegido.clone());
        let id = store::snapshot()
            .iter()
            .find(|entry| entry.text == elegido)
            .expect("la entrada recién guardada")
            .id;
        clipboard_pick(id).expect("elegir no falla");
        std::thread::sleep(Duration::from_millis(600));

        // Otra app pega: tiene que ver lo elegido (prueba que la fuente sirve los
        // bytes y que las dos conexiones no se traban entre sí).
        let salida = std::process::Command::new("wl-paste")
            .arg("--no-newline")
            .output()
            .expect("wl-paste tiene que estar");
        assert_eq!(
            String::from_utf8_lossy(&salida.stdout),
            elegido,
            "wl-paste no devolvió lo que se eligió"
        );
    }
}
