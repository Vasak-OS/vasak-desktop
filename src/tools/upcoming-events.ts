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

/**
 * El rango `[ahora, ahora + N días)` en el formato que pide el almacén.
 *
 * Arranca en el instante actual, no al principio del día: lo que ya pasó hoy no
 * es «próximo». Es una ventana que corre con la hora, así que un evento deja la
 * lista en cuanto empieza.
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
 * El almacén ya los acota al rango; acá sólo se ordenan por inicio (las veces
 * vienen en UTC con el mismo formato, así que comparar el texto alcanza y
 * empata con el orden en el tiempo). Vacío si la respuesta todavía no llegó o
 * no vino lista.
 */
export function upcomingFromReply(reply: CalendarReply | null | undefined): CalendarOccurrence[] {
	if (reply?.state !== 'ready') return [];
	return [...reply.entries].sort((a, b) => a.start.localeCompare(b.start));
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
export function eventTime(
	entry: Pick<CalendarOccurrence, 'start' | 'all_day'>,
	locale: string | undefined
): string {
	if (entry.all_day) return '';
	return new Date(entry.start).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

/** El día de inicio, corto (p.ej. «mar 23 dic»), en el idioma. */
export function eventDay(
	entry: Pick<CalendarOccurrence, 'start'>,
	locale: string | undefined
): string {
	return new Date(entry.start).toLocaleDateString(locale, {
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
export function daysUntil(entry: Pick<CalendarOccurrence, 'start'>, now: Date): number {
	const start = new Date(entry.start);
	const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
	const startOfEvent = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
	return Math.round((startOfEvent - startOfToday) / 86_400_000);
}

/** De qué calendario sale el evento; vacío si el almacén no lo sabe. */
export function calendarLabel(entry: Pick<CalendarOccurrence, 'calendar'>): string {
	return entry.calendar ?? '';
}
