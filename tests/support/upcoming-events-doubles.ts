/**
 * Los dobles del widget de próximos eventos (`UpcomingEventsWidget.vue`).
 *
 * El servicio de eventos devuelve promesas que la prueba resuelve a mano y en
 * el orden que quiera.
 */
import type { CalendarReply } from '../../src/services/calendar.service';

export { localeTag } from '../../src/tools/calendar-sheet';
export { dayChanged, todayIso } from '../../src/tools/calendar-widget';
export {
	calendarLabel,
	daysUntil,
	eventDay,
	eventTime,
	upcomingFromReply,
	upcomingRange,
	upcomingUnavailable,
} from '../../src/tools/upcoming-events';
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

export const sharedEvents = new Map<string, () => void>();
export function useSharedEvent(name: string, handler: () => void) {
	sharedEvents.set(name, handler);
}

export const logError = () => {};
