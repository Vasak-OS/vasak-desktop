use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::applets::battery::{get_battery_info as get_battery_info_internal, has_battery};
use crate::audio::get_volume;
use crate::logger::log_debug;
use crate::notifications::get_notifications;
use crate::structs::{TrayManager, WMState};

#[derive(Debug, Deserialize)]
pub struct BatchRequest {
    pub id: usize,
    pub command: String,
    pub args: Value,
}

#[derive(Debug, Serialize)]
pub struct BatchResponse {
    pub id: usize,
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl BatchResponse {
    fn ok(id: usize, data: Value) -> Self {
        Self {
            id,
            success: true,
            data: Some(data),
            error: None,
        }
    }

    fn err(id: usize, error: String) -> Self {
        Self {
            id,
            success: false,
            data: None,
            error: Some(error),
        }
    }
}

/// Serializa un valor a `BatchResponse::ok`, o a `err` si la serialización falla.
/// El id es un marcador (0); quien despacha lo corrige con el real.
fn serialize_response<T: Serialize>(value: &T) -> BatchResponse {
    match serde_json::to_value(value) {
        Ok(val) => BatchResponse::ok(0, val),
        Err(e) => BatchResponse::err(0, e.to_string()),
    }
}

/// La lista de ventanas: lectura no bloqueante primero y, si el candado está
/// tomado, el estado cacheado si sigue fresco (Req 13.3, 13.4).
fn windows_response(app: &AppHandle) -> BatchResponse {
    let state = app.state::<WMState>();
    let result = match state.window_manager.try_read() {
        Ok(wm) => wm.get_window_list().map_err(|e| e.to_string()),
        Err(_) => read_cached_windows(&state),
    };
    match result {
        Ok(windows) => serialize_response(&windows),
        Err(e) => BatchResponse::err(0, e),
    }
}

/// El estado cacheado de ventanas cuando el candado está en disputa.
fn read_cached_windows(state: &WMState) -> Result<Vec<crate::window_manager::WindowInfo>, String> {
    let Some(guard) = state
        .cached_windows
        .try_read_for(std::time::Duration::from_millis(50))
    else {
        return Err("Window manager lock contended".to_string());
    };
    let Some(cached) = guard.as_ref() else {
        return Err("Window cache unavailable".to_string());
    };
    if cached.updated_at.elapsed() < std::time::Duration::from_secs(5) {
        Ok(cached.windows.clone())
    } else {
        Err("Window cache stale".to_string())
    }
}

/// Los elementos de la bandeja del sistema.
async fn tray_items_response(app: &AppHandle) -> BatchResponse {
    let tray_manager = app.state::<TrayManager>();
    let manager = tray_manager.read().await;
    let items: Vec<_> = manager.values().cloned().collect();
    serialize_response(&items)
}

/// Todas las notificaciones.
async fn notifications_response() -> BatchResponse {
    match get_notifications().await {
        Ok(notifications) => serialize_response(&notifications),
        Err(e) => BatchResponse::err(0, e),
    }
}

/// El volumen de audio.
fn audio_volume_response() -> BatchResponse {
    match get_volume() {
        Ok(volume_info) => serialize_response(&volume_info),
        Err(e) => BatchResponse::err(0, e.to_string()),
    }
}

/// La información de batería.
async fn battery_info_response() -> BatchResponse {
    let info = get_battery_info_internal().await;
    serialize_response(&info)
}

/// Dispatches a single command by name, using the app handle to access managed state.
async fn dispatch_command(app: &AppHandle, command: &str, _args: &Value) -> BatchResponse {
    // Placeholder id=0, caller will set the correct id
    match command {
        "get_windows" => windows_response(app),
        "get_tray_items" => tray_items_response(app).await,
        "get_all_notifications" => notifications_response().await,
        "get_audio_volume" => audio_volume_response(),
        "battery_exists" => BatchResponse::ok(0, Value::Bool(has_battery().await)),
        "get_battery_info" | "battery_fetch_info" => battery_info_response().await,
        _ => BatchResponse::err(0, format!("Unknown command: {}", command)),
    }
}

const MAX_BATCH_SIZE: usize = 20;

#[tauri::command]
pub async fn batch_invoke(app: AppHandle, requests: Vec<BatchRequest>) -> Vec<BatchResponse> {
    log_debug(&format!(
        "batch_invoke: processing {} requests",
        requests.len()
    ));

    let mut requests = requests;
    let rejected = if requests.len() > MAX_BATCH_SIZE {
        requests.split_off(MAX_BATCH_SIZE)
    } else {
        Vec::new()
    };

    let mut responses: Vec<BatchResponse> = rejected
        .into_iter()
        .map(|req| {
            BatchResponse::err(
                req.id,
                format!("Batch size exceeds maximum of {}", MAX_BATCH_SIZE),
            )
        })
        .collect();

    let futures: Vec<_> = requests
        .into_iter()
        .map(|req| {
            let app_clone = app.clone();
            let id = req.id;
            async move {
                let mut response = dispatch_command(&app_clone, &req.command, &req.args).await;
                response.id = id;
                response
            }
        })
        .collect();

    responses.extend(futures_util::future::join_all(futures).await);
    responses
}
