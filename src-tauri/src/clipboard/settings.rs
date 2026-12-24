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

/// Techo de `retentionCount`. Cada cambio reescribe el anillo entero a disco bajo
/// el candado; un valor desmesurado haría cada copia O(n) de I/O. Diez mil
/// entradas son de sobra para un historial de portapapeles y acotan el costo.
pub const MAX_RETENTION_COUNT: usize = 10_000;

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

/// Parsea los ajustes del contenido de `vasak.conf`. Función pura, para probar el
/// parseo sin disco.
///
/// Devuelve `None` sólo cuando el JSON **no se pudo parsear** (archivo roto o a
/// medias, p. ej. leído mientras el gestor lo reescribe): el que llama no debe
/// tomar eso por un «apagá la persistencia», porque eso borraría la base. Un JSON
/// válido **sin** la sección `clipboard` sí es un estado legítimo (nadie configuró
/// nada) y devuelve el default efímero. Dentro de la sección, lo que falta o no es
/// del tipo esperado cae al default de esa clave. `retentionCount` se acota entre
/// 1 —un tope de 0 no dejaría guardar nada no fijado— y [`MAX_RETENTION_COUNT`];
/// `retentionDays` admite `0` (sin límite de tiempo).
pub fn settings_from_config(content: &str) -> Option<Settings> {
    let default = Settings::default();
    let config: serde_json::Value = serde_json::from_str(content).ok()?;
    let Some(section) = config.get(SECTION) else {
        return Some(default);
    };

    let persist = section
        .get("persist")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(default.persist);

    let cap = section
        .get("retentionCount")
        .and_then(serde_json::Value::as_u64)
        .map(|count| count.clamp(1, MAX_RETENTION_COUNT as u64) as usize)
        .unwrap_or(default.retention.cap);

    let max_age_days = section
        .get("retentionDays")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(default.retention.max_age_days);

    Some(Settings {
        persist,
        retention: RetentionPolicy { cap, max_age_days },
    })
}

/// Los ajustes que hay puestos ahora mismo, o `None` si `vasak.conf` no se pudo
/// leer o parsear.
///
/// `None` significa «no sé»: el que llama no debe apagar ni borrar nada ante un
/// archivo ilegible (ver [`settings_from_config`]). Un archivo **ausente** no es
/// ilegible: es un sistema sin configurar, así que devuelve el default efímero.
/// Respeta `VASAK_CONFIG_PATH` igual que el resto del escritorio.
pub fn read_settings() -> Option<Settings> {
    let path = crate::panel_position::config_path()?;
    match std::fs::read_to_string(&path) {
        Ok(content) => settings_from_config(&content),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Some(Settings::default()),
        Err(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn policy(cap: usize, max_age_days: u64) -> RetentionPolicy {
        RetentionPolicy { cap, max_age_days }
    }

    fn leer(contenido: &str) -> Settings {
        settings_from_config(contenido).expect("el JSON es válido")
    }

    #[test]
    fn sin_la_seccion_el_historial_es_efimero() {
        for contenido in ["{}", "{\"otra\": 1}", "[]"] {
            let ajustes = leer(contenido);
            assert!(!ajustes.persist, "{contenido:?} prendió la persistencia");
            assert_eq!(ajustes, Settings::default());
        }
        assert_eq!(Settings::default().retention, policy(25, 30));
    }

    #[test]
    fn un_json_que_no_parsea_devuelve_none_y_no_un_apagado() {
        // Un archivo a medias (el gestor lo está reescribiendo) no debe leerse
        // como «apagá la persistencia»: eso borraría la base.
        for contenido in ["", "no es json", r#"{"clipboard": {"persist": true"#] {
            assert_eq!(settings_from_config(contenido), None, "{contenido:?}");
        }
    }

    #[test]
    fn persist_true_enciende_la_persistencia() {
        let ajustes = leer(r#"{"clipboard": {"persist": true}}"#);
        assert!(ajustes.persist);
        // Lo no dicho conserva el default.
        assert_eq!(ajustes.retention, policy(25, 30));
    }

    #[test]
    fn un_persist_que_no_es_booleano_no_enciende_nada() {
        for contenido in [
            r#"{"clipboard": {"persist": "true"}}"#,
            r#"{"clipboard": {"persist": 1}}"#,
            r#"{"clipboard": {"persist": null}}"#,
        ] {
            assert!(!leer(contenido).persist, "{contenido}");
        }
    }

    #[test]
    fn lee_la_retencion_por_cantidad_y_por_dias() {
        let ajustes =
            leer(r#"{"clipboard": {"persist": true, "retentionCount": 100, "retentionDays": 7}}"#);
        assert_eq!(ajustes.retention, policy(100, 7));
    }

    #[test]
    fn la_cantidad_se_acota_a_uno_como_minimo() {
        let ajustes = leer(r#"{"clipboard": {"retentionCount": 0}}"#);
        assert_eq!(ajustes.retention.cap, 1);
    }

    #[test]
    fn una_cantidad_enorme_se_acota_al_maximo() {
        let ajustes = leer(r#"{"clipboard": {"retentionCount": 99999999999}}"#);
        assert_eq!(ajustes.retention.cap, MAX_RETENTION_COUNT);
        assert_eq!(MAX_RETENTION_COUNT, 10_000);
    }

    #[test]
    fn cero_dias_significa_sin_limite_de_tiempo() {
        let ajustes = leer(r#"{"clipboard": {"retentionDays": 0}}"#);
        assert_eq!(ajustes.retention.max_age_days, 0);
    }

    #[test]
    fn valores_de_retencion_invalidos_caen_al_default() {
        let ajustes = leer(r#"{"clipboard": {"retentionCount": -3, "retentionDays": "mucho"}}"#);
        assert_eq!(ajustes.retention, policy(25, 30));
    }
}
