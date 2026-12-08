/**
 * Los dobles del widget de calendario (`CalendarWidget.vue`).
 *
 * El servicio de eventos devuelve promesas que la prueba resuelve a mano y en
 * el orden que quiera; la caja mide lo bastante para mostrar la agenda.
 */
import { ref } from 'vue';
import type { CalendarReply } from '../../src/services/calendar.service';

export { marksFromReply, localeTag, weekStartFor } from '../../src/tools/calendar-sheet';
export {
	agendaFromReply,
	agendaUnavailable,
	dayChanged,
	showsAgenda,
	todayIso,
	todayRange,
} from '../../src/tools/calendar-widget';
export { gridRange } from '../../src/tools/date-board';
export { CHANGED_EVENT as CALENDAR_CHANGED } from '@vasakgroup/plugin-vsk-store';

/** Cada pedido al servicio, con la forma de contestarlo cuando la prueba quiera. */
export const widget = {
	calls: [] as Array<{ from: string; to: string; resolve: (reply: CalendarReply) => void }>,
	reset() {
		this.calls = [];
	},
};

export function calendarOccurrences(from: string, to: string): Promise<CalendarReply> {
	return new Promise((resolve) => widget.calls.push({ from, to, resolve }));
}

export const useBoxSize = () => ({ width: ref(400), height: ref(500) });

export const sharedEvents = new Map<string, () => void>();
export function useSharedEvent(name: string, handler: () => void) {
	sharedEvents.set(name, handler);
}

export const logError = () => {};
