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
//! centinela descarta nunca entra al anillo, así que tampoco llega acá. Lo que la
//! persona borró a mano se guarda en `hidden` para que **no resucite** tras
//! reiniciar.
//!
//! El cifrado con `vasak-keyring` queda como seguimiento: hoy `rusqlite` se
//! compila con SQLite liso (`bundled`, sin SQLCipher) y el escritorio no depende
//! del llavero. El opt-in y el modo efímero por omisión acotan la exposición
//! mientras tanto.

use std::collections::{HashSet, VecDeque};
use std::path::Path;

use rusqlite::Connection;

use super::store::Entry;

/// La versión del esquema que escribe esta build, en la tabla `meta`. Sube
/// cuando el formato de las tablas cambie de forma incompatible.
pub const SCHEMA_VERSION: i64 = 1;

/// Lo que se recupera del disco al arrancar: el anillo, la tumba y el próximo id
/// libre, listos para sembrar el almacén en memoria.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Loaded {
    /// El historial, de lo más reciente a lo más viejo (igual que el anillo vivo).
    pub ring: VecDeque<Entry>,
    /// Los textos que la persona borró a mano: no se vuelven a guardar.
    pub hidden: HashSet<String>,
    /// El id más alto visto, para que los nuevos no colisionen con los cargados.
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
    /// restringe a su dueño (`0600`): puede contener texto sensible copiado a
    /// mano.
    pub fn open(path: &Path) -> rusqlite::Result<Db> {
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

    /// Lee toda la base a un [`Loaded`]. El historial vuelve ordenado de lo más
    /// reciente a lo más viejo —por `created` y, a igualdad, por `id`
    /// descendente— para respetar el invariante del anillo. `next_id` es el id
    /// más alto guardado (0 con la base vacía).
    pub fn load(&self) -> rusqlite::Result<Loaded> {
        let mut stmt = self.conn.prepare(
            "SELECT id, text, created, pinned FROM history ORDER BY created DESC, id DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(Entry {
                id: row.get::<_, i64>(0)? as u64,
                text: row.get(1)?,
                created: row.get::<_, i64>(2)? as u64,
                pinned: row.get::<_, i64>(3)? != 0,
            })
        })?;

        let mut ring = VecDeque::new();
        let mut next_id = 0_u64;
        for row in rows {
            let entry = row?;
            next_id = next_id.max(entry.id);
            ring.push_back(entry);
        }

        let mut stmt = self.conn.prepare("SELECT text FROM hidden")?;
        let hidden = stmt
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<HashSet<String>>>()?;

        Ok(Loaded {
            ring,
            hidden,
            next_id,
        })
    }

    /// Reescribe la base entera con `ring` y `hidden`, todo en una transacción.
    ///
    /// Es un volcado completo, no un diff: el almacén en memoria manda, y escribir
    /// el estado entero —acotado por la retención— es más simple y robusto que
    /// seguir cada operación con su propio `INSERT`/`DELETE`. Si la transacción
    /// falla, la base queda como estaba (lo de antes, no a medias).
    pub fn save(
        &mut self,
        ring: &VecDeque<Entry>,
        hidden: &HashSet<String>,
    ) -> rusqlite::Result<()> {
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM history", [])?;
        {
            let mut insert = tx.prepare(
                "INSERT INTO history (id, text, created, pinned) VALUES (?1, ?2, ?3, ?4)",
            )?;
            for entry in ring {
                insert.execute(rusqlite::params![
                    entry.id as i64,
                    entry.text,
                    entry.created as i64,
                    entry.pinned as i64,
                ])?;
            }
        }
        tx.execute("DELETE FROM hidden", [])?;
        {
            let mut insert = tx.prepare("INSERT INTO hidden (text) VALUES (?1)")?;
            for text in hidden {
                insert.execute([text])?;
            }
        }
        tx.commit()
    }
}

/// Deja las tablas y el índice listos. Idempotente (`IF NOT EXISTS`): abrir una
/// base que ya existe no la toca. El `meta` guarda la versión del esquema.
fn init_schema(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS history (
             id      INTEGER PRIMARY KEY,
             text    TEXT    NOT NULL,
             created INTEGER NOT NULL,
             pinned  INTEGER NOT NULL DEFAULT 0
         );
         CREATE INDEX IF NOT EXISTS history_created ON history (created);
         CREATE TABLE IF NOT EXISTS hidden (text TEXT PRIMARY KEY);
         CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
    )?;
    conn.execute(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?1)",
        [SCHEMA_VERSION.to_string()],
    )?;
    Ok(())
}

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
