//! The panel's side of `vasak-connect`: the Android phone service.
//!
//! The service publishes what it can see on the session bus; this reads it and
//! hands it to the panel. Nothing here talks to a phone, to adb or to scrcpy —
//! that all lives in the daemon, which is the only process that knows when a
//! cable comes out.
//!
//! **On the mirrored types.** The contract's home is the `protocol` crate of
//! vasak-connect, and depending on it directly would be the point of having it.
//! It cannot be done yet: that crate derives `Type` from zbus 5's zvariant and
//! this application is on zbus 4, so the two derives are incompatible. The
//! structs below therefore mirror it by hand — if the daemon's contract
//! changes, this file has to change with it, and nothing will remind anybody.
//! Worth revisiting whenever vasak-desktop moves to zbus 5.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use zbus::zvariant::Type;
use zbus::Connection;

use crate::dbus_pool::DbusPool;
use crate::logger;

const SERVICE: &str = "ar.net.vasak.os.Connect";
const PATH: &str = "/ar/net/vasak/os/Connect";

/// A phone the service can currently see.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ConnectDevice {
    pub serial: String,
    pub model: String,
    /// `usb` or `tcp`.
    pub transport: String,
    /// `ready`, `unauthorized`, `connecting` or `offline`.
    pub state: String,
    pub trusted: bool,
    pub address: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ConnectApp {
    pub package: String,
    pub label: String,
    /// Shipped with Android rather than installed by the person. The menu hides
    /// these unless asked: 39 of the 128 apps on a normal phone are things like
    /// "Configuración de Bluetooth", and a list where they are mixed in is not
    /// a menu, it is a haystack.
    pub system: bool,
    /// Path to an icon, or empty — the daemon does not extract them yet.
    pub icon: String,
}

/// A camera on a phone.
///
/// `sizes` and `fps` come from the sensor, not from a list of common modes:
/// asking for a mode the camera does not have is how the stream opens and dies
/// half a second later.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ConnectCamera {
    /// scrcpy's camera id. Opaque, and only unique within one phone.
    pub id: String,
    /// `back`, `front` or `external`. The only thing that tells a person which
    /// camera they are picking — an id of `0` or `2` means nothing to anybody.
    pub facing: String,
    /// Capture sizes the sensor accepts, largest first, as `1280x720`.
    pub sizes: Vec<String>,
    pub fps: Vec<u32>,
}

/// What the webcam bridge is doing.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ConnectWebcamState {
    pub active: bool,
    /// The device other applications open, e.g. `/dev/video42`.
    ///
    /// Empty means the v4l2loopback module is not loaded. That is reported
    /// outside `active` because it is the one failure a person can fix, and
    /// they need to see it *before* pressing anything.
    pub device: String,
    /// Which phone is feeding it. Empty unless `active`.
    pub serial: String,
    /// Empty unless `active`.
    pub camera_id: String,
    /// Empty unless `active`.
    pub size: String,
}

/// What the second-screen bridge is doing. Mirrors `(bssuu)` of
/// `SecondScreenState` and of the `SecondScreenChanged` signal.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ConnectSecondScreenState {
    pub active: bool,
    /// The phone acting as the screen. Empty unless `active`.
    pub device_id: String,
    /// The virtual output created for it. Empty unless `active`.
    pub output: String,
    /// Zero unless `active`.
    pub width: u32,
    /// Zero unless `active`.
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ConnectRunningApp {
    pub serial: String,
    pub package: String,
    pub label: String,
    pub pid: u32,
}

/// A channel peer the service can see now: discovered by mDNS, connected, or
/// paired. Mirrors one row of `ListPeers`.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ConnectPeer {
    pub device_id: String,
    pub name: String,
    /// `phone`, `desktop`, … — the peer's own category.
    pub kind: String,
    pub fingerprint: String,
    pub paired: bool,
    pub connected: bool,
}

/// A pairing request waiting for the person to confirm.
///
/// `verification` is the short code both screens show; the person pairs only
/// when it matches the one on the phone.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ConnectPairingRequest {
    pub device_id: String,
    pub name: String,
    pub verification: String,
}

