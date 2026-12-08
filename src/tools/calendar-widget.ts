/**
 * Las cuentas del widget de calendario (vasak-desktop#269), sin Vue.
 *
 * Lee del mismo almacén que el tablero de fecha y el calendario del centro de
 * control (`calendar.service.ts`), y pasa por las mismas cuentas: lo que
 * marca un día allá lo marca acá.
 */
import { type IsoDate, toIsoDate } from '@vasakgroup/vue-libvasak';
import type { CalendarOccurrence, CalendarReply } from '@/services/calendar.service';

/**
 * Cuánto alto pide la lista de hoy, debajo del mes.
 *
 * El widget por omisión es de 6×6 (390 px); por encima de este piso la lista de
 * hoy aparece debajo del mes y llena el alto que, con el umbral anterior (500),
 * quedaba vacío al tamaño por omisión. Más abajo —una celda recortada a
 * propósito— sólo el mes.
 */
export const AGENDA_MIN_HEIGHT = 380;

/** Si la caja tiene lugar para la lista de hoy debajo del mes. */
export function showsAgenda(height: number): boolean {
	return Number.isFinite(height) && height >= AGENDA_MIN_HEIGHT;
}

/** El rango `[hoy, mañana)` en el formato que pide el almacén. */
export function todayRange(today: Date): { from: string; to: string } {
	const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
	const end = new Date(start);
	end.setDate(end.getDate() + 1);
	return { from: start.toISOString(), to: end.toISOString() };
}

/** Los eventos de hoy en orden; los de día completo primero. Vacío sin respuesta lista. */
export function agendaFromReply(reply: CalendarReply | null | undefined): CalendarOccurrence[] {
	if (reply?.state !== 'ready') return [];
	return [...reply.entries].sort(
		(a, b) => Number(b.all_day) - Number(a.all_day) || a.start.localeCompare(b.start)
	);
}

/**
 * Si el almacén no entregó una lista lista: no disponible, sin permiso o con un
 * error. Con `null` —todavía sin respuesta— no es «no disponible», sólo que aún
 * no llegó, así que no se muestra el cartel. Una lista vacía y lista no es esto:
 * eso es «hoy no tenés eventos».
 */
export function agendaUnavailable(reply: CalendarReply | null): boolean {
	return reply !== null && reply.state !== 'ready';
}

/** Hoy como fecha ISO local, para el calendario. */
export function todayIso(now = new Date()): IsoDate {
	return toIsoDate(now);
}

/** Si cambió el día desde la fecha guardada (cruce de medianoche con el widget montado). */
export function dayChanged(stored: IsoDate, now = new Date()): boolean {
	return todayIso(now) !== stored;
}
