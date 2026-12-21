/**
 * Las cuentas del widget de próximos eventos (vasak-desktop#112), sin Vue.
 *
 * Mira hacia adelante: lo que viene en la agenda, de ahora en adelante y hasta
 * una semana, en orden. Sale del mismo almacén local de vasak-accounts que el
 * calendario del escritorio y el tablero del panel (`calendar.service.ts`), así
 * que lee lo mismo y se entera junto de lo nuevo ([`CALENDAR_CHANGED`]). El
 * calendario muestra el mes y lo de hoy; esto, lo que sigue.
 */
import type { CalendarOccurrence, CalendarReply } from '@/services/calendar.service';

/** Cuántos días hacia adelante entran en la lista. */
export const UPCOMING_WINDOW_DAYS = 7;

/** Lo que mira cada helper de una vez de evento para ubicarla en el tiempo. */
type Timed = Pick<CalendarOccurrence, 'start' | 'all_day' | 'floating'>;

/**
 * El inicio del evento como la fecha local que hay que mostrar.
 *
 * El almacén manda todo en UTC, y hay tres casos, los mismos que el tablero de
 * fecha (`date-board.ts`):
 * - **día completo**: el inicio es la medianoche UTC del día del evento; leerlo
 *   como instante lo corre un día hacia atrás al oeste de UTC, así que se
 *   conserva la fecha de calendario armándola con las cifras UTC;
 * - **flotante** (sin zona, «a las 10 donde estés»): la hora de pared viaja
 *   escrita como si fuera UTC, así que se arma la fecha local con esas cifras;
 * - **con zona**: es un instante de verdad y se lee como tal.
 */
export function startDate(entry: Timed): Date {
	const date = new Date(entry.start);
	if (Number.isNaN(date.getTime())) return date;
	if (entry.all_day) {
		return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
	}
	if (entry.floating) {
		return new Date(
			date.getUTCFullYear(),
			date.getUTCMonth(),
			date.getUTCDate(),
			date.getUTCHours(),
			date.getUTCMinutes(),
			date.getUTCSeconds()
		);
	}
	return date;
}

/**
 * El fin del evento como fecha local, por las mismas reglas que el inicio. Sin
 * fin cae al inicio, así que un evento sin fin no se descarta antes de empezar.
 */
export function endDate(
	entry: Pick<CalendarOccurrence, 'start' | 'end' | 'all_day' | 'floating'>
): Date {
	if (!entry.end) return startDate(entry);
	return startDate({ start: entry.end, all_day: entry.all_day, floating: entry.floating });
}

/**
 * El rango `[ahora, ahora + N días)` en el formato que pide el almacén.
 *
 * Arranca en el instante actual, no al principio del día: lo que ya pasó hoy no
 * es «próximo». Es la base de una ventana que corre con la hora; el descarte de
 * lo que ya terminó lo hace [`upcomingFromReply`] con el reloj.
 */
export function upcomingRange(
	now: Date,
	days = UPCOMING_WINDOW_DAYS
): { from: string; to: string } {
	const to = new Date(now.getTime());
	to.setDate(to.getDate() + days);
	return { from: now.toISOString(), to: to.toISOString() };
}

/**
 * Los eventos de la ventana en orden, del primero en empezar al último.
 *
 * El almacén los acota al rango; acá se ordenan por inicio (por la fecha que se
 * muestra, para que flotantes y de día completo caigan donde el usuario los ve)
 * y, con un `now`, se descartan los que ya terminaron: sin ese filtro un evento
 * seguía en la lista después de pasar, porque el escritorio deja el widget
 * montado y la respuesta no se vuelve a pedir hasta el próximo cambio o
 * medianoche. Vacío si la respuesta todavía no llegó o no vino lista.
 */
export function upcomingFromReply(
	reply: CalendarReply | null | undefined,
	now?: Date
): CalendarOccurrence[] {
	if (reply?.state !== 'ready') return [];
	const live = now
		? reply.entries.filter((entry) => endDate(entry).getTime() > now.getTime())
		: reply.entries;
	return [...live].sort((a, b) => startDate(a).getTime() - startDate(b).getTime());
}

/**
 * Si el almacén no entregó una lista lista: no disponible, sin permiso o con un
 * error. Con `null` —todavía sin respuesta— no es «no disponible», sólo que aún
 * no llegó, así que no se muestra el cartel. Una lista vacía y lista no es esto:
 * eso es «no hay próximos eventos».
 */
export function upcomingUnavailable(reply: CalendarReply | null): boolean {
	return reply !== null && reply.state !== 'ready';
}

/**
 * La hora de inicio, en el formato corto del idioma. Vacío para los de día
 * completo: ésos no tienen hora y el widget pone su propia etiqueta.
 */
export function eventTime(entry: Timed, locale: string | undefined): string {
	if (entry.all_day) return '';
	return startDate(entry).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

/** El día de inicio, corto (p.ej. «mar 23 dic»), en el idioma. */
export function eventDay(entry: Timed, locale: string | undefined): string {
	return startDate(entry).toLocaleDateString(locale, {
		weekday: 'short',
		day: 'numeric',
		month: 'short',
	});
}

/**
 * Cuántos días calendario hay de hoy al día del evento: 0 es hoy, 1 mañana, y
 * un número negativo un evento que ya empezó pero sigue en curso. El widget lo
 * usa para decir «Hoy» o «Mañana» en lugar de la fecha.
 */
export function daysUntil(entry: Timed, now: Date): number {
	const start = startDate(entry);
	const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
	const startOfEvent = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
	return Math.round((startOfEvent - startOfToday) / 86_400_000);
}

/** De qué calendario sale el evento; vacío si el almacén no lo sabe. */
export function calendarLabel(entry: Pick<CalendarOccurrence, 'calendar'>): string {
	return entry.calendar ?? '';
}