/// The pairing request waiting to be confirmed, if any.
///
/// The verification code arrives **only** in the `PairingRequested` signal — the
/// service has no method that hands it back — so it is held here until the
/// connect window opens and asks for it with [`connect_pending_pairing`].
/// Without this buffer a request a phone made while the window was closed would
/// be lost: the window is created *after* the signal fires, and its listener
/// attaches later still.
#[derive(Default)]
pub struct PendingPairing(pub std::sync::Mutex<Option<ConnectPairingRequest>>);

/// Borrows the shared session connection.
///
/// Returns `None` rather than an error when the bus is unavailable: every
/// caller here treats "no service" and "no phone" the same way — an empty list
/// — because to the person looking at the panel they are the same thing.
async fn session(app: &AppHandle) -> Option<Connection> {
    app.try_state::<DbusPool>()?.session().await
}

/// Calls a method on the service and deserialises the reply.
///
/// The connection, the `call_method` and the "no bus" handling are the same for
/// every VasakOS service client, so they live once in `dbus_pool`; here we only
/// pin the service and path.
async fn call<A, R>(app: &AppHandle, method: &str, args: &A) -> Result<R, String>
where
    A: serde::ser::Serialize + Type,
    R: for<'d> Deserialize<'d> + Type,
{
    crate::dbus_pool::session_call(app, SERVICE, PATH, method, args).await
}

/// The phones connected right now.
///
/// An empty list is the normal answer: most of the time there is no phone, and
/// the service may not even be running. Neither is worth an error dialog.
#[tauri::command]
pub async fn connect_list_devices(app: AppHandle) -> Vec<ConnectDevice> {
    match call::<(), Vec<ConnectDevice>>(&app, "ListDevices", &()).await {
        Ok(devices) => devices,
        Err(err) => {
            logger::log_info(&format!(
                "vasak-connect: no se pudieron listar dispositivos: {err}"
            ));
            Vec::new()
        }
    }
}

/// The apps installed on a phone.
///
/// The first call for a device takes several seconds — the phone has to walk
/// its whole package database — and the daemon caches the result afterwards.
/// `refresh` forces it to look again, which is what the menu's reload button
/// should do: nothing tells us when somebody installs an app on the phone.
#[tauri::command]
pub async fn connect_list_apps(
    app: AppHandle,
    serial: String,
    refresh: bool,
) -> Result<Vec<ConnectApp>, String> {
    call(&app, "ListApps", &(serial, refresh)).await
}

/// Opens an app in its own window.
#[tauri::command]
pub async fn connect_launch_app(
    app: AppHandle,
    serial: String,
    package: String,
) -> Result<u32, String> {
    call(&app, "LaunchApp", &(serial, package)).await
}

#[tauri::command]
pub async fn connect_stop_app(
    app: AppHandle,
    serial: String,
    package: String,
) -> Result<bool, String> {
    call(&app, "StopApp", &(serial, package)).await
}

/// The app windows open right now.
#[tauri::command]
pub async fn connect_list_running(app: AppHandle) -> Vec<ConnectRunningApp> {
    call::<(), Vec<ConnectRunningApp>>(&app, "ListRunning", &())
        .await
        .unwrap_or_default()
}

/// The cameras a phone has.
///
/// Cached by the daemon after the first call, like the app list. `refresh`
/// forces it to ask the phone again.
#[tauri::command]
pub async fn connect_list_cameras(
    app: AppHandle,
    serial: String,
    refresh: bool,
) -> Result<Vec<ConnectCamera>, String> {
    call(&app, "ListCameras", &(serial, refresh)).await
}

