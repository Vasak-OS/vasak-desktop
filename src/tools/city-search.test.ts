import { describe, expect, test } from 'bun:test';
import {
	citySearchUrl,
	DEFAULT_SEARCH_COUNT,
	GEOCODING_SEARCH,
	parseCityResults,
} from '@/tools/city-search';

/**
 * Buscar una ciudad (vasak-desktop#337): cómo se arma la dirección del
 * geocodificador y cómo se lee su respuesta. Puro: sin red.
 */
describe('la dirección de la búsqueda de ciudades', () => {
	test('usa el geocodificador de Open-Meteo con los valores por omisión', () => {
		const url = new URL(citySearchUrl('Córdoba'));

		expect(`${url.origin}${url.pathname}`).toBe(GEOCODING_SEARCH);
		expect(url.searchParams.get('name')).toBe('Córdoba');
		expect(url.searchParams.get('count')).toBe(String(DEFAULT_SEARCH_COUNT));
		expect(DEFAULT_SEARCH_COUNT).toBe(8);
		expect(url.searchParams.get('language')).toBe('en');
		expect(url.searchParams.get('format')).toBe('json');
	});

	test('recorta el nombre y lo codifica', () => {
		const url = citySearchUrl('  San Carlos de Bariloche & co  ');

		expect(url).toContain('name=San%20Carlos%20de%20Bariloche%20%26%20co&');
		expect(new URL(url).searchParams.get('name')).toBe('San Carlos de Bariloche & co');
	});

	test('respeta la cantidad y el idioma pedidos', () => {
		const url = new URL(citySearchUrl('Lima', { count: 1, language: 'es' }));

		expect(url.searchParams.get('count')).toBe('1');
		expect(url.searchParams.get('language')).toBe('es');
	});
});

describe('la lectura de los resultados de la búsqueda', () => {
	test('sin `results`, o con algo que no es una lista, no hay lugares', () => {
		expect(parseCityResults(null)).toEqual([]);
		expect(parseCityResults(undefined)).toEqual([]);
		expect(parseCityResults('texto')).toEqual([]);
		expect(parseCityResults({})).toEqual([]);
		expect(parseCityResults({ results: 'no' })).toEqual([]);
		expect(parseCityResults({ results: { 0: {} } })).toEqual([]);
	});

	test('arma el lugar con región y país en la etiqueta', () => {
		const [place] = parseCityResults({
			results: [
				{
					id: 3860259,
					name: 'Córdoba',
					latitude: -31.4,
					longitude: -64.18,
					admin1: 'Córdoba',
					country: 'Argentina',
				},
			],
		});

		expect(place).toEqual({
			id: '3860259',
			name: 'Córdoba',
			latitude: -31.4,
			longitude: -64.18,
			admin1: 'Córdoba',
			country: 'Argentina',
			label: 'Córdoba, Córdoba, Argentina',
		});
	});

	test('sin región ni país, la etiqueta es sólo el nombre', () => {
		const [place] = parseCityResults({
			results: [{ id: 1, name: 'Aldea', latitude: 1, longitude: 2 }],
		});

		expect(place?.label).toBe('Aldea');
		expect(place?.admin1).toBeUndefined();
		expect(place?.country).toBeUndefined();
	});

	test('con sólo país, la etiqueta junta nombre y país', () => {
		const [place] = parseCityResults({
			results: [{ id: 1, name: 'Mónaco', latitude: 43.7, longitude: 7.4, country: 'Mónaco' }],
		});

		expect(place?.label).toBe('Mónaco, Mónaco');
	});

	test('sin id del servicio, el id son las coordenadas', () => {
		const [place] = parseCityResults({
			results: [{ name: 'Sin id', latitude: -10.5, longitude: 20.25 }],
		});

		expect(place?.id).toBe('-10.5,20.25');
	});

	test('un id que no es texto ni número (objeto, booleano) se ignora y el id son las coordenadas', () => {
		const places = parseCityResults({
			results: [
				{ id: { raro: true }, name: 'Objeto', latitude: 1.5, longitude: 2.5 },
				{ id: true, name: 'Booleano', latitude: -3, longitude: 4 },
				{ id: 'abc', name: 'Texto', latitude: 5, longitude: 6 },
			],
		});

		expect(places.map((place) => place.id)).toEqual(['1.5,2.5', '-3,4', 'abc']);
		expect(places.some((place) => place.id.includes('[object'))).toBe(false);
	});

	test('descarta las entradas sin nombre o sin coordenadas finitas, y conserva las buenas', () => {
		const places = parseCityResults({
			results: [
				{ id: 1, name: 'Buena', latitude: 1, longitude: 2 },
				{ id: 2, latitude: 1, longitude: 2 },
				{ id: 3, name: '', latitude: 1, longitude: 2 },
				{ id: 4, name: '   ', latitude: 1, longitude: 2 },
				{ id: 5, name: 'Sin latitud', longitude: 2 },
				{ id: 6, name: 'Sin longitud', latitude: 1 },
				{ id: 7, name: 'Texto', latitude: '1', longitude: '2' },
				{ id: 8, name: 'Infinita', latitude: Number.POSITIVE_INFINITY, longitude: 2 },
				{ id: 9, name: 'NaN', latitude: 1, longitude: Number.NaN },
				null,
				'basura',
				{ id: 10, name: 'Otra buena', latitude: -3, longitude: 4 },
			],
		});

		expect(places.map((place) => place.name)).toEqual(['Buena', 'Otra buena']);
	});
});
