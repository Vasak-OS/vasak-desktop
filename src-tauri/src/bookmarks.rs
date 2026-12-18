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
///
/// La comparación es por URL exacta: `https://a.com` y `https://a.com/` cuentan
/// como distintos. Alcanza para la v1 —no vale la pena normalizar— y deja la URL
/// como clave única de cada fila de la lista.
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

/// Lee cada archivo de los perfiles dados, junta todo y deduplica por URL.
///
/// Un archivo que no se puede leer (un perfil roto) se omite: no deja al widget
/// sin el resto de los marcadores. El descubrimiento de las rutas vive en el
/// comando; acá se las recibe ya resueltas para que esto se pruebe sin disco.
pub fn read_all(firefox: &[PathBuf], chromium: &[PathBuf]) -> Vec<Bookmark> {
    let mut lists = Vec::new();
    for path in firefox {
        match parse_firefox_bookmarks(path) {
            Ok(found) => lists.push(found),
            // Sólo la ruta y el error (nunca títulos ni URL): un perfil roto se
            // omite, pero deja rastro para diagnosticarlo.
            Err(error) => log::warn!("[bookmarks] Firefox {}: {error}", path.display()),
        }
    }
    for path in chromium {
        match parse_chromium_bookmarks(path) {
            Ok(found) => lists.push(found),
            Err(error) => log::warn!("[bookmarks] Chromium {}: {error}", path.display()),
        }
    }
    merge_bookmarks(lists)
}

// ---------------------------------------------------------------------------
// Descubrimiento de los perfiles instalados.
// ---------------------------------------------------------------------------

/// Los navegadores basados en Chromium cuyo perfil vive en `<config>/<dir>/`.
/// Todos comparten el formato del archivo `Bookmarks`.
pub const CHROMIUM_DIRS: &[&str] = &[
    "chromium",
    "google-chrome",
    "google-chrome-beta",
    "google-chrome-unstable",
    "BraveSoftware/Brave-Browser",
    "microsoft-edge",
    "vivaldi",
    "opera",
];

/// Los `places.sqlite` de cada perfil dentro de una carpeta `.mozilla/firefox`.
/// Una carpeta que no existe (Firefox no instalado) devuelve una lista vacía.
pub fn firefox_databases_in(firefox_dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(firefox_dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|entry| entry.path().join("places.sqlite"))
        .filter(|path| path.is_file())
        .collect()
}