/// Starts writing a phone camera into the loopback device.
///
/// Returns the device path other applications should open. `size` may be empty
/// and `fps` zero to let the phone choose; anything else should come from
/// [`connect_list_cameras`].
///
/// The error is passed through instead of swallowed, unlike the listing
/// commands: this one runs because somebody pressed a switch, and a switch that
/// silently goes back to off is the worst of the three possible outcomes.
#[tauri::command]
pub async fn connect_start_webcam(
    app: AppHandle,
    serial: String,
    camera_id: String,
    size: String,
    fps: u32,
) -> Result<String, String> {
    call(&app, "StartWebcam", &(serial, camera_id, size, fps)).await
}

/// Stops the stream. `false` means there was nothing streaming.
#[tauri::command]
pub async fn connect_stop_webcam(app: AppHandle) -> Result<bool, String> {
    call::<(), bool>(&app, "StopWebcam", &()).await
}

/// What the webcam bridge is doing, and whether it could run at all.
///
/// **The error is passed through**, unlike the listing commands. For those, "no
/// service" and "nothing to show" are the same empty list. Here they are not:
/// the default state carries an empty `device`, and an empty `device` already
/// means something specific — the v4l2loopback module is not loaded, fix it with
/// a `modprobe` or a reboot. Returning it for a call that merely failed sends
/// somebody to reboot over a D-Bus timeout.
#[tauri::command]
pub async fn connect_webcam_state(app: AppHandle) -> Result<ConnectWebcamState, String> {
    call::<(), ConnectWebcamState>(&app, "WebcamState", &()).await
}

/// Superficies autorizadas a manejar la segunda pantalla. La ventana del
/// asistente (Lince) dibuja texto no confiable y queda afuera a propósito.
/// Los comandos de app no pasan por la ACL de capabilities, así que el filtro
/// por ventana se hace acá, a mano. Prefijo para cubrir las variantes del
/// centro de control por monitor (`control_center_detail`, etc.).
fn second_screen_caller_allowed(label: &str) -> bool {
    label.starts_with("control_center") || label == "connect"
}

/// Sólo la ventana `connect` dibuja el toggle de entrada del KVM. Como los
/// comandos de app no pasan por la ACL de capabilities (ver
/// [`second_screen_caller_allowed`]), el filtro por ventana se hace acá a mano.
/// A diferencia de la segunda pantalla, el centro de control no muestra este
/// toggle: conceder o revocar la entrada queda sólo en `connect`.
fn input_caller_allowed(label: &str) -> bool {
    label == "connect"
}

/// What the second-screen bridge is doing.
///
/// The error is passed through, like [`connect_webcam_state`]: an empty state
/// for a call that merely failed would show "no second screen" while one may be
/// live, and the person would lose the button that cuts it.
#[tauri::command]
pub async fn connect_second_screen_state(
    app: AppHandle,
    window: tauri::WebviewWindow,
) -> Result<ConnectSecondScreenState, String> {
    if !second_screen_caller_allowed(window.label()) {
        return Err("origen no autorizado".into());
    }
    call::<(), ConnectSecondScreenState>(&app, "SecondScreenState", &()).await
}

/// Cuts the second screen and tells the phone. `false` means there was none.
#[tauri::command]
pub async fn connect_stop_second_screen(
    app: AppHandle,
    window: tauri::WebviewWindow,
) -> Result<bool, String> {
    if !second_screen_caller_allowed(window.label()) {
        return Err("origen no autorizado".into());
    }
    call::<(), bool>(&app, "StopSecondScreen", &()).await
}

/// Starts a second screen on a paired phone. The phone is the natural
/// initiator; this exists so the PC can start one too.
#[tauri::command]
pub async fn connect_start_second_screen(
    app: AppHandle,
    window: tauri::WebviewWindow,
    device_id: String,
    width: u32,
    height: u32,
    refresh_mhz: u32,
    density: u32,
) -> Result<(), String> {
    if !second_screen_caller_allowed(window.label()) {
        return Err("origen no autorizado".into());
    }
    call(
        &app,
        "StartSecondScreen",
        &(device_id, width, height, refresh_mhz, density),
    )
    .await
}

