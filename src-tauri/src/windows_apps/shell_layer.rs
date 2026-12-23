use gtk::prelude::*;
use gtk_layer_shell::{Edge, KeyboardMode, Layer, LayerShell};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::commands::webkit::reparent_webview;
use crate::logger::log_error;

// Layer-shell windows owned by the shell, keyed by window label.
//
// These used to be handed to `std::mem::forget` so GTK would keep them alive.
// That works until a monitor is unplugged: without a handle there is no way to
// take the window down, so a stale panel or wallpaper lingers on an output that
// no longer exists. GTK objects are not `Send`, so the registry is thread-local
// on the main thread, which is the only place these are ever touched.
thread_local! {
    static LAYER_WINDOWS: RefCell<HashMap<String, gtk::Window>> = RefCell::new(HashMap::new());
    // Las superficies cuya página reclama Escape ahora mismo. Una superficie con
    // `page_handles_escape` sólo recibe Escape en el webview mientras figura acá;
    // si no, lo cierra GTK como siempre. El portapapeles la pone y la saca según
    // tenga texto en la búsqueda (vasak-desktop#347): así el valor por omisión
    // —no reclamada— cierra con Escape, sin ventana muerta durante el remonte de
    // la página ni un cierre que sobreviva a la apertura que lo originó. Esconder
    // la superficie también la saca ([`release_escape_claim_on_hide`]), porque la
    // página que la puso puede morir sin desmontarse y no hay que dejar el reclamo
    // colgado para la próxima apertura. Thread-local en el hilo principal, el único
    // que la toca (el handler de teclas y de esconder de GTK y el comando, todos
    // sincrónicos sobre ese hilo).
    static ESCAPE_CLAIMS: RefCell<HashSet<String>> = RefCell::new(HashSet::new());
}

/// La página de `label` reclama (o suelta) Escape: ver [`ESCAPE_CLAIMS`]. Sólo
/// surte efecto en una superficie con `page_handles_escape`.
pub fn set_escape_claim(label: &str, claim: bool) {
    ESCAPE_CLAIMS.with(|claims| {
        let mut claims = claims.borrow_mut();
        if claim {
            claims.insert(label.to_string());
        } else {
            claims.remove(label);
        }
    });
}

/// Si la página de `label` reclama Escape ahora mismo.
fn escape_claimed(label: &str) -> bool {
    ESCAPE_CLAIMS.with(|claims| claims.borrow().contains(label))
}

/// Si corresponde aplicar un (des)reclamo de Escape, según la superficie esté a la
/// vista (`visible`, de [`layer_window_visible`]).
///
/// Soltar (`claim=false`) siempre se aplica: soltar un reclamo nunca molesta.
/// Reclamar (`claim=true`) sólo si la superficie está a la vista: un `claim=true`
/// que llega tarde —cuando ya se escondió, o cuando no se puede saber (`None`)— no
/// debe revivir el reclamo que [`release_escape_claim_on_hide`] soltó al
/// esconderla, porque entonces, al reabrir, Escape iría al webview durante la
/// recarga en vez de cerrar. Pura y por eso testeable; el chequeo de visibilidad
/// queda del lado del llamador.
pub(crate) fn should_apply_escape_claim(claim: bool, visible: Option<bool>) -> bool {
    !claim || visible == Some(true)
}

/// Al esconderse una superficie suelta su reclamo de Escape, si podía tenerlo.
///
/// El reclamo lo pone y lo saca la página, pero la página puede desaparecer sin
/// llegar a soltarlo: a una superficie escondida `surface_lifecycle` le mata el
/// `WebKitWebProcess` tras la gracia, sin desmontar Vue, así que `onBeforeUnmount`
/// no corre. Si el reclamo sobreviviera, al reabrir GTK le pasaría Escape al
/// webview durante la recarga —antes de que la página montada lo suelte— y Escape
/// no cerraría (vasak-desktop#347). Atándolo a esconderse, el valor por omisión
/// —no reclamada— vuelve siempre antes de la próxima apertura. Sólo tocan el
/// registro las superficies que pueden reclamar Escape.
fn release_escape_claim_on_hide(label: &str, page_handles_escape: bool) {
    if page_handles_escape {
        set_escape_claim(label, false);
    }
}

