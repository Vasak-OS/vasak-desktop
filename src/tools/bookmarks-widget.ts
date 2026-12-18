/**
 * Las cuentas del widget de marcadores (vasak-desktop#267), sin Vue.
 *
 * Los marcadores los junta el backend (`list_bookmarks`) leyendo los perfiles de
 * Firefox y los navegadores Chromium; acá sólo viven las cuentas de cómo
 * mostrarlos, para que se prueben sin montar el componente.
 */

/** Un marcador tal como lo entrega el backend. */
export interface Bookmark {
	title: string;
	url: string;
	/** La carpeta que lo contenía, si tenía una. */
	folder?: string;
}

/** Los marcadores de una carpeta (o los sueltos, con `folder` en `null`). */
export interface BookmarkGroup {
	folder: string | null;
	bookmarks: Bookmark[];
}

/**
 * Agrupa los marcadores por carpeta, conservando el orden en que aparecieron.
 *
 * Los que no tienen carpeta van en un grupo con `folder: null`, siempre
 * primero: son los de la barra, lo que uno abre más seguido. Cada carpeta
 * aparece en el orden en que se la vio por primera vez, y adentro los
 * marcadores quedan como venían.
 */
export function groupByFolder(bookmarks: Bookmark[]): BookmarkGroup[] {
	const loose: Bookmark[] = [];
	const folders: BookmarkGroup[] = [];
	const byName = new Map<string, BookmarkGroup>();

	for (const bookmark of bookmarks) {
		if (!bookmark.folder) {
			loose.push(bookmark);
			continue;
		}
		let group = byName.get(bookmark.folder);
		if (!group) {
			group = { folder: bookmark.folder, bookmarks: [] };
			byName.set(bookmark.folder, group);
			folders.push(group);
		}
		group.bookmarks.push(bookmark);
	}

	const groups = loose.length > 0 ? [{ folder: null, bookmarks: loose }, ...folders] : folders;
	return groups;
}

/**
 * El host de una URL, para mostrarlo como subtítulo del marcador. Se le saca el
 * `www.` del frente, que no agrega nada. Vacío si la URL no parsea: ahí se
 * muestra sólo el título.
 */
export function displayHost(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, '');
	} catch {
		return '';
	}
}
