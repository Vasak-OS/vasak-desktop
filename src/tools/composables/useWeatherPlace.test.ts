import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { createPinia, setActivePinia } from 'pinia';
import { useWeatherPlace } from '@/tools/composables/useWeatherPlace';

/**
 * Buscar y elegir la ciudad del clima (vasak-desktop#337). Se prueba con un
 * `__TAURI_INTERNALS__` de mentira que captura lo que se escribe
 * (`write_config`), un `fetch` de mentira para el geocodificador y un pinia
 * nuevo por prueba.
 */
let writes: Record<string, any>[] = [];
let storedConfig = '{}';
let failWrite = false;
const requested: string[] = [];
let respond: (url: string) => Promise<Response> = async () => new Response('{}');
const realFetch = globalThis.fetch;

beforeAll(() => {
	(globalThis as any).__TAURI_INTERNALS__ = {
		metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
		transformCallback: () => 0,
		invoke: async (cmd: string, args: any) => {
			if (cmd === 'plugin:config-manager|read_config') return storedConfig;
			if (cmd === 'plugin:config-manager|write_config') {
				if (failWrite) throw new Error('disco lleno');
				writes.push(JSON.parse(args.payload));
				return null;
			}
			if (cmd.startsWith('plugin:i18n')) return cmd.endsWith('get_locale') ? 'es' : {};
			return '';
		},
	};
	globalThis.fetch = (async (input: string) => {
		requested.push(String(input));
		return respond(String(input));
	}) as typeof fetch;
});

afterAll(() => {
	delete (globalThis as any).__TAURI_INTERNALS__;
	globalThis.fetch = realFetch;
});

beforeEach(() => {
	setActivePinia(createPinia());
	writes = [];
	storedConfig = '{}';
	failWrite = false;
	requested.length = 0;
	respond = async () => new Response('{}');
});

const cordobaResponse = {
	results: [
		{
			id: 3860259,
			name: 'Córdoba',
			latitude: -31.4,
			longitude: -64.18,
			admin1: 'Córdoba',
			country: 'Argentina',
		},
		{ id: 2519581, name: 'Córdoba', latitude: 37.88, longitude: -4.77, country: 'España' },
	],
};

describe('buscar una ciudad', () => {
	test('pide al geocodificador el nombre en el idioma de la interfaz y deja los resultados', async () => {
		respond = async () => new Response(JSON.stringify(cordobaResponse));
		const { search, results, searching, searchFailed } = useWeatherPlace();

		await search('  Córdoba ');

		expect(requested).toHaveLength(1);
		const url = new URL(requested[0] as string);
		expect(url.origin).toBe('https://geocoding-api.open-meteo.com');
		expect(url.pathname).toBe('/v1/search');
		expect(url.searchParams.get('name')).toBe('Córdoba');
		expect(url.searchParams.get('count')).toBe('8');
		expect(url.searchParams.get('format')).toBe('json');
		const language = Intl.DateTimeFormat().resolvedOptions().locale.split('-')[0];
		expect(url.searchParams.get('language')).toBe(language);

		expect(results.value.map((place) => place.label)).toEqual([
			'Córdoba, Córdoba, Argentina',
			'Córdoba, España',
		]);
		expect(searching.value).toBe(false);
		expect(searchFailed.value).toBe(false);
	});

	test('usa el texto de `query` si no se le pasa uno', async () => {
		respond = async () => new Response(JSON.stringify(cordobaResponse));
		const { search, query, results } = useWeatherPlace();
		query.value = 'Rosario';

		await search();

		expect(new URL(requested[0] as string).searchParams.get('name')).toBe('Rosario');
		expect(results.value).toHaveLength(2);
	});

	test('en vacío no pide nada y limpia la lista', async () => {
		respond = async () => new Response(JSON.stringify(cordobaResponse));
		const { search, results } = useWeatherPlace();
		await search('Córdoba');
		requested.length = 0;

		await search('   ');

		expect(requested).toEqual([]);
		expect(results.value).toEqual([]);
	});

	test('si el servicio falla, marca la falla y no deja resultados', async () => {
		respond = async () => new Response('no', { status: 503 });
		const { search, results, searchFailed, searching } = useWeatherPlace();

		await search('Córdoba');

		expect(searchFailed.value).toBe(true);
		expect(results.value).toEqual([]);
		expect(searching.value).toBe(false);
	});

	test('si no hay red, marca la falla; la búsqueda siguiente la borra', async () => {
		respond = async () => {
			throw new Error('sin red');
		};
		const { search, results, searchFailed } = useWeatherPlace();
		await search('Córdoba');
		expect(searchFailed.value).toBe(true);

		respond = async () => new Response(JSON.stringify(cordobaResponse));
		await search('Córdoba');

		expect(searchFailed.value).toBe(false);
		expect(results.value).toHaveLength(2);
	});

	test('una respuesta lenta de una búsqueda vieja no pisa a la posterior', async () => {
		let finishOld: (response: Response) => void = () => {};
		const old = new Promise<Response>((done) => {
			finishOld = done;
		});
		respond = async (url) =>
			new URL(url).searchParams.get('name') === 'Cor'
				? old
				: new Response(
						JSON.stringify({
							results: [{ id: 9, name: 'Rosario', latitude: -32.9, longitude: -60.6 }],
						})
					);
		const { search, results, searching } = useWeatherPlace();

		const first = search('Cor');
		await search('Rosario');
		finishOld(new Response(JSON.stringify(cordobaResponse)));
		await first;

		expect(results.value.map((place) => place.name)).toEqual(['Rosario']);
		expect(searching.value).toBe(false);
	});
});