/// Where the layer-shell window sits and how it reserves space.
pub struct LayerSpec {
    pub namespace: &'static str,
    pub layer: Layer,
    /// Anchored edges: (left, right, top, bottom).
    pub anchors: (bool, bool, bool, bool),
    /// `None` reserves space automatically (panel); `Some(-1)` opts out entirely
    /// so other surfaces can overlap (wallpaper).
    pub exclusive_zone: Option<i32>,
    /// Gap from each anchored edge, in the same order as `anchors`.
    pub margins: (i32, i32, i32, i32),
    /// Whether the surface takes keyboard focus. A popup needs it so Escape
    /// reaches it and so losing focus is something it can notice; a panel or a
    /// wallpaper must never steal it.
    pub keyboard: KeyboardMode,
    /// Popups are built once and shown on demand, so they start hidden: the
    /// alternative is the control centre flashing onto the screen at login.
    pub start_hidden: bool,
    /// Hide as soon as the surface loses focus or Escape is pressed. This is
    /// what makes a popup behave like a popup — it used to stay open until it
    /// was toggled again, over whatever the person clicked next.
    pub dismiss_on_unfocus: bool,
    /// Permitir que la página reclame Escape. Aun así, Escape sólo llega al webview
    /// mientras la página lo reclama de hecho ([`set_escape_claim`]); si no, lo
    /// cierra GTK, igual que la pérdida de foco. El portapapeles lo reclama sólo
    /// mientras la búsqueda tiene texto, para limpiarla antes de cerrar (Escape en
    /// dos etapas, vasak-desktop#347); con la búsqueda vacía no lo reclama y Escape
    /// cierra sincrónico del lado de GTK. En `false` (lo normal) Escape cierra
    /// siempre acá y nunca se consulta el reclamo.
    pub page_handles_escape: bool,
    /// Qué hacer en lugar de esconderla en el acto, cuando `dismiss_on_unfocus`
    /// pide cerrarla.
    ///
    /// Los applets lo usan para salir con su animación: avisan a la página, que
    /// se desvanece, y recién después se esconde la superficie. Sin esto la
    /// salida es un corte seco.
    pub on_dismiss: Option<Rc<dyn Fn()>>,
    /// Se llama cada vez que la superficie se esconde, la esconda quien la
    /// esconda: Escape, la pérdida de foco, el panel o la propia página.
    ///
    /// Es lo que le permite al panel saber que un applet se cerró sin tener que
    /// adivinarlo.
    pub on_hide: Option<Box<dyn Fn()>>,
    /// La parte de la superficie que recibe el puntero, (x, y, ancho, alto)
    /// relativo a ella; `None` la deja entera. Ver [`set_layer_input_region`].
    ///
    /// Va acá y no sólo después de construirla porque la superficie se muestra
    /// al construirse: recortarla después deja un instante en que el margen se
    /// queda con los clics de lo que tiene debajo.
    pub input_region: Option<(i32, i32, i32, i32)>,
    /// El puntero entró en la región de entrada de la superficie, y salió de
    /// ella. Lo usa el auto-ocultar del panel: sobre una superficie de capa este
    /// WebView no le entrega a la página ningún evento de salida del puntero
    /// —sólo los `pointermove` mientras está encima—, así que el «salió» se toma
    /// acá, del `leave-notify` de GTK sobre la ventana, que sí llega (como el
    /// `focus-out` de los applets). Se descartan los cruces hacia el webview hijo
    /// (`Inferior`), que no son salidas de verdad.
    pub on_pointer_enter: Option<Box<dyn Fn()>>,
    pub on_pointer_leave: Option<Box<dyn Fn()>>,
    /// Darle a esta superficie su propio proceso de WebKit, aislándola de las
    /// demás. Se consigue con un `data_directory` propio: en Tauri/wry el
    /// `WebContext` —y por debajo el `WebKitWebProcess`— se comparte entre las
    /// ventanas con el mismo `data_directory`, y las que no lo fijan comparten el
    /// de por omisión. Sólo lo piden las superficies cuyo proceso se mata al
    /// esconderse (`surface_lifecycle`): `terminate_web_process()` baja el proceso
    /// entero, no una sola webview, así que sin aislar se llevaría puestas las
    /// otras superficies que compartían ese proceso (los applets, el menú, el
    /// popup de sesión, el menú del tray — vasak-desktop#309).
    pub isolated_process: bool,
}

