use gdk::prelude::*;
use std::cell::Cell;
use std::time::Duration;
use tauri::{AppHandle, Manager, Monitor};

use crate::logger::{log_debug, log_error, log_info};
use crate::windows_apps::control_center::{create_control_center_window, CONTROL_CENTER_LABEL};
use crate::windows_apps::desktop::create_desktops;
use crate::windows_apps::panel::create_panels;
use crate::windows_apps::shell_layer::destroy_layer_windows;

/// Outputs settle in bursts — plugging a screen in can emit several signals, and
/// a mode change arrives as a remove followed by an add. Rebuilding on each one
/// would tear the shell down and back up repeatedly, so coalesce them.
const REBUILD_DEBOUNCE: Duration = Duration::from_millis(400);

pub fn get_monitors(app: &AppHandle) -> Option<Vec<Monitor>> {
    log_debug("Detectando monitores disponibles");
    let monitors = app.available_monitors().ok()?;
    log_info(&format!("Detectados {} monitores", monitors.len()));
    for (i, monitor) in monitors.iter().enumerate() {
        log_debug(&format!(
            "  Monitor {}: {}x{} en ({},{})",
            i,
            monitor.size().width,
            monitor.size().height,
            monitor.position().x,
            monitor.position().y
        ));
    }
    Some(monitors)
}

/// The monitor the shell puts the panel on.
///
/// This used to guess "whichever monitor sits at (0,0)", which is only right by
/// coincidence: with several screens the one at the origin is simply the
/// leftmost/topmost in the layout, not the one the user set as primary. The
/// panel and the control centre then appear on the wrong screen. Ask the
/// platform first and keep the old guess only as a fallback.
pub fn get_primary_monitor(app: &AppHandle) -> Option<Monitor> {
    log_debug("Obteniendo monitor primario");

    if let Ok(Some(primary)) = app.primary_monitor() {
        log_debug(&format!(
            "Monitor primario (reportado por el sistema): {}x{} en ({},{})",
            primary.size().width,
            primary.size().height,
            primary.position().x,
            primary.position().y
        ));
        return Some(primary);
    }

    log_debug("El sistema no reporta monitor primario; se usa el de la posición (0,0)");

    if let Some(monitors) = get_monitors(app) {
        let primary = monitors
            .iter()
            .find(|monitor| monitor.position().x == 0 && monitor.position().y == 0)
            .or_else(|| monitors.first())
            .cloned();
        if let Some(ref mon) = primary {
            log_debug(&format!(
                "Monitor primario: {}x{}",
                mon.size().width,
                mon.size().height
            ));
        }
        primary
    } else {
        log_error("No se pudieron obtener monitores");
        None
    }
}

/// Stable window label for a surface on `monitor`.
///
/// The primary keeps the bare name so existing routes and callers that address
/// "panel" or "desktop" keep working; the rest are suffixed by index.
pub fn label_for(kind: &str, monitor: &Monitor, primary: &Monitor, index: usize) -> String {
    if monitor.position() == primary.position() {
        kind.to_string()
    } else {
        format!("{}_{}", kind, index)
    }
}

/// Finds the GDK monitor matching a Tauri monitor.
///
/// Tauri reports physical pixels while GDK geometry is logical, so the position
/// has to be scaled down before comparing — otherwise nothing matches on a
/// HiDPI screen and the surface never gets created.
pub fn find_gdk_monitor(monitor: &Monitor) -> Option<gdk::Monitor> {
    let position = monitor.position();
    let scale = monitor.scale_factor();
    let logical_x = (position.x as f64 / scale) as i32;
    let logical_y = (position.y as f64 / scale) as i32;

    let display = gdk::Display::default()?;
    for index in 0..display.n_monitors() {
        let candidate = display.monitor(index)?;
        let geometry = candidate.geometry();
        if geometry.x() == logical_x && geometry.y() == logical_y {
            return Some(candidate);
        }
    }
    None
}

/// Los prefijos de las superficies que se rehacen al cambiar los monitores.
///
/// El centro de control **también**, aunque no se vea.
///
/// Se crea una sola vez, al arrancar, y queda atado al monitor de ese momento con
/// `set_monitor`, con su alto calculado a partir de esa pantalla. Al conectar o
/// desconectar un monitor no se lo tocaba, así que conservaba el alto del monitor
/// que había cuando arrancó la sesión y seguía anclado a una salida que podía haber
/// cambiado de geometría o ya no existir: aparecía fuera de lugar o del tamaño
/// equivocado.
///
/// El menú tenía el mismo problema y estaba en esta lista. Ahora es un applet
/// (`windows_apps/menu.rs`), y a los applets los baja `destroy_applets`, más abajo.
const SHELL_SURFACES: [&str; 3] = ["panel", "desktop", CONTROL_CENTER_LABEL];

