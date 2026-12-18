//! Los comandos de Tauri de los marcadores: un envoltorio fino sobre
//! [`crate::bookmarks`].
//!
//! Acá vive sólo lo que necesita el disco y el `AppHandle` vivos: descubrir los
//! perfiles de los navegadores instalados, leer cada archivo con los
//! parseadores y abrir una URL. Toda la lógica de parseo —y sus pruebas— está en
//! `bookmarks`, un módulo contable para la cobertura; éste queda excluido a
//! propósito, porque es pegamento del sistema de archivos que no se prueba en
//! unitarias.
//!
//! Que un navegador no esté instalado no es un error: su carpeta no existe y se
//! omite. Un archivo que sí está pero no se puede leer se registra y se saltea,
//! así un perfil roto no deja al widget sin el resto de los marcadores.

use std::path::PathBuf;

use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

use crate::bookmarks::{
    is_web_url, merge_bookmarks, parse_chromium_bookmarks, parse_firefox_bookmarks, Bookmark,
};
use crate::logger::{log_info, log_warning};

/// Los navegadores basados en Chromium cuyo perfil vive en `~/.config/<dir>/`.
/// Todos comparten el formato del archivo `Bookmarks`.
const CHROMIUM_DIRS: &[&str] = &[
    "chromium",
    "google-chrome",
    "google-chrome-beta",
    "google-chrome-unstable",
    "BraveSoftware/Brave-Browser",
    "microsoft-edge",
    "vivaldi",
    "opera",
];

/// Todos los marcadores de los navegadores instalados, sin repetir por URL.
#[tauri::command]
pub async fn list_bookmarks() -> Vec<Bookmark> {
    let mut lists = Vec::new();

    for path in firefox_databases() {
        match parse_firefox_bookmarks(&path) {
            Ok(found) => lists.push(found),
            Err(error) => log_warning(&format!("[marcadores] Firefox {path:?}: {error}")),
        }
    }

    for path in chromium_files() {
        match parse_chromium_bookmarks(&path) {
            Ok(found) => lists.push(found),
            Err(error) => log_warning(&format!("[marcadores] Chromium {path:?}: {error}")),
        }
    }

    let bookmarks = merge_bookmarks(lists);
    log_info(&format!("[marcadores] {} marcadores", bookmarks.len()));
    bookmarks
}

/// Abre un marcador en el navegador por omisión.
///
/// Se revalida el esquema con la misma regla del parseo (`is_web_url`): sólo
/// http/https. Así, aunque alguien altere un archivo de marcadores, desde el
/// escritorio no se puede disparar `file:`, `javascript:` ni otro esquema.
#[tauri::command]
pub async fn open_bookmark(app: AppHandle, url: String) -> Result<(), String> {
    if !is_web_url(&url) {
        return Err(format!("esquema no permitido: {url}"));
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| error.to_string())
}

/// Los `places.sqlite` de cada perfil de Firefox que exista.
fn firefox_databases() -> Vec<PathBuf> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    let profiles = home.join(".mozilla/firefox");

    let Ok(entries) = std::fs::read_dir(&profiles) else {
        return Vec::new();
    };

    entries
        .flatten()
        .map(|entry| entry.path().join("places.sqlite"))
        .filter(|path| path.is_file())
        .collect()
}

/// Los archivos `Bookmarks` de cada perfil de cada navegador Chromium instalado.
fn chromium_files() -> Vec<PathBuf> {
    let Some(config) = dirs::config_dir() else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for browser in CHROMIUM_DIRS {
        let root = config.join(browser);
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        // Cada perfil («Default», «Profile 1»…) es una carpeta con su `Bookmarks`.
        for entry in entries.flatten() {
            let file = entry.path().join("Bookmarks");
            if file.is_file() {
                out.push(file);
            }
        }
    }
    out
}