impl Default for LayerSpec {
    fn default() -> Self {
        Self {
            namespace: "vasak",
            layer: Layer::Top,
            anchors: (false, false, false, false),
            exclusive_zone: None,
            margins: (0, 0, 0, 0),
            keyboard: KeyboardMode::None,
            start_hidden: false,
            dismiss_on_unfocus: false,
            page_handles_escape: false,
            on_dismiss: None,
            on_hide: None,
            input_region: None,
            on_pointer_enter: None,
            on_pointer_leave: None,
            isolated_process: false,
        }
    }
}

/// Dónde se ancla una superficie, cuánto mide y cuánto se aparta de los bordes.
///
/// Aparte de [`LayerSpec`] porque es lo único que cambia en caliente: el panel
/// se mueve de un lado a otro de la pantalla sin volver a crearse, y el centro
/// de control se corre para no quedar debajo. Lo demás —la capa, el espacio de
/// nombres, el teclado— se decide una vez y no vuelve a tocarse.
pub struct Geometry {
    /// Bordes anclados: (izquierda, derecha, arriba, abajo).
    pub anchors: (bool, bool, bool, bool),
    /// Lo que mide, en píxeles lógicos.
    pub size: (f64, f64),
    /// Separación de cada borde anclado, en el mismo orden que `anchors`.
    pub margins: (i32, i32, i32, i32),
    /// `None` reserva espacio automáticamente; `Some(-1)` no reserva nada.
    pub exclusive_zone: Option<i32>,
}

/// Deja la superficie anclada, con su tamaño y sus márgenes.
///
/// Se aplica igual al crearla y al moverla: `gtk-layer-shell` acepta los cuatro
/// cambios en caliente, así que cambiar de lado es esto y nada más.
fn apply_geometry(layer_win: &gtk::Window, geo: &Geometry) {
    let (left, right, top, bottom) = geo.anchors;
    let (width, height) = geo.size;

    // Layer-shell asks the compositor for the surface size on every axis that is
    // not anchored to both of its edges, and it takes that size from this
    // window. `inner_size` on the builder applies to the throwaway toplevel, not
    // to this one, so without a request here the axis collapses to what WebKit
    // asks for, which is nothing: that is how the control centre ended up as a
    // sliver in the corner. -1 is GTK for "no request", and leaves the stretched
    // axes to the compositor.
    layer_win.set_size_request(
        if left && right { -1 } else { width as i32 },
        if top && bottom { -1 } else { height as i32 },
    );

    layer_win.set_anchor(Edge::Left, left);
    layer_win.set_anchor(Edge::Right, right);
    layer_win.set_anchor(Edge::Top, top);
    layer_win.set_anchor(Edge::Bottom, bottom);

    let (margin_left, margin_right, margin_top, margin_bottom) = geo.margins;
    layer_win.set_layer_shell_margin(Edge::Left, margin_left);
    layer_win.set_layer_shell_margin(Edge::Right, margin_right);
    layer_win.set_layer_shell_margin(Edge::Top, margin_top);
    layer_win.set_layer_shell_margin(Edge::Bottom, margin_bottom);

    match geo.exclusive_zone {
        // Se vuelve a pedir en cada acomodo, no sólo al crear: la zona
        // automática se calcula a partir del borde anclado, así que un panel que
        // pasa de arriba a la izquierda tiene que reservar una franja vertical.
        // Sin esto las ventanas maximizadas seguirían esquivando la franja de
        // antes y quedarían tapadas por la de ahora.
        None => layer_win.auto_exclusive_zone_enable(),
        Some(zone) => layer_win.set_exclusive_zone(zone),
    }
}