/// The channel peers the service sees now.
///
/// Empty on no service or no peers, like the device list — to the panel they
/// are the same nothing.
#[tauri::command]
pub async fn connect_list_peers(app: AppHandle) -> Vec<ConnectPeer> {
    let rows: Vec<(String, String, String, String, bool, bool)> =
        call(&app, "ListPeers", &()).await.unwrap_or_default();
    rows.into_iter()
        .map(
            |(device_id, name, kind, fingerprint, paired, connected)| ConnectPeer {
                device_id,
                name,
                kind,
                fingerprint,
                paired,
                connected,
            },
        )
        .collect()
}

/// Whether a paired phone may drive this machine's keyboard and mouse.
///
/// `"unset"`, `"granted"` or `"revoked"`; the daemon answers `"unset"` for a
/// peer it does not know. Read-only. The error is passed through: a switch
/// drawn from a failed read would claim an access state nobody checked.
#[tauri::command]
pub async fn connect_peer_input_access(
    app: AppHandle,
    device_id: String,
) -> Result<String, String> {
    call(&app, "PeerInputAccess", &(device_id,)).await
}

/// Lets this paired phone control the keyboard and mouse.
///
/// The error is passed through, like the other commands that run because a
/// switch was pressed: a switch that silently goes back to off explains nothing.
#[tauri::command]
pub async fn connect_enable_input(
    app: AppHandle,
    window: tauri::WebviewWindow,
    device_id: String,
) -> Result<bool, String> {
    if !input_caller_allowed(window.label()) {
        return Err("origen no autorizado".into());
    }
    call(&app, "EnableInput", &(device_id,)).await
}

/// Takes that access away. The daemon keeps it revoked until it is enabled again.
#[tauri::command]
pub async fn connect_revoke_input(
    app: AppHandle,
    window: tauri::WebviewWindow,
    device_id: String,
) -> Result<bool, String> {
    if !input_caller_allowed(window.label()) {
        return Err("origen no autorizado".into());
    }
    call(&app, "RevokeInput", &(device_id,)).await
}

/// Asks to pair with a discovered peer. Both screens then show the same code.
/// `false` means the peer's address was not known to try it.
#[tauri::command]
pub async fn connect_request_pairing(app: AppHandle, device_id: String) -> bool {
    call::<_, bool>(&app, "RequestPairing", &(device_id,))
        .await
        .unwrap_or(false)
}

/// Builds the `ConfirmPairing` arguments for the daemon. Extracted so a test can
/// pin that `verification` (the SAS) travels in the payload and is not dropped:
/// the daemon now requires it to accept a confirmation.
fn confirm_pairing_args(
    device_id: &str,
    verification: &str,
    accept: bool,
) -> (String, String, bool) {
    (device_id.to_string(), verification.to_string(), accept)
}

/// Confirms or rejects the pending pairing request, clearing it only once the
/// daemon has acknowledged the decision, and only the request that was answered.
///
/// The error is passed through, unlike the listing commands: this runs because
/// the person pressed a button on a trust decision, and a confirmation that
/// silently does nothing is the worst outcome of the three. On a failed call the
/// buffered code is kept, so the window can show the error and let the person
/// retry instead of losing the only copy of the code. `verification` pins the
/// request being answered: a newer request from the same device carries a new
/// code, so comparing it too keeps that newer one instead of dropping it.
#[tauri::command]
pub async fn connect_confirm_pairing(
    app: AppHandle,
    device_id: String,
    verification: String,
    accept: bool,
) -> Result<bool, String> {
    let result = call::<_, bool>(
        &app,
        "ConfirmPairing",
        &confirm_pairing_args(&device_id, &verification, accept),
    )
    .await;
    if result.is_ok() {
        if let Some(state) = app.try_state::<PendingPairing>() {
            if let Ok(mut pending) = state.0.lock() {
                if pending
                    .as_ref()
                    .is_some_and(|p| p.device_id == device_id && p.verification == verification)
                {
                    *pending = None;
                }
            }
        }
    }
    result
}

