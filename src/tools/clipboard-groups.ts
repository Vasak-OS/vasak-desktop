/**
 * Agrupa el historial del portapapeles por día —Hoy, Ayer, Antes— en zona
 * horaria local (vasak-desktop#349), inspirado en el agrupado por día de Satchel.
 *
 * Todo es puro: recibe las entradas con su `created` (ms desde la época) y el
 * instante «ahora», y devuelve los grupos en orden. Así los bordes alrededor de
 * la medianoche se prueban sin montar la vista ni depender del reloj. Los límites
 * son medianoches **locales**, no un resto fijo de 24 h, para cruzar bien el
 * horario de verano. El backend ya entrega las entradas de la más reciente a la
 * más vieja (ordenadas por `created` descendente), así que cada grupo sale
 * contiguo y conserva ese orden.
 */

import type { ClipboardEntry } from '@/tools/clipboard-filter';

/**
 * El grupo al que pertenece una entrada: un día relativo a hoy, o `pinned` para
 * las fijadas (vasak-desktop#348), que van en su propia sección arriba de todo.
 */
export type DayBucket = 'pinned' | 'today' | 'yesterday' | 'before';

/** Un grupo de la lista: su día y las entradas que caen en él, en orden. */
export interface DayGroup<T extends ClipboardEntry = ClipboardEntry> {
	bucket: DayBucket;
	entries: T[];
}

/** El orden en que se muestran los grupos. */
const DAY_ORDER: readonly DayBucket[] = ['today', 'yesterday', 'before'];

/** El comienzo (medianoche local) del día que contiene `ms`, en ms de la época. */
function startOfLocalDay(ms: number): number {
	const date = new Date(ms);
	date.setHours(0, 0, 0, 0);
	return date.getTime();
}

/**
 * En qué día cae `created` respecto de `now`, en zona horaria local.
 *
 * Una fecha ausente, no finita o anterior a la época —una entrada vieja sin
 * fecha, o el reloj mal puesto— degrada a «Antes» sin romper. El piso de «ayer»
 * es la medianoche local del instante un segundo antes de la medianoche de hoy,
 * robusto aunque el día anterior durara 23 o 25 horas por el horario de verano.
 */
export function bucketOf(created: number | undefined, now: number): DayBucket {
	if (created === undefined || !Number.isFinite(created) || created <= 0) return 'before';
	const todayStart = startOfLocalDay(now);
	if (created >= todayStart) return 'today';
	const yesterdayStart = startOfLocalDay(todayStart - 1000);
	if (created >= yesterdayStart) return 'yesterday';
	return 'before';
}

/**
 * Las entradas agrupadas por día, en el orden Hoy → Ayer → Antes, conservando
 * dentro de cada grupo el orden de entrada. Sólo se devuelven los grupos con
 * entradas. `now` entra como parámetro para probar los bordes sin el reloj.
 */
export function groupByDay<T extends ClipboardEntry>(entries: T[], now: number): DayGroup<T>[] {
	const byBucket = new Map<DayBucket, T[]>();
	for (const entry of entries) {
		const bucket = bucketOf(entry.created, now);
		const list = byBucket.get(bucket);
		if (list) list.push(entry);
		else byBucket.set(bucket, [entry]);
	}
	return DAY_ORDER.flatMap((bucket) => {
		const list = byBucket.get(bucket);
		return list ? [{ bucket, entries: list }] : [];
	});
}

/**
 * Las entradas agrupadas para la vista del portapapeles: primero la sección de
 * fijadas (vasak-desktop#348), si hay alguna, y después los días (Hoy → Ayer →
 * Antes). Una entrada fijada va **sólo** en la sección de fijadas, no también en
 * su día, para no mostrarla dos veces. Dentro de cada grupo se conserva el orden
 * de entrada (el backend ya las da de la más reciente a la más vieja). Puro:
 * `now` entra como parámetro para probar los bordes sin el reloj.
 */
export function groupClipboard<T extends ClipboardEntry>(entries: T[], now: number): DayGroup<T>[] {
	const pinned = entries.filter((entry) => entry.pinned);
	const rest = entries.filter((entry) => !entry.pinned);
	const pinnedGroup: DayGroup<T>[] =
		pinned.length > 0 ? [{ bucket: 'pinned', entries: pinned }] : [];
	return [...pinnedGroup, ...groupByDay(rest, now)];
}
