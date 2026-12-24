//! La capa de disco del historial: una base SQLite propia de la app, estilo
//! Satchel —tablas `history`, `hidden` y `meta`, índice por fecha— (vasak-desktop#344).
//!
//! Acá vive **sólo el I/O**: abrir la base, leerla entera a un anillo y
//! escribirla entera de vuelta. La política de retención (por cantidad y por
//! antigüedad) y el anillo en sí son lógica pura de [`super::store`]; esto no
//! decide qué se guarda, sólo lo guarda. Así el almacén en memoria sigue siendo
//! la autoridad de la sesión y el disco un espejo que se puede reconstruir.
//!
//! **Opt-in (vasak-desktop#344).** Guardar el portapapeles en disco es sensible:
//! esta base sólo existe cuando la persona lo pide (`clipboard.persist`). El
//! archivo se crea con permisos `0600` —sólo su dueño lo lee— porque puede
//! contener texto copiado a mano que ningún centinela marcó. El filtrado de
//! secretos (`store::should_skip`) ocurre aguas arriba, en el vigía: lo que un
//! centinela descarta nunca entra al anillo, así que tampoco llega acá. De lo que
//! la persona borró a mano se guarda en `hidden` sólo un **digest**, no el texto,
//! para que **no resucite** tras reiniciar sin dejar en disco en claro justo lo
//! que se eligió borrar.
//!
//! El cifrado con `vasak-keyring` queda como seguimiento: hoy `rusqlite` se
//! compila con SQLite liso (`bundled`, sin SQLCipher) y el escritorio no depende
//! del llavero. El opt-in y el modo efímero por omisión acotan la exposición
//! mientras tanto.

use std::collections::{HashSet, VecDeque};
use std::path::Path;

use rusqlite::{Connection, OptionalExtension};

use super::store::Entry;

/// La versión del esquema que escribe esta build, en la tabla `meta`. Sube
/// cuando el formato de las tablas cambie de forma incompatible.
pub const SCHEMA_VERSION: i64 = 1;

/// La clave de `meta` que guarda el próximo id libre.
const NEXT_ID_KEY: &str = "next_id";

/// Lo que se recupera del disco al arrancar: el anillo, la tumba y el próximo id
/// libre, listos para sembrar el almacén en memoria.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Loaded {
    /// El historial, de lo más reciente a lo más viejo (igual que el anillo vivo).
    pub ring: VecDeque<Entry>,
    /// Los **digests** de los textos que la persona borró a mano, no los textos:
    /// alcanza para no readmitirlos (`hidden.contains`) sin dejar en disco en
    /// claro lo que se borró. Ver [`super::store::digest`].
    pub hidden: HashSet<String>,
    /// El próximo id libre, guardado aparte para que un id no se reutilice aunque
    /// su entrada se haya borrado o podado antes de cerrar.
    pub next_id: u64,
}

/// La base del historial. Envuelve la conexión para que el resto del módulo no
/// vea SQLite; sólo se la crea por [`Db::open`] (o [`Db::open_in_memory`] en las
/// pruebas), que deja el esquema listo.
pub struct Db {
    conn: Connection,
}

impl Db {
    /// Abre (o crea) la base en `path` y deja el esquema listo. El archivo se
    /// crea ya con permisos `0600` —sólo su dueño lo lee— antes de abrir la
    /// conexión, porque puede contener texto sensible copiado a mano que ningún
    /// centinela marcó.
    pub fn open(path: &Path) -> rusqlite::Result<Db> {
        precreate_private(path);
        let conn = Connection::open(path)?;
        init_schema(&conn)?;
        restrict_permissions(path);
        Ok(Db { conn })
    }

    /// Una base en memoria, para probar el ida y vuelta sin tocar el disco.
    #[cfg(test)]
    pub fn open_in_memory() -> rusqlite::Result<Db> {
        let conn = Connection::open_in_memory()?;
        init_schema(&conn)?;
        Ok(Db { conn })
    }

    /// Lee toda la base a un [`Loaded`]. El historial vuelve en el mismo orden en
    /// que se guardó —por `position`, el índice en el anillo—, así se reconstruye
    /// el orden vivo exacto en vez de inferirlo de la fecha (que el reloj hacia
    /// atrás o dos copias en el mismo milisegundo podrían desordenar). `next_id`
    /// sale de `meta`; si falta (una base vieja), cae al id más alto guardado.
    pub fn load(&self) -> rusqlite::Result<Loaded> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, text, created, pinned FROM history ORDER BY position")?;
        let rows = stmt.query_map([], |row| {
            Ok(Entry {
                id: row.get::<_, i64>(0)? as u64,
                text: row.get(1)?,
                created: row.get::<_, i64>(2)? as u64,
                pinned: row.get::<_, i64>(3)? != 0,
            })
        })?;

