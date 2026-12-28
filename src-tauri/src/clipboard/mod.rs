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

/// Crea la carpeta de la base restringida a su dueño (`0700`). La base puede
/// contener texto sensible; su carpeta no debería ser legible por otros usuarios.
fn create_private_dir(dir: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Por qué no se pudo abrir la base, para decidir qué hacer con el archivo.
enum OpenFailure {
    /// La base existe pero está corrupta (cabecera ilegible): hay que apartarla y
    /// recrearla, o cada arranque fallará igual y el historial quedará efímero.
    Corrupt,
    /// No se pudo abrir por otra razón —sin carpeta de datos, sin permisos, disco
    /// lleno—: no se toca el archivo (una base sana pero inaccesible no se
    /// renombra), el historial sigue en memoria y un arreglo posterior la recupera.
    Unavailable,
}

/// Si el error de SQLite es de base corrupta (cabecera ilegible o «no es una base
/// de datos»), por oposición a permisos, archivo ausente o disco.
fn is_corruption(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(e, _)
            if matches!(
                e.code,
                rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase
            )
    )
}

/// Si el error de SQLite es transitorio: la base está sana pero momentáneamente
/// ocupada o bloqueada por otro escritor (un lock retenido más allá del busy
/// timeout). Por oposición a una base ilegible: una base buena así **no** se
/// aparta, sólo se reintenta más tarde.
fn is_transient(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(e, _)
            if matches!(
                e.code,
                rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
            )
    )
}

/// Abre la base del historial sobre una ruta concreta, creando su carpeta. En
/// error distingue una base corrupta (que hay que apartar y recrear) de una
/// indisponible (que se deja como está, para no renombrar una base sana pero
/// inaccesible). Sin `AppHandle`, para poder probar la clasificación de errores
/// con archivos de verdad.
fn open_db_at(path: &std::path::Path) -> Result<persist::Db, OpenFailure> {
    if let Some(parent) = path.parent() {
        if let Err(error) = create_private_dir(parent) {
            crate::logger::log_warning(&format!(
                "[portapapeles] no se pudo crear la carpeta de la base: {error}"
            ));
            return Err(OpenFailure::Unavailable);
        }
    }
    match persist::Db::open(path) {
        Ok(db) => Ok(db),
        Err(error) => {
            crate::logger::log_warning(&format!(
                "[portapapeles] no se pudo abrir la base del historial: {error}"
            ));
            if is_corruption(&error) {
                Err(OpenFailure::Corrupt)
            } else {
                Err(OpenFailure::Unavailable)
            }
        }
    }
}

/// Borra la base, sus archivos auxiliares de SQLite y la copia apartada de una
/// base corrupta. Se llama al apagar la persistencia: por privacidad, apagarla no
/// deja el historial olvidado en disco, ni en el archivo vivo ni en la cuarentena.
fn delete_db(app: &AppHandle) {
    if let Some(path) = db_path(app) {
        delete_db_at(&path);
    }
}

/// El trabajo de [`delete_db`] sobre una ruta concreta, para poder probar que la
/// cuarentena también se borra.
fn delete_db_at(path: &std::path::Path) {
    for suffix in ["", "-journal", "-wal", "-shm"] {
        let mut raw = path.as_os_str().to_os_string();
        raw.push(suffix);
        let file = std::path::PathBuf::from(raw);
        if file.exists() {
            if let Err(error) = std::fs::remove_file(&file) {
                // A nivel error: la persona cree que apagó y borró el historial,
                // y si esto falla el archivo sigue en disco.
                crate::logger::log_error(&format!(
                    "[portapapeles] no se pudo borrar {}: {error}",
                    file.display()
                ));
            }
        }
    }
    // La copia apartada de una base corrupta (`history.db.corrupt`) también es
    // historial en claro: apagar la persistencia tiene que llevársela.
    let aside = path.with_extension("db.corrupt");
    if aside.exists() {
        if let Err(error) = std::fs::remove_file(&aside) {
            crate::logger::log_error(&format!(
                "[portapapeles] no se pudo borrar la base apartada {}: {error}",
                aside.display()
            ));
        }
    }
}