/// Builds a Tauri webview, moves it into a layer-shell window pinned to
/// `gdk_monitor`, and registers it so it can be torn down later.
///
/// Tauri can only create xdg-toplevels, which a compositor is free to place
/// wherever it likes; a shell needs its surfaces anchored to a specific output.
/// So the webview is built inside a throwaway toplevel and reparented into a
/// layer-shell window, and the now-empty toplevel is hidden.
pub fn spawn_layer_window(
    app: &AppHandle,
    label: &str,
    route: &str,
    gdk_monitor: &gdk::Monitor,
    size: (f64, f64),
    spec: LayerSpec,
) -> Result<(), Box<dyn std::error::Error>> {
    let (width, height) = size;

    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(route.into()))
        .title(format!("Vasak {}", label))
        .decorations(false)
        .transparent(true)
        .inner_size(width, height)
        .visible(false)
        .skip_taskbar(true);
    if spec.isolated_process {
        // Un `data_directory` propio le da a esta ventana su propio `WebContext`
        // y, por debajo, su propio `WebKitWebProcess` (ver
        // `LayerSpec::isolated_process`): dos ventanas comparten proceso sólo si
        // comparten `data_directory`.
        //
        // La ruta va ABSOLUTA y con la etiqueta adentro. El método
        // `data_directory` del builder guarda la ruta tal cual —a diferencia de
        // la que viene de `tauri.conf.json`, no le une la etiqueta—, así que un
        // nombre fijo haría caer a todas las superficies aisladas en la misma
        // clave y volverían a compartir proceso entre sí; y una ruta relativa se
        // crearía contra el cwd del proceso. Bajo `app_local_data_dir/<label>`
        // cada una cae en la suya.
        //
        // Si la ruta no se puede resolver se propaga el error en vez de seguir:
        // sin `data_directory` la ventana caería al `WebContext` por omisión —el
        // que comparten las demás—, y como igual se le programa matar el proceso
        // al esconderse, volvería el bug de llevarse puestas a las co-alojadas.
        let base = app.path().app_local_data_dir()?;
        builder = builder.data_directory(base.join(label).join("webkit"));
    }
    let webview = builder.build()?;

    let gtk_window = webview.gtk_window()?;

    let layer_win = gtk::Window::new(gtk::WindowType::Toplevel);
    layer_win.set_decorated(false);

    layer_win.init_layer_shell();
    layer_win.set_monitor(gdk_monitor);
    layer_win.set_namespace(spec.namespace);
    layer_win.set_layer(spec.layer);

    apply_geometry(
        &layer_win,
        &Geometry {
            anchors: spec.anchors,
            size,
            margins: spec.margins,
            exclusive_zone: spec.exclusive_zone,
        },
    );
    layer_win.set_keyboard_mode(spec.keyboard);
    apply_input_region(&layer_win, spec.input_region);

    reparent_webview(&gtk_window, &layer_win)?;
    apply_transparency(&layer_win);
    let _ = webview.set_background_color(Some(tauri::webview::Color(0, 0, 0, 0)));

    if spec.dismiss_on_unfocus {
        // Escape and focus loss are handled here rather than in the page: the
        // surface owns the keyboard, and a click that lands on another window
        // never reaches the webview at all.
        let dismiss: Rc<dyn Fn(&gtk::Window)> = match spec.on_dismiss {
            Some(on_dismiss) => Rc::new(move |_| on_dismiss()),
            None => Rc::new(|window: &gtk::Window| window.hide()),
        };

        let on_escape = dismiss.clone();
        let page_handles_escape = spec.page_handles_escape;
        let escape_label = label.to_string();
        layer_win.connect_key_press_event(move |window, event| {
            if event.keyval() == gdk::keys::constants::Escape {
                // Si la página puede reclamar Escape y lo reclama ahora (#347), se
                // lo dejamos llegar al webview; si no —incluido mientras no lo
                // reclama—, lo cierra GTK como siempre.
                if page_handles_escape && escape_claimed(&escape_label) {
                    return glib::Propagation::Proceed;
                }
                on_escape(window);
                return glib::Propagation::Stop;
            }
            glib::Propagation::Proceed
        });

        layer_win.connect_focus_out_event(move |window, _| {
            dismiss(window);
            glib::Propagation::Proceed
        });
    }

    // El puntero entrando y saliendo de la superficie, para el auto-ocultar del
    // panel. Se filtra `Inferior` —el cruce hacia el webview hijo, que no es una
    // salida de verdad— igual que lo haría cualquier panel en C. La página no
    // recibe estos cruces en una superficie de capa; GTK sí.
    if spec.on_pointer_enter.is_some() || spec.on_pointer_leave.is_some() {
        layer_win.add_events(gdk::EventMask::ENTER_NOTIFY_MASK | gdk::EventMask::LEAVE_NOTIFY_MASK);
    }
    if let Some(on_pointer_enter) = spec.on_pointer_enter {
        layer_win.connect_enter_notify_event(move |_window, event| {
            if event.detail() != gdk::NotifyType::Inferior {
                on_pointer_enter();
            }
            glib::Propagation::Proceed
        });
    }
    if let Some(on_pointer_leave) = spec.on_pointer_leave {
        layer_win.connect_leave_notify_event(move |_window, event| {
            if event.detail() != gdk::NotifyType::Inferior {
                on_pointer_leave();
            }
            glib::Propagation::Proceed
        });
    }

    layer_win.show_all();
    if spec.start_hidden {
        layer_win.hide();
    }

    // Después de la primera vez que se esconde, que es parte de construirla y
    // no algo que haya que anunciar.
    //
    // Al esconderse, antes que nada, la superficie suelta su reclamo de Escape
    // (ver `release_escape_claim_on_hide`), para que no sobreviva al proceso que
    // lo puso; después corre el `on_hide` de la superficie, si lo tiene.
    let escape_label_hide = label.to_string();
    let page_handles_escape_hide = spec.page_handles_escape;
    if page_handles_escape_hide || spec.on_hide.is_some() {
        let on_hide = spec.on_hide;
        layer_win.connect_hide(move |_| {
            release_escape_claim_on_hide(&escape_label_hide, page_handles_escape_hide);
            if let Some(on_hide) = &on_hide {
                on_hide();
            }
        });
    }
    gtk_window.hide();

    LAYER_WINDOWS.with(|windows| {
        windows.borrow_mut().insert(label.to_string(), layer_win);
    });

    Ok(())
}