        let mut ring = VecDeque::new();
        let mut max_id = 0_u64;
        for row in rows {
            let entry = row?;
            max_id = max_id.max(entry.id);
            ring.push_back(entry);
        }

        let mut stmt = self.conn.prepare("SELECT digest FROM hidden")?;
        let hidden = stmt
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<HashSet<String>>>()?;

        let next_id = self.read_next_id()?.unwrap_or(max_id);

        Ok(Loaded {
            ring,
            hidden,
            next_id,
        })
    }

    /// El `next_id` guardado en `meta`, si está y es un número.
    fn read_next_id(&self) -> rusqlite::Result<Option<u64>> {
        let stored: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM meta WHERE key = ?1",
                [NEXT_ID_KEY],
                |row| row.get(0),
            )
            .optional()?;
        Ok(stored.and_then(|value| value.parse().ok()))
    }

    /// Reescribe la base entera con `ring`, `hidden` y `next_id`, todo en una
    /// transacción.
    ///
    /// Es un volcado completo, no un diff: el almacén en memoria manda, y escribir
    /// el estado entero —acotado por la retención— es más simple y robusto que
    /// seguir cada operación con su propio `INSERT`/`DELETE`. Cada entrada guarda
    /// su `position` (el índice en el anillo), para recuperar el orden exacto. Si
    /// la transacción falla, la base queda como estaba (lo de antes, no a medias).
    pub fn save(
        &mut self,
        ring: &VecDeque<Entry>,
        hidden: &HashSet<String>,
        next_id: u64,
    ) -> rusqlite::Result<()> {
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM history", [])?;
        {
            let mut insert = tx.prepare(
                "INSERT INTO history (id, text, created, pinned, position) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            for (position, entry) in ring.iter().enumerate() {
                insert.execute(rusqlite::params![
                    entry.id as i64,
                    entry.text,
                    entry.created as i64,
                    entry.pinned as i64,
                    position as i64,
                ])?;
            }
        }
        tx.execute("DELETE FROM hidden", [])?;
        {
            let mut insert = tx.prepare("INSERT INTO hidden (digest) VALUES (?1)")?;
            for digest in hidden {
                insert.execute([digest])?;
            }
        }
        tx.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
            rusqlite::params![NEXT_ID_KEY, next_id.to_string()],
        )?;
        tx.commit()
    }
}

/// Deja las tablas y el índice listos, y fija los pragmas de la conexión.
/// Idempotente (`IF NOT EXISTS`): abrir una base que ya existe no la toca.
///
/// - `secure_delete` hace que un `DELETE` sobrescriba las páginas liberadas, para
///   que el texto borrado no sobreviva en el espacio libre del archivo.
/// - `synchronous = NORMAL` baja el costo de fsync por escritura; con el journal
///   por omisión es seguro ante una caída de la app (sólo un corte de luz podría
///   perder la última transacción, aceptable para un historial de portapapeles).
fn init_schema(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "PRAGMA secure_delete = ON;
         PRAGMA synchronous = NORMAL;
         CREATE TABLE IF NOT EXISTS history (
             id       INTEGER PRIMARY KEY,
             text     TEXT    NOT NULL,
             created  INTEGER NOT NULL,
             pinned   INTEGER NOT NULL DEFAULT 0,
             position INTEGER NOT NULL DEFAULT 0
         );
         CREATE INDEX IF NOT EXISTS history_created ON history (created);
         CREATE TABLE IF NOT EXISTS hidden (digest TEXT PRIMARY KEY);
         CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    )?;
    write_schema_version(conn)
}

/// Marca la versión del esquema sin **degradar** una base más nueva: si ya tiene
/// una versión mayor (de una build posterior), se la deja como está en vez de
/// pisarla. Hoy no hay migraciones; es una guarda para cuando las haya.
fn write_schema_version(conn: &Connection) -> rusqlite::Result<()> {
    let existing: Option<i64> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'schema_version'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .and_then(|value| value.parse().ok());
    if existing.map_or(true, |version| version < SCHEMA_VERSION) {
        conn.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?1)",
            [SCHEMA_VERSION.to_string()],
        )?;
    }
    Ok(())
}

/// Crea el archivo vacío con `0600` **antes** de abrir la conexión, para que
/// nunca exista con los permisos del umask (típico `0644`) ni un instante. Si ya
/// existe no lo toca. Un fallo no es fatal: [`restrict_permissions`] vuelve a
/// aplicar `0600` después de abrir.
#[cfg(unix)]
fn precreate_private(path: &Path) {
    use std::os::unix::fs::OpenOptionsExt;
    if path.exists() {
        return;
    }
    if let Err(error) = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
    {
        log::warn!("[portapapeles] no se pudo pre-crear la base con 0600: {error}");
    }
}

