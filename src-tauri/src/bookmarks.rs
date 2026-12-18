//! Parseo de los marcadores del navegador (vasak-desktop#267).
//!
//! Funciones puras que reciben la RUTA de un archivo y devuelven una lista de
//! [`Bookmark`]. El descubrimiento de los perfiles, el `AppHandle` y la apertura
//! de las URL viven en `commands/bookmarks.rs`; acá queda la lógica contable
//! para la cobertura, igual que `calendar_store` frente a `commands/calendar`.
//!
//! **Privacidad (vasak-desktop#267).** `moz_places` de Firefox es el almacén de
//! HISTORIAL + marcadores. La consulta trae SÓLO las filas que están en
//! `moz_bookmarks` (marcadores de verdad, `type = 1`), unidas a `moz_places` por
//! `fk`; nunca un escaneo de `moz_places`, así que el historial no sale de acá.
//! Además la base se abre siempre en SÓLO LECTURA y, si Firefox la tiene
//! bloqueada, se lee una copia: nunca se escribe el archivo original.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

/// Un marcador listo para mostrar: su título, su URL y, si lo tenía, la carpeta
/// inmediata que lo contenía.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Bookmark {
    pub title: String,
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
}

/// Qué puede salir mal al leer un archivo de marcadores.
///
/// Un archivo ausente **no** es un error: devuelve una lista vacía (un navegador
/// que no está instalado se omite, no rompe). Esto es para el contenido
/// ilegible: un JSON mal formado o una base que no se puede consultar.
#[derive(Debug, thiserror::Error)]
pub enum BookmarkError {
    #[error("el JSON de marcadores de Chromium está mal formado: {0}")]
    ChromiumJson(String),
    #[error("no se pudo leer el archivo de marcadores: {0}")]
    Io(String),
    #[error("no se pudo leer la base de marcadores de Firefox: {0}")]
    FirefoxDb(String),
}