fn apply_transparency(layer_win: &gtk::Window) {
    let Some(screen) = gtk::prelude::WidgetExt::screen(layer_win) else {
        return;
    };

    if let Some(rgba) = screen.rgba_visual() {
        layer_win.set_visual(Some(&rgba));
    }

    let css = gtk::CssProvider::new();
    if css
        .load_from_data(b"window { background-color: rgba(0, 0, 0, 0); }")
        .is_ok()
    {
        layer_win
            .style_context()
            .add_provider(&css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION + 1);
    }
}

/// Vuelve a anclar una superficie que ya existe, sin volver a crearla.
///
/// Es lo que mueve el panel de un lado de la pantalla al otro cuando cambia la
/// configuración. Recrearlo también funcionaría —es lo que hace el cambio de
/// monitores—, pero se lleva puesto el webview: la barra parpadea, vuelve a
/// cargar la página y pierde lo que tuviera a medio hacer. `gtk-layer-shell`
/// acepta cambiar anclas, tamaño y márgenes sobre una superficie mapeada, así
/// que no hace falta.
///
/// Devuelve `false` si esa superficie no está construida. Sólo tiene sentido en
/// el hilo principal de GTK, que es donde vive el registro: desde cualquier
/// otro hilo el registro se ve vacío y la respuesta sería `false` esté o no la
/// ventana en pantalla.
pub fn relocate_layer_window(label: &str, geo: &Geometry) -> bool {
    LAYER_WINDOWS
        .try_with(|windows| {
            let windows = windows.borrow();
            let Some(window) = windows.get(label) else {
                return false;
            };
            apply_geometry(window, geo);
            true
        })
        .unwrap_or(false)
}

/// Recorta la parte de la superficie que recibe el puntero.
///
/// `rect` es (x, y, ancho, alto) en píxeles lógicos, relativo a la superficie;
/// `None` la deja entera. Fuera de ese rectángulo los clics **atraviesan** la
/// superficie y caen en lo que haya debajo, que es lo que necesita una
/// superficie más grande que lo que dibuja: el margen de sombra de los applets
/// se mete encima del panel, y sin esto se quedaría con los clics de esa franja
/// de la barra. En Wayland GDK lo manda como la región de entrada de la
/// superficie.
///
/// Devuelve `false` si esa superficie no está construida. Sólo en el hilo
/// principal de GTK, como [`relocate_layer_window`].
pub fn set_layer_input_region(label: &str, rect: Option<(i32, i32, i32, i32)>) -> bool {
    LAYER_WINDOWS
        .try_with(|windows| {
            let windows = windows.borrow();
            let Some(window) = windows.get(label) else {
                return false;
            };
            apply_input_region(window, rect);
            true
        })
        .unwrap_or(false)
}

