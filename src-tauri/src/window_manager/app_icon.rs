//! El nombre del icono de una ventana, sacado de su archivo `.desktop`.
//!
//! El identificador que da el compositor (`app-id`) casi nunca es el nombre del
//! icono. Antes se derivaba a mano quedándose con el último tramo después del
//! punto, y eso rompía justo en los identificadores de tipo DNS invertido que
//! son la norma: `org.telegram.desktop` daba `desktop`, que en el tema de
//! iconos es la carpeta del escritorio, así que Telegram aparecía en el panel
//! con un icono de carpeta —o sea, no aparecía—.
//!
//! Lo que corresponde es lo que hace cualquier barra de tareas: buscar la
//! entrada `.desktop` de la aplicación y leer su clave `Icon`. Para
//! `org.telegram.desktop` eso da `org.telegram.desktop`; para
//! `com.anthropic.Claude`, `claude-desktop`.
//!
//! Buscar es barato: el `app-id` suele ser el nombre del archivo, así que se
//! prueba `<dir>/<app-id>.desktop` directamente, sin recorrer nada. Sólo cuando
//! eso no da con la entrada se recorren los directorios —por la caja del nombre
//! o por `StartupWMClass`—, y el resultado, incluso el negativo, queda
//! memorizado: cada `app-id` se resuelve una vez y no en cada evento del
//! compositor, que con el panel abierto llegan de a decenas.

use freedesktop_entry_parser::parse_entry;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, RwLock};

use crate::menu_manager::{applications_dirs, first_attr, locale_keys, localized_attr};

/// Icono para cuando no hay nada mejor que ofrecer.
pub const FALLBACK_ICON: &str = "application-x-executable";

/// `app-id` ya resuelto → nombre de icono. `None` es «se buscó y no está»,
/// que también conviene recordar para no volver a recorrer los directorios.
static RESOLVED: LazyLock<RwLock<HashMap<String, Option<String>>>> =
    LazyLock::new(|| RwLock::new(HashMap::new()));

/// Techo de lo memorizado. La clave la elige el cliente —el `app-id` es lo que
/// la aplicación quiera declarar—, así que sin esto crece hasta donde la dejen.
/// Con más aplicaciones abiertas que esto, el escritorio tiene otro problema.
const MEMO_LIMIT: usize = 512;

/// Cuántas veces se invalidó lo memorizado. La búsqueda se hace **fuera** del
/// cerrojo —leer archivos con el cerrojo de escritura tomado dejaría al panel
/// esperando—, así que una invalidación puede caer justo en el medio: sin este
/// contador, la búsqueda que empezó antes guardaría después su resultado viejo,
/// y ese icono ya inválido se quedaría hasta el próximo cambio en el disco.
static GENERATION: AtomicU64 = AtomicU64::new(0);

/// Olvida lo resuelto. La llama el vigilante de `.desktop`: una aplicación
/// recién instalada tiene que poder aparecer con su icono, y una que cambió el
/// suyo tiene que dejar de mostrar el viejo.
pub fn invalidate_icon_cache() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut cache) = RESOLVED.write() {
        cache.clear();
    }
}

/// El nombre de icono para un `app-id`, o `None` si no hay entrada `.desktop`
/// que lo reclame.
pub fn icon_for_app_id(app_id: &str) -> Option<String> {
    let key = app_id.trim();
    if key.is_empty() {
        return None;
    }

    if let Ok(cache) = RESOLVED.read() {
        if let Some(hit) = cache.get(key) {
            return hit.clone();
        }
    }

    // La generación se lee antes de buscar: si alguien invalida mientras se
    // leen los `.desktop`, lo que se encontró ya no vale y no se guarda.
    let generation = GENERATION.load(Ordering::SeqCst);
    let resolved = lookup_icon(key);
    memoize(key, resolved.clone(), generation);

    resolved
}