/// Aparta una base ilegible en `history.db.corrupt` (pisando una copia vieja
/// apartada) y borra sus sidecars. Devuelve si pudo moverla: si el renombre falla
/// —por ejemplo, `history.db.corrupt` ya existe como directorio— devuelve `false`,
/// para que quien llama **no** abra una base nueva encima de la que no se pudo
/// apartar (lo que fallaría al guardar y dejaría el historial sin persistir en
/// silencio).
fn quarantine_db_at(path: &std::path::Path) -> bool {
    let aside = path.with_extension("db.corrupt");
    if let Err(error) = std::fs::rename(path, &aside) {
        crate::logger::log_error(&format!(
            "[portapapeles] no se pudo apartar la base ilegible {}: {error}",
            path.display()
        ));
        return false;
    }
    for suffix in ["-journal", "-wal", "-shm"] {
        let mut raw = path.as_os_str().to_os_string();
        raw.push(suffix);
        let _ = std::fs::remove_file(std::path::PathBuf::from(raw));
    }
    true
}

/// Aparta una base ilegible y abre una nueva en su lugar. `None` si no se pudo
/// apartar (no se pisa lo que no se pudo mover) o no se pudo recrear.
fn quarantine_and_recreate_at(path: &std::path::Path) -> Option<persist::Db> {
    if !quarantine_db_at(path) {
        return None;
    }
    open_db_at(path).ok()
}

/// Abre la base y la carga, lista para sembrar o adoptar. Envoltorio fino sobre
/// [`open_and_load_at`] que resuelve la ruta desde el `AppHandle`.
fn open_and_load(app: &AppHandle) -> Option<(persist::Db, persist::Loaded)> {
    let path = db_path(app)?;
    open_and_load_at(&path)
}

/// El trabajo de [`open_and_load`] sobre una ruta concreta. Aparta y recrea si la
/// base está corrupta al abrir o ilegible al cargar; devuelve `None` si está
/// indisponible (se sigue en memoria) o si no se pudo apartar una ilegible.
fn open_and_load_at(path: &std::path::Path) -> Option<(persist::Db, persist::Loaded)> {
    let db = match open_db_at(path) {
        Ok(db) => db,
        Err(OpenFailure::Corrupt) => {
            crate::logger::log_warning(
                "[portapapeles] base del historial corrupta al abrir; se aparta y se recrea",
            );
            quarantine_and_recreate_at(path)?
        }
        Err(OpenFailure::Unavailable) => return None,
    };
    match db.load() {
        Ok(loaded) => Some((db, loaded)),
        Err(error) if is_transient(&error) => {
            // La base está sana pero momentáneamente ocupada o bloqueada por otro
            // escritor (un lock más largo que el busy timeout). Apartarla aquí
            // perdería una base buena y podría llevarse el `-wal`/`-journal` del otro
            // escritor: se deja intacta, se sigue en memoria y un evento posterior
            // reintenta.
            crate::logger::log_warning(&format!(
                "[portapapeles] base del historial ocupada o bloqueada al cargar; se deja y se sigue en memoria: {error}"
            ));
            None
        }
        Err(error) => {
            // Abre pero no se puede leer (p. ej. una base vieja sin la columna
            // `position`): se aparta —para poder recuperarla— y se recrea, en vez
            // de engancharla y pisarla con un anillo vacío.
            crate::logger::log_warning(&format!(
                "[portapapeles] base del historial ilegible al cargar; se aparta y se recrea: {error}"
            ));
            drop(db);
            let fresh = quarantine_and_recreate_at(path)?;
            Some((fresh, persist::Loaded::default()))
        }
    }
}

/// Deja la persistencia como pida la configuración al arrancar: si está pedida,
/// abre la base, carga el historial y empieza a escribir; si no, borra cualquier
/// base que haya quedado de un opt-in anterior.
///
/// Si `vasak.conf` no se pudo leer o parsear, no toca nada: no apaga ni borra
/// —eso perdería el historial— por un archivo que no se pudo entender.
fn configure_persistence(app: &AppHandle) {
    let Some(settings) = settings::read_settings() else {
        crate::logger::log_warning(
            "[portapapeles] no se pudo leer la configuración; la persistencia queda como está",
        );
        return;
    };
    if !settings.persist {
        store::disable_persistence();
        delete_db(app);
        return;
    }
    if let Some((db, loaded)) = open_and_load(app) {
        store::enable_persistence(db, settings.retention, loaded);
        crate::logger::log_info("[portapapeles] persistencia encendida");
    }
}

