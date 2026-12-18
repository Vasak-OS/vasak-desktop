//! Los comandos de Tauri de los marcadores: un envoltorio fino sobre
//! [`crate::bookmarks`].
//!
//! Acá vive sólo lo que necesita el disco y el `AppHandle` vivos: ubicar las
//! carpetas de los perfiles con `dirs` y abrir una URL. El descubrimiento de los
//! archivos, el parseo y el junte —y sus pruebas— están en `bookmarks`, un
//! módulo contable para la cobertura; éste queda excluido a propósito, porque es
//! pegamento del sistema de archivos que no se prueba en unitarias.

use std::path::PathBuf;

use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

use crate::bookmarks::{chromium_files_in, firefox_databases_in, is_web_url, read_all, Bookmark};
use crate::logger::log_info;

/// Todos los marcadores de los navegadores instalados, sin repetir por URL.
///
/// Que un navegador no esté instalado no es un error: su carpeta no existe y se
/// omite. La lectura —descubrir perfiles, leer SQLite y parsear JSON— es
/// bloqueante, así que corre en `spawn_blocking`: un comando síncrono bloquearía
/// el hilo principal de Tauri y trabaría el resto del escritorio mientras tanto.
#[tauri::command]
pub async fn list_bookmarks() -> Vec<Bookmark> {
    tauri::async_runtime::spawn_blocking(|| {
        let bookmarks = read_all(&firefox_databases(), &chromium_files());
        log_info(&format!("[marcadores] {} marcadores", bookmarks.len()));
        bookmarks
    })
    .await
    .unwrap_or_default()
}

/// Abre un marcador en el navegador por omisión.
///
/// Se recorta y se revalida el esquema con la misma regla del parseo
/// (`is_web_url`): sólo http/https. Así, aunque alguien altere un archivo de
/// marcadores, desde el escritorio no se puede disparar `file:`, `javascript:`
/// ni otro esquema, y se abre exactamente lo que se validó.
#[tauri::command]
pub fn open_bookmark(app: AppHandle, url: String) -> Result<(), String> {
    let url = url.trim();
    if !is_web_url(url) {
        return Err(format!("esquema no permitido: {url}"));
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| error.to_string())
}

/// Los `places.sqlite` de cada perfil de Firefox del usuario.
fn firefox_databases() -> Vec<PathBuf> {
    match dirs::home_dir() {
        Some(home) => firefox_databases_in(&home.join(".mozilla/firefox")),
        None => Vec::new(),
    }
}

/// Los archivos `Bookmarks` de cada perfil de cada navegador Chromium del usuario.
fn chromium_files() -> Vec<PathBuf> {
    match dirs::config_dir() {
        Some(config) => chromium_files_in(&config),
        None => Vec::new(),
    }
}