/// Los archivos `Bookmarks` de cada perfil de cada navegador Chromium que viva
/// bajo `config_dir` (p. ej. `~/.config`). Cada perfil («Default», «Profile 1»…)
/// es una carpeta con su `Bookmarks`.
pub fn chromium_files_in(config_dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for browser in CHROMIUM_DIRS {
        let base = config_dir.join(browser);
        // Opera en Linux guarda su `Bookmarks` directo en `~/.config/opera/`,
        // sin carpeta de perfil; los demás lo tienen bajo «Default», «Profile
        // N»… Se mira primero el directorio base y después los perfiles.
        let direct = base.join("Bookmarks");
        if direct.is_file() {
            out.push(direct);
        }
        let Ok(entries) = std::fs::read_dir(&base) else {
            continue;
        };
        for entry in entries.flatten() {
            let file = entry.path().join("Bookmarks");
            if file.is_file() {
                out.push(file);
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

/// Las raíces del árbol de Chromium, en orden fijo. Se nombran de forma
/// explícita (en vez de recorrer todo `roots`) para no depender del orden del
/// mapa y para saltear las claves que no son árboles (`checksum`, `version`…).
const CHROMIUM_ROOTS: &[&str] = &["bookmark_bar", "other", "synced"];

/// Igual que [`parse_chromium_bookmarks`] pero sobre el texto ya leído, para
/// probar el parseo sin tocar el disco.
///
/// Recorre las tres raíces (`bookmark_bar`, `other`, `synced`), baja por las
/// carpetas y se queda con los nodos `type == "url"`, anotando la carpeta
/// inmediata que los contiene. Los marcadores que cuelgan directo de una raíz
/// quedan sin carpeta (sueltos): el nombre de la raíz lo pone Chromium en
/// inglés y no es una carpeta que la persona haya creado, así que no se usa.
pub fn parse_chromium_json(raw: &str) -> Result<Vec<Bookmark>, BookmarkError> {
    let root: serde_json::Value = serde_json::from_str(raw)
        .map_err(|error| BookmarkError::ChromiumJson(error.to_string()))?;

    let mut out = Vec::new();
    let Some(roots) = root.get("roots").and_then(|roots| roots.as_object()) else {
        return Ok(out);
    };
    for name in CHROMIUM_ROOTS {
        let Some(children) = roots
            .get(*name)
            .and_then(|node| node.get("children"))
            .and_then(|children| children.as_array())
        else {
            continue;
        };
        for child in children {
            collect_chromium(child, None, &mut out);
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
/// La base se abre en SÓLO LECTURA: lee el estado ya confirmado, incluido lo que
/// Firefox commiteó en el WAL y todavía no volcó al archivo principal, **sin
/// copiar el archivo** (una copia arrastraría el historial de `moz_places` a un
/// temporal). Un archivo ausente devuelve una lista vacía; una base ilegible
/// devuelve error.
///
/// **El WAL y los sidecars.** Un lector del WAL registra su marca de lectura en
/// el índice en memoria compartida (`-shm`): es el mecanismo estándar de SQLite
/// para lectores concurrentes, el mismo que usan las propias conexiones de
/// Firefox, y nunca escribe el archivo principal ni el `-wal`. Por eso se abre
/// primero en sólo-lectura normal, que ve esos cambios commiteados; si falla
/// —el caso raro de un cierre sucio que dejó un `-wal` huérfano sin `-shm`, que
/// sólo-lectura no puede inicializar— se cae a `immutable=1`, que lee el archivo
/// principal ignorando el WAL. Se eligió esto, y no copiar la base a un
/// temporal, para no exponer nunca el historial fuera del perfil de Firefox.
pub fn parse_firefox_bookmarks(path: &Path) -> Result<Vec<Bookmark>, BookmarkError> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    read_firefox(path).map_err(|error| BookmarkError::FirefoxDb(error.to_string()))
}

/// Lee los marcadores en sólo-lectura, que ve el WAL commiteado. El respaldo con
/// `immutable=1` entra SÓLO si la base no se puede ABRIR en sólo-lectura —el caso
/// de un `-wal` huérfano de un cierre sucio, que sólo-lectura no puede
/// inicializar—: lee el archivo principal ignorando ese WAL, una lectura
/// best-effort que puede quedar atrás de lo último que Firefox commiteó antes del
/// cierre (lo recupera en su próximo arranque), así que se avisa para no darla
/// por completa. Un error de CONSULTA sobre una conexión ya abierta no cae al
/// respaldo: se propaga tal cual, porque `immutable` no lo arreglaría.
fn read_firefox(path: &Path) -> rusqlite::Result<Vec<Bookmark>> {
    match open_firefox_readonly(path) {
        Ok(conn) => query_firefox_bookmarks(&conn),
        Err(error) => {
            log::warn!(
                "[bookmarks] Firefox {}: sólo-lectura no abrió ({error}); se lee con immutable, puede quedar atrás del -wal",
                path.display()
            );
            let conn = open_firefox_immutable(path)?;
            query_firefox_bookmarks(&conn)
        }
    }
}

/// Abre `places.sqlite` en sólo lectura. Con Firefox escribiendo (modo WAL) ve
/// los marcadores ya commiteados que todavía viven en el `-wal`.
fn open_firefox_readonly(path: &Path) -> rusqlite::Result<Connection> {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
}

/// Abre `places.sqlite` en sólo lectura con `immutable=1`: SQLite da por hecho
/// que el archivo no cambia, así que ignora el WAL y no toca ningún sidecar. Es
/// el respaldo para cuando la apertura sólo-lectura no puede leer un `-wal`
/// huérfano. Si no se puede armar la URI del archivo, cae a sólo-lectura simple.
fn open_firefox_immutable(path: &Path) -> rusqlite::Result<Connection> {
    match url::Url::from_file_path(path) {
        Ok(url) => Connection::open_with_flags(
            format!("{url}?immutable=1"),
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
        ),
        Err(()) => Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY),
    }
}

/// Los GUID de las carpetas raíz internas de Firefox. Sus títulos son nombres
/// internos sin traducir (`toolbar`, `menu`, `unfiled`, `mobile`) o vacíos, así
/// que no se usan como nombre de carpeta: un marcador que cuelga directo de una
/// de ellas queda suelto, y sólo las carpetas que creó la persona dan nombre.
const FIREFOX_ROOT_GUIDS: &str =
    "'root________','menu________','toolbar_____','unfiled_____','mobile______','tags________'";

/// La consulta de los marcadores sobre una conexión ya abierta.
///
/// **Sólo marcadores, nunca historial:** parte de `moz_bookmarks` con
/// `type = 1` (los marcadores de verdad) y los une a `moz_places` por `fk`. Una
/// fila de `moz_places` sin su marcador —el historial— nunca entra al resultado.
/// La carpeta sale del padre (`type = 2`), salvo las raíces internas.
///
/// **Sin etiquetas:** Firefox guarda cada etiqueta como una fila extra `type = 1`
/// con la misma URL, título nulo y padre una carpeta de etiqueta (hija de la raíz
/// `tags________`). Se excluyen esas filas para no duplicar el marcador con la
/// etiqueta como título y carpeta.
fn query_firefox_bookmarks(conn: &Connection) -> rusqlite::Result<Vec<Bookmark>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT b.title, p.url, f.title
         FROM moz_bookmarks b
         JOIN moz_places p ON p.id = b.fk
         LEFT JOIN moz_bookmarks f
           ON f.id = b.parent AND f.type = 2 AND f.guid NOT IN ({FIREFOX_ROOT_GUIDS})
         WHERE b.type = 1
           AND b.parent NOT IN (
               SELECT tag.id FROM moz_bookmarks tag
               JOIN moz_bookmarks tags_root ON tags_root.id = tag.parent
               WHERE tags_root.guid = 'tags________')
         ORDER BY b.parent, b.position",
    ))?;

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

#[cfg(test)]
mod tests {
    use super::*;

    fn marcador(title: &str, url: &str, folder: Option<&str>) -> Bookmark {
        Bookmark {
            title: title.to_string(),
            url: url.to_string(),
            folder: folder.map(str::to_string),
        }
    }

    /// Una ruta temporal única que se borra sola al salir de alcance.
    struct RutaTemporal(PathBuf);

    impl RutaTemporal {
        fn nueva(nombre: &str) -> Self {
            Self(std::env::temp_dir().join(format!(
                "vasak-bookmarks-test-{}-{}",
                uuid::Uuid::new_v4(),
                nombre
            )))
        }
    }

    impl Drop for RutaTemporal {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    // --- is_web_url / merge_bookmarks -------------------------------------

    #[test]
    fn solo_http_y_https_son_urls_web() {
        assert!(is_web_url("http://example.com"));
        assert!(is_web_url("https://example.com/ruta"));
        assert!(is_web_url("  HTTPS://EXAMPLE.com"));
        assert!(!is_web_url("place:type=6&sort=14"));
        assert!(!is_web_url("javascript:alert(1)"));
        assert!(!is_web_url("file:///etc/passwd"));
        assert!(!is_web_url("ftp://example.com"));
        assert!(!is_web_url("about:blank"));
        assert!(!is_web_url(""));
    }

    #[test]
    fn al_juntar_se_deduplica_por_url_conservando_el_primero() {
        let merged = merge_bookmarks(vec![
            vec![
                marcador("Primero", "https://a.com", Some("F1")),
                marcador("B", "https://b.com", None),
            ],
            vec![
                marcador("Repetido", "https://a.com", Some("F2")),
                marcador("C", "https://c.com", None),
            ],
        ]);

        let urls: Vec<&str> = merged.iter().map(|b| b.url.as_str()).collect();
        assert_eq!(urls, ["https://a.com", "https://b.com", "https://c.com"]);
        assert_eq!(merged[0].title, "Primero");
        assert_eq!(merged[0].folder.as_deref(), Some("F1"));
    }

    #[test]
    fn juntar_listas_vacias_da_una_lista_vacia() {
        assert!(merge_bookmarks(vec![]).is_empty());
        assert!(merge_bookmarks(vec![vec![], vec![]]).is_empty());
    }

    // --- Chromium -----------------------------------------------------------

    const CHROMIUM_MUESTRA: &str = r#"{
        "roots": {
            "bookmark_bar": {
                "type": "folder",
                "name": "Bookmarks bar",
                "children": [
                    {"type": "url", "name": "Suelto", "url": "https://suelto.com"},
                    {"type": "folder", "name": "Work", "children": [
                        {"type": "url", "name": "Trabajo", "url": "https://work.com"},
                        {"type": "folder", "name": "Rust", "children": [
                            {"type": "url", "name": "Rust Lang", "url": "https://rust-lang.org"}
                        ]},
                        {"type": "url", "name": "Peligroso", "url": "javascript:alert(1)"}
                    ]},
                    {"type": "folder", "name": "Vacia", "children": []},
                    {"type": "url", "name": "Sin url"},
                    {"type": "url", "name": "Interno", "url": "place:type=6"}
                ]
            },
            "other": {
                "type": "folder",
                "name": "Other bookmarks",
                "children": [
                    {"type": "url", "url": "https://sin-nombre.com"}
                ]
            }
        }
    }"#;

    #[test]
    fn chromium_junta_los_marcadores_de_todas_las_carpetas() {
        let list = parse_chromium_json(CHROMIUM_MUESTRA).unwrap();

        let titles: Vec<&str> = list.iter().map(|b| b.title.as_str()).collect();
        assert_eq!(
            titles,
            ["Suelto", "Trabajo", "Rust Lang", "https://sin-nombre.com"]
        );
    }

    #[test]
    fn chromium_anota_la_carpeta_inmediata_de_un_marcador_anidado() {
        let list = parse_chromium_json(CHROMIUM_MUESTRA).unwrap();
        let carpeta = |url: &str| {
            list.iter()
                .find(|b| b.url == url)
                .and_then(|b| b.folder.clone())
        };

        // Lo que cuelga directo de una raíz sale suelto (el nombre de la raíz lo
        // pone Chromium en inglés); los anidados llevan la carpeta inmediata, no
        // la raíz ni la abuela.
        assert_eq!(carpeta("https://suelto.com"), None);
        assert_eq!(carpeta("https://work.com").as_deref(), Some("Work"));
        assert_eq!(carpeta("https://rust-lang.org").as_deref(), Some("Rust"));
        assert_eq!(carpeta("https://sin-nombre.com"), None);
    }

    #[test]
    fn chromium_excluye_los_esquemas_que_no_son_web() {
        let list = parse_chromium_json(CHROMIUM_MUESTRA).unwrap();

        assert!(list.iter().all(|b| is_web_url(&b.url)));
        assert!(!list.iter().any(|b| b.url.starts_with("javascript:")));
        assert!(!list.iter().any(|b| b.url.starts_with("place:")));
    }

    #[test]
    fn chromium_sin_nombre_usa_la_url_como_titulo() {
        let list = parse_chromium_json(CHROMIUM_MUESTRA).unwrap();
        let sin_nombre = list
            .iter()
            .find(|b| b.url == "https://sin-nombre.com")
            .unwrap();

        assert_eq!(sin_nombre.title, "https://sin-nombre.com");
    }

    #[test]
    fn chromium_recorre_las_raices_en_orden_fijo_e_ignora_las_demas() {
        let raw = r#"{"roots":{
            "checksum": "abc",
            "otra": {"type":"folder","name":"X","children":[
                {"type":"url","name":"Ignorado","url":"https://ignorado.example/"}]},
            "synced": {"type":"folder","name":"S","children":[
                {"type":"url","name":"Tercero","url":"https://3.example/"}]},
            "other": {"type":"folder","name":"O","children":[
                {"type":"url","name":"Segundo","url":"https://2.example/"}]},
            "bookmark_bar": {"type":"folder","name":"B","children":[
                {"type":"url","name":"Primero","url":"https://1.example/"}]}
        }}"#;

        let titles: Vec<String> = parse_chromium_json(raw)
            .unwrap()
            .into_iter()
            .map(|b| b.title)
            .collect();

        assert_eq!(titles, ["Primero", "Segundo", "Tercero"]);
    }

    #[test]
    fn chromium_con_json_sin_roots_da_una_lista_vacia() {
        assert!(parse_chromium_json("{}").unwrap().is_empty());
    }

    #[test]
    fn chromium_con_json_mal_formado_da_error() {
        let error = parse_chromium_json("{ esto no es json").unwrap_err();
        assert!(matches!(error, BookmarkError::ChromiumJson(_)));
    }

    #[test]
    fn chromium_con_archivo_ausente_da_una_lista_vacia() {
        let ruta = RutaTemporal::nueva("no-existe.json");
        assert_eq!(parse_chromium_bookmarks(&ruta.0).unwrap(), vec![]);
    }

    #[test]
    fn chromium_lee_el_archivo_del_disco() {
        let ruta = RutaTemporal::nueva("Bookmarks");
        std::fs::write(&ruta.0, CHROMIUM_MUESTRA).unwrap();

        assert_eq!(parse_chromium_bookmarks(&ruta.0).unwrap().len(), 4);
    }

    #[test]
    fn chromium_con_archivo_mal_formado_da_error() {
        let ruta = RutaTemporal::nueva("Bookmarks");
        std::fs::write(&ruta.0, "no es json").unwrap();

        assert!(matches!(
            parse_chromium_bookmarks(&ruta.0),
            Err(BookmarkError::ChromiumJson(_))
        ));
    }

    // --- Firefox ------------------------------------------------------------

    const URL_HISTORIAL: &str = "https://solo-historial.example/secreto";

    /// Arma un `places.sqlite` de muestra como el de Firefox: la raíz interna
    /// `toolbar_____`, un marcador colgado directo de ella, una subcarpeta de la
    /// persona («Lectura») con marcadores adentro, uno `place:`, uno sin título
    /// y una fila de `moz_places` que es SÓLO historial.
    fn base_firefox_de_muestra() -> RutaTemporal {
        let ruta = RutaTemporal::nueva("places.sqlite");
        let conn = Connection::open(&ruta.0).unwrap();
        conn.execute_batch(
            "CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT);
             CREATE TABLE moz_bookmarks (
                 id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER,
                 parent INTEGER, position INTEGER, title TEXT, guid TEXT);
             INSERT INTO moz_places (id, url) VALUES
                 (1, 'https://uno.example/'),
                 (2, 'https://dos.example/'),
                 (3, 'https://solo-historial.example/secreto'),
                 (4, 'place:type=6&sort=14'),
                 (5, 'https://sintitulo.example/');
             INSERT INTO moz_bookmarks (id, type, fk, parent, position, title, guid) VALUES
                 (1, 2, NULL, 0, 0, '', 'root________'),
                 (2, 2, NULL, 1, 0, 'toolbar', 'toolbar_____'),
                 (3, 2, NULL, 1, 1, 'tags', 'tags________'),
                 (4, 2, NULL, 3, 0, 'importante', 'tagimportant'),
                 (10, 2, NULL, 2, 0, 'Lectura', 'aBcDeFgHiJkL'),
                 (11, 1, 1, 10, 0, 'Uno', 'bm0000000001'),
                 (12, 1, 2, 2, 0, 'Dos', 'bm0000000002'),
                 (13, 1, 4, 2, 1, 'Interno', 'bm0000000003'),
                 (14, 1, 5, 10, 1, '', 'bm0000000004'),
                 (15, 1, 1, 4, 0, NULL, 'tag000000001');",
        )
        .unwrap();
        ruta
    }

    #[test]
    fn firefox_devuelve_solo_marcadores_y_nunca_el_historial() {
        let base = base_firefox_de_muestra();

        let list = parse_firefox_bookmarks(&base.0).unwrap();

        // Privacidad (vasak-desktop#267): una fila de moz_places que ningún
        // marcador referencia es historial y no debe salir.
        assert!(!list.iter().any(|b| b.url == URL_HISTORIAL));
        let mut urls: Vec<&str> = list.iter().map(|b| b.url.as_str()).collect();
        urls.sort();
        assert_eq!(
            urls,
            [
                "https://dos.example/",
                "https://sintitulo.example/",
                "https://uno.example/"
            ]
        );
    }

    #[test]
    fn firefox_un_marcador_en_una_subcarpeta_de_usuario_lleva_su_nombre() {
        let base = base_firefox_de_muestra();
        let list = parse_firefox_bookmarks(&base.0).unwrap();
        let uno = list
            .iter()
            .find(|b| b.url == "https://uno.example/")
            .unwrap();

        // Una subcarpeta del toolbar creada por la persona: guid propio.
        assert_eq!(uno.folder.as_deref(), Some("Lectura"));
    }

    #[test]
    fn firefox_una_etiqueta_no_duplica_ni_pisa_al_marcador() {
        let base = base_firefox_de_muestra();
        let list = parse_firefox_bookmarks(&base.0).unwrap();
        let unos: Vec<&Bookmark> = list
            .iter()
            .filter(|b| b.url == "https://uno.example/")
            .collect();

        // La etiqueta «importante» es una fila extra con la misma url y título
        // nulo (en el fixture viene antes que el marcador): no debe aparecer.
        assert_eq!(unos.len(), 1);
        assert_eq!(unos[0].title, "Uno");
        assert_eq!(unos[0].folder.as_deref(), Some("Lectura"));
        assert!(!list
            .iter()
            .any(|b| b.folder.as_deref() == Some("importante")));
    }

    #[test]
    fn firefox_un_marcador_que_cuelga_de_una_raiz_interna_sale_sin_carpeta() {
        let base = base_firefox_de_muestra();
        let list = parse_firefox_bookmarks(&base.0).unwrap();
        let dos = list
            .iter()
            .find(|b| b.url == "https://dos.example/")
            .unwrap();

        // Cuelga directo de `toolbar_____`: su título interno («toolbar») no es
        // una carpeta de la persona.
        assert_eq!(dos.folder, None);
    }

    #[test]
    fn firefox_excluye_los_esquemas_que_no_son_web() {
        let base = base_firefox_de_muestra();
        let list = parse_firefox_bookmarks(&base.0).unwrap();

        assert!(!list.iter().any(|b| b.url.starts_with("place:")));
    }

    #[test]
    fn firefox_sin_titulo_usa_la_url_como_titulo() {
        let base = base_firefox_de_muestra();
        let list = parse_firefox_bookmarks(&base.0).unwrap();
        let sin_titulo = list
            .iter()
            .find(|b| b.url == "https://sintitulo.example/")
            .unwrap();

        assert_eq!(sin_titulo.title, "https://sintitulo.example/");
    }

    #[test]
    fn firefox_no_modifica_la_base_original() {
        let base = base_firefox_de_muestra();
        let antes = std::fs::read(&base.0).unwrap();

        let list = parse_firefox_bookmarks(&base.0).unwrap();

        assert!(!list.is_empty());
        assert_eq!(std::fs::read(&base.0).unwrap(), antes);
    }

    #[test]
    fn firefox_con_archivo_ausente_da_una_lista_vacia() {
        let ruta = RutaTemporal::nueva("no-existe.sqlite");
        assert_eq!(parse_firefox_bookmarks(&ruta.0).unwrap(), vec![]);
    }

    #[test]
    fn firefox_con_base_mal_formada_da_error() {
        let ruta = RutaTemporal::nueva("places.sqlite");
        std::fs::write(&ruta.0, vec![0xAB_u8; 4096]).unwrap();

        assert!(matches!(
            parse_firefox_bookmarks(&ruta.0),
            Err(BookmarkError::FirefoxDb(_))
        ));
    }

    #[test]
    fn firefox_con_una_base_sin_las_tablas_da_error() {
        let ruta = RutaTemporal::nueva("places.sqlite");
        Connection::open(&ruta.0)
            .unwrap()
            .execute_batch("CREATE TABLE otra (x INTEGER);")
            .unwrap();

        assert!(matches!(
            parse_firefox_bookmarks(&ruta.0),
            Err(BookmarkError::FirefoxDb(_))
        ));
    }

    // --- Descubrimiento, junte y copia ---------------------------------------

    /// Una carpeta temporal única que se borra entera al salir de alcance.
    struct DirTemporal(PathBuf);

    impl DirTemporal {
        fn nueva() -> Self {
            let dir =
                std::env::temp_dir().join(format!("vasak-bookmarks-dir-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        /// Crea un archivo (y sus carpetas) con el contenido dado.
        fn archivo(&self, relativa: &str, contenido: &[u8]) -> PathBuf {
            let ruta = self.0.join(relativa);
            std::fs::create_dir_all(ruta.parent().unwrap()).unwrap();
            std::fs::write(&ruta, contenido).unwrap();
            ruta
        }
    }

    impl Drop for DirTemporal {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Siembra un `places.sqlite` mínimo en `ruta`: un marcador en la carpeta
    /// «Lectura» y una url que sólo es historial.
    fn sembrar_firefox(ruta: &Path, url_marcador: &str) {
        let conn = Connection::open(ruta).unwrap();
        conn.execute_batch(&format!(
            "CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT);
             CREATE TABLE moz_bookmarks (
                 id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER,
                 parent INTEGER, position INTEGER, title TEXT, guid TEXT);
             INSERT INTO moz_places (id, url) VALUES (1, '{url_marcador}'), (2, '{URL_HISTORIAL}');
             INSERT INTO moz_bookmarks (id, type, fk, parent, position, title, guid) VALUES
                 (10, 2, NULL, 1, 0, 'Lectura', 'aBcDeFgHiJkL'),
                 (11, 1, 1, 10, 0, 'Marcador', 'bm0000000001');"
        ))
        .unwrap();
    }

    fn ordenadas(mut rutas: Vec<PathBuf>) -> Vec<PathBuf> {
        rutas.sort();
        rutas
    }

    #[test]
    fn read_all_junta_chromium_y_firefox_y_deduplica_conservando_el_primero() {
        let dir = DirTemporal::nueva();
        let firefox = dir.0.join("places.sqlite");
        sembrar_firefox(&firefox, "https://repetida.example/");
        let chromium = dir.archivo(
            "Bookmarks",
            br#"{"roots":{"bookmark_bar":{"type":"folder","name":"Barra","children":[
                {"type":"url","name":"Desde Chromium","url":"https://repetida.example/"},
                {"type":"url","name":"Solo Chromium","url":"https://chromium.example/"}]}}}"#,
        );

        let list = read_all(&[firefox], &[chromium]);

        let urls: Vec<&str> = list.iter().map(|b| b.url.as_str()).collect();
        assert_eq!(
            urls,
            ["https://repetida.example/", "https://chromium.example/"]
        );
        // Firefox va primero, así que gana su copia de la url repetida.
        assert_eq!(list[0].title, "Marcador");
        assert!(!urls.contains(&URL_HISTORIAL));
    }

    #[test]
    fn read_all_saltea_las_rutas_que_no_existen() {
        let dir = DirTemporal::nueva();
        let list = read_all(
            &[dir.0.join("no-existe.sqlite")],
            &[dir.0.join("no-existe.json")],
        );

        assert!(list.is_empty());
    }

    #[test]
    fn read_all_omite_los_archivos_ilegibles_y_devuelve_el_resto() {
        let dir = DirTemporal::nueva();
        let bueno = dir.archivo(
            "Bien",
            br#"{"roots":{"bookmark_bar":{"type":"folder","name":"B","children":[
                {"type":"url","name":"Bueno","url":"https://bueno.example/"}]}}}"#,
        );
        let json_roto = dir.archivo("Roto", b"{ no es json");
        let firefox_roto = dir.archivo("places.sqlite", &[0xAB; 4096]);

        let list = read_all(&[firefox_roto], &[json_roto, bueno]);

        assert_eq!(list.len(), 1);
        assert_eq!(list[0].url, "https://bueno.example/");
    }

    #[test]
    fn read_all_sin_rutas_da_una_lista_vacia() {
        assert!(read_all(&[], &[]).is_empty());
    }

    #[test]
    fn firefox_databases_in_encuentra_los_perfiles_que_tienen_places() {
        let dir = DirTemporal::nueva();
        let uno = dir.archivo("abc.default/places.sqlite", b"");
        let dos = dir.archivo("def.dev-edition/places.sqlite", b"");
        dir.archivo("sin-places/prefs.js", b"");
        // Un archivo suelto en la carpeta de perfiles tampoco cuenta.
        dir.archivo("profiles.ini", b"");

        assert_eq!(
            ordenadas(firefox_databases_in(&dir.0)),
            ordenadas(vec![uno, dos])
        );
    }

    #[test]
    fn firefox_databases_in_con_carpeta_inexistente_da_una_lista_vacia() {
        let dir = DirTemporal::nueva();
        assert!(firefox_databases_in(&dir.0.join("no-existe")).is_empty());
    }

    #[test]
    fn chromium_files_in_encuentra_los_bookmarks_de_cada_perfil() {
        let dir = DirTemporal::nueva();
        let chromium = dir.archivo("chromium/Default/Bookmarks", b"{}");
        let chrome = dir.archivo("google-chrome/Profile 1/Bookmarks", b"{}");
        let brave = dir.archivo("BraveSoftware/Brave-Browser/Default/Bookmarks", b"{}");
        // Un navegador sin Bookmarks no aparece; uno que no está instalado se saltea.
        dir.archivo("vivaldi/Default/Preferences", b"{}");
        dir.archivo("otro-programa/Default/Bookmarks", b"{}");

        assert_eq!(
            ordenadas(chromium_files_in(&dir.0)),
            ordenadas(vec![chromium, chrome, brave])
        );
    }

    #[test]
    fn chromium_files_in_encuentra_el_bookmarks_directo_de_opera() {
        let dir = DirTemporal::nueva();
        // Opera en Linux no tiene carpeta de perfil: el archivo está en la base.
        let opera = dir.archivo("opera/Bookmarks", b"{}");
        let chromium = dir.archivo("chromium/Default/Bookmarks", b"{}");

        assert_eq!(
            ordenadas(chromium_files_in(&dir.0)),
            ordenadas(vec![opera, chromium])
        );
    }

    #[test]
    fn chromium_files_in_con_config_inexistente_da_una_lista_vacia() {
        let dir = DirTemporal::nueva();
        assert!(chromium_files_in(&dir.0.join("no-existe")).is_empty());
    }

    #[test]
    fn firefox_lee_una_base_en_modo_wal_con_firefox_escribiendo() {
        let dir = DirTemporal::nueva();
        let base = dir.0.join("places.sqlite");
        sembrar_firefox(&base, "https://uno.example/");

        // Firefox abierto: la base está en WAL y otra conexión la tiene en una
        // transacción de escritura.
        let escritor = Connection::open(&base).unwrap();
        escritor
            .query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))
            .unwrap();
        escritor.execute_batch("BEGIN IMMEDIATE").unwrap();

        let list = parse_firefox_bookmarks(&base).unwrap();

        assert_eq!(list.len(), 1);
        assert_eq!(list[0].url, "https://uno.example/");
        escritor.execute_batch("ROLLBACK").unwrap();
    }

    #[test]
    fn firefox_ve_un_marcador_commiteado_que_sigue_solo_en_el_wal() {
        let dir = DirTemporal::nueva();
        let base = dir.0.join("places.sqlite");
        sembrar_firefox(&base, "https://viejo.example/");

        // Firefox abierto: lo último que guardó está commiteado pero sigue en el
        // `-wal`, sin checkpoint al archivo principal.
        let escritor = Connection::open(&base).unwrap();
        escritor
            .query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))
            .unwrap();
        escritor
            .execute_batch("PRAGMA wal_autocheckpoint = 0")
            .unwrap();
        escritor
            .execute_batch(
                "INSERT INTO moz_places (id, url) VALUES (99, 'https://nuevo-wal.example/');
                 INSERT INTO moz_bookmarks (id, type, fk, parent, position, title, guid)
                     VALUES (99, 1, 99, 10, 5, 'NuevoWAL', 'bm0000000099');",
            )
            .unwrap();

        // El escritor sigue vivo durante la lectura.
        let list = parse_firefox_bookmarks(&base).unwrap();

        let nuevo = list
            .iter()
            .find(|b| b.url == "https://nuevo-wal.example/")
            .expect("el marcador commiteado en el WAL no se ve");
        assert_eq!(nuevo.title, "NuevoWAL");
        assert_eq!(nuevo.folder.as_deref(), Some("Lectura"));
        assert!(list.iter().any(|b| b.url == "https://viejo.example/"));
        drop(escritor);
    }

    #[test]
    fn firefox_ve_un_marcador_cuando_el_esquema_vive_solo_en_el_wal() {
        let dir = DirTemporal::nueva();
        let base = dir.0.join("places.sqlite");

        // Firefox recién creó la base: WAL desde el principio y sin checkpoint,
        // así que hasta las tablas viven sólo en el `-wal`.
        let escritor = Connection::open(&base).unwrap();
        escritor
            .query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))
            .unwrap();
        escritor
            .execute_batch("PRAGMA wal_autocheckpoint = 0")
            .unwrap();
        escritor
            .execute_batch(
                "CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT);
                 CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER,
                     parent INTEGER, position INTEGER, title TEXT, guid TEXT);
                 INSERT INTO moz_places (id, url) VALUES (1, 'https://solo-wal.example/');
                 INSERT INTO moz_bookmarks (id, type, fk, parent, position, title, guid) VALUES
                     (10, 2, NULL, 1, 0, 'Lectura', 'aBcDeFgHiJkL'),
                     (11, 1, 1, 10, 0, 'SoloWAL', 'bm0000000011');",
            )
            .unwrap();

        // El escritor sigue vivo durante la lectura.
        let list = parse_firefox_bookmarks(&base).unwrap();

        assert_eq!(list.len(), 1);
        assert_eq!(list[0].url, "https://solo-wal.example/");
        assert_eq!(list[0].title, "SoloWAL");
        assert_eq!(list[0].folder.as_deref(), Some("Lectura"));
        drop(escritor);
    }

    #[test]
    fn firefox_con_una_ruta_con_espacios_y_simbolos_se_abre() {
        let dir = DirTemporal::nueva();
        let ruta = dir.0.join("perfil con espacio #1/places.sqlite");
        std::fs::create_dir_all(ruta.parent().unwrap()).unwrap();
        sembrar_firefox(&ruta, "https://uno.example/");

        assert_eq!(parse_firefox_bookmarks(&ruta).unwrap().len(), 1);
    }
}
