//! El historial en memoria y su política, aislada en funciones puras.
//!
//! Todo lo que decide qué entra y en qué orden —descartar secretos, elegir el
//! MIME de texto, deduplicar, acotar y podar por antigüedad— vive en funciones
//! puras, para que se prueben sin un compositor de Wayland ni SQLite delante. El
//! anillo en sí es un [`VecDeque`] detrás de un mutex, global al proceso: lo
//! llena el vigía (`watcher.rs`) y lo leen los comandos.
//!
//! Por omisión el historial **vive sólo en memoria** y muere con la sesión
//! (vasak-desktop#217, v1). Si la persona lo pide (`clipboard.persist`), el
//! almacén gana un sumidero a disco (`persist.rs`): cada cambio se escribe a una
//! base SQLite propia y al arrancar se recupera (vasak-desktop#344). El almacén
//! en memoria sigue siendo la autoridad; el disco es un espejo. La persistencia
//! es opt-in porque guardar el portapapeles es sensible.

use std::collections::{HashSet, VecDeque};
use std::sync::{LazyLock, Mutex};

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::clipboard::persist;

/// Cuántas entradas se guardan por omisión (vasak-desktop#217, v1). Con la
/// persistencia apagada el almacén usa este tope; encendida, el que diga la
/// configuración (`clipboard.retentionCount`), que arranca en este mismo valor.
pub const CAPACITY: usize = 25;

/// La política de retención: cuántas entradas no fijadas se conservan y hasta
/// qué antigüedad (vasak-desktop#344).
///
/// Es lo único que la persistencia necesita de la configuración. Las fijadas
/// quedan siempre exentas de las dos podas. Por omisión, el tope de la v1 y sin
/// límite de tiempo, para que el almacén en memoria se comporte igual que antes
/// cuando nadie configuró nada.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RetentionPolicy {
    /// Cuántas entradas no fijadas se conservan como mucho (poda por cantidad).
    pub cap: usize,
    /// Antigüedad máxima en días; `0` apaga la poda por tiempo.
    pub max_age_days: u64,
}

impl Default for RetentionPolicy {
    fn default() -> Self {
        Self {
            cap: CAPACITY,
            max_age_days: 0,
        }
    }
}

/// No se guarda un pegado más grande que esto: un historial en memoria no es
/// lugar para un archivo entero pegado como texto, y leer sin tope deja que
/// cualquier app llene la RAM por el portapapeles.
pub const MAX_BYTES: u64 = 1024 * 1024;

/// El MIME centinela con que un gestor de contraseñas marca lo sensible.
///
/// KeePassXC y compañía ofrecen este tipo junto al texto para pedir, por
/// convención del ecosistema, que un gestor de portapapeles no lo guarde. Es el
/// único centinela por omisión; la lista es ampliable (ver [`should_skip`]).
pub const SECRET_HINT: &str = "x-kde-passwordManagerHint";

/// Los MIME de texto que sabemos leer, del más preciso al más tosco.
pub const TEXT_MIMES: [&str; 4] = [
    "text/plain;charset=utf-8",
    "text/plain",
    "UTF8_STRING",
    "STRING",
];

/// Una entrada del historial: el texto, un id estable mientras viva, cuándo
/// entró al portapapeles y si está fijada.
///
/// `created` es el instante —milisegundos desde la época— en que la entrada se
/// guardó o volvió a copiarse. El anillo siempre pone al frente lo que acaba de
/// entrar (ver [`insert`]), así que la lista va de lo más reciente a lo más
/// viejo; `created` acompaña ese orden salvo que el reloj del sistema retroceda,
/// caso que el agrupado por día de la vista tolera (vasak-desktop#349).
///
/// `pinned` marca las entradas fijadas (vasak-desktop#348): las exime del podado
/// por tope —nunca se descartan para hacer lugar—, pero no las reordena. Es
/// estado de uso de la entrada, no configuración de la persona, así que vive con
/// el historial (acá, en memoria), no en vasak-settings. Como quedan exentas del
/// tope, el anillo puede crecer más allá de `CAPACITY` con fijadas; no se les
/// pone un límite propio porque recortarlas en silencio sería descartar lo que la
/// persona eligió conservar. Lo acota el uso: sólo se fija lo que ya está en el
/// historial, un fijado por copia distinta, a mano.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Entry {
    pub id: u64,
    pub text: String,
    pub created: u64,
    pub pinned: bool,
}

/// Si la oferta hay que descartarla entera **antes** de guardarla.
///
/// Se descarta cuando un centinela la marca como secreta —el límite honesto: una
/// contraseña copiada a mano, sin ese centinela, no se distingue de cualquier
/// texto—, o cuando no ofrece ningún tipo de texto que sepamos leer (una imagen,
/// o sólo tipos de pista): no hay nada que guardar.
pub fn should_skip(mimes: &[String], denylist: &[String]) -> bool {
    is_secret(mimes, denylist) || pick_text_mime(mimes).is_none()
}

fn is_secret(mimes: &[String], denylist: &[String]) -> bool {
    mimes
        .iter()
        .any(|mime| mime.contains(SECRET_HINT) || denylist.iter().any(|deny| mime == deny))
}

/// El mejor MIME de texto ofrecido para leer, si hay alguno.
pub fn pick_text_mime(mimes: &[String]) -> Option<&'static str> {
    TEXT_MIMES
        .into_iter()
        .find(|wanted| mimes.iter().any(|mime| mime == wanted))
}

/// Decide qué guardar con lo leído de una oferta: `None` si supera `max` —un
/// pegado demasiado grande no se guarda ni recortado, porque elegir un prefijo
/// pegaría texto a medias— o si no es UTF-8 válido, que no es texto para mostrar.
pub fn decode_clipboard(bytes: Vec<u8>, max: u64) -> Option<String> {
    if bytes.len() as u64 > max {
        return None;
    }
    String::from_utf8(bytes).ok()
}

/// Mete `text` al frente del anillo, deduplicando y acotando a `cap`. `now` es
/// el instante (ms desde la época) con que se fecha la entrada.
///
/// - Vacío: nada.
/// - Ya es la cabeza: nada (así el vigía no reacciona a nuestra propia
///   selección cuando se elige una entrada; ya quedó arriba).
/// - Ya estaba más abajo: se mueve al frente conservando su id y se re-fecha con
///   `now` —re-copiar es un uso fresco—, así el anillo queda ordenado por
///   `created` descendente y los grupos por día de la vista salen contiguos.
/// - Nuevo: id nuevo, fechado con `now`, al frente, y se recorta la cola.
///
/// Devuelve si el anillo cambió.
pub fn insert(
    ring: &mut VecDeque<Entry>,
    text: String,
    cap: usize,
    next_id: &mut u64,
    now: u64,
) -> bool {
    if text.is_empty() {
        return false;
    }
    if let Some(position) = ring.iter().position(|entry| entry.text == text) {
        if position == 0 {
            return false;
        }
        let mut entry = ring
            .remove(position)
            .expect("la posición acaba de encontrarse");
        entry.created = now;
        ring.push_front(entry);
        return true;
    }
    *next_id += 1;
    ring.push_front(Entry {
        id: *next_id,
        text,
        created: now,
        pinned: false,
    });
    prune(ring, cap);
    true
}

