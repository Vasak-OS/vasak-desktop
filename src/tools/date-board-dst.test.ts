/**
 * El resaltado de «ahora» cuando la máquina está en su salto de horario de
 * verano (vasak-desktop#357, revisión).
 *
 * La máquina está en Nueva York, que el 8 de marzo de 2026 salta de las 02:00 a
 * las 03:00: la hora de pared 02:xx no existe ahí. Si «ahora» o las horas del
 * pronóstico se armaran en la zona de la máquina, las de las 02:00 y las 03:00
 * del lugar colapsarían en un mismo instante y el arco y la lluvia por hora
 * quedarían corridos.
 */

process.env.TZ = 'America/New_York';

import { describe, expect, test } from 'bun:test';
import { dayWeather, type ForecastData, placeNow, upcomingHours } from '@/tools/date-board';
import { hourLabel } from '../../tests/support/hour-label';

/** Un pronóstico en la pared de Tokio (+9 h) con una hora distinta por entrada. */
const tokyo = (): ForecastData => {
	const time = [0, 1, 2, 3, 4, 5].map((h) => `2026-03-08T${String(h).padStart(2, '0')}:00`);
	return {
		utc_offset_seconds: 32400,
		current: { temperature_2m: 99, is_day: 0, weather_code: 0 },
		hourly: {
			time,
			temperature_2m: [10, 11, 12, 13, 14, 15],
			weather_code: [0, 0, 0, 0, 0, 0],
			is_day: [0, 0, 0, 0, 0, 0],
			precipitation_probability: [0, 10, 20, 30, 40, 50],
		},
		daily: { time: ['2026-03-08'], temperature_2m_max: [15], temperature_2m_min: [10] },
	};
};

describe('el arco con la máquina en el salto de horario de verano', () => {
	test('a las 02:30 del lugar, hora que no existe en la máquina, el arco arranca en la entrada de las 02:00', () => {
		const weather = tokyo();
		const now = placeNow(weather, new Date('2026-03-07T17:30:00Z'));
		const { hours, current } = upcomingHours(weather, now);

		// La hora en curso es la de las 02:00 (índice 2 del pronóstico → primera del arco).
		expect(current).toBe(0);
		expect(hours.map((hour) => hour.temperature)).toEqual([12, 13, 14, 15]);
	});

	test('a las 03:30 del lugar la hora en curso es la de las 03:00, no la de las 02:00', () => {
		const weather = tokyo();
		const now = placeNow(weather, new Date('2026-03-07T18:30:00Z'));
		const { hours, current } = upcomingHours(weather, now);

		expect(current).toBe(0);
		expect(hours[0]?.temperature).toBe(13);
	});

	test('la lluvia de hoy es la de la hora en curso del lugar', () => {
		const weather = tokyo();

		const at0230 = dayWeather(
			weather,
			'2026-03-08',
			placeNow(weather, new Date('2026-03-07T17:30:00Z'))
		);
		const at0330 = dayWeather(
			weather,
			'2026-03-08',
			placeNow(weather, new Date('2026-03-07T18:30:00Z'))
		);

		expect(at0230?.rain).toBe(20);
		expect(at0330?.rain).toBe(30);
	});

	test('las etiquetas del arco salen en la hora del lugar, sin correrse por el salto de la máquina (#371)', () => {
		const weather = tokyo();
		const now = placeNow(weather, new Date('2026-03-07T17:30:00Z'));
		const { hours, utcOffsetSeconds } = upcomingHours(weather, now);

		expect(utcOffsetSeconds).toBe(32400);
		expect(hours.map((hour) => hourLabel(hour.time, utcOffsetSeconds))).toEqual([
			'02:00',
			'03:00',
			'04:00',
			'05:00',
		]);
		// Las 02:00 y las 03:00 del lugar son dos instantes distintos, a una hora.
		expect(hours[1]?.time.getTime() - (hours[0]?.time.getTime() ?? 0)).toBe(3_600_000);
		expect(hours[0]?.time.toISOString()).toBe('2026-03-07T17:00:00.000Z');
	});
});