/// Guarda lo resuelto, salvo que se haya invalidado mientras se buscaba.
/// Devuelve si lo guardó.
fn memoize(key: &str, resolved: Option<String>, generation: u64) -> bool {
    if GENERATION.load(Ordering::SeqCst) != generation {
        return false;
    }

    match RESOLVED.write() {
        Ok(mut cache) => {
            if cache.len() >= MEMO_LIMIT {
                cache.clear();
            }
            cache.insert(key.to_string(), resolved);
            true
        }
        Err(_) => false,
    }
}

/// La clave `Icon` de la entrada `.desktop` que corresponde a este `app-id`.
fn lookup_icon(app_id: &str) -> Option<String> {
    lookup_icon_in(app_id, &applications_dirs())
}

/// Lo mismo, sobre una lista de directorios dada. Separado para poder probarlo
/// sin tocar el entorno del proceso.
fn lookup_icon_in(app_id: &str, dirs: &[std::path::PathBuf]) -> Option<String> {
    lookup_in(app_id, dirs, |section| {
        non_empty(first_attr(section, "Icon"))
    })
}

/// El nombre que muestra la aplicación, en el idioma de la sesión: la clave
/// `Name` (o `Name[es]`) de su entrada `.desktop`. Sin entrada, `None`.
///
/// Lo usa el tablero de tiempo de pantalla, que guarda por `app-id` y muestra
/// «Firefox» y no `org.mozilla.firefox`. No se memoriza como el icono: se pide
/// una vez por aplicación cada vez que se abre el tablero, no en cada evento
/// del compositor.
pub fn name_for_app_id(app_id: &str) -> Option<String> {
    let key = app_id.trim();
    if key.is_empty() {
        return None;
    }
    let locales = locale_keys();
    lookup_in(key, &applications_dirs(), |section| {
        non_empty(Some(localized_attr(section, "Name", &locales).as_str()))
    })
}

/// Busca la entrada `.desktop` de `app_id` en `dirs` y devuelve lo que `read`
/// saque de ella: el icono, el nombre.
///
/// Por nombre de archivo primero, que es el caso normal y no cuesta un
/// escaneo; si no, un recorrido por la caja del nombre o por `StartupWMClass`.
fn lookup_in(
    app_id: &str,
    dirs: &[std::path::PathBuf],
    read: impl Fn(&freedesktop_entry_parser::Section) -> Option<String>,
) -> Option<String> {
    // Por nombre de archivo, que es el caso normal y no cuesta un escaneo.
    // Se prueba tal cual y en minúsculas: `com.anthropic.Claude` viene con
    // mayúsculas, otros identificadores llegan con la caja cambiada.
    let lower = app_id.to_lowercase();
    let mut stems = vec![app_id.to_string()];
    if lower != app_id {
        stems.push(lower);
    }

    for dir in dirs {
        for stem in &stems {
            let candidate = dir.join(format!("{stem}.desktop"));
            let Ok(parsed) = parse_entry(&candidate) else {
                continue;
            };
            if let Some(value) = parsed.section("Desktop Entry").and_then(&read) {
                return Some(value);
            }
        }
    }

    // Y si no, un recorrido: la caja del nombre del archivo puede no coincidir
    // con la del `app-id`, y está `StartupWMClass`, que es la clave que existe
    // justamente para atar una ventana a su entrada. Las dos cosas se resuelven
    // en el mismo recorrido, que además se hace una sola vez por `app-id`
    // porque el resultado del icono queda memorizado.
    for dir in dirs {
        let entries = match std::fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(_) => continue,
        };

        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(std::ffi::OsStr::to_str) != Some("desktop") {
                continue;
            }

            let same_stem = path
                .file_stem()
                .and_then(std::ffi::OsStr::to_str)
                .is_some_and(|stem| stem.eq_ignore_ascii_case(app_id));

            let parsed = match parse_entry(&path) {
                Ok(parsed) => parsed,
                Err(_) => continue,
            };
            let Some(section) = parsed.section("Desktop Entry") else {
                continue;
            };

            let same_class = first_attr(section, "StartupWMClass")
                .is_some_and(|class| class.eq_ignore_ascii_case(app_id));

            if same_stem || same_class {
                if let Some(value) = read(section) {
                    return Some(value);
                }
            }
        }
    }

    None
}