/// Descarta las entradas **no fijadas** más viejas hasta que queden `cap` o
/// menos. Las fijadas no cuentan para el tope ni se descartan nunca
/// (vasak-desktop#348): el tope acota el historial corriente, no lo que la
/// persona eligió conservar. Con sólo entradas no fijadas se comporta igual que
/// recortar la cola.
pub fn prune(ring: &mut VecDeque<Entry>, cap: usize) {
    while ring.iter().filter(|entry| !entry.pinned).count() > cap {
        let Some(oldest) = ring.iter().rposition(|entry| !entry.pinned) else {
            break;
        };
        ring.remove(oldest);
    }
}

/// Cuántos milisegundos tiene un día. Separado para que la poda por antigüedad y
/// sus pruebas hablen el mismo idioma.
const MS_PER_DAY: u64 = 86_400_000;

/// Descarta las entradas **no fijadas** más viejas que `max_age_days` según
/// `now` (ms desde la época). `max_age_days == 0` apaga la poda: no descarta
/// nada por tiempo. Las fijadas quedan exentas, igual que en el tope por cantidad
/// (vasak-desktop#348): el corte acota el historial corriente, no lo que la
/// persona eligió conservar. Devuelve si el anillo cambió.
///
/// Una entrada sin fecha fiable (`created == 0`, el reloj puesto antes de la
/// época) cuenta como muy vieja y cae bajo cualquier límite de tiempo; es el
/// mismo criterio con que la vista la agrupa en «Antes» (vasak-desktop#349).
pub fn drop_expired(ring: &mut VecDeque<Entry>, max_age_days: u64, now: u64) -> bool {
    if max_age_days == 0 {
        return false;
    }
    // Piso en 1: si el límite excede `now` (días desmesurados), `saturating_sub`
    // daría 0 y `created >= 0` sería siempre cierto, dejando sobrevivir hasta una
    // entrada sin fecha (`created == 0`), que debe caer bajo cualquier límite.
    let cutoff = now
        .saturating_sub(max_age_days.saturating_mul(MS_PER_DAY))
        .max(1);
    let before = ring.len();
    ring.retain(|entry| entry.pinned || entry.created >= cutoff);
    ring.len() != before
}

/// Aplica la retención entera —primero por antigüedad, después por cantidad— con
/// la política dada y el instante `now`. Es lo que corre al cargar del disco y
/// cada vez que cambia la configuración de retención. Devuelve si el anillo
/// cambió.
pub fn apply_retention(ring: &mut VecDeque<Entry>, policy: &RetentionPolicy, now: u64) -> bool {
    let aged = drop_expired(ring, policy.max_age_days, now);
    let before = ring.len();
    prune(ring, policy.cap);
    aged || ring.len() != before
}

/// El digest hexadecimal (SHA-256) de un texto: la forma en que la tumba
/// `hidden` identifica lo borrado sin guardarlo en claro. Una colisión
/// —astronómicamente improbable— sólo evitaría readmitir un texto distinto;
/// nunca expone el original.
pub fn digest(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}

/// Guarda `text` salvo que esté en la tumba. Devuelve si el anillo cambió.
///
/// La tumba (vasak-desktop#348) son los **digests** de lo que la persona borró a
/// mano: no vuelve a entrar aunque la app dueña reofrezca la misma selección —lo
/// que pasaría, porque borrar una entrada no cambia lo que está vivo en el
/// portapapeles—. Así un borrado no se deshace solo al instante. Se compara por
/// digest ([`digest`]) para no tener que guardar el texto borrado en claro. Todo
/// lo demás se delega en [`insert`].
pub fn admit(
    ring: &mut VecDeque<Entry>,
    hidden: &HashSet<String>,
    text: String,
    cap: usize,
    next_id: &mut u64,
    now: u64,
) -> bool {
    if hidden.contains(&digest(&text)) {
        return false;
    }
    insert(ring, text, cap, next_id, now)
}

/// Recibe una copia nueva: **poda por antigüedad y luego admite**. Puro, con `now`
/// inyectable, para probar el orden sin un reloj de verdad. Importa el orden: si lo
/// que se vuelve a copiar es la cabeza del anillo y además venció, admitir primero
/// lo dejaría sin re-fechar y la poda posterior lo borraría, perdiendo esa copia;
/// podando antes, admitir la vuelve a crear fresca. Devuelve si el anillo cambió.
pub fn receive(
    ring: &mut VecDeque<Entry>,
    hidden: &HashSet<String>,
    text: String,
    policy: &RetentionPolicy,
    next_id: &mut u64,
    now: u64,
) -> bool {
    let mut changed = drop_expired(ring, policy.max_age_days, now);
    changed |= admit(ring, hidden, text, policy.cap, next_id, now);
    changed
}

/// Fija o suelta la entrada `id`. Devuelve si existía.
///
/// No la reordena: una entrada fijada conserva su lugar por fecha, sólo queda
/// exenta del podado. Al soltarla se vuelve a aplicar el tope, por si quedó una
/// no fijada de más al perder la exención.
pub fn set_pinned(ring: &mut VecDeque<Entry>, id: u64, pinned: bool, cap: usize) -> bool {
    let Some(entry) = ring.iter_mut().find(|entry| entry.id == id) else {
        return false;
    };
    entry.pinned = pinned;
    if !pinned {
        prune(ring, cap);
    }
    true
}

/// Borra la entrada `id` del anillo y entierra el **digest** de su texto en la
/// tumba `hidden`, para que no reaparezca si la fuente lo reofrece. Devuelve si
/// existía. Vale también para una entrada fijada: borrar a mano manda sobre el
/// fijado.
///
/// Se entierra el digest y no el texto para no conservar en claro —en RAM ni, con
/// la persistencia encendida, en disco— justo lo que la persona eligió borrar.
pub fn remove(ring: &mut VecDeque<Entry>, hidden: &mut HashSet<String>, id: u64) -> bool {
    let Some(position) = ring.iter().position(|entry| entry.id == id) else {
        return false;
    };
    let entry = ring
        .remove(position)
        .expect("la posición acaba de encontrarse");
    hidden.insert(digest(&entry.text));
    true
}

// ── El anillo global ───────────────────────────────────────────────────────────