/// Como [`set_layer_input_region`], pero con varios rectángulos.
///
/// Es la del panel en píldoras (vasak-desktop#151): la superficie sigue siendo
/// la franja entera —es la que reserva el lugar—, pero lo que recibe el puntero
/// son sólo las píldoras. Entre una y otra los clics caen en el escritorio,
/// que se ve por ahí. Sin rectángulos la superficie queda entera, que es lo
/// seguro: una lista vacía por un error de medición no puede dejar al panel
/// sin poder tocarse.
pub fn set_layer_input_rects(label: &str, rects: &[(i32, i32, i32, i32)]) -> bool {
    LAYER_WINDOWS
        .try_with(|windows| {
            let windows = windows.borrow();
            let Some(window) = windows.get(label) else {
                return false;
            };
            match input_rects(rects) {
                Some(rects) => {
                    let region = gtk::cairo::Region::create_rectangles(&rects);
                    window.input_shape_combine_region(Some(&region));
                }
                None => window.input_shape_combine_region(None),
            }
            true
        })
        .unwrap_or(false)
}

/// Los rectángulos que valen: sin los de ancho o alto cero, que no suman nada.
/// `None` si no queda ninguno, y entonces la superficie va entera.
fn input_rects(rects: &[(i32, i32, i32, i32)]) -> Option<Vec<gtk::cairo::RectangleInt>> {
    let valid: Vec<_> = rects
        .iter()
        .filter(|(_, _, width, height)| *width > 0 && *height > 0)
        .map(|&(x, y, width, height)| gtk::cairo::RectangleInt::new(x, y, width, height))
        .collect();
    (!valid.is_empty()).then_some(valid)
}

fn apply_input_region(window: &gtk::Window, rect: Option<(i32, i32, i32, i32)>) {
    match rect {
        Some((x, y, width, height)) => {
            let region = gtk::cairo::Region::create_rectangle(&gtk::cairo::RectangleInt::new(
                x, y, width, height,
            ));
            window.input_shape_combine_region(Some(&region));
        }
        None => window.input_shape_combine_region(None),
    }
}

/// Tears down every shell surface whose label starts with one of `prefixes`,
/// closing both the layer window and the Tauri webview behind it.
pub fn destroy_layer_windows(app: &AppHandle, prefixes: &[&str]) {
    let matches = |label: &str| prefixes.iter().any(|prefix| label.starts_with(prefix));

    LAYER_WINDOWS.with(|windows| {
        let mut windows = windows.borrow_mut();
        let labels: Vec<String> = windows
            .keys()
            .filter(|label| matches(label))
            .cloned()
            .collect();

        for label in labels {
            if let Some(window) = windows.remove(&label) {
                unsafe {
                    window.destroy();
                }
            }
        }
    });

    // Detrás de cada superficie de capa queda su ventana de Tauri.
    //
    // `close()` **pide** el cierre: emite el evento y la baja la procesa el
    // bucle más tarde, así que la etiqueta sigue ocupada al volver de acá y
    // recrearla falla. `destroy()` la cierra sin preguntar, que es lo que
    // corresponde cuando la estamos rehaciendo nosotros.
    for (label, window) in app.webview_windows() {
        if matches(&label) {
            if let Err(error) = window.destroy() {
                // Con el logger propio, por lo mismo que en `desktop.rs`: el
                // crate `log` no tiene backend en esta aplicación, así que un
                // `log::error!` acá se descarta. Justo el silencio que este
                // arreglo vino a sacar.
                log_error(&format!("No se pudo cerrar {label}: {error}"));
            }
        }
    }
}

/// Shows a layer-shell surface that was built hidden, and takes focus so it can
/// be dismissed again.
pub fn show_layer_window(label: &str) {
    let label = label.to_string();
    unsafe {
        crate::gtk_utils::invoke_on_main(move || {
            LAYER_WINDOWS.with(|windows| {
                if let Some(window) = windows.borrow().get(&label) {
                    window.show_all();
                    window.present();
                }
            });
        });
    }
}

pub fn hide_layer_window(label: &str) {
    let label = label.to_string();
    unsafe {
        crate::gtk_utils::invoke_on_main(move || {
            LAYER_WINDOWS.with(|windows| {
                if let Some(window) = windows.borrow().get(&label) {
                    window.hide();
                }
            });
        });
    }
}

