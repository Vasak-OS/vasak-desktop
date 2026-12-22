import { describe, expect, test } from 'bun:test';
import { METRIC_UNITS, readWeatherUnits, sameWeatherUnits } from '@/tools/weather-units';

/**
 * Las unidades del clima en `vasak.conf` (vasak-desktop#340).
 *
 * El lector es tolerante clave por clave: un archivo viejo, a medio migrar o con
 * una errata no deja al clima sin unidad.
 */
describe('leer las unidades del clima de la configuración', () => {
	test('sin configuración, o sin la sección, son las métricas', () => {
		expect(readWeatherUnits(null)).toEqual(METRIC_UNITS);
		expect(readWeatherUnits(undefined)).toEqual(METRIC_UNITS);
		expect(readWeatherUnits({})).toEqual(METRIC_UNITS);
		expect(readWeatherUnits({ otra: { temperature: 'fahrenheit' } })).toEqual(METRIC_UNITS);
		expect(readWeatherUnits('fahrenheit')).toEqual(METRIC_UNITS);
	});

	test('las métricas son celsius y km/h', () => {
		expect(METRIC_UNITS).toEqual({ temperature: 'celsius', wind_speed: 'kmh' });
	});

	test('respeta lo que la persona eligió', () => {
		const config = { weather: { temperature: 'fahrenheit', wind_speed: 'mph' } };
		expect(readWeatherUnits(config)).toEqual({ temperature: 'fahrenheit', wind_speed: 'mph' });
	});

	test('con una sola clave escrita, cae en métrico sólo donde falta', () => {
		expect(readWeatherUnits({ weather: { temperature: 'fahrenheit' } })).toEqual({
			temperature: 'fahrenheit',
			wind_speed: 'kmh',
		});
		expect(readWeatherUnits({ weather: { wind_speed: 'mph' } })).toEqual({
			temperature: 'celsius',
			wind_speed: 'mph',
		});
	});

	test('un valor que no es una unidad conocida vale el métrico de esa clave', () => {
		expect(readWeatherUnits({ weather: { temperature: 'x', wind_speed: 3 } })).toEqual(
			METRIC_UNITS
		);
		expect(readWeatherUnits({ weather: { temperature: 'kelvin', wind_speed: 'mph' } })).toEqual({
			temperature: 'celsius',
			wind_speed: 'mph',
		});
		expect(readWeatherUnits({ weather: { temperature: 'fahrenheit', wind_speed: null } })).toEqual({
			temperature: 'fahrenheit',
			wind_speed: 'kmh',
		});
	});

	test('una sección que no es un objeto se ignora', () => {
		expect(readWeatherUnits({ weather: 'fahrenheit' })).toEqual(METRIC_UNITS);
		expect(readWeatherUnits({ weather: null })).toEqual(METRIC_UNITS);
	});

	test('las claves de más en la sección no se cuelan en el resultado', () => {
		const units = readWeatherUnits({
			weather: { temperature: 'fahrenheit', wind_speed: 'mph', pressure: 'hpa' },
		});
		expect(units).toEqual({ temperature: 'fahrenheit', wind_speed: 'mph' });
		expect(Object.keys(units).sort()).toEqual(['temperature', 'wind_speed']);
	});
});

describe('comparar unidades del clima', () => {
	const base = { temperature: 'celsius', wind_speed: 'kmh' } as const;

	test('dos iguales son la misma', () => {
		expect(sameWeatherUnits(base, { ...base })).toBe(true);
	});

	test('si cambia la temperatura, no son la misma', () => {
		expect(sameWeatherUnits(base, { ...base, temperature: 'fahrenheit' })).toBe(false);
	});

	test('si cambia el viento, no son la misma', () => {
		expect(sameWeatherUnits(base, { ...base, wind_speed: 'mph' })).toBe(false);
	});
});