struct Store {
    ring: VecDeque<Entry>,
    next_id: u64,
    /// Los **digests** de lo que la persona borró a mano (ver [`digest`]): no se
    /// vuelve a guardar (vasak-desktop#348). Con la persistencia encendida también
    /// van a disco (`persist.rs`), para que un borrado **no resucite** tras
    /// reiniciar. Se guarda el digest y no el texto para no conservar en claro
    /// —en RAM ni en disco— justo lo que se eligió borrar.
    ///
    /// A diferencia del anillo, esta tumba **no tiene tope**: cada borrado de un
    /// texto distinto guarda su digest hasta `clear()` o el cierre de la sesión.
    /// Es a propósito: ponerle un tope y descartar los más viejos dejaría
    /// resucitar lo que la persona borró, que es justo lo que la tumba evita. El
    /// crecimiento lo acota el uso —un borrado por texto distinto, a mano—, no un
    /// límite; y un digest por entrada es acotado.
    hidden: HashSet<String>,
    /// La retención en vigor. Por omisión, la de la v1 en memoria
    /// ([`RetentionPolicy::default`]); con la persistencia encendida, la que diga
    /// la configuración.
    policy: RetentionPolicy,
    /// El sumidero a disco, o `None` si el historial es efímero (lo normal). Vive
    /// detrás del mismo mutex que el anillo, así que una sola hebra lo toca por
    /// vez: cada mutación del anillo se escribe acá en el acto (write-through).
    db: Option<persist::Db>,
}

impl Store {
    /// Vuelca el estado actual al disco y **devuelve el resultado**. `Ok(())` si no
    /// hay dónde persistir (historial efímero): no queda ningún disco atrás que
    /// pueda contradecir a la memoria.
    ///
    /// A diferencia de [`Store::save`], acá el error no se traga. Lo usan las
    /// operaciones de borrado (`forget`, `clear`), que deben saber si el disco
    /// reflejó el cambio **antes** de confirmarlo: un borrado que no llega al disco
    /// reaparecería tras reiniciar (vasak-desktop#370).
    fn persist(&mut self) -> rusqlite::Result<()> {
        let Store {
            ring,
            hidden,
            next_id,
            db,
            ..
        } = self;
        match db.as_mut() {
            Some(db) => db.save(ring, hidden, *next_id),
            None => Ok(()),
        }
    }

    /// Vuelca al disco **best-effort**: un fallo no pierde lo que está en memoria —el
    /// anillo sigue siendo correcto— ni tira el escritorio, se registra y se sigue;
    /// el espejo se recompone en el próximo cambio. Es lo que corre tras una copia
    /// nueva, un fijado o una poda al listar, donde perder el último volcado es
    /// tolerable. El **borrado** no usa esto: ver [`forget`] y [`clear`], que
    /// propagan el error para no confirmar un borrado que no llegó al disco
    /// (vasak-desktop#370).
    fn save(&mut self) {
        if let Err(error) = self.persist() {
            log::warn!("[portapapeles] no se pudo persistir el historial: {error}");
        }
    }
}

static STORE: LazyLock<Mutex<Store>> = LazyLock::new(|| {
    Mutex::new(Store {
        ring: VecDeque::new(),
        next_id: 0,
        hidden: HashSet::new(),
        policy: RetentionPolicy::default(),
        db: None,
    })
});

fn lock() -> std::sync::MutexGuard<'static, Store> {
    // Un pánico con el mutex tomado no deja el historial en un estado a medias:
    // es un `VecDeque`, un contador y un espejo que se reescribe entero. Mejor
    // seguir que arrastrar el veneno.
    STORE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// El instante actual en milisegundos desde la época, para fechar una entrada.
/// Con el reloj puesto antes de la época cuenta como 0; el agrupado de la vista
/// degrada una fecha así a «Antes» sin romper.
fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

/// Guarda `text` al frente del historial (dedup + tope). Lo llama el vigía.
///
/// El instante se muestrea **con el candado tomado**, para que el orden en que
/// las entradas entran al anillo sea el mismo en que se fechan: muestrearlo antes
/// dejaría que dos `remember` en carrera pusieran al frente la de fecha más vieja.
pub fn remember(text: String) {
    let mut guard = lock();
    let store = &mut *guard;
    let now = now_ms();
    let changed = receive(
        &mut store.ring,
        &store.hidden,
        text,
        &store.policy,
        &mut store.next_id,
        now,
    );
    if changed {
        store.save();
    }
}

/// Fija o suelta la entrada `id`. Devuelve si existía.
pub fn set_pin(id: u64, pinned: bool) -> bool {
    let mut guard = lock();
    let store = &mut *guard;
    let changed = set_pinned(&mut store.ring, id, pinned, store.policy.cap);
    if changed {
        // Al soltar una fijada vuelve a contar para las dos podas: `set_pinned` ya
        // reaplicó el tope por cantidad; acá se reaplica también la poda por
        // antigüedad, por si quedó vieja mientras estaba exenta.
        if !pinned {
            drop_expired(&mut store.ring, store.policy.max_age_days, now_ms());
        }
        store.save();
    }
    changed
}

/// Borra la entrada `id` y la entierra para que no reaparezca si la fuente la
/// reofrece. El borrado es **durable** (vasak-desktop#370).
///
/// Devuelve `Ok(true)` si existía y se borró, `Ok(false)` si no existía, y `Err`
/// con el motivo si no se pudo persistir. Con la persistencia encendida el borrado
/// sólo se confirma si el disco lo reflejó: si el volcado falla, la mutación en
/// memoria se **revierte** —la entrada vuelve a su lugar y el digest recién
/// enterrado se saca— para que memoria y disco queden iguales, y se devuelve el
/// error. Así nunca se le dice a la persona que borró algo que, por no haber llegado
/// al disco, reaparecería tras reiniciar. Sin persistencia (`db` None) el volcado es
/// un no-op que siempre da `Ok`, así que el comportamiento efímero no cambia.
pub fn forget(id: u64) -> Result<bool, String> {
    let mut guard = lock();
    let store = &mut *guard;
    // Se captura lo necesario para revertir —posición, entrada y si el digest ya
    // estaba— antes de mutar, por si el volcado falla y hay que deshacerlo.
    let Some(position) = store.ring.iter().position(|entry| entry.id == id) else {
        return Ok(false);
    };
    let entry = store.ring[position].clone();
    let text_digest = digest(&entry.text);
    let digest_was_present = store.hidden.contains(&text_digest);

    let removed = remove(&mut store.ring, &mut store.hidden, id);
    debug_assert!(removed, "la posición acaba de encontrarse");

    match store.persist() {
        Ok(()) => Ok(true),
        Err(error) => {
            // No llegó al disco: se revierte para que la vista no muestre borrado lo
            // que tras reiniciar volvería, y se avisa.
            store.ring.insert(position, entry);
            if !digest_was_present {
                store.hidden.remove(&text_digest);
            }
            log::error!("[portapapeles] no se pudo borrar del disco, se revierte: {error}");
            Err(format!("no se pudo borrar del disco: {error}"))
        }
    }
}