/// Cada cuánto se vuelve a mirar si las etiquetas quedaron libres.
const RETRY_INTERVAL: Duration = Duration::from_millis(120);

/// Cuántas veces: medio segundo en total, de sobra para lo que tarda el cierre
/// de una ventana y poco como para no dejar la pantalla vacía si algo falló.
const RETRIES: u32 = 4;

pub fn rebuild_shell_surfaces(app: &AppHandle) {
    log_info("Reconstruyendo las superficies del shell por cambio de monitores");

    destroy_layer_windows(app, &SHELL_SURFACES);
    // Los applets —el menú entre ellos— no se esperan ni se recrean: van atados
    // al monitor en que se abrieron, que puede no existir más, y la próxima vez
    // que se pidan se crean en el que toque.
    crate::windows_apps::anchored_applet::destroy_applets(app);
    recreate_when_released(app.clone(), 0);
}

/// Qué etiquetas siguen ocupadas.
///
/// Cerrar una ventana no libera su etiqueta en el mismo instante: la baja la
/// procesa el bucle de eventos. Recrear antes de eso falla con «a webview with
/// label `panel` already exists», y ahí no queda ni panel ni escritorio: la
/// pantalla se ve negra hasta reiniciar la sesión. Es exactamente lo que pasaba
/// al desconectar un monitor.
fn busy_labels<'a>(labels: impl Iterator<Item = &'a str>, prefixes: &[&str]) -> Vec<String> {
    labels
        .filter(|label| prefixes.iter().any(|prefix| label.starts_with(prefix)))
        .map(str::to_string)
        .collect()
}

fn recreate_when_released(app: AppHandle, attempt: u32) {
    let windows = app.webview_windows();
    let pending = busy_labels(windows.keys().map(String::as_str), &SHELL_SURFACES);

    if !pending.is_empty() {
        if attempt < RETRIES {
            gtk::glib::timeout_add_local_once(RETRY_INTERVAL, move || {
                recreate_when_released(app, attempt + 1);
            });
            return;
        }

        // Se intenta igual: una etiqueta trabada deja esa superficie afuera,
        // pero las demás pueden crearse y algo es mejor que una pantalla negra.
        log_error(&format!(
            "Estas ventanas no terminaron de cerrarse: {}. Se recrea igual.",
            pending.join(", ")
        ));
    }

    if let Err(error) = create_desktops(&app) {
        log_error(&format!(
            "No se pudieron recrear los escritorios: {}",
            error
        ));
    }
    if let Err(error) = create_panels(&app) {
        log_error(&format!("No se pudieron recrear los paneles: {}", error));
    }
    // El centro de control se recrea acá; el menú **no**.
    //
    // El resto del código da por hecho que el centro de control existe oculto desde
    // el arranque, y crearlo desde otro hilo no es opción: se construye en el hilo
    // principal de GTK justamente porque hacerlo desde una tarea de Tokio tumbaba el
    // proceso. Acá estamos en ese hilo, dentro del temporizador.
    //
    // El menú, como todo applet, se crea solo la próxima vez que se abra, que es
    // su ciclo normal: recrearlo ahora sería levantar una ventana que nadie pidió.
    if let Err(error) = create_control_center_window(&app) {
        log_error(&format!(
            "No se pudo recrear el centro de control: {}",
            error
        ));
    }
}

