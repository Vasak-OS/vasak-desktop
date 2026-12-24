//! Los ajustes del historial que elige la persona, leídos de `vasak.conf`
//! (vasak-desktop#344).
//!
//! Siguiendo la regla de coherencia del taller, el **estado por ítem** (el
//! historial, los fijados, la tumba) vive en la base propia de la app
//! (`persist.rs`), y los **ajustes configurables** —si se persiste y con qué
//! retención— viven en `vasak.conf`, que edita Configuración (vasak-settings) y
//! trae su default el esquema de `etc/skel`. Acá sólo se los lee.
//!
//! La sección es `clipboard`:
//!
//! | clave             | tipo  | default | qué hace                                    |
//! |-------------------|-------|---------|---------------------------------------------|
//! | `persist`         | bool  | `false` | guardar el historial en disco (opt-in)      |
//! | `retentionCount`  | núm   | `25`    | cuántas entradas no fijadas se conservan    |
//! | `retentionDays`   | núm   | `30`    | antigüedad máxima en días (`0` = sin límite)|
//!
//! El default es **efímero** (`persist: false`): sin que la persona lo pida, el
//! portapapeles no toca el disco, igual que la v1 (vasak-desktop#217). Se lee el
//! archivo a mano —no por el plugin, que es `async`— por lo mismo que
//! `panel_position`: esto corre en el `setup` y en el oyente de `config-changed`,
//! donde un `block_on` paniquearía.

use crate::clipboard::store::{RetentionPolicy, CAPACITY};

/// La sección de `vasak.conf` con los ajustes del portapapeles.
pub const SECTION: &str = "clipboard";

/// Cuántas entradas no fijadas se conservan por omisión: las mismas de la v1 en
/// memoria (vasak-desktop#217), para no cambiar el comportamiento de quien no
/// toca nada.
pub const DEFAULT_RETENTION_COUNT: usize = CAPACITY;

/// Antigüedad máxima por omisión, en días. Un mes es un corte razonable para un
/// historial de portapapeles; `0` la apaga.
pub const DEFAULT_RETENTION_DAYS: u64 = 30;

/// Los ajustes resueltos: si se persiste y, si se persiste, con qué retención.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Settings {
    /// Si el historial se guarda en disco (opt-in; por omisión no).
    pub persist: bool,
    /// La retención a aplicar cuando se persiste.
    pub retention: RetentionPolicy,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            persist: false,
            retention: RetentionPolicy {
                cap: DEFAULT_RETENTION_COUNT,
                max_age_days: DEFAULT_RETENTION_DAYS,
            },
        }
    }
}

/// Lee los ajustes del contenido de `vasak.conf`. Función pura, para probar el
/// parseo sin disco.
///
/// Lo que falta, no es del tipo esperado, o el JSON está roto, cae al default:
/// un archivo ilegible no debe prender la persistencia sin que la persona lo
/// haya pedido. `retentionCount` se acota a 1 como mínimo —un tope de 0 dejaría
/// el historial sin poder guardar nada no fijado— y `retentionDays` admite `0`
/// (sin límite de tiempo).
pub fn settings_from_config(content: &str) -> Settings {
    let default = Settings::default();
    let Some(section) = serde_json::from_str::<serde_json::Value>(content)
        .ok()
        .as_ref()
        .and_then(|config| config.get(SECTION))
        .cloned()
    else {
        return default;
    };

    let persist = section
        .get("persist")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(default.persist);

    let cap = section
        .get("retentionCount")
        .and_then(serde_json::Value::as_u64)
        .map(|count| count.max(1) as usize)
        .unwrap_or(default.retention.cap);

    let max_age_days = section
        .get("retentionDays")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(default.retention.max_age_days);

    Settings {
        persist,
        retention: RetentionPolicy { cap, max_age_days },
    }
}

/// Los ajustes que hay puestos ahora mismo. Sin archivo o ilegible: el default
/// efímero. Respeta `VASAK_CONFIG_PATH` igual que el resto del escritorio.
pub fn read_settings() -> Settings {
    let content = crate::panel_position::config_path()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .unwrap_or_default();
    settings_from_config(&content)
}