describe('elegir la ciudad', () => {
	test('persiste weather.place con la etiqueta y las coordenadas, preservando las unidades', async () => {
		storedConfig = JSON.stringify({
			ui: { theme: 'dark' },
			weather: { temperature: 'fahrenheit', wind_speed: 'mph' },
		});
		respond = async () => new Response(JSON.stringify(cordobaResponse));
		const { search, choose, results, query } = useWeatherPlace();
		query.value = 'Córdoba';
		await search();

		await choose(results.value[0] as any);

		expect(writes).toHaveLength(1);
		expect(writes[0]?.weather).toEqual({
			temperature: 'fahrenheit',
			wind_speed: 'mph',
			place: { name: 'Córdoba, Córdoba, Argentina', latitude: -31.4, longitude: -64.18 },
		});
		expect(writes[0]?.ui).toEqual({ theme: 'dark' });
		expect(query.value).toBe('');
		expect(results.value).toEqual([]);
	});

	test('sin configuración previa, escribe sólo la sección weather con la ciudad', async () => {
		const { choose } = useWeatherPlace();

		await choose({
			id: '1',
			name: 'Lima',
			latitude: -12.05,
			longitude: -77.04,
			label: 'Lima, Perú',
		});

		expect(writes).toHaveLength(1);
		expect(writes[0]?.weather).toEqual({
			place: { name: 'Lima, Perú', latitude: -12.05, longitude: -77.04 },
		});
	});
});

describe('volver a la ubicación automática', () => {
	test('escribe el lugar automático y conserva las unidades', async () => {
		storedConfig = JSON.stringify({
			weather: {
				temperature: 'fahrenheit',
				place: { name: 'Lima, Perú', latitude: -12.05, longitude: -77.04 },
			},
		});
		const { useAutomatic } = useWeatherPlace();

		await useAutomatic();

		expect(writes).toHaveLength(1);
		expect(writes[0]?.weather).toEqual({
			temperature: 'fahrenheit',
			place: { name: '', latitude: 0, longitude: 0 },
		});
	});
});

describe('si no se puede guardar la configuración', () => {
	test('elegir una ciudad no lanza y deja el buscador como estaba', async () => {
		respond = async () => new Response(JSON.stringify(cordobaResponse));
		const { search, choose, results, query } = useWeatherPlace();
		query.value = 'Córdoba';
		await search();
		failWrite = true;

		await expect(choose(results.value[0] as any)).resolves.toBeUndefined();

		expect(writes).toEqual([]);
		expect(query.value).toBe('Córdoba');
		expect(results.value).toHaveLength(2);
	});

	test('volver a automática no lanza si falla el guardado', async () => {
		failWrite = true;
		const { useAutomatic, query } = useWeatherPlace();
		query.value = 'algo';

		await expect(useAutomatic()).resolves.toBeUndefined();

		expect(writes).toEqual([]);
		expect(query.value).toBe('algo');
	});
});