/// Una copia del historial, de la más reciente a la más vieja.
///
/// La antigüedad es un plazo de guardado, no sólo un disparador en cada copia: una
/// entrada vencida no debe seguir visible aunque nadie haya copiado nada desde que
/// venció. Por eso se poda por antigüedad **al listar** —así el límite rige aunque
/// la sesión quede inactiva— y, si algo cambió, se vuelca. Con la retención efímera
/// (`max_age_days == 0`, lo normal) es un no-op y no toca el disco.
pub fn snapshot() -> Vec<Entry> {
    let mut guard = lock();
    let store = &mut *guard;
    if drop_expired(&mut store.ring, store.policy.max_age_days, now_ms()) {
        store.save();
    }
    store.ring.iter().cloned().collect()
}

/// El texto de la entrada `id`, si sigue en el historial.
pub fn text_of(id: u64) -> Option<String> {
    lock()
        .ring
        .iter()
        .find(|entry| entry.id == id)
        .map(|entry| entry.text.clone())
}

/// Vacía el historial, fijados y tumba incluidos. No toca el portapapeles vivo,
/// sólo lo recordado: limpiar todo es un borrón de la sesión, así que también
/// se olvida qué se había enterrado.
///
/// El vaciado es **durable** (vasak-desktop#370): con la persistencia encendida sólo
/// se confirma si el disco quedó vacío. Si el volcado del estado vacío falla, se
/// **restaura** lo que había y se devuelve el error, para no decir que se limpió un
/// historial que reaparecería tras reiniciar. Sin persistencia el volcado es un
/// no-op que siempre da `Ok`.
pub fn clear() -> Result<(), String> {
    let mut guard = lock();
    let store = &mut *guard;
    // Se vacía tomando lo que había, para poder restaurarlo si el volcado falla.
    let ring_backup = std::mem::take(&mut store.ring);
    let hidden_backup = std::mem::take(&mut store.hidden);
    match store.persist() {
        Ok(()) => Ok(()),
        Err(error) => {
            store.ring = ring_backup;
            store.hidden = hidden_backup;
            log::error!("[portapapeles] no se pudo limpiar el disco, se revierte: {error}");
            Err(format!("no se pudo limpiar el historial: {error}"))
        }
    }
}

// ── Control de la persistencia (vasak-desktop#344) ───────────────────────────
//
// Lo llama `mod.rs` desde el `setup` y al cambiar la configuración. El almacén en
// memoria es la autoridad; estas funciones conectan o desconectan el espejo a
// disco y mantienen la retención al día.

/// Enciende la persistencia **sembrando el almacén con lo del disco**.
///
/// Es el camino de arranque: el anillo está vacío, así que se lo reemplaza por lo
/// cargado de la base, se aplica la retención (por si bajó el tope o venció algo
/// estando apagado el escritorio) y se vuelve a volcar, para que el disco quede
/// igual que la memoria.
pub fn enable_persistence(db: persist::Db, policy: RetentionPolicy, loaded: persist::Loaded) {
    let mut guard = lock();
    let store = &mut *guard;
    store.ring = loaded.ring;
    store.hidden = loaded.hidden;
    store.next_id = loaded.next_id;
    store.policy = policy;
    store.db = Some(db);
    apply_retention(&mut store.ring, &store.policy, now_ms());
    store.save();
}

/// Reconcilia el historial de la sesión con lo cargado del disco. Función pura: no
/// toca el store global ni el reloj ni poda (la retención se aplica aparte, una
/// sola vez, después). Devuelve el anillo, la tumba y el `next_id` fusionados.
///
/// La sesión es lo más reciente y **manda su identidad**: sus entradas van al
/// frente conservando su id, su fecha y su fijado, porque su fila ya puede estar a
/// la vista en el selector y una referencia ya entregada no debe pasar a apuntar a
/// otra cosa. El disco es el historial previo y va detrás. Reglas:
///
/// - **Tumbas**: unión. Un borrado de la sesión no se deshace al adoptar el disco,
///   y uno del disco tampoco revive.
/// - **Dedup por texto**: la copia de la sesión, más fresca, gana; su gemela de
///   disco se descarta (así una copia reciente de algo vencido en disco no se pierde
///   en la poda final).
/// - **Choque de ids**: un id de disco que coincide con uno de la sesión se re-mapea
///   a uno nuevo, nunca al revés; así no quedan dos filas con el mismo id.
/// - **Sin podar acá**: no se poda por inserción (podaría fijados de sesión o
///   echaría frescas por culpa de vencidas); la retención corre una vez al final.
pub fn reconcile(
    session_ring: VecDeque<Entry>,
    session_hidden: HashSet<String>,
    session_next_id: u64,
    loaded: persist::Loaded,
) -> (VecDeque<Entry>, HashSet<String>, u64) {
    let mut hidden = loaded.hidden;
    hidden.extend(session_hidden);

    let session_ids: HashSet<u64> = session_ring.iter().map(|entry| entry.id).collect();
    let session_texts: HashSet<String> = session_ring
        .iter()
        .map(|entry| entry.text.clone())
        .collect();

    // `next_id` por encima de todo id vivo, para no reciclar uno ya entregado.
    let mut next_id = loaded
        .next_id
        .max(session_next_id)
        .max(session_ids.iter().copied().max().unwrap_or(0));

    let mut ring = session_ring;
    for mut disk in loaded.ring {
        if session_texts.contains(&disk.text) {
            continue;
        }
        if hidden.contains(&digest(&disk.text)) {
            continue;
        }
        if session_ids.contains(&disk.id) {
            next_id += 1;
            disk.id = next_id;
        }
        ring.push_back(disk);
    }

    // `next_id` queda en el id más alto vivo. Es la convención del módulo: `next_id`
    // es el **último id usado**, e `insert` pre-incrementa, así que el próximo id
    // nace libre. El bucle de re-mapeo ya subió `next_id` por cada choque.
    let max_id = ring.iter().map(|entry| entry.id).max().unwrap_or(0);
    (ring, hidden, next_id.max(max_id))
}

/// Enciende la persistencia **adoptando lo que ya está en memoria**, reconciliado
/// con lo que haya en disco.
///
/// Es el camino de encenderla en caliente. Dos casos, según lo que traiga `loaded`:
///
/// - **Opt-in genuino** (disco vacío): la persona la prende en Configuración. Un
///   opt-out anterior borró la base, así que no hay nada que reconciliar: se adopta
///   la sesión tal cual y se vuelca.
/// - **Restauración** (disco con datos): el arranque no pudo enganchar una base que
///   sí tenía historial (config ilegible o base inaccesible entonces) y un cambio
///   de configuración posterior la encuentra accesible. Pisar el disco con la sesión
///   perdería ese historial; pisar la sesión con el disco perdería lo copiado en el
///   hueco y confundiría las filas ya a la vista. Se fusionan con [`reconcile`] y
///   recién entonces se aplica la retención una sola vez.
pub fn adopt_persistence(db: persist::Db, policy: RetentionPolicy, loaded: persist::Loaded) {
    let mut guard = lock();
    let store = &mut *guard;
    store.policy = policy;
    store.db = Some(db);
    if loaded != persist::Loaded::default() {
        let session_ring = std::mem::take(&mut store.ring);
        let session_hidden = std::mem::take(&mut store.hidden);
        let (ring, hidden, next_id) =
            reconcile(session_ring, session_hidden, store.next_id, loaded);
        store.ring = ring;
        store.hidden = hidden;
        store.next_id = next_id;
    }
    apply_retention(&mut store.ring, &store.policy, now_ms());
    store.save();
}