/// The pairing request waiting to be confirmed, if any. The connect window asks
/// for it on open, because that window is created after the signal that carries
/// the code. See [`PendingPairing`].
#[tauri::command]
pub fn connect_pending_pairing(app: AppHandle) -> Option<ConnectPairingRequest> {
    let state = app.try_state::<PendingPairing>()?;
    let pending = state.0.lock().ok()?;
    pending.clone()
}

/// Shows the connect menu window, creating it if needed, without hiding it when
/// it is already open — unlike `toggle_connect_menu`, because a pairing request
/// must never hide a window the person is already reading.
fn show_connect_menu(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("connect") {
        let _ = window.show();
        let _ = window.set_focus();
    } else {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if crate::windows_apps::create_connect_window(app.clone())
                .await
                .is_ok()
            {
                if let Some(window) = app.get_webview_window("connect") {
                    crate::commands::webkit::tune_window(&window);
                }
            }
        });
    }
}

/// Despacha una señal del servicio a su evento de Tauri. Vive aparte de
/// `watch_signals` para que el bucle de escucha quede plano: con todos estos
/// `match` anidados adentro, la complejidad cognitiva pasaba el límite de Sonar.
fn dispatch_connect_signal(app: &AppHandle, member: &str, message: &zbus::Message) {
    // The payload is passed straight through as JSON so the panel can
    // update a single device instead of re-listing everything.
    match member {
        "DeviceAdded" | "DeviceChanged" => {
            if let Ok(device) = message.body().deserialize::<ConnectDevice>() {
                let event = if member == "DeviceAdded" {
                    "connect-device-added"
                } else {
                    "connect-device-changed"
                };
                let _ = app.emit(event, device);
            }
        }
        "DeviceRemoved" => {
            if let Ok(serial) = message.body().deserialize::<String>() {
                let _ = app.emit("connect-device-removed", serial);
            }
        }
        "AppClosed" => {
            if let Ok((serial, package)) = message.body().deserialize::<(String, String)>() {
                let _ = app.emit("connect-app-closed", (serial, package));
            }
        }
        // Los íconos de las apps de este teléfono terminaron de extraerse en
        // segundo plano y ya están en la caché del demonio. El menú, si está
        // abierto para este `serial`, vuelve a leer `ListApps` —ahora un acierto
        // de caché instantáneo— y muestra los íconos en vivo. Sin este puente
        // aparecen recién en la próxima apertura.
        "AppsUpdated" => {
            if let Ok(serial) = message.body().deserialize::<String>() {
                let _ = app.emit("connect-apps-updated", serial);
            }
        }
        // The stream can stop without anybody asking: the phone locks,
        // or one of its own apps takes the camera. A switch left
        // showing "on" after that is worse than no switch, because the
        // person believes there is a camera feeding the call.
        "WebcamChanged" => {
            if let Ok(state) = message.body().deserialize::<ConnectWebcamState>() {
                let _ = app.emit("connect-webcam-changed", state);
            }
        }
        // La segunda pantalla arrancó, se cortó o murió: el estado completo
        // viaja en la señal, no hace falta volver a preguntar.
        "SecondScreenChanged" => {
            if let Ok(state) = message.body().deserialize::<ConnectSecondScreenState>() {
                let _ = app.emit("connect-second-screen-changed", state);
            }
        }
        // El conjunto de pares cambió; la ventana de connect lo repinta
        // con `ListPeers`.
        "PeersChanged" => {
            let _ = app.emit("connect-peers-changed", ());
        }
        // El código de verificación llega sólo acá: se guarda para que la
        // ventana de connect lo pida al abrir, se abre esa ventana, y se
        // emite para la que ya estuviera abierta.
        "PairingRequested" => handle_pairing_requested(app, message),
        _ => {}
    }
}