/// Si una URL es de la web abierta (http/https): el widget sólo muestra y abre
/// eso.
///
/// Deja afuera `place:` (las consultas internas de Firefox: carpetas
/// inteligentes e historial reciente), `javascript:`, `file:` y cualquier otro
/// esquema, que no son marcadores que tenga sentido abrir desde el escritorio.
/// La misma función filtra al parsear y valida antes de abrir (`open_bookmark`),
/// así un archivo de marcadores alterado no puede disparar otros esquemas.
pub fn is_web_url(url: &str) -> bool {
    let lower = url.trim_start().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// Junta las listas de todos los navegadores y saca los repetidos por URL,
/// conservando el primero que apareció.
pub fn merge_bookmarks(lists: Vec<Vec<Bookmark>>) -> Vec<Bookmark> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for list in lists {
        for bookmark in list {
            if seen.insert(bookmark.url.clone()) {
                out.push(bookmark);
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Chromium: el archivo `Bookmarks`, un JSON.
// ---------------------------------------------------------------------------

/// Los marcadores del archivo `Bookmarks` de Chromium (Chrome, Chromium, Brave,
/// Edge, Vivaldi… comparten el formato).
///
/// Un archivo ausente devuelve una lista vacía; un JSON mal formado devuelve
/// error.
pub fn parse_chromium_bookmarks(path: &Path) -> Result<Vec<Bookmark>, BookmarkError> {
    let raw = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(BookmarkError::Io(error.to_string())),
    };
    parse_chromium_json(&raw)
}

/// Igual que [`parse_chromium_bookmarks`] pero sobre el texto ya leído, para
/// probar el parseo sin tocar el disco.
///
/// Recorre los tres árboles de `roots` (`bookmark_bar`, `other`, `synced`),
/// baja por las carpetas y se queda con los nodos `type == "url"`, anotando la
/// carpeta inmediata que los contiene.
pub fn parse_chromium_json(raw: &str) -> Result<Vec<Bookmark>, BookmarkError> {
    let root: serde_json::Value = serde_json::from_str(raw)
        .map_err(|error| BookmarkError::ChromiumJson(error.to_string()))?;

    let mut out = Vec::new();
    if let Some(roots) = root.get("roots").and_then(|roots| roots.as_object()) {
        for node in roots.values() {
            collect_chromium(node, None, &mut out);
        }
    }
    Ok(out)
}

/// Baja recursivamente por un nodo del árbol de Chromium. `folder` es el nombre
/// de la carpeta que contiene a este nodo, o `None` en la raíz.
fn collect_chromium(node: &serde_json::Value, folder: Option<&str>, out: &mut Vec<Bookmark>) {
    match node.get("type").and_then(|kind| kind.as_str()) {
        Some("url") => {
            let Some(url) = node.get("url").and_then(|url| url.as_str()) else {
                return;
            };
            if !is_web_url(url) {
                return;
            }
            let title = node
                .get("name")
                .and_then(|name| name.as_str())
                .filter(|name| !name.is_empty())
                .unwrap_or(url);
            out.push(Bookmark {
                title: title.to_string(),
                url: url.to_string(),
                folder: folder.map(str::to_string),
            });
        }
        Some("folder") => {
            let name = node.get("name").and_then(|name| name.as_str());
            if let Some(children) = node
                .get("children")
                .and_then(|children| children.as_array())
            {
                for child in children {
                    collect_chromium(child, name, out);
                }
            }
        }
        _ => {}
    }
}

// ---------------------------------------------------------------------------
// Firefox: `places.sqlite`, una base SQLite.
// ---------------------------------------------------------------------------

/// Los marcadores del `places.sqlite` de Firefox.
///
/// La base se abre en SÓLO LECTURA. Si Firefox la tiene bloqueada, se copia a un
/// temporal y se lee la copia (y se borra al terminar); nunca se escribe el
/// archivo original. Un archivo ausente devuelve una lista vacía; una base
/// ilegible devuelve error.
pub fn parse_firefox_bookmarks(path: &Path) -> Result<Vec<Bookmark>, BookmarkError> {
    if !path.exists() {
        return Ok(Vec::new());
    }

    match read_firefox(path) {
        Ok(list) => Ok(list),
        // Firefox corriendo: la base está bloqueada. Se lee una copia.
        Err(error) if is_locked(&error) => {
            let copy = TempCopy::of(path)?;
            read_firefox(&copy.path).map_err(|error| BookmarkError::FirefoxDb(error.to_string()))
        }
        Err(error) => Err(BookmarkError::FirefoxDb(error.to_string())),
    }
}

/// Abre la base en sólo lectura y lee sus marcadores.
fn read_firefox(path: &Path) -> rusqlite::Result<Vec<Bookmark>> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    // Si está ocupada un instante, esperar antes que fallar de entrada.
    conn.busy_timeout(Duration::from_millis(500))?;
    query_firefox_bookmarks(&conn)
}

/// La consulta de los marcadores sobre una conexión ya abierta.
///
/// **Sólo marcadores, nunca historial:** parte de `moz_bookmarks` con
/// `type = 1` (los marcadores de verdad) y los une a `moz_places` por `fk`. Una
/// fila de `moz_places` sin su marcador —el historial— nunca entra al resultado.
/// La carpeta sale del padre (`type = 2`).
fn query_firefox_bookmarks(conn: &Connection) -> rusqlite::Result<Vec<Bookmark>> {
    let mut stmt = conn.prepare(
        "SELECT b.title, p.url, f.title
		 FROM moz_bookmarks b
		 JOIN moz_places p ON p.id = b.fk
		 LEFT JOIN moz_bookmarks f ON f.id = b.parent AND f.type = 2
		 WHERE b.type = 1
		 ORDER BY b.parent, b.position",
    )?;

    let rows = stmt.query_map([], |row| {
        let title: Option<String> = row.get(0)?;
        let url: String = row.get(1)?;
        let folder: Option<String> = row.get(2)?;
        Ok((title, url, folder))
    })?;

    let mut out = Vec::new();
    for row in rows {
        let (title, url, folder) = row?;
        if !is_web_url(&url) {
            continue;
        }
        let title = title
            .filter(|title| !title.is_empty())
            .unwrap_or_else(|| url.clone());
        out.push(Bookmark {
            title,
            url,
            folder: folder.filter(|folder| !folder.is_empty()),
        });
    }
    Ok(out)
}

/// Si el error de SQLite es porque la base está ocupada o bloqueada (Firefox
/// corriendo), que es el único caso en que vale la pena leer una copia.
fn is_locked(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(failure, _)
            if failure.code == rusqlite::ErrorCode::DatabaseBusy
                || failure.code == rusqlite::ErrorCode::DatabaseLocked
    )
}

/// Una copia temporal del `places.sqlite`, que se borra sola al salir de alcance.
struct TempCopy {
    path: PathBuf,
}

impl TempCopy {
    fn of(path: &Path) -> Result<Self, BookmarkError> {
        let dest =
            std::env::temp_dir().join(format!("vasak-places-{}.sqlite", uuid::Uuid::new_v4()));
        std::fs::copy(path, &dest).map_err(|error| BookmarkError::Io(error.to_string()))?;
        Ok(Self { path: dest })
    }
}

impl Drop for TempCopy {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}