/// Apaga la persistencia: deja de escribir y vuelve a la retención efímera. No
/// toca lo que está en memoria (la vista no se vacía); el archivo lo borra quien
/// llama, aparte, por privacidad.
pub fn disable_persistence() {
    let mut guard = lock();
    guard.db = None;
    guard.policy = RetentionPolicy::default();
}

/// Cambia la retención con la persistencia encendida, la reaplica y vuelca sólo
/// si hizo falta. Sin persistencia no hace nada: el tope efímero no se configura.
///
/// Si la política no cambió, sale sin tocar nada: `config-changed` se dispara por
/// cualquier ajuste de `vasak.conf` (el fondo de pantalla, por ejemplo), y no hay
/// que reescribir la base en cada uno. Si cambió pero no podó nada, el espejo ya
/// está igual, así que tampoco se vuelca.
pub fn set_policy(policy: RetentionPolicy) {
    let mut guard = lock();
    let store = &mut *guard;
    if store.db.is_none() || store.policy == policy {
        return;
    }
    store.policy = policy;
    if apply_retention(&mut store.ring, &store.policy, now_ms()) {
        store.save();
    }
}

/// Si ahora mismo el historial se está escribiendo a disco.
pub fn is_persisting() -> bool {
    lock().db.is_some()
}