#[cfg(not(unix))]
fn precreate_private(_path: &Path) {}

/// Restringe el archivo a su dueño (`0600`). Un fallo acá no es fatal —la base ya
/// está bajo `$HOME`—, pero se deja rastro: es una medida de privacidad.
#[cfg(unix)]
fn restrict_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Err(error) = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)) {
        log::warn!("[portapapeles] no se pudieron restringir los permisos de la base: {error}");
    }
}

#[cfg(not(unix))]
fn restrict_permissions(_path: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn entrada(id: u64, text: &str, created: u64, pinned: bool) -> Entry {
        Entry {
            id,
            text: text.into(),
            created,
            pinned,
        }
    }

    fn anillo(entries: Vec<Entry>) -> VecDeque<Entry> {
        entries.into_iter().collect()
    }

    /// Un directorio temporal único que se borra al salir de la prueba.
    struct DirTemporal(std::path::PathBuf);

    impl DirTemporal {
        fn nuevo() -> Self {
            let dir =
                std::env::temp_dir().join(format!("vasak-clip-persist-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).expect("se crea el dir temporal");
            Self(dir)
        }

        fn base(&self) -> std::path::PathBuf {
            self.0.join("clipboard.db")
        }
    }

    impl Drop for DirTemporal {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn una_base_vacia_carga_vacia_con_next_id_cero() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(db.load().unwrap(), Loaded::default());
    }

    #[test]
    fn guardar_y_cargar_devuelve_el_mismo_historial() {
        let mut db = Db::open_in_memory().unwrap();
        let ring = anillo(vec![
            entrada(3, "tres", 300, false),
            entrada(2, "dos", 200, false),
            entrada(1, "uno", 100, false),
        ]);
        db.save(&ring, &HashSet::new(), 0).unwrap();
        assert_eq!(db.load().unwrap().ring, ring);
    }

    #[test]
    fn la_carga_devuelve_el_orden_guardado_aunque_no_siga_a_la_fecha() {
        let mut db = Db::open_in_memory().unwrap();
        // El orden del anillo manda; las fechas van a contramano a propósito.
        let ring = anillo(vec![
            entrada(1, "primera", 100, false),
            entrada(2, "segunda", 300, false),
            entrada(3, "tercera", 200, false),
        ]);
        db.save(&ring, &HashSet::new(), 3).unwrap();
        let textos: Vec<String> = db
            .load()
            .unwrap()
            .ring
            .into_iter()
            .map(|entry| entry.text)
            .collect();
        assert_eq!(textos, ["primera", "segunda", "tercera"]);
    }

    #[test]
    fn a_igual_fecha_y_ids_desordenados_la_carga_conserva_el_orden_guardado() {
        let mut db = Db::open_in_memory().unwrap();
        let ring = anillo(vec![
            entrada(1, "a", 500, false),
            entrada(7, "b", 500, false),
            entrada(4, "c", 500, false),
        ]);
        db.save(&ring, &HashSet::new(), 7).unwrap();
        let ids: Vec<u64> = db.load().unwrap().ring.iter().map(|e| e.id).collect();
        assert_eq!(ids, [1, 7, 4]);
    }

    #[test]
    fn next_id_vuelve_el_que_se_guardo_aunque_sea_mayor_que_los_ids_vivos() {
        let mut db = Db::open_in_memory().unwrap();
        let ring = anillo(vec![entrada(5, "z", 100, false)]);
        // Se borró lo que tenía ids hasta 100: el contador no debe retroceder.
        db.save(&ring, &HashSet::new(), 100).unwrap();
        assert_eq!(db.load().unwrap().next_id, 100);
    }

    #[test]
    fn sin_next_id_guardado_se_cae_al_id_mas_alto() {
        let mut db = Db::open_in_memory().unwrap();
        let ring = anillo(vec![
            entrada(9, "z", 100, false),
            entrada(2, "y", 900, false),
        ]);
        db.save(&ring, &HashSet::new(), 9).unwrap();
        db.conn
            .execute("DELETE FROM meta WHERE key = 'next_id'", [])
            .unwrap();
        assert_eq!(db.load().unwrap().next_id, 9);
    }

    #[test]
    fn reabrir_no_degrada_una_version_de_esquema_mas_nueva() {
        let dir = DirTemporal::nuevo();
        {
            let db = Db::open(&dir.base()).unwrap();
            db.conn
                .execute(
                    "UPDATE meta SET value = '99' WHERE key = 'schema_version'",
                    [],
                )
                .unwrap();
        }
        let db = Db::open(&dir.base()).unwrap();
        let version: String = db
            .conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'schema_version'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(version, "99");
    }

    #[test]
    fn la_tumba_se_guarda_como_digest_y_el_texto_borrado_no_queda_en_el_archivo() {
        let dir = DirTemporal::nuevo();
        let secreto = "contrasena-borrada-XYZ";
        let mut ring = VecDeque::new();
        let mut hidden = HashSet::new();
        let mut next_id = 0;
        let vivo = Entry {
            id: 1,
            text: secreto.into(),
            created: 1,
            pinned: false,
        };
        ring.push_back(vivo);
        next_id = next_id.max(1);
        {
            let mut db = Db::open(&dir.base()).unwrap();
            db.save(&ring, &hidden, next_id).unwrap();
            // Se borra a mano: sale del anillo y su digest entra a la tumba.
            assert!(super::super::store::remove(&mut ring, &mut hidden, 1));
            db.save(&ring, &hidden, next_id).unwrap();
            let cargado = db.load().unwrap();
            assert!(cargado
                .hidden
                .contains(&super::super::store::digest(secreto)));
            assert!(!cargado.hidden.contains(secreto));
        }
        let crudo = std::fs::read(dir.base()).unwrap();
        assert!(
            !crudo
                .windows(secreto.len())
                .any(|ventana| ventana == secreto.as_bytes()),
            "el texto borrado quedó en claro en el archivo"
        );
    }

    #[test]
    fn lo_fijado_sigue_fijado_tras_recargar() {
        let mut db = Db::open_in_memory().unwrap();
        let ring = anillo(vec![
            entrada(2, "suelta", 200, false),
            entrada(1, "fija", 100, true),
        ]);
        db.save(&ring, &HashSet::new(), 0).unwrap();
        let cargado = db.load().unwrap().ring;
        assert!(cargado.iter().find(|e| e.text == "fija").unwrap().pinned);
        assert!(!cargado.iter().find(|e| e.text == "suelta").unwrap().pinned);
    }

    #[test]
    fn la_tumba_de_borrados_sobrevive_a_la_recarga() {
        let mut db = Db::open_in_memory().unwrap();
        let hidden: HashSet<String> = ["borrado".to_string(), "otro".to_string()].into();
        db.save(&VecDeque::new(), &hidden, 0).unwrap();
        assert_eq!(db.load().unwrap().hidden, hidden);
    }

    #[test]
    fn guardar_vacio_limpia_historial_y_tumba() {
        let mut db = Db::open_in_memory().unwrap();
        let hidden: HashSet<String> = ["x".to_string()].into();
        db.save(&anillo(vec![entrada(1, "a", 1, false)]), &hidden, 1)
            .unwrap();
        db.save(&VecDeque::new(), &HashSet::new(), 0).unwrap();
        assert_eq!(db.load().unwrap(), Loaded::default());
    }

    #[test]
    fn un_segundo_guardado_reemplaza_entero_y_no_acumula() {
        let mut db = Db::open_in_memory().unwrap();
        let hidden_viejo: HashSet<String> = ["viejo".to_string()].into();
        db.save(
            &anillo(vec![entrada(1, "primero", 100, false)]),
            &hidden_viejo,
            1,
        )
        .unwrap();
        let ring = anillo(vec![entrada(2, "segundo", 200, false)]);
        db.save(&ring, &HashSet::new(), 2).unwrap();
        let cargado = db.load().unwrap();
        assert_eq!(cargado.ring, ring);
        assert!(cargado.hidden.is_empty());
    }

    #[test]
    fn reabrir_el_archivo_conserva_el_contenido() {
        let dir = DirTemporal::nuevo();
        let ring = anillo(vec![
            entrada(2, "dos", 200, true),
            entrada(1, "uno", 100, false),
        ]);
        let hidden: HashSet<String> = ["tumba".to_string()].into();
        {
            let mut db = Db::open(&dir.base()).unwrap();
            db.save(&ring, &hidden, 2).unwrap();
        }
        let db = Db::open(&dir.base()).unwrap();
        let cargado = db.load().unwrap();
        assert_eq!(cargado.ring, ring);
        assert_eq!(cargado.hidden, hidden);
        assert_eq!(cargado.next_id, 2);
    }

    #[test]
    fn el_esquema_registra_su_version() {
        let db = Db::open_in_memory().unwrap();
        let version: String = db
            .conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'schema_version'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION.to_string());
    }

    #[cfg(unix)]
    #[test]
    fn el_archivo_queda_solo_para_su_dueno() {
        use std::os::unix::fs::PermissionsExt;
        let dir = DirTemporal::nuevo();
        let _db = Db::open(&dir.base()).unwrap();
        let modo = std::fs::metadata(dir.base()).unwrap().permissions().mode();
        assert_eq!(modo & 0o777, 0o600);
    }
}
