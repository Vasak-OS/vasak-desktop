/** Una entrada del historial del portapapeles, como la da el backend. */
export interface ClipboardEntry {
	id: number;
	text: string;
	/**
	 * Cuándo entró al portapapeles: ms desde la época (vasak-desktop#349). El
	 * backend siempre la fecha; es opcional para que una entrada vieja sin fecha
	 * degrade sin romper (el agrupado por día la trata como «Antes»).
	 */
	created?: number;
	/**
	 * Si la entrada está fijada (vasak-desktop#348). El backend siempre lo manda;
	 * es opcional para que una entrada sin el campo degrade a no fijada sin romper.
	 */
	pinned?: boolean;
}

/**
 * Las entradas cuyo texto contiene `query`, sin distinguir mayúsculas. Con la
 * búsqueda vacía, todas. El orden se conserva (el backend ya las da de la más
 * reciente a la más vieja).
 */
export function filterEntries(entries: ClipboardEntry[], query: string): ClipboardEntry[] {
	const needle = query.trim().toLowerCase();
	if (needle === '') return entries;
	return entries.filter((entry) => entry.text.toLowerCase().includes(needle));
}
