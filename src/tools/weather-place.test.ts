import { describe, expect, test } from 'bun:test';
import {
	AUTOMATIC_PLACE,
	PLACE_KEY,
	readChosenPlace,
	samePlace,
	withChosenPlace,
} from '@/tools/weather-place';

/**
 * La ciudad elegida del clima en `vasak.conf` (vasak-desktop#337): se lee
 * tolerante —cualquier valor raro cae en automática— y se escribe sin pisar las
 * unidades ni el resto del archivo.
 */
const cordoba = { name: 'Córdoba, Argentina', latitude: -31.4, longitude: -64.18 };

const configWith = (place: unknown) => ({ weather: { [PLACE_KEY]: place } });

describe('leer la ciudad elegida', () => {
	test('con una ciudad válida, la devuelve', () => {
		expect(readChosenPlace(configWith(cordoba))).toEqual(cordoba);
	});

	test('acepta los extremos del rango de coordenadas', () => {
		const polo = { name: 'Polo', latitude: -90, longitude: 180 };
		expect(readChosenPlace(configWith(polo))).toEqual(polo);
	});

	test('sin configuración, sin sección o sin la clave, la ubicación es automática', () => {
		expect(readChosenPlace(null)).toBeNull();
		expect(readChosenPlace(undefined)).toBeNull();
		expect(readChosenPlace('texto')).toBeNull();
		expect(readChosenPlace({})).toBeNull();
		expect(readChosenPlace({ weather: {} })).toBeNull();
		expect(readChosenPlace({ weather: 'no' })).toBeNull();
		expect(readChosenPlace(configWith('Córdoba'))).toBeNull();
		expect(readChosenPlace(configWith(null))).toBeNull();
	});

	test('con el valor automático de fábrica (nombre vacío), es automática', () => {
		expect(readChosenPlace(configWith(AUTOMATIC_PLACE))).toBeNull();
	});

	test('un nombre que no es una cadena no vacía cae en automática', () => {
		expect(readChosenPlace(configWith({ ...cordoba, name: '' }))).toBeNull();
		expect(readChosenPlace(configWith({ ...cordoba, name: '   ' }))).toBeNull();
		expect(readChosenPlace(configWith({ ...cordoba, name: 42 }))).toBeNull();
		expect(readChosenPlace(configWith({ latitude: -31.4, longitude: -64.18 }))).toBeNull();
	});

	test('coordenadas que no son números finitos caen en automática', () => {
		expect(readChosenPlace(configWith({ ...cordoba, latitude: '-31.4' }))).toBeNull();
		expect(readChosenPlace(configWith({ ...cordoba, longitude: Number.NaN }))).toBeNull();
		expect(
			readChosenPlace(configWith({ ...cordoba, latitude: Number.POSITIVE_INFINITY }))
		).toBeNull();
		expect(readChosenPlace(configWith({ name: 'X', latitude: 1 }))).toBeNull();
	});

	test('coordenadas fuera de rango caen en automática', () => {
		expect(readChosenPlace(configWith({ ...cordoba, latitude: 90.1 }))).toBeNull();
		expect(readChosenPlace(configWith({ ...cordoba, latitude: -91 }))).toBeNull();
		expect(readChosenPlace(configWith({ ...cordoba, longitude: 180.5 }))).toBeNull();
		expect(readChosenPlace(configWith({ ...cordoba, longitude: -181 }))).toBeNull();
	});
});

describe('escribir la ciudad elegida', () => {
	test('mergea la ciudad en la sección weather conservando las unidades', () => {
		const config = { weather: { temperature: 'fahrenheit', wind_speed: 'mph' } };

		const next = withChosenPlace(config, cordoba) as any;

		expect(next.weather).toEqual({
			temperature: 'fahrenheit',
			wind_speed: 'mph',
			place: cordoba,
		});
	});

	test('conserva el resto del archivo y no muta el original', () => {
		const config = { ui: { theme: 'dark' }, weather: { temperature: 'celsius' } };

		const next = withChosenPlace(config, cordoba) as any;

		expect(next.ui).toEqual({ theme: 'dark' });
		expect(config).toEqual({ ui: { theme: 'dark' }, weather: { temperature: 'celsius' } });
	});

	test('crea la sección si no existía, también desde una configuración vacía o nula', () => {
		expect((withChosenPlace({}, cordoba) as any).weather).toEqual({ place: cordoba });
		expect((withChosenPlace(null, cordoba) as any).weather).toEqual({ place: cordoba });
	});

	test('sólo escribe nombre y coordenadas, sin claves de más', () => {
		const next = withChosenPlace({}, { ...cordoba, extra: 'x' } as any) as any;

		expect(Object.keys(next.weather.place).sort()).toEqual(['latitude', 'longitude', 'name']);
	});

	test('con null vuelve a automática: escribe el valor de fábrica y deja las unidades', () => {
		const config = { weather: { temperature: 'fahrenheit', place: cordoba } };

		const next = withChosenPlace(config, null) as any;

		expect(next.weather.place).toEqual({ name: '', latitude: 0, longitude: 0 });
		expect(next.weather.temperature).toBe('fahrenheit');
		expect(readChosenPlace(next)).toBeNull();
	});

	test('lo que se escribe se lee de vuelta', () => {
		expect(readChosenPlace(withChosenPlace({}, cordoba))).toEqual(cordoba);
	});
});

describe('comparar dos elecciones', () => {
	test('dos automáticas son la misma; una automática y una ciudad no', () => {
		expect(samePlace(null, null)).toBe(true);
		expect(samePlace(null, cordoba)).toBe(false);
		expect(samePlace(cordoba, null)).toBe(false);
	});

	test('la misma ciudad es la misma; cambiar nombre o coordenadas, no', () => {
		expect(samePlace(cordoba, { ...cordoba })).toBe(true);
		expect(samePlace(cordoba, { ...cordoba, name: 'Otra' })).toBe(false);
		expect(samePlace(cordoba, { ...cordoba, latitude: -31.5 })).toBe(false);
		expect(samePlace(cordoba, { ...cordoba, longitude: -64.2 })).toBe(false);
	});
});