fn non_empty(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|icon| !icon.is_empty())
        .map(str::to_string)
}

/// El `app-id` como nombre de icono, para cuando no hay entrada `.desktop`.
///
/// Sin recortes por el punto: muchos temas guardan el icono con el
/// identificador completo (`org.telegram.desktop.png` está en *hicolor*), y
/// quedarse con el último tramo convertía nombres válidos en otra cosa. Sólo se
/// normaliza lo que no puede ser parte de un nombre de icono.
pub fn fallback_icon_name(raw: &str) -> String {
    let candidate = raw.trim();
    if candidate.is_empty() {
        return String::new();
    }

    candidate.replace(['_', ' '], "-")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::{Path, PathBuf};

    fn write(dir: &Path, name: &str, body: &str) {
        fs::write(dir.join(name), body).expect("no se pudo escribir la entrada");
    }

    /// Un directorio de aplicaciones de mentira, con las entradas que hacen
    /// falta para las pruebas.
    fn applications_dir(label: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("vasak-app-icon-{}-{label}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("no se pudo crear el directorio");

        write(
            &dir,
            "org.telegram.desktop.desktop",
            "[Desktop Entry]\nName=Telegram\nIcon=org.telegram.desktop\nStartupWMClass=TelegramDesktop\n",
        );
        write(
            &dir,
            "com.anthropic.Claude.desktop",
            "[Desktop Entry]\nName=Claude\nIcon=claude-desktop\n",
        );
        write(
            &dir,
            "editor.desktop",
            "[Desktop Entry]\nName=Editor\nIcon=editor-icono\nStartupWMClass=EditorRaro\n",
        );
        write(
            &dir,
            "sin-icono.desktop",
            "[Desktop Entry]\nName=Pelado\nIcon=\n",
        );
        write(&dir, "no-es-entrada.txt", "Icon=trampa\n");

        dir
    }

    #[test]
    fn el_nombre_sale_de_la_misma_entrada_que_el_icono_y_en_el_idioma() {
        let dir = applications_dir("nombre");
        write(
            &dir,
            "org.gnome.Nautilus.desktop",
            "[Desktop Entry]\nName=Files\nName[es]=Archivos\nIcon=nautilus\n",
        );
        let dirs = vec![dir.clone()];
        let locales = vec!["es".to_string()];
        let name = |app_id: &str| {
            lookup_in(app_id, &dirs, |section| {
                non_empty(Some(localized_attr(section, "Name", &locales).as_str()))
            })
        };

        assert_eq!(name("org.gnome.Nautilus").as_deref(), Some("Archivos"));
        // Por `StartupWMClass`, igual que el icono.
        assert_eq!(name("TelegramDesktop").as_deref(), Some("Telegram"));
        assert_eq!(name("no-existe"), None);
        assert_eq!(name_for_app_id("   "), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn el_nombre_de_reserva_no_recorta_por_el_punto() {
        // La regresión: `org.telegram.desktop` daba `desktop`, que en el tema de
        // iconos es la carpeta del escritorio, así que Telegram aparecía en el
        // panel con un icono de carpeta —o sea, no aparecía—.
        assert_eq!(
            fallback_icon_name("org.telegram.desktop"),
            "org.telegram.desktop"
        );
        assert_eq!(fallback_icon_name("google-chrome"), "google-chrome");
        assert_eq!(fallback_icon_name(" vasak_terminal "), "vasak-terminal");
        assert_eq!(fallback_icon_name("   "), "");
    }

    #[test]
    fn el_icono_sale_de_la_entrada_desktop() {
        let dir = applications_dir("entrada");
        let dirs = vec![dir.clone()];

        // Por nombre de archivo, con el identificador completo: esto es lo que
        // pone el icono de Telegram donde tiene que estar.
        assert_eq!(
            lookup_icon_in("org.telegram.desktop", &dirs).as_deref(),
            Some("org.telegram.desktop")
        );

        // La caja del `app-id` no tiene por qué coincidir con la del archivo.
        assert_eq!(
            lookup_icon_in("com.anthropic.claude", &dirs).as_deref(),
            Some("claude-desktop")
        );
        assert_eq!(
            lookup_icon_in("com.anthropic.Claude", &dirs).as_deref(),
            Some("claude-desktop")
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn el_icono_tambien_sale_por_startupwmclass() {
        // Es la clave que existe justamente para atar una ventana a su entrada
        // cuando el `app-id` no es el nombre del archivo.
        let dir = applications_dir("clase");
        let dirs = vec![dir.clone()];

        assert_eq!(
            lookup_icon_in("editorraro", &dirs).as_deref(),
            Some("editor-icono")
        );
        assert_eq!(
            lookup_icon_in("EditorRaro", &dirs).as_deref(),
            Some("editor-icono")
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn lo_que_no_tiene_entrada_no_resuelve() {
        let dir = applications_dir("sin-entrada");
        let dirs = vec![dir.clone()];

        // Una entrada sin icono no cuenta como encontrada: quien llama tiene un
        // nombre de reserva mejor que la cadena vacía.
        assert_eq!(lookup_icon_in("sin-icono", &dirs), None);
        assert_eq!(lookup_icon_in("no.existe.nada", &dirs), None);
        assert_eq!(lookup_icon_in("", &dirs), None);
        // Un archivo que no es una entrada `.desktop` no se lee.
        assert_eq!(lookup_icon_in("no-es-entrada", &dirs), None);
        // Un directorio inexistente no rompe nada.
        assert_eq!(
            lookup_icon_in("org.telegram.desktop", &[PathBuf::from("/no/existe")]),
            None
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn un_app_id_vacio_no_se_busca() {
        assert_eq!(icon_for_app_id("   "), None);
        assert_eq!(icon_for_app_id(""), None);
    }

    /// Lo memorizado, de punta a punta, en una sola prueba.
    ///
    /// Va junto a propósito: `RESOLVED` y `GENERATION` son globales del proceso
    /// y las pruebas corren en paralelo, así que repartir esto en varias hace
    /// que una invalide mientras la otra comprueba lo que guardó.
    #[test]
    fn lo_memorizado_se_guarda_se_invalida_y_no_acepta_resultados_viejos() {
        let missing = "vasak.prueba.que.no.existe";
        invalidate_icon_cache();

        // El resultado negativo también se guarda: si no, cada evento del
        // compositor volvería a recorrer todos los directorios de aplicaciones
        // por cada ventana sin entrada.
        assert_eq!(icon_for_app_id(missing), None);
        assert!(
            RESOLVED
                .read()
                .expect("cerrojo envenenado")
                .contains_key(missing),
            "el resultado negativo no quedó memorizado"
        );

        // Invalidar vacía.
        invalidate_icon_cache();
        assert!(
            !RESOLVED
                .read()
                .expect("cerrojo envenenado")
                .contains_key(missing),
            "invalidar no vació lo memorizado"
        );

        // Y un resultado de antes de invalidar no se guarda. La búsqueda lee
        // archivos sin el cerrojo tomado, así que puede terminar después de que
        // alguien invalidó; guardarlo dejaría el icono viejo memorizado hasta el
        // próximo cambio en el disco.
        let generation = GENERATION.load(Ordering::SeqCst);
        invalidate_icon_cache();
        assert!(
            !memoize(missing, Some("viejo".into()), generation),
            "se guardó un resultado de antes de invalidar"
        );
        assert!(!RESOLVED
            .read()
            .expect("cerrojo envenenado")
            .contains_key(missing));

        // Con la generación al día, sí.
        let up_to_date = GENERATION.load(Ordering::SeqCst);
        assert!(memoize(missing, Some("nuevo".into()), up_to_date));

        invalidate_icon_cache();
    }
}
