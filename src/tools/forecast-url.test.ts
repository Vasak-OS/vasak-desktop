import { describe, expect, test } from 'bun:test';
import {
	AIR_QUALITY_FIELDS,
	airQualityUrl,
	FORECAST_FIELDS,
	forecastUrl,
} from '@/tools/forecast-url';

/**
 * El pedido del clima, compartido por el widget, el panel, el menú y el
 * tablero de fecha (vasak-desktop#130).
 *
 * Es un solo pedido al mismo servicio: lo que suma el tablero —las horas, el
 * viento, la humedad, la sensación— va en la misma dirección, sin un tercero
 * nuevo que la política de contenido tendría que permitir.
 */
describe('el pedido del pronóstico', () => {
	const url = new URL(forecastUrl({ lat: -34.6, lon: -58.38 }));

	test('va a api.open-meteo.com, con el lugar y la zona del lugar', () => {
		expect(url.origin).toBe('https://api.open-meteo.com');
		expect(url.searchParams.get('latitude')).toBe('-34.6');
		expect(url.searchParams.get('longitude')).toBe('-58.38');
		expect(url.searchParams.get('timezone')).toBe('auto');
	});

	test('sigue trayendo lo que ya usaban el widget, el panel y el menú', () => {
		expect(url.searchParams.get('current')?.split(',')).toEqual(
			expect.arrayContaining(['temperature_2m', 'is_day', 'weather_code'])
		);
		expect(url.searchParams.get('daily')?.split(',')).toEqual(
			expect.arrayContaining(['weather_code', 'temperature_2m_max', 'temperature_2m_min'])
		);
	});

	test('y suma lo del tablero: las horas y los datos de los anillos', () => {
		expect(url.searchParams.get('hourly')?.split(',')).toEqual([...FORECAST_FIELDS.hourly]);
		expect(url.searchParams.get('current')?.split(',')).toEqual(
			expect.arrayContaining(['relative_humidity_2m', 'apparent_temperature', 'wind_speed_10m'])
		);
		expect(FORECAST_FIELDS.hourly).toContain('precipitation_probability');
	});
});

/**
 * Las unidades elegidas en Ajustes (vasak-desktop#340) viajan en el pedido: es
 * Open-Meteo quien devuelve el pronóstico ya en °C/°F y km/h / mph.
 */
describe('las unidades en el pedido del pronóstico', () => {
	const place = { lat: -34.6, lon: -58.38 };

	test('por omisión pide el sistema métrico', () => {
		const query = new URL(forecastUrl(place)).searchParams;
		expect(query.get('temperature_unit')).toBe('celsius');
		expect(query.get('wind_speed_unit')).toBe('kmh');
	});

	test('con fahrenheit y mph, pide esas unidades', () => {
		const query = new URL(forecastUrl(place, { temperature: 'fahrenheit', wind_speed: 'mph' }))
			.searchParams;
		expect(query.get('temperature_unit')).toBe('fahrenheit');
		expect(query.get('wind_speed_unit')).toBe('mph');
	});

	test('cada unidad se pide por separado', () => {
		const mixed = new URL(forecastUrl(place, { temperature: 'fahrenheit', wind_speed: 'kmh' }))
			.searchParams;
		expect(mixed.get('temperature_unit')).toBe('fahrenheit');
		expect(mixed.get('wind_speed_unit')).toBe('kmh');
	});

	test('el resto del pedido no cambia con las unidades', () => {
		const metric = new URL(forecastUrl(place)).searchParams;
		const imperial = new URL(forecastUrl(place, { temperature: 'fahrenheit', wind_speed: 'mph' }))
			.searchParams;
		for (const key of ['latitude', 'longitude', 'current', 'hourly', 'daily', 'timezone']) {
			expect(imperial.get(key)).toBe(metric.get(key));
		}
	});
});

/** Las métricas extra del widget (vasak-desktop#339). */
describe('las métricas extra en el pedido del pronóstico', () => {
	const query = new URL(forecastUrl({ lat: -34.6, lon: -58.38 })).searchParams;
	const asked = (key: string) => query.get(key)?.split(',') ?? [];

	test('lo de ahora suma el índice UV, la presión, las ráfagas y la precipitación', () => {
		expect(asked('current')).toEqual(
			expect.arrayContaining(['uv_index', 'surface_pressure', 'wind_gusts_10m', 'precipitation'])
		);
	});

	test('las horas suman la visibilidad y las mismas métricas', () => {
		expect(asked('hourly')).toEqual(
			expect.arrayContaining([
				'visibility',
				'uv_index',
				'surface_pressure',
				'wind_gusts_10m',
				'precipitation',
			])
		);
	});

	test('el resumen diario suma el amanecer, el atardecer, la lluvia en mm, el UV y las ráfagas máximos', () => {
		expect(asked('daily')).toEqual(
			expect.arrayContaining([
				'sunrise',
				'sunset',
				'precipitation_sum',
				'uv_index_max',
				'wind_gusts_10m_max',
			])
		);
	});

	test('lo que pide la dirección es lo que declara FORECAST_FIELDS', () => {
		expect(asked('current')).toEqual([...FORECAST_FIELDS.current]);
		expect(asked('daily')).toEqual([...FORECAST_FIELDS.daily]);
	});
});

describe('el pedido de la calidad del aire', () => {
	const url = new URL(airQualityUrl({ lat: -34.6, lon: -58.38 }));

	test('va a la API de calidad del aire de Open-Meteo, con el lugar y la zona del lugar', () => {
		expect(url.origin).toBe('https://air-quality-api.open-meteo.com');
		expect(url.pathname).toBe('/v1/air-quality');
		expect(url.searchParams.get('latitude')).toBe('-34.6');
		expect(url.searchParams.get('longitude')).toBe('-58.38');
		expect(url.searchParams.get('timezone')).toBe('auto');
	});

	test('pide el índice europeo y el PM2.5 de ahora', () => {
		expect(url.searchParams.get('current')).toBe('european_aqi,pm2_5');
		expect([...AIR_QUALITY_FIELDS.current]).toEqual(['european_aqi', 'pm2_5']);
	});
});
