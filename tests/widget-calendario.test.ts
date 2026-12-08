import { describe, expect, test } from 'bun:test';
import type { CalendarOccurrence } from '../src/services/calendar.service';
import {
	AGENDA_MIN_HEIGHT,
	agendaFromReply,
	agendaUnavailable,
	dayChanged,
	showsAgenda,
	todayRange,
} from '../src/tools/calendar-widget';
import { WIDGETS } from '../src/tools/widgets/catalog';

const evento = (id: string, start: string, all_day = false): CalendarOccurrence => ({
	event_id: id,
	occurrence_id: id,
	calendar_id: 'c',
	title: id,
	start,
	end: start,
	all_day,
	floating: false,
	color: null,
	calendar: null,
});

describe('el widget de calendario', () => {
	test('está en el catálogo con un mínimo que deja ver el mes', () => {
		expect(WIDGETS.calendar.min).toEqual({ w: 6, h: 6 });
		expect(WIDGETS.calendar.unique).toBe(true);
	});

	test('la lista de hoy pide cuatro filas', () => {
		expect(showsAgenda(AGENDA_MIN_HEIGHT - 1)).toBe(false);
		expect(showsAgenda(AGENDA_MIN_HEIGHT)).toBe(true);
		expect(showsAgenda(Number.NaN)).toBe(false);
	});

	test('el widget por omisión (6×6, 390 px) ya muestra la lista de hoy', () => {
		expect(showsAgenda(390)).toBe(true);
	});

	test('una caja apenas por debajo del piso (379 px) muestra sólo el mes', () => {
		expect(showsAgenda(379)).toBe(false);
	});

	test('el rango de hoy dura un día', () => {
		const { from, to } = todayRange(new Date(2026, 9, 21, 15, 30));
		expect(new Date(to).getTime() - new Date(from).getTime()).toBe(24 * 3600 * 1000);
		expect(new Date(from).getHours()).toBe(0);
	});

	test('los de día completo van primero y el resto por hora', () => {
		const reply = {
			state: 'ready' as const,
			truncated: false,
			entries: [
				evento('tarde', '2026-10-21T18:00:00Z'),
				evento('todo', '2026-10-21T00:00:00Z', true),
				evento('temprano', '2026-10-21T08:00:00Z'),
			],
		};
		expect(agendaFromReply(reply).map((e) => e.event_id)).toEqual(['todo', 'temprano', 'tarde']);
	});

	test('sin respuesta lista no hay lista', () => {
		expect(agendaFromReply(null)).toEqual([]);
		expect(agendaFromReply({ state: 'denied' })).toEqual([]);
	});

	test('los estados sin lista no devuelven eventos', () => {
		expect(agendaFromReply({ state: 'unavailable' })).toEqual([]);
		expect(agendaFromReply({ state: 'failed', detail: 'x' })).toEqual([]);
	});

	test('la agenda no está «no disponible» mientras no hay respuesta', () => {
		expect(agendaUnavailable(null)).toBe(false);
	});

	test('un día sin eventos no es «no disponible»', () => {
		expect(agendaUnavailable({ state: 'ready', entries: [], truncated: false })).toBe(false);
	});

	test('sin calendario, sin permiso o con error la agenda es «no disponible»', () => {
		expect(agendaUnavailable({ state: 'unavailable' })).toBe(true);
		expect(agendaUnavailable({ state: 'denied' })).toBe(true);
		expect(agendaUnavailable({ state: 'failed', detail: 'x' })).toBe(true);
	});

	test('el mismo día, a cualquier hora, no cuenta como cambio de día', () => {
		expect(dayChanged('2026-10-21', new Date(2026, 9, 21, 0, 0, 1))).toBe(false);
		expect(dayChanged('2026-10-21', new Date(2026, 9, 21, 23, 59, 59))).toBe(false);
	});

	test('al cruzar la medianoche el día cambió', () => {
		expect(dayChanged('2026-10-21', new Date(2026, 9, 22, 0, 0, 0))).toBe(true);
		expect(dayChanged('2026-10-21', new Date(2026, 10, 1, 12))).toBe(true);
	});
});