/// Siembra el estado global directamente, **sin** aplicar retención ni enganchar
/// disco. Sólo para pruebas: toda vía pública de siembra (`enable_persistence`,
/// `adopt_persistence`, `set_policy`) aplica retención al entrar, así que ninguna
/// deja una entrada ya vencida en el anillo. Esto permite comprobar que `snapshot`
/// la poda al listar.
#[cfg(test)]
pub fn seed_for_test(
    ring: VecDeque<Entry>,
    hidden: HashSet<String>,
    next_id: u64,
    policy: RetentionPolicy,
) {
    let mut guard = lock();
    let store = &mut *guard;
    store.ring = ring;
    store.hidden = hidden;
    store.next_id = next_id;
    store.policy = policy;
    store.db = None;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mimes(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn se_descarta_lo_que_marca_un_centinela_de_secreto() {
        let secreto = mimes(&["text/plain;charset=utf-8", SECRET_HINT]);
        assert!(should_skip(&secreto, &[]));
        // El centinela a veces llega con sufijo (el valor «secret»): basta que
        // el nombre del tipo lo contenga.
        let con_sufijo = mimes(&["text/plain", "x-kde-passwordManagerHint.secret"]);
        assert!(should_skip(&con_sufijo, &[]));
    }

    #[test]
    fn se_descarta_una_lista_configurable() {
        let denylist = mimes(&["application/x-super-secret"]);
        let oferta = mimes(&["text/plain", "application/x-super-secret"]);
        assert!(should_skip(&oferta, &denylist));
        // Sin la lista, el mismo tipo no basta para descartar.
        assert!(!should_skip(&oferta, &[]));
    }

    #[test]
    fn se_descarta_lo_que_no_trae_texto_que_sepamos_leer() {
        assert!(should_skip(&mimes(&["image/png"]), &[]));
        // Sólo tipos de pista, sin texto: nada que guardar.
        assert!(should_skip(&mimes(&["x-kde-passwordManagerHint"]), &[]));
        assert!(!should_skip(&mimes(&["text/plain;charset=utf-8"]), &[]));
    }

    #[test]
    fn se_elige_el_mime_de_texto_mas_preciso() {
        assert_eq!(
            pick_text_mime(&mimes(&[
                "STRING",
                "text/plain",
                "text/plain;charset=utf-8"
            ])),
            Some("text/plain;charset=utf-8")
        );
        assert_eq!(
            pick_text_mime(&mimes(&["STRING", "UTF8_STRING"])),
            Some("UTF8_STRING")
        );
        assert_eq!(pick_text_mime(&mimes(&["image/png"])), None);
    }

    #[test]
    fn insertar_deduplica_moviendo_al_frente_y_conserva_el_id() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        assert!(insert(&mut ring, "uno".into(), 25, &mut id, 0));
        assert!(insert(&mut ring, "dos".into(), 25, &mut id, 0));
        let id_de_uno = ring.iter().find(|e| e.text == "uno").unwrap().id;

        // «uno» otra vez: sube al frente con su id, sin crear otra entrada.
        assert!(insert(&mut ring, "uno".into(), 25, &mut id, 0));
        assert_eq!(ring.len(), 2);
        assert_eq!(ring.front().unwrap().text, "uno");
        assert_eq!(ring.front().unwrap().id, id_de_uno);
    }

    #[test]
    fn insertar_lo_que_ya_es_cabeza_no_cambia_nada() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        insert(&mut ring, "cabeza".into(), 25, &mut id, 0);
        // Es lo que pasa cuando se elige una entrada: el vigía ve nuestra propia
        // selección y no tiene que hacer nada.
        assert!(!insert(&mut ring, "cabeza".into(), 25, &mut id, 0));
        assert_eq!(ring.len(), 1);
    }

    #[test]
    fn insertar_vacio_no_guarda_nada() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        assert!(!insert(&mut ring, String::new(), 25, &mut id, 0));
        assert!(ring.is_empty());
    }

    #[test]
    fn decodificar_descarta_lo_gigante_y_lo_que_no_es_utf8() {
        assert_eq!(
            decode_clipboard(b"hola".to_vec(), 1024),
            Some("hola".into())
        );
        // Justo en el tope entra; un byte más, no (ni recortado).
        assert_eq!(decode_clipboard(vec![b'a'; 4], 4), Some("aaaa".into()));
        assert_eq!(decode_clipboard(vec![b'a'; 5], 4), None);
        // Bytes que no son UTF-8 no son texto para mostrar.
        assert_eq!(decode_clipboard(vec![0xff, 0xfe], 1024), None);
    }

    #[test]
    fn el_anillo_no_pasa_del_tope() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        for n in 0..30 {
            insert(&mut ring, format!("texto {n}"), CAPACITY, &mut id, 0);
        }
        assert_eq!(ring.len(), CAPACITY);
        // La más nueva arriba, la vieja descartada.
        assert_eq!(ring.front().unwrap().text, "texto 29");
        assert!(!ring.iter().any(|e| e.text == "texto 0"));
    }

    #[test]
    fn una_entrada_nueva_se_fecha_con_el_instante_dado() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        insert(&mut ring, "uno".into(), 25, &mut id, 1_000);
        insert(&mut ring, "dos".into(), 25, &mut id, 2_500);
        assert_eq!(ring.front().unwrap().created, 2_500);
        assert_eq!(ring.back().unwrap().created, 1_000);
    }

    #[test]
    fn re_copiar_lo_de_mas_abajo_lo_sube_re_fechado_y_con_el_mismo_id() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        insert(&mut ring, "uno".into(), 25, &mut id, 1_000);
        insert(&mut ring, "dos".into(), 25, &mut id, 2_000);
        let id_de_uno = ring.back().unwrap().id;

        assert!(insert(&mut ring, "uno".into(), 25, &mut id, 9_000));
        assert_eq!(ring.len(), 2);
        let frente = ring.front().unwrap();
        assert_eq!(frente.text, "uno");
        assert_eq!(frente.id, id_de_uno);
        assert_eq!(frente.created, 9_000);
        // La otra no se toca.
        assert_eq!(ring.back().unwrap().created, 2_000);
    }

    #[test]
    fn insertar_lo_que_ya_es_cabeza_no_toca_su_fecha() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        insert(&mut ring, "cabeza".into(), 25, &mut id, 1_000);
        assert!(!insert(&mut ring, "cabeza".into(), 25, &mut id, 9_000));
        assert_eq!(ring.front().unwrap().created, 1_000);
    }

    #[test]
    fn el_anillo_queda_ordenado_por_fecha_descendente() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        for (texto, ahora) in [("a", 10), ("b", 20), ("c", 30), ("a", 40)] {
            insert(&mut ring, texto.into(), 25, &mut id, ahora);
        }
        let fechas: Vec<u64> = ring.iter().map(|e| e.created).collect();
        assert_eq!(fechas, vec![40, 30, 20]);
    }

    // ── Fijar, borrar y la tumba (vasak-desktop#348) ───────────────────────────

    fn ids(ring: &VecDeque<Entry>) -> Vec<u64> {
        ring.iter().map(|e| e.id).collect()
    }

    fn id_de(ring: &VecDeque<Entry>, texto: &str) -> u64 {
        ring.iter().find(|e| e.text == texto).expect("está").id
    }

    #[test]
    fn las_entradas_nuevas_entran_sin_fijar() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        insert(&mut ring, "uno".into(), 25, &mut id, 0);
        assert!(!ring.front().unwrap().pinned);
    }

    #[test]
    fn una_fijada_vieja_sobrevive_al_tope_y_las_demas_se_acotan() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        insert(&mut ring, "fijada".into(), CAPACITY, &mut id, 0);
        let fijada = id_de(&ring, "fijada");
        assert!(set_pinned(&mut ring, fijada, true, CAPACITY));

        // Muy por encima del tope: la fijada es la más vieja de todas.
        for n in 0..(CAPACITY * 2) {
            insert(&mut ring, format!("texto {n}"), CAPACITY, &mut id, 0);
        }

        assert!(ring.iter().any(|e| e.id == fijada && e.pinned));
        let sin_fijar = ring.iter().filter(|e| !e.pinned).count();
        assert_eq!(sin_fijar, CAPACITY);
        assert_eq!(ring.len(), CAPACITY + 1);
        // Lo descartado es lo no fijado más viejo.
        assert!(!ring.iter().any(|e| e.text == "texto 0"));
        assert_eq!(
            ring.front().unwrap().text,
            format!("texto {}", CAPACITY * 2 - 1)
        );
    }

    #[test]
    fn las_fijadas_no_cuentan_para_el_tope() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        for n in 0..3 {
            insert(&mut ring, format!("fijada {n}"), 2, &mut id, 0);
            let nueva = ring.front().unwrap().id;
            set_pinned(&mut ring, nueva, true, 2);
        }
        // Tres fijadas con tope 2: ninguna se descarta.
        assert_eq!(ring.len(), 3);
        insert(&mut ring, "a".into(), 2, &mut id, 0);
        insert(&mut ring, "b".into(), 2, &mut id, 0);
        assert_eq!(ring.len(), 5);
    }

    #[test]
    fn podar_sin_fijadas_recorta_la_cola() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        for n in 0..5 {
            insert(&mut ring, format!("t{n}"), 10, &mut id, 0);
        }
        prune(&mut ring, 2);
        let textos: Vec<&str> = ring.iter().map(|e| e.text.as_str()).collect();
        assert_eq!(textos, vec!["t4", "t3"]);
    }

    #[test]
    fn podar_con_todo_fijado_no_descarta_nada() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        for n in 0..3 {
            insert(&mut ring, format!("t{n}"), 10, &mut id, 0);
        }
        for entry in ring.iter_mut() {
            entry.pinned = true;
        }
        prune(&mut ring, 0);
        assert_eq!(ring.len(), 3);
    }

    #[test]
    fn fijar_marca_la_entrada_y_no_la_reordena() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        for (texto, ahora) in [("a", 10), ("b", 20), ("c", 30)] {
            insert(&mut ring, texto.into(), 25, &mut id, ahora);
        }
        let antes = ids(&ring);
        let medio = id_de(&ring, "b");

        assert!(set_pinned(&mut ring, medio, true, 25));
        assert!(ring.iter().find(|e| e.id == medio).unwrap().pinned);
        assert_eq!(ids(&ring), antes);
        let fechas: Vec<u64> = ring.iter().map(|e| e.created).collect();
        assert_eq!(fechas, vec![30, 20, 10]);
    }

    #[test]
    fn fijar_un_id_que_no_existe_devuelve_falso() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        insert(&mut ring, "uno".into(), 25, &mut id, 0);
        assert!(!set_pinned(&mut ring, 999, true, 25));
        assert!(!ring[0].pinned);
    }

    #[test]
    fn soltar_una_fijada_vuelve_a_podar_lo_que_sobra() {
        let mut ring = VecDeque::new();
        let mut id = 0;
        insert(&mut ring, "fijada".into(), 2, &mut id, 0);
        let fijada = id_de(&ring, "fijada");
        set_pinned(&mut ring, fijada, true, 2);
        insert(&mut ring, "a".into(), 2, &mut id, 0);
        insert(&mut ring, "b".into(), 2, &mut id, 0);
        assert_eq!(ring.len(), 3);

        // Al soltar la más vieja, pasa a contar para el tope y se descarta.
        assert!(set_pinned(&mut ring, fijada, false, 2));
        assert_eq!(ring.len(), 2);
        assert!(!ring.iter().any(|e| e.id == fijada));
    }

    #[test]
    fn borrar_saca_la_entrada_y_la_entierra() {
        let mut ring = VecDeque::new();
        let mut hidden = HashSet::new();
        let mut id = 0;
        insert(&mut ring, "uno".into(), 25, &mut id, 0);
        insert(&mut ring, "dos".into(), 25, &mut id, 0);
        let uno = id_de(&ring, "uno");

        assert!(remove(&mut ring, &mut hidden, uno));
        assert_eq!(ring.len(), 1);
        assert_eq!(ring[0].text, "dos");
        assert!(hidden.contains(&digest("uno")));
        assert!(!hidden.contains(&digest("dos")));
    }

    #[test]
    fn borrar_un_id_que_no_existe_no_toca_nada() {
        let mut ring = VecDeque::new();
        let mut hidden = HashSet::new();
        let mut id = 0;
        insert(&mut ring, "uno".into(), 25, &mut id, 0);

        assert!(!remove(&mut ring, &mut hidden, 999));
        assert_eq!(ring.len(), 1);
        assert!(hidden.is_empty());
    }

    #[test]
    fn borrar_a_mano_vale_tambien_para_una_fijada() {
        let mut ring = VecDeque::new();
        let mut hidden = HashSet::new();
        let mut id = 0;
        insert(&mut ring, "fijada".into(), 25, &mut id, 0);
        let fijada = id_de(&ring, "fijada");
        set_pinned(&mut ring, fijada, true, 25);

        assert!(remove(&mut ring, &mut hidden, fijada));
        assert!(ring.is_empty());
        assert!(hidden.contains(&digest("fijada")));
    }

    #[test]
    fn un_texto_borrado_no_resucita_cuando_la_fuente_lo_reofrece() {
        let mut ring = VecDeque::new();
        let mut hidden = HashSet::new();
        let mut id = 0;
        admit(&mut ring, &hidden, "secreto".into(), 25, &mut id, 0);
        let borrada = id_de(&ring, "secreto");
        remove(&mut ring, &mut hidden, borrada);

        assert!(!admit(&mut ring, &hidden, "secreto".into(), 25, &mut id, 5));
        assert!(ring.is_empty());
    }

    #[test]
    fn admitir_guarda_lo_que_no_esta_enterrado() {
        let mut ring = VecDeque::new();
        let mut hidden = HashSet::new();
        hidden.insert(digest("enterrado"));
        let mut id = 0;

        assert!(admit(&mut ring, &hidden, "vivo".into(), 25, &mut id, 7));
        assert_eq!(ring.len(), 1);
        assert_eq!(ring[0].text, "vivo");
        assert_eq!(ring[0].created, 7);
        assert!(!admit(
            &mut ring,
            &hidden,
            "enterrado".into(),
            25,
            &mut id,
            8
        ));
        assert_eq!(ring.len(), 1);
    }

    #[test]
    fn admitir_sigue_respetando_vacio_duplicado_y_tope() {
        let mut ring = VecDeque::new();
        let hidden = HashSet::new();
        let mut id = 0;

        assert!(!admit(&mut ring, &hidden, String::new(), 2, &mut id, 0));
        assert!(admit(&mut ring, &hidden, "a".into(), 2, &mut id, 0));
        // Ya es la cabeza: no cambia nada.
        assert!(!admit(&mut ring, &hidden, "a".into(), 2, &mut id, 0));
        admit(&mut ring, &hidden, "b".into(), 2, &mut id, 0);
        admit(&mut ring, &hidden, "c".into(), 2, &mut id, 0);
        assert_eq!(ring.len(), 2);
        assert!(!ring.iter().any(|e| e.text == "a"));
    }

    // ── Retención (vasak-desktop#344) ────────────────────────────────────────

    const DIA: u64 = 86_400_000;

    fn e(id: u64, text: &str, created: u64, pinned: bool) -> Entry {
        Entry {
            id,
            text: text.into(),
            created,
            pinned,
        }
    }

    fn textos(ring: &VecDeque<Entry>) -> Vec<&str> {
        ring.iter().map(|entry| entry.text.as_str()).collect()
    }

    #[test]
    fn drop_expired_echa_lo_vencido_y_deja_lo_fresco() {
        let now = 100 * DIA;
        let mut ring: VecDeque<Entry> = vec![
            e(2, "fresca", now - DIA, false),
            e(1, "vencida", now - 31 * DIA, false),
        ]
        .into();
        assert!(drop_expired(&mut ring, 30, now));
        assert_eq!(textos(&ring), ["fresca"]);
    }

    #[test]
    fn drop_expired_no_toca_lo_fijado_aunque_este_vencido() {
        let now = 100 * DIA;
        let mut ring: VecDeque<Entry> = vec![
            e(2, "fija vieja", now - 90 * DIA, true),
            e(1, "suelta vieja", now - 90 * DIA, false),
        ]
        .into();
        assert!(drop_expired(&mut ring, 30, now));
        assert_eq!(textos(&ring), ["fija vieja"]);
    }

    #[test]
    fn drop_expired_con_cero_dias_no_poda_nada() {
        let now = 100 * DIA;
        let mut ring: VecDeque<Entry> = vec![e(1, "milenaria", 1, false)].into();
        assert!(!drop_expired(&mut ring, 0, now));
        assert_eq!(ring.len(), 1);
    }

    #[test]
    fn drop_expired_sin_fecha_fiable_cae_bajo_cualquier_limite() {
        let now = 100 * DIA;
        let mut ring: VecDeque<Entry> = vec![e(1, "sin fecha", 0, false)].into();
        assert!(drop_expired(&mut ring, 1, now));
        assert!(ring.is_empty());
    }

    #[test]
    fn drop_expired_devuelve_falso_si_nada_vencio() {
        let now = 100 * DIA;
        let mut ring: VecDeque<Entry> = vec![e(1, "fresca", now, false)].into();
        assert!(!drop_expired(&mut ring, 30, now));
        assert_eq!(ring.len(), 1);
    }

    #[test]
    fn drop_expired_conserva_lo_justo_en_el_limite() {
        let now = 100 * DIA;
        let mut ring: VecDeque<Entry> = vec![e(1, "justa", now - 30 * DIA, false)].into();
        assert!(!drop_expired(&mut ring, 30, now));
        assert_eq!(ring.len(), 1);
    }

    #[test]
    fn apply_retention_combina_edad_y_cantidad() {
        let now = 100 * DIA;
        let policy = RetentionPolicy {
            cap: 2,
            max_age_days: 30,
        };
        let mut ring: VecDeque<Entry> = vec![
            e(5, "a", now - DIA, false),
            e(4, "vencida", now - 60 * DIA, false),
            e(3, "b", now - 2 * DIA, false),
            e(2, "c", now - 3 * DIA, false),
        ]
        .into();
        assert!(apply_retention(&mut ring, &policy, now));
        // «vencida» se va por tiempo; «c» por el tope de 2.
        assert_eq!(textos(&ring), ["a", "b"]);
    }

    #[test]
    fn apply_retention_exime_lo_fijado_de_edad_y_de_cantidad() {
        let now = 100 * DIA;
        let policy = RetentionPolicy {
            cap: 1,
            max_age_days: 30,
        };
        let mut ring: VecDeque<Entry> = vec![
            e(4, "a", now - DIA, false),
            e(3, "b", now - 2 * DIA, false),
            e(2, "fija vieja", now - 90 * DIA, true),
        ]
        .into();
        assert!(apply_retention(&mut ring, &policy, now));
        assert_eq!(textos(&ring), ["a", "fija vieja"]);
    }

    #[test]
    fn apply_retention_sin_cambios_devuelve_falso() {
        let now = 100 * DIA;
        let policy = RetentionPolicy {
            cap: 5,
            max_age_days: 30,
        };
        let mut ring: VecDeque<Entry> = vec![e(1, "a", now, false)].into();
        assert!(!apply_retention(&mut ring, &policy, now));
    }

    #[test]
    fn apply_retention_solo_por_cantidad_cuando_no_hay_limite_de_tiempo() {
        let policy = RetentionPolicy {
            cap: 1,
            max_age_days: 0,
        };
        let mut ring: VecDeque<Entry> = vec![e(2, "a", 5, false), e(1, "b", 1, false)].into();
        assert!(apply_retention(&mut ring, &policy, 100 * DIA));
        assert_eq!(textos(&ring), ["a"]);
    }

    #[test]
    fn drop_expired_con_limite_desmesurado_sigue_echando_lo_sin_fecha() {
        let now = 100 * DIA;
        // El límite excede `now`: `saturating_sub` daría 0 y, sin piso, una entrada
        // sin fecha (`created == 0`) sobreviviría.
        for limite in [u64::MAX, 10_000_000] {
            let mut ring: VecDeque<Entry> =
                vec![e(2, "con fecha", 5, false), e(1, "sin fecha", 0, false)].into();
            assert!(drop_expired(&mut ring, limite, now));
            assert_eq!(textos(&ring), ["con fecha"]);
        }
    }

    #[test]
    fn recibir_re_copia_de_la_cabeza_vencida_no_la_pierde() {
        let now = 100 * DIA;
        let policy = RetentionPolicy {
            cap: 25,
            max_age_days: 1,
        };
        let mut ring: VecDeque<Entry> = vec![e(1, "A", 1, false)].into();
        let hidden = HashSet::new();
        let mut next_id = 2;
        receive(&mut ring, &hidden, "A".into(), &policy, &mut next_id, now);
        assert_eq!(textos(&ring), ["A"]);
        assert_eq!(ring[0].created, now);
    }

    // ── Reconciliación al encender en caliente ───────────────────────────────

    fn disco(ring: Vec<Entry>, hidden: &[&str], next_id: u64) -> persist::Loaded {
        persist::Loaded {
            ring: ring.into(),
            hidden: hidden.iter().map(|texto| digest(texto)).collect(),
            next_id,
        }
    }

    #[test]
    fn reconciliar_conserva_el_id_de_la_sesion_y_remapea_el_choque_del_disco() {
        let sesion: VecDeque<Entry> = vec![e(1, "de sesion", 50, false)].into();
        let loaded = disco(vec![e(1, "de disco", 10, false)], &[], 2);
        let (ring, _, next_id) = reconcile(sesion, HashSet::new(), 2, loaded);
        assert_eq!(textos(&ring), ["de sesion", "de disco"]);
        assert_eq!(ring[0].id, 1);
        assert_ne!(ring[1].id, 1);
        assert_ne!(ring[0].id, ring[1].id);
        let ids: Vec<u64> = ring.iter().map(|entry| entry.id).collect();
        let unicos: HashSet<&u64> = ids.iter().collect();
        assert_eq!(ids.len(), unicos.len());
        // `next_id` es el último id usado: no queda por debajo de ninguno vivo.
        assert!(next_id >= ids.iter().copied().max().unwrap());
    }

    #[test]
    fn reconciliar_une_las_tumbas_y_no_revive_lo_enterrado() {
        let sesion_hidden: HashSet<String> = [digest("s")].into();
        let loaded = disco(
            vec![e(5, "s", 10, false), e(6, "otro", 10, false)],
            &["d"],
            7,
        );
        let (ring, hidden, _) = reconcile(VecDeque::new(), sesion_hidden, 1, loaded);
        assert!(hidden.contains(&digest("s")));
        assert!(hidden.contains(&digest("d")));
        assert_eq!(textos(&ring), ["otro"]);
    }

    #[test]
    fn reconciliar_deja_ganar_la_fecha_de_la_sesion_en_un_duplicado() {
        let ahora = 100 * DIA;
        let sesion: VecDeque<Entry> = vec![e(3, "A", ahora, false)].into();
        let loaded = disco(vec![e(1, "A", 1, false)], &[], 2);
        let (ring, _, _) = reconcile(sesion, HashSet::new(), 4, loaded);
        assert_eq!(ring.len(), 1);
        assert_eq!(ring[0].created, ahora);
        assert_eq!(ring[0].id, 3);
    }

    #[test]
    fn un_fijado_de_la_sesion_sobrevive_a_la_poda_por_cantidad() {
        let ahora = 100 * DIA;
        let policy = RetentionPolicy {
            cap: 2,
            max_age_days: 0,
        };
        let sesion: VecDeque<Entry> = vec![
            e(3, "R", ahora, false),
            e(2, "Q", ahora - 1, false),
            e(1, "P", ahora - 2, true),
        ]
        .into();
        let loaded = disco(
            vec![e(10, "X", ahora - 10, false), e(11, "Y", ahora - 11, false)],
            &[],
            12,
        );
        let (mut ring, _, _) = reconcile(sesion, HashSet::new(), 4, loaded);
        apply_retention(&mut ring, &policy, ahora);
        assert!(ring.iter().any(|entry| entry.text == "P" && entry.pinned));
    }

    #[test]
    fn lo_vencido_se_echa_por_edad_antes_de_podar_por_cantidad() {
        let ahora = 100 * DIA;
        let policy = RetentionPolicy {
            cap: 2,
            max_age_days: 1,
        };
        let sesion: VecDeque<Entry> =
            vec![e(2, "A", ahora, false), e(1, "B", ahora - 50 * DIA, false)].into();
        let loaded = disco(
            vec![e(10, "C", ahora - 1, false), e(11, "D", ahora - 2, false)],
            &[],
            12,
        );
        let (mut ring, _, _) = reconcile(sesion, HashSet::new(), 3, loaded);
        apply_retention(&mut ring, &policy, ahora);
        assert_eq!(textos(&ring), ["A", "C"]);
    }
}