/// Whether the surface is on screen.
///
/// Only meaningful on the GTK main thread, which is where the registry lives;
/// callers on another thread get `None` and should toggle blind rather than
/// guess.
pub fn layer_window_visible(label: &str) -> Option<bool> {
    LAYER_WINDOWS
        .try_with(|windows| {
            windows
                .borrow()
                .get(label)
                .map(gtk::prelude::WidgetExt::is_visible)
        })
        .ok()
        .flatten()
}

/// Whether the surface was built.
///
/// Main-thread only, like [`layer_window_visible`]: the registry is thread-local
/// and every other thread sees an empty one, so this answers `false` there
/// whatever is actually on screen. Callers off the main thread must marshal onto
/// it — `AppHandle::run_on_main_thread` — rather than trust the answer.
pub fn layer_window_exists(label: &str) -> bool {
    LAYER_WINDOWS
        .try_with(|windows| windows.borrow().contains_key(label))
        .unwrap_or(false)
}

#[cfg(test)]
mod input_rects_tests {
    use super::input_rects;

    #[test]
    fn cada_pildora_es_un_rectangulo_de_la_region() {
        let rects = input_rects(&[(4, 2, 32, 32), (40, 2, 120, 32)]).expect("dos píldoras");
        assert_eq!(rects.len(), 2);
        assert_eq!((rects[1].x(), rects[1].width()), (40, 120));
    }

    #[test]
    fn los_rectangulos_vacios_no_suman() {
        let rects = input_rects(&[(0, 0, 0, 32), (10, 0, 20, 0), (50, 2, 32, 32)]).unwrap();
        assert_eq!(rects.len(), 1);
    }

    #[test]
    fn sin_ninguno_la_superficie_queda_entera() {
        // Una medición que falla no puede dejar al panel sin poder tocarse.
        assert!(input_rects(&[]).is_none());
        assert!(input_rects(&[(0, 0, 0, 0)]).is_none());
    }
}

#[cfg(test)]
mod layer_spec_tests {
    use super::LayerSpec;

    #[test]
    fn ninguna_superficie_se_aisla_si_no_lo_pide() {
        assert!(!LayerSpec::default().isolated_process);
    }
}

#[cfg(test)]
mod escape_claim_tests {
    use super::{
        escape_claimed, release_escape_claim_on_hide, set_escape_claim, should_apply_escape_claim,
    };

    #[test]
    fn esconder_la_superficie_suelta_el_reclamo_de_escape_colgado() {
        set_escape_claim("clipboard-hide-test", true);
        assert!(escape_claimed("clipboard-hide-test"));

        release_escape_claim_on_hide("clipboard-hide-test", true);

        assert!(!escape_claimed("clipboard-hide-test"));
    }

    #[test]
    fn una_superficie_que_no_maneja_escape_no_toca_el_registro() {
        set_escape_claim("other-surface-test", true);

        release_escape_claim_on_hide("other-surface-test", false);

        assert!(escape_claimed("other-surface-test"));
    }

    #[test]
    fn soltar_dos_veces_o_sin_reclamo_es_inocuo() {
        release_escape_claim_on_hide("idempotent-test", true);
        assert!(!escape_claimed("idempotent-test"));
        set_escape_claim("idempotent-test", true);
        release_escape_claim_on_hide("idempotent-test", true);
        release_escape_claim_on_hide("idempotent-test", true);
        assert!(!escape_claimed("idempotent-test"));
    }

    #[test]
    fn esconder_una_superficie_no_suelta_el_reclamo_de_otra() {
        set_escape_claim("surface-a-test", true);
        set_escape_claim("surface-b-test", true);

        release_escape_claim_on_hide("surface-a-test", true);

        assert!(!escape_claimed("surface-a-test"));
        assert!(escape_claimed("surface-b-test"));
    }

    #[test]
    fn soltar_el_reclamo_se_aplica_siempre() {
        for visible in [Some(true), Some(false), None] {
            assert!(should_apply_escape_claim(false, visible), "{visible:?}");
        }
    }

    #[test]
    fn reclamar_con_la_superficie_a_la_vista_se_aplica() {
        assert!(should_apply_escape_claim(true, Some(true)));
    }

    #[test]
    fn reclamar_con_la_superficie_escondida_o_desconocida_se_ignora() {
        assert!(!should_apply_escape_claim(true, Some(false)));
        assert!(!should_apply_escape_claim(true, None));
    }
}
