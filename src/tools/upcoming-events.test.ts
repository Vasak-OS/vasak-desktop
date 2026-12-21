import { describe, expect, test } from 'bun:test';
import type { CalendarOccurrence, CalendarReply } from '@/services/calendar.service';
import {
	calendarLabel,
	daysUntil,
	eventDay,
	eventTime,
	UPCOMING_WINDOW_DAYS,
	upcomingFromReply,
	upcomingRange,
	upcomingUnavailable,
} from './upcoming-events';

const entry = (over: Partial<CalendarOccurrence> = {}): CalendarOccurrence => ({
	event_id: 'e',
	occurrence_id: 'o',
	calendar_id: 'c',
	title: 'Reunión',
	start: new Date(2026, 11, 23, 14, 30).toISOString(),
	end: new Date(2026, 11, 23, 15, 30).toISOString(),
	all_day: false,
	floating: false,
	color: null,
	calendar: null,
	...over,
});

const ready = (...entries: CalendarOccurrence[]): CalendarReply => ({
	state: 'ready',
	truncated: false,
	entries,
});

describe('la lista de próximos eventos', () => {
	test('los eventos salen en orden, del primero en empezar al último', () => {
		const tarde = entry({ occurrence_id: 'tarde', start: '2026-12-23T18:00:00.000Z' });
		const temprano = entry({ occurrence_id: 'temprano', start: '2026-12-22T09:00:00.000Z' });
		const medio = entry({ occurrence_id: 'medio', start: '2026-12-23T08:00:00.000Z' });

		const ids = upcomingFromReply(ready(tarde, temprano, medio)).map((e) => e.occurrence_id);

		expect(ids).toEqual(['temprano', 'medio', 'tarde']);
	});

	test('ordenar no modifica la respuesta original', () => {
		const a = entry({ occurrence_id: 'a', start: '2026-12-23T18:00:00.000Z' });
		const b = entry({ occurrence_id: 'b', start: '2026-12-22T09:00:00.000Z' });
		const reply = ready(a, b);

		upcomingFromReply(reply);

		expect(reply.state === 'ready' && reply.entries.map((e) => e.occurrence_id)).toEqual([
			'a',
			'b',
		]);
	});

	test('sin eventos por venir la lista queda vacía', () => {
		expect(upcomingFromReply(ready())).toEqual([]);
	});

	test('sin respuesta todavía, o con una que no está lista, no hay eventos', () => {
		expect(upcomingFromReply(null)).toEqual([]);
		expect(upcomingFromReply(undefined)).toEqual([]);
		expect(upcomingFromReply({ state: 'unavailable' })).toEqual([]);
		expect(upcomingFromReply({ state: 'denied' })).toEqual([]);
		expect(upcomingFromReply({ state: 'failed', detail: 'x' })).toEqual([]);
	});
});

describe('cuándo el widget dice que no está disponible', () => {
	test('mientras no llega la respuesta no se muestra el cartel', () => {
		expect(upcomingUnavailable(null)).toBe(false);
	});

	test('una lista lista, aunque vacía, no es «no disponible»', () => {
		expect(upcomingUnavailable(ready())).toBe(false);
		expect(upcomingUnavailable(ready(entry()))).toBe(false);
	});

	test('sin servicio, sin permiso o con un error sí lo es', () => {
		expect(upcomingUnavailable({ state: 'unavailable' })).toBe(true);
		expect(upcomingUnavailable({ state: 'denied' })).toBe(true);
		expect(upcomingUnavailable({ state: 'failed', detail: 'x' })).toBe(true);
	});
});

describe('cómo se muestra cada evento', () => {
	test('un evento con hora muestra la hora de inicio', () => {
		const time = eventTime(entry(), 'en-US');

		expect(time).not.toBe('');
		expect(time).toContain(':');
	});

	test('un evento de día completo no tiene hora', () => {
		expect(eventTime(entry({ all_day: true }), 'es-AR')).toBe('');
	});

	test('el día sale corto y no vacío', () => {
		const day = eventDay(entry(), 'es-AR');

		expect(day).not.toBe('');
		expect(day).toContain('23');
	});

	test('el calendario de origen se muestra con su nombre', () => {
		expect(calendarLabel(entry({ calendar: 'Trabajo' }))).toBe('Trabajo');
	});

	test('sin nombre de calendario no se muestra nada', () => {
		expect(calendarLabel(entry({ calendar: null }))).toBe('');
	});
});

describe('la ventana de una semana', () => {
	const now = new Date(2026, 11, 21, 10, 15, 0);

	test('arranca en el instante actual, no al principio del día', () => {
		expect(upcomingRange(now).from).toBe(now.toISOString());
	});

	test('por omisión llega una semana hacia adelante', () => {
		const { to } = upcomingRange(now);

		expect(UPCOMING_WINDOW_DAYS).toBe(7);
		expect(to).toBe(new Date(2026, 11, 28, 10, 15, 0).toISOString());
	});

	test('acepta otra cantidad de días', () => {
		expect(upcomingRange(now, 3).to).toBe(new Date(2026, 11, 24, 10, 15, 0).toISOString());
	});

	test('no modifica la fecha que recibe', () => {
		const copy = new Date(now.getTime());
		upcomingRange(now);
		expect(now.getTime()).toBe(copy.getTime());
	});
});

describe('cuántos días faltan', () => {
	const now = new Date(2026, 11, 21, 10, 0, 0);
	const at = (day: number, hour: number) => ({
		start: new Date(2026, 11, day, hour).toISOString(),
	});

	test('un evento de hoy es 0, aunque sea más tarde', () => {
		expect(daysUntil(at(21, 23), now)).toBe(0);
	});

	test('un evento de mañana es 1, aunque sea de madrugada', () => {
		expect(daysUntil(at(22, 0), now)).toBe(1);
	});

	test('un evento dentro de una semana es 7', () => {
		expect(daysUntil(at(28, 9), now)).toBe(7);
	});

	test('un evento que empezó ayer y sigue en curso es negativo', () => {
		expect(daysUntil(at(20, 22), now)).toBe(-1);
	});
});