/// Procesa `PairingRequested`: guarda el código de verificación para la ventana
/// que todavía no abrió, abre el menú de connect, y emite el evento para la que
/// ya estuviera abierta. Separada por su anidamiento de `if let`.
fn handle_pairing_requested(app: &AppHandle, message: &zbus::Message) {
    let Ok((device_id, name, verification)) =
        message.body().deserialize::<(String, String, String)>()
    else {
        return;
    };
    let request = ConnectPairingRequest {
        device_id,
        name,
        verification,
    };
    if let Some(state) = app.try_state::<PendingPairing>() {
        if let Ok(mut pending) = state.0.lock() {
            *pending = Some(request.clone());
        }
    }
    show_connect_menu(app);
    let _ = app.emit("connect-pairing-requested", request);
}

/// Forwards the service's signals to the panel as Tauri events.
///
/// Without this the panel would have to poll to notice a phone, which is the
/// cost this whole design exists to avoid: the daemon already knows the instant
/// udev tells it, and the panel should learn at the same moment.
///
/// `DeviceChanged` matters as much as `DeviceAdded`: a phone shows up as
/// `unauthorized` until the person taps "Allow USB debugging", and it becomes
/// usable without ever being unplugged.
pub async fn watch_signals(app: AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let Some(connection) = session(&app).await else {
        logger::log_info("vasak-connect: sin bus de sesión, no se escuchan señales");
        return Ok(());
    };

    // One match rule for the whole interface rather than four: fewer round
    // trips to the bus, and no chance of half the signals being subscribed.
    let rule = format!("type='signal',sender='{SERVICE}',path='{PATH}',interface='{SERVICE}'");

    let proxy = zbus::fdo::DBusProxy::new(&connection).await?;
    proxy
        .add_match_rule(rule.as_str().try_into()?)
        .await
        .map_err(|err| format!("no se pudo suscribir a {SERVICE}: {err}"))?;

    tauri::async_runtime::spawn(async move {
        use futures_util::StreamExt;

        let mut stream = zbus::MessageStream::from(connection);
        while let Some(Ok(message)) = stream.next().await {
            let header = message.header();
            if header.interface().map(|i| i.as_str()) != Some(SERVICE) {
                continue;
            }
            let Some(member) = header.member().map(|m| m.as_str().to_owned()) else {
                continue;
            };

            dispatch_connect_signal(&app, &member, &message);
        }
        logger::log_info("vasak-connect: se cortó el flujo de señales");
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::second_screen_caller_allowed;

    #[test]
    fn solo_el_centro_de_control_y_connect_manejan_la_segunda_pantalla() {
        assert!(second_screen_caller_allowed("control_center"));
        assert!(second_screen_caller_allowed("control_center_detail"));
        assert!(second_screen_caller_allowed("connect"));
    }

    #[test]
    fn la_ventana_del_asistente_no_maneja_la_segunda_pantalla() {
        assert!(!second_screen_caller_allowed("assistant"));
    }

    #[test]
    fn solo_connect_concede_o_revoca_la_entrada() {
        use super::input_caller_allowed;
        assert!(input_caller_allowed("connect"));
        // El centro de control sí maneja la segunda pantalla, pero no el toggle
        // de entrada; la ventana del asistente, ninguno.
        assert!(!input_caller_allowed("control_center"));
        assert!(!input_caller_allowed("control_center_detail"));
        assert!(!input_caller_allowed("assistant"));
    }

    #[test]
    fn una_ventana_ajena_no_maneja_la_segunda_pantalla() {
        assert!(!second_screen_caller_allowed("panel"));
        assert!(!second_screen_caller_allowed(""));
        assert!(!second_screen_caller_allowed("connect_extra"));
    }

    #[test]
    fn el_sas_viaja_en_el_medio_del_payload_de_confirmar_el_pareo() {
        use super::confirm_pairing_args;
        assert_eq!(
            confirm_pairing_args("dev", "123456", true),
            ("dev".to_string(), "123456".to_string(), true)
        );
    }

    #[test]
    fn al_rechazar_el_pareo_el_sas_y_el_dispositivo_se_conservan() {
        use super::confirm_pairing_args;
        let (device, sas, accept) = confirm_pairing_args("dev", "654321", false);
        assert_eq!(device, "dev");
        assert_eq!(sas, "654321");
        assert!(!accept);
    }
}