/// Watches for monitors being connected, disconnected or reconfigured and
/// rebuilds the shell surfaces to match.
///
/// Without this the panels and wallpapers stay bound to whatever outputs existed
/// at login: a screen plugged in afterwards gets nothing, and one unplugged
/// leaves its surfaces behind.
pub fn watch_monitor_changes(app: &AppHandle) {
    let Some(display) = gdk::Display::default() else {
        log_error("Sin display GDK: no se pueden vigilar los cambios de monitores");
        return;
    };

    let schedule_rebuild = {
        let app = app.clone();
        // A pending flag rather than a timer per event, so a burst of signals
        // results in exactly one rebuild.
        let pending = std::rc::Rc::new(Cell::new(false));

        move || {
            if pending.replace(true) {
                return;
            }

            let app = app.clone();
            let pending = pending.clone();
            gtk::glib::timeout_add_local_once(REBUILD_DEBOUNCE, move || {
                pending.set(false);
                rebuild_shell_surfaces(&app);
            });
        }
    };

    let on_added = schedule_rebuild.clone();
    display.connect_monitor_added(move |_, _| on_added());

    let on_removed = schedule_rebuild.clone();
    display.connect_monitor_removed(move |_, _| on_removed());

    // Resolution, scale or position changes don't add or remove a monitor, so
    // they need watching per-output as well.
    for index in 0..display.n_monitors() {
        if let Some(monitor) = display.monitor(index) {
            let on_geometry = schedule_rebuild.clone();
            monitor.connect_geometry_notify(move |_| on_geometry());
        }
    }

    log_info("Vigilancia de cambios de monitores activa");
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Cerrar una ventana no libera su etiqueta en el acto, y recrearla antes
    /// falla con «already exists»: sin panel ni escritorio, la pantalla queda
    /// negra. Esto es lo que decide si conviene esperar un poco más.
    #[test]
    fn una_etiqueta_del_shell_todavia_ocupada_se_reconoce() {
        let labels = ["panel", "applet_menu", "control_center", "applet_network"];

        // Las dos del shell, y los applets —el menú incluido— no.
        assert_eq!(
            busy_labels(labels.into_iter(), &SHELL_SURFACES),
            vec!["panel".to_string(), "control_center".to_string()]
        );
    }

    #[test]
    fn el_centro_de_control_y_el_menu_se_rehacen() {
        // Es el arreglo: los dos se creaban una sola vez y quedaban atados al
        // monitor de ese momento con `set_monitor`, con su alto sacado de esa
        // pantalla. Sin estar en la lista, al cambiar de monitor el centro de
        // control conservaba el alto viejo y seguía anclado a una salida que podía
        // no existir.
        assert!(SHELL_SURFACES.contains(&CONTROL_CENTER_LABEL));
        // El menú ya no está en la lista porque es un applet: lo baja
        // `destroy_applets`, que corre en la misma reconstrucción.
        use crate::windows_apps::anchored_applet::applet_spec;
        use crate::windows_apps::menu::MENU_APPLET;
        assert!(applet_spec(MENU_APPLET).is_some());
    }

    #[test]
    fn los_escritorios_de_los_otros_monitores_cuentan() {
        // En un monitor secundario la etiqueta lleva el índice, y esa ventana
        // también hay que esperar a que se cierre.
        let labels = ["desktop", "desktop_1", "desktop_2"];

        assert_eq!(busy_labels(labels.into_iter(), &SHELL_SURFACES).len(), 3);
    }

    #[test]
    fn las_ventanas_que_no_son_del_shell_no_frenan_nada() {
        // Un applet, el popup de la bandeja o el menú contextual no tienen nada que
        // ver con rehacer las superficies: esperarlos sería esperar para siempre.
        let labels = [
            "applet_network",
            "applet_tray",
            "osd_popup",
            "session_popup",
        ];

        assert!(busy_labels(labels.into_iter(), &SHELL_SURFACES).is_empty());
    }

    #[test]
    fn el_menu_contextual_no_se_confunde_con_el_menu() {
        // La comparación es por **prefijo**, no por contenido: `vsk_context_menu`
        // contiene «menu» pero no empieza con él. Si fuera por contenido, cada
        // cambio de monitor esperaría a que se cierre un menú contextual que no
        // tiene nada que ver, y el shell no se rehace hasta que se agoten los
        // intentos.
        let labels = ["vsk_context_menu", "app_terminal", "connect"];

        assert!(busy_labels(labels.into_iter(), &SHELL_SURFACES).is_empty());
    }

    #[test]
    fn sin_ventanas_no_hay_nada_que_esperar() {
        assert!(busy_labels(std::iter::empty(), &SHELL_SURFACES).is_empty());
    }

    #[test]
    fn el_prefijo_atrapa_las_variantes_de_cada_superficie() {
        // La comparación es por prefijo: una ventana derivada del centro de
        // control (`control_center_detail`) o un panel de otro monitor
        // (`panel_1`) también son del shell y hay que esperarlas. Que el centro
        // de control no se llame exactamente «control_center» no lo deja afuera.
        let labels = ["control_center_detail", "panel_1", "desktop_2", "connect"];
        assert_eq!(
            busy_labels(labels.into_iter(), &SHELL_SURFACES),
            vec![
                "control_center_detail".to_string(),
                "panel_1".to_string(),
                "desktop_2".to_string(),
            ]
        );
    }
}