/// Reacciona a los cambios de `vasak.conf` sin reiniciar la sesión, como el
/// tiempo de pantalla: prende, apaga o reajusta la retención.
fn watch_config_changes(app: &AppHandle) {
    let handle = app.clone();
    app.listen("config-changed", move |_| {
        let Some(settings) = settings::read_settings() else {
            // Config ilegible o a medias (p. ej. leída mientras se reescribe): se
            // ignora el evento, nunca se apaga ni se borra por no poder leerla.
            return;
        };
        // Apagada: deja de escribir (si estaba) y borra la base **siempre**, aunque
        // el arranque no la haya enganchado (base inaccesible entonces), para
        // cumplir la promesa de que apagar la persistencia no deja historial.
        if !settings.persist {
            if store::is_persisting() {
                store::disable_persistence();
                crate::logger::log_info(
                    "[portapapeles] persistencia apagada desde la configuración",
                );
            }
            delete_db(&handle);
            return;
        }
        if store::is_persisting() {
            // Sigue encendida: puede haber cambiado la retención.
            store::set_policy(settings.retention);
        } else if let Some((db, loaded)) = open_and_load(&handle) {
            // Se prendió en caliente, o el arranque no pudo enganchar una base que
            // ahora sí abre: se adopta lo de la sesión reconciliado con el disco.
            store::adopt_persistence(db, settings.retention, loaded);
            crate::logger::log_info("[portapapeles] persistencia encendida desde la configuración");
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
///
/// Con la persistencia encendida el borrado es durable (vasak-desktop#370): si no
/// se pudo escribir a disco, devuelve error en vez de confirmar, para que la vista
/// no dé por borrada una entrada que reaparecería tras reiniciar.
#[tauri::command]
pub fn clipboard_delete(id: u64) -> Result<(), String> {
    match store::forget(id) {
        Ok(true) => Ok(()),
        Ok(false) => Err(format!("no existe la entrada {id}")),
        Err(error) => Err(error),
    }
}

/// Vacía el historial. No toca el portapapeles vivo, sólo lo recordado. Con la
/// persistencia encendida el vaciado es durable (vasak-desktop#370): si no se pudo
/// vaciar el disco, devuelve error en vez de confirmar.
#[tauri::command]
pub fn clipboard_clear() -> Result<(), String> {
    store::clear()
}

#[cfg(test)]
mod command_tests {
    use super::*;
    use std::sync::Mutex;

    /// El historial es global: los tests que lo tocan toman este candado para
    /// correr en serie en vez de pisarse en paralelo.
    static SERIE: Mutex<()> = Mutex::new(());

    pub(super) fn en_serie() -> std::sync::MutexGuard<'static, ()> {
        SERIE
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[test]
    fn leer_elegir_y_limpiar_el_historial() {
        let _serie = en_serie();
        store::clear().unwrap();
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

        clipboard_clear().unwrap();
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
        store::clear().unwrap();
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
        store::clear().unwrap();
    }

    #[test]
    fn borrar_por_comando_entierra_el_texto_hasta_vaciar_el_historial() {
        let _serie = en_serie();
        store::clear().unwrap();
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
        clipboard_clear().unwrap();
        store::remember("alfa".into());
        assert!(clipboard_history().iter().any(|e| e.text == "alfa"));
        store::clear().unwrap();
    }
}

/// La persistencia contra el almacén global y un archivo real (vasak-desktop#344).
/// Comparte el candado de `command_tests` porque el `STORE` es de todo el proceso.
#[cfg(test)]
mod persistence_tests {
    use super::command_tests::en_serie;
    use super::*;
    use std::collections::HashSet;

    /// Prepara el almacén global y, al salir —también si la prueba falla—, apaga
    /// la persistencia y lo vacía, para no envenenar a las vecinas.
    struct Escenario(std::path::PathBuf);

    impl Escenario {
        fn nuevo() -> Self {
            store::disable_persistence();
            store::clear().unwrap();
            let dir =
                std::env::temp_dir().join(format!("vasak-clip-global-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn archivo(&self) -> std::path::PathBuf {
            self.0.join("clipboard.db")
        }

        /// Lo que hay en el disco ahora mismo, leído con una conexión aparte.
        fn disco(&self) -> persist::Loaded {
            persist::Db::open(&self.archivo()).unwrap().load().unwrap()
        }

        fn textos_en_disco(&self) -> Vec<String> {
            self.disco().ring.into_iter().map(|e| e.text).collect()
        }
    }

    impl Drop for Escenario {
        fn drop(&mut self) {
            store::disable_persistence();
            // Persistencia ya apagada: el vaciado es en memoria y no puede fallar.
            let _ = store::clear();
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn encender(escenario: &Escenario, policy: store::RetentionPolicy) {
        let db = persist::Db::open(&escenario.archivo()).unwrap();
        let loaded = db.load().unwrap();
        store::adopt_persistence(db, policy, loaded);
    }

    fn mimes(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| v.to_string()).collect()
    }

    /// El gate real del vigía: lo que un centinela marca no llega a `remember`.
    fn ofrecer(mimes: &[String], texto: &str) {
        if !store::should_skip(mimes, &[]) {
            if store::pick_text_mime(mimes).is_some() {
                store::remember(texto.to_string());
            }
        }
    }

    #[test]
    fn sin_persistencia_no_se_escribe_nada_a_disco() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        assert!(!store::is_persisting());
        store::remember("efimero".into());
        assert!(!esc.archivo().exists());
        assert_eq!(std::fs::read_dir(&esc.0).unwrap().count(), 0);
    }

    #[test]
    fn apagar_la_persistencia_corta_el_espejo() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        store::remember("antes".into());
        store::disable_persistence();
        assert!(!store::is_persisting());
        store::remember("despues".into());
        assert_eq!(esc.textos_en_disco(), ["antes"]);
    }

    #[test]
    fn encender_en_caliente_vuelca_lo_que_ya_habia_en_memoria() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        store::remember("de la sesion".into());
        encender(&esc, store::RetentionPolicy::default());
        assert!(store::is_persisting());
        assert_eq!(esc.textos_en_disco(), ["de la sesion"]);
    }

    #[test]
    fn cada_copia_nueva_se_escribe_al_instante() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        store::remember("uno".into());
        store::remember("dos".into());
        assert_eq!(esc.textos_en_disco(), ["dos", "uno"]);
    }

    #[test]
    fn fijar_se_escribe_a_disco() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        store::remember("importante".into());
        let id = store::snapshot()[0].id;
        assert!(store::set_pin(id, true));
        assert!(esc.disco().ring[0].pinned);
    }

    #[test]
    fn un_borrado_no_reaparece_al_recargar_del_disco() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        store::remember("conservar".into());
        store::remember("borrar".into());
        let id = store::snapshot()
            .iter()
            .find(|e| e.text == "borrar")
            .unwrap()
            .id;
        assert!(store::forget(id).unwrap());

        let cargado = esc.disco();
        assert!(!cargado.ring.iter().any(|e| e.text == "borrar"));
        assert!(cargado.hidden.contains(&store::digest("borrar")));
        assert!(!cargado.hidden.contains("borrar"));

        // Un arranque nuevo: se siembra del disco y la fuente reofrece el texto.
        store::disable_persistence();
        store::clear().unwrap();
        let db = persist::Db::open(&esc.archivo()).unwrap();
        let loaded = db.load().unwrap();
        store::enable_persistence(db, store::RetentionPolicy::default(), loaded);
        store::remember("borrar".into());
        assert_eq!(
            store::snapshot()
                .into_iter()
                .map(|e| e.text)
                .collect::<Vec<_>>(),
            ["conservar"]
        );
    }

    /// Deja el directorio de la base en sólo lectura mientras vive: el próximo
    /// volcado no puede crear el `-journal` y falla de forma determinista. Al
    /// soltarse —también si la prueba falla— restaura los permisos para que el
    /// teardown pueda borrar el directorio.
    struct DiscoRoto(std::path::PathBuf);

    impl DiscoRoto {
        fn nuevo(esc: &Escenario) -> Self {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&esc.0, std::fs::Permissions::from_mode(0o500)).unwrap();
            Self(esc.0.clone())
        }
    }

    impl Drop for DiscoRoto {
        fn drop(&mut self) {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o700));
        }
    }

    /// Un arranque nuevo: se apaga, se vacía la memoria y se siembra del disco.
    fn reiniciar(esc: &Escenario) {
        store::disable_persistence();
        store::clear().unwrap();
        encender(esc, store::RetentionPolicy::default());
    }

    fn textos_en_memoria() -> Vec<String> {
        store::snapshot().into_iter().map(|e| e.text).collect()
    }

    #[test]
    fn borrar_con_el_disco_roto_no_confirma_y_no_resucita() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        store::remember("conservar".into());
        store::remember("borrar".into());
        let id = store::snapshot()
            .iter()
            .find(|e| e.text == "borrar")
            .unwrap()
            .id;

        let resultado = {
            let _roto = DiscoRoto::nuevo(&esc);
            store::forget(id)
        };

        // No se confirma un borrado que el disco no reflejó.
        let error = resultado.expect_err("un volcado fallido no puede confirmar el borrado");
        assert!(error.contains("no se pudo borrar del disco"), "{error}");
        // La memoria se revirtió: el ítem sigue y en su lugar.
        assert_eq!(textos_en_memoria(), ["borrar", "conservar"]);
        // El disco sigue igual que la memoria, sin tumba.
        let en_disco = esc.disco();
        assert_eq!(
            en_disco
                .ring
                .iter()
                .map(|e| e.text.as_str())
                .collect::<Vec<_>>(),
            ["borrar", "conservar"]
        );
        assert!(!en_disco.hidden.contains(&store::digest("borrar")));
        // Un reinicio lo encuentra, y la fuente puede reofrecerlo sin duplicarlo.
        reiniciar(&esc);
        assert_eq!(textos_en_memoria(), ["borrar", "conservar"]);
        // Y una vez sano el disco, el borrado se puede reintentar y sí es durable.
        let id = store::snapshot()[0].id;
        assert_eq!(store::forget(id), Ok(true));
        assert_eq!(esc.textos_en_disco(), ["conservar"]);
    }

    #[test]
    fn borrar_con_el_disco_roto_conserva_la_tumba_previa() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        store::remember("viejo".into());
        let viejo = store::snapshot()[0].id;
        assert_eq!(store::forget(viejo), Ok(true));
        store::remember("nuevo".into());
        let nuevo = store::snapshot()[0].id;
        {
            let _roto = DiscoRoto::nuevo(&esc);
            assert!(store::forget(nuevo).is_err());
        }
        // La tumba del borrado anterior sigue; la del fallido no quedó.
        let en_disco = esc.disco();
        assert!(en_disco.hidden.contains(&store::digest("viejo")));
        assert!(!en_disco.hidden.contains(&store::digest("nuevo")));
        store::remember("viejo".into());
        assert_eq!(textos_en_memoria(), ["nuevo"]);
    }

    #[test]
    fn limpiar_con_el_disco_roto_no_confirma_y_restaura() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        store::remember("uno".into());
        store::remember("dos".into());
        let id = store::snapshot()
            .iter()
            .find(|e| e.text == "uno")
            .unwrap()
            .id;
        assert_eq!(store::forget(id), Ok(true));
        store::remember("tres".into());

        let resultado = {
            let _roto = DiscoRoto::nuevo(&esc);
            store::clear()
        };

        let error = resultado.expect_err("un volcado fallido no puede confirmar el vaciado");
        assert!(error.contains("no se pudo limpiar el historial"), "{error}");
        // Se restauró el historial y la tumba.
        assert_eq!(textos_en_memoria(), ["tres", "dos"]);
        let en_disco = esc.disco();
        assert_eq!(
            en_disco
                .ring
                .iter()
                .map(|e| e.text.as_str())
                .collect::<Vec<_>>(),
            ["tres", "dos"]
        );
        assert!(en_disco.hidden.contains(&store::digest("uno")));
        store::remember("uno".into());
        assert_eq!(textos_en_memoria(), ["tres", "dos"], "la tumba se restauró");
        // Tras reiniciar sigue todo.
        reiniciar(&esc);
        assert_eq!(textos_en_memoria(), ["tres", "dos"]);
    }

    #[test]
    fn el_comando_de_borrar_propaga_el_error_del_disco_y_el_item_sigue() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        store::remember("queda".into());
        let id = store::snapshot()[0].id;
        let resultado = {
            let _roto = DiscoRoto::nuevo(&esc);
            clipboard_delete(id)
        };
        let error = resultado.expect_err("el comando no puede confirmar un borrado no durable");
        assert!(error.contains("no se pudo borrar del disco"), "{error}");
        assert_eq!(textos_en_memoria(), ["queda"]);
        assert_eq!(esc.textos_en_disco(), ["queda"]);
    }

    #[test]
    fn el_comando_de_limpiar_propaga_el_error_del_disco_y_restaura() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        store::remember("uno".into());
        store::remember("dos".into());
        let resultado = {
            let _roto = DiscoRoto::nuevo(&esc);
            clipboard_clear()
        };
        let error = resultado.expect_err("el comando no puede confirmar un vaciado no durable");
        assert!(error.contains("no se pudo limpiar el historial"), "{error}");
        assert_eq!(textos_en_memoria(), ["dos", "uno"]);
        assert_eq!(esc.textos_en_disco(), ["dos", "uno"]);
    }

    #[test]
    fn con_el_disco_sano_borrar_y_limpiar_confirman() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        store::remember("a".into());
        store::remember("b".into());
        let id = store::snapshot()[0].id;
        assert_eq!(store::forget(id), Ok(true));
        assert_eq!(store::forget(id), Ok(false), "ya no existe");
        assert_eq!(esc.textos_en_disco(), ["a"]);
        assert_eq!(store::clear(), Ok(()));
        assert!(esc.textos_en_disco().is_empty());
    }

    #[test]
    fn sin_persistencia_borrar_y_limpiar_confirman_sin_tocar_disco() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        store::remember("efimero".into());
        let id = store::snapshot()[0].id;
        assert_eq!(store::forget(id), Ok(true));
        assert_eq!(store::forget(id), Ok(false));
        store::remember("otro".into());
        assert_eq!(store::clear(), Ok(()));
        assert!(store::snapshot().is_empty());
        assert_eq!(std::fs::read_dir(&esc.0).unwrap().count(), 0);
    }

    #[test]
    fn el_arranque_recupera_el_historial_y_no_repite_ids() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        store::remember("uno".into());
        store::remember("dos".into());
        let ids: HashSet<u64> = store::snapshot().iter().map(|e| e.id).collect();

        store::disable_persistence();
        store::clear().unwrap();
        let db = persist::Db::open(&esc.archivo()).unwrap();
        // `clear` con la persistencia apagada no tocó el disco.
        let loaded = db.load().unwrap();
        assert_eq!(loaded.ring.len(), 2);
        store::enable_persistence(db, store::RetentionPolicy::default(), loaded);
        assert_eq!(store::snapshot().len(), 2);

        store::remember("tres".into());
        let nuevo = store::snapshot()[0].id;
        assert!(
            !ids.contains(&nuevo),
            "el id nuevo colisiona con uno cargado"
        );
    }

    #[test]
    fn el_arranque_aplica_la_retencion_a_lo_cargado() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        for texto in ["a", "b", "c", "d"] {
            store::remember(texto.into());
        }
        store::disable_persistence();
        store::clear().unwrap();
        let db = persist::Db::open(&esc.archivo()).unwrap();
        let loaded = db.load().unwrap();
        let policy = store::RetentionPolicy {
            cap: 2,
            max_age_days: 0,
        };
        store::enable_persistence(db, policy, loaded);
        assert_eq!(store::snapshot().len(), 2);
        // Y el disco quedó igual que la memoria.
        assert_eq!(esc.textos_en_disco(), ["d", "c"]);
    }

    #[test]
    fn bajar_la_retencion_poda_y_vuelca() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        for texto in ["a", "b", "c"] {
            store::remember(texto.into());
        }
        store::set_policy(store::RetentionPolicy {
            cap: 1,
            max_age_days: 0,
        });
        assert_eq!(esc.textos_en_disco(), ["c"]);
    }

    #[test]
    fn set_policy_con_la_misma_politica_no_reescribe_la_base() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        let policy = store::RetentionPolicy {
            cap: 5,
            max_age_days: 0,
        };
        encender(&esc, policy);
        store::remember("a".into());
        // Una fila plantada desde afuera: cualquier volcado completo la borraría.
        let otra = rusqlite::Connection::open(esc.archivo()).unwrap();
        otra.execute(
            "INSERT INTO history (id, text, created, pinned, position) \
             VALUES (999, 'plantada', 1, 0, 50)",
            [],
        )
        .unwrap();
        let plantadas = || -> i64 {
            otra.query_row("SELECT COUNT(*) FROM history WHERE id = 999", [], |r| {
                r.get(0)
            })
            .unwrap()
        };

        store::set_policy(policy);
        assert_eq!(plantadas(), 1, "la misma política reescribió la base");

        // Una política distinta que no poda nada tampoco necesita volcar.
        store::set_policy(store::RetentionPolicy {
            cap: 6,
            max_age_days: 0,
        });
        assert_eq!(
            plantadas(),
            1,
            "una política que no poda reescribió la base"
        );

        // Una que sí poda vuelca: ahí la fila plantada desaparece.
        store::set_policy(store::RetentionPolicy {
            cap: 1,
            max_age_days: 1,
        });
        store::remember("b".into());
        assert_eq!(plantadas(), 0);
    }

    #[test]
    fn un_texto_borrado_no_queda_en_claro_en_el_archivo() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        store::remember("clave-borrada-QWERTY".into());
        let id = store::snapshot()[0].id;
        assert!(store::forget(id).unwrap());
        let crudo = std::fs::read(esc.archivo()).unwrap();
        let aguja = b"clave-borrada-QWERTY";
        assert!(!crudo.windows(aguja.len()).any(|v| v == aguja));
        assert!(esc
            .disco()
            .hidden
            .contains(&store::digest("clave-borrada-QWERTY")));
    }

    #[test]
    fn cambiar_la_retencion_sin_persistencia_no_hace_nada() {
        let _serie = en_serie();
        let _esc = Escenario::nuevo();
        store::remember("a".into());
        store::remember("b".into());
        store::set_policy(store::RetentionPolicy {
            cap: 1,
            max_age_days: 0,
        });
        assert_eq!(store::snapshot().len(), 2);
    }

    #[test]
    fn limpiar_el_historial_vacia_tambien_el_disco() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());
        store::remember("a".into());
        store::clear().unwrap();
        let disco = esc.disco();
        assert!(disco.ring.is_empty());
        assert!(disco.hidden.is_empty());
        // El contador de ids no retrocede: lo viejo no puede reciclar un id.
        assert!(disco.next_id >= 1);
    }

    #[test]
    fn lo_que_marca_un_centinela_de_secreto_no_llega_al_disco() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        encender(&esc, store::RetentionPolicy::default());

        ofrecer(
            &mimes(&["text/plain;charset=utf-8", store::SECRET_HINT]),
            "hunter2-contrasena",
        );
        ofrecer(&mimes(&["text/plain;charset=utf-8"]), "texto comun");

        assert_eq!(esc.textos_en_disco(), ["texto comun"]);
        assert!(!store::snapshot().iter().any(|e| e.text.contains("hunter2")));
        // Ni el archivo crudo contiene la contraseña.
        let crudo = std::fs::read(esc.archivo()).unwrap();
        assert!(!crudo
            .windows(b"hunter2".len())
            .any(|ventana| ventana == b"hunter2"));
    }

    // ── Reconciliación al encender en caliente y fijados vencidos ────────────

    fn entrada(id: u64, text: &str, created: u64, pinned: bool) -> store::Entry {
        store::Entry {
            id,
            text: text.into(),
            created,
            pinned,
        }
    }

    fn sin_podar() -> store::RetentionPolicy {
        store::RetentionPolicy {
            cap: 25,
            max_age_days: 0,
        }
    }

    #[test]
    fn encender_en_caliente_con_disco_con_datos_no_pierde_ni_el_disco_ni_la_sesion() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        {
            let mut previa = persist::Db::open(&esc.archivo()).unwrap();
            let ring: std::collections::VecDeque<_> =
                vec![entrada(1, "viejo-disco", 1000, false)].into();
            let hidden: HashSet<String> = [store::digest("secreto-borrado")].into();
            previa.save(&ring, &hidden, 2).unwrap();
        }
        store::remember("nuevo-sesion".into());

        let db = persist::Db::open(&esc.archivo()).unwrap();
        let loaded = db.load().unwrap();
        store::adopt_persistence(db, sin_podar(), loaded);

        let textos: Vec<String> = store::snapshot().into_iter().map(|e| e.text).collect();
        assert!(textos.contains(&"viejo-disco".to_string()));
        assert!(textos.contains(&"nuevo-sesion".to_string()));
        // La tumba del disco se preservó: lo borrado no resucita.
        store::remember("secreto-borrado".into());
        assert!(!store::snapshot()
            .iter()
            .any(|e| e.text == "secreto-borrado"));
        // Y el disco quedó igual que la memoria.
        let en_disco = esc.textos_en_disco();
        assert!(en_disco.contains(&"viejo-disco".to_string()));
        assert!(en_disco.contains(&"nuevo-sesion".to_string()));
    }

    #[test]
    fn soltar_una_fijada_vencida_la_poda_por_antiguedad() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        let db = persist::Db::open(&esc.archivo()).unwrap();
        let loaded = persist::Loaded {
            ring: vec![entrada(1, "fijada-vieja", 1, true)].into(),
            hidden: HashSet::new(),
            next_id: 2,
        };
        let policy = store::RetentionPolicy {
            cap: 25,
            max_age_days: 1,
        };
        store::adopt_persistence(db, policy, loaded);
        // Fijada: exenta de la retención, sobrevive a la siembra.
        assert_eq!(store::snapshot().len(), 1);

        assert!(store::set_pin(1, false));
        assert!(store::snapshot().is_empty());
        assert!(esc.textos_en_disco().is_empty());
    }

    #[test]
    fn listar_el_historial_no_devuelve_lo_vencido_aunque_nadie_haya_copiado() {
        let _serie = en_serie();
        let _esc = Escenario::nuevo();
        let ahora = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        // Una entrada que venció estando ya guardada, sin que nada la podara.
        let ring: std::collections::VecDeque<_> = vec![
            entrada(2, "fresca", ahora, false),
            entrada(1, "vencida", 1, false),
        ]
        .into();
        store::seed_for_test(
            ring,
            HashSet::new(),
            3,
            store::RetentionPolicy {
                cap: 25,
                max_age_days: 1,
            },
        );

        let textos: Vec<String> = store::snapshot().into_iter().map(|e| e.text).collect();
        assert_eq!(textos, ["fresca"]);
    }

    #[test]
    fn un_lock_transitorio_no_es_corrupcion_y_una_base_ilegible_si() {
        let error = |code| rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(code), None);
        let busy = error(rusqlite::ffi::SQLITE_BUSY);
        let locked = error(rusqlite::ffi::SQLITE_LOCKED);
        let corrupt = error(rusqlite::ffi::SQLITE_CORRUPT);
        let notadb = error(rusqlite::ffi::SQLITE_NOTADB);

        assert!(is_transient(&busy));
        assert!(is_transient(&locked));
        assert!(!is_corruption(&busy));
        assert!(!is_transient(&corrupt));
        assert!(!is_transient(&notadb));
        assert!(is_corruption(&corrupt));
    }

    // ── Archivos de la base: borrado, cuarentena y recuperación ──────────────

    fn basura(path: &std::path::Path) {
        std::fs::write(path, b"esto no es una base sqlite, ni de cerca; son bytes cualesquiera de relleno para que parezca una cabecera ilegible").unwrap();
    }

    #[test]
    fn apagar_la_persistencia_borra_tambien_la_copia_apartada() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        let path = esc.0.join("history.db");
        drop(persist::Db::open(&path).unwrap());
        let aside = path.with_extension("db.corrupt");
        std::fs::write(&aside, b"historial en claro").unwrap();

        delete_db_at(&path);

        assert!(!path.exists());
        assert!(!aside.exists());
    }

    #[test]
    fn una_base_corrupta_al_abrir_se_aparta_y_se_recrea_vacia() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        let path = esc.0.join("history.db");
        basura(&path);

        let (db, loaded) = open_and_load_at(&path).expect("se recupera");

        assert_eq!(loaded, persist::Loaded::default());
        assert_eq!(db.load().unwrap(), persist::Loaded::default());
        let aside = path.with_extension("db.corrupt");
        assert!(aside.exists());
        assert!(std::fs::read(&aside).unwrap().starts_with(b"esto no es"));
    }

    #[test]
    fn si_no_se_puede_apartar_la_base_ilegible_no_se_recrea_encima() {
        let _serie = en_serie();
        let esc = Escenario::nuevo();
        let path = esc.0.join("history.db");
        basura(&path);
        // El destino de la cuarentena es un directorio: el renombre falla.
        std::fs::create_dir(path.with_extension("db.corrupt")).unwrap();

        assert!(!quarantine_db_at(&path));
        assert!(open_and_load_at(&path).is_none());
        // Lo que no se pudo apartar queda como estaba, sin pisar.
        assert!(std::fs::read(&path).unwrap().starts_with(b"esto no es"));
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
