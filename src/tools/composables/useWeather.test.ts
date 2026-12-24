/**
 * El clima compartido de todo el escritorio: lo usan el widget, el panel, el
 * menú y el tablero de fecha (vasak-desktop#130).
 *
 * Se prueba el módulo de verdad, con un `__TAURI_INTERNALS__` de mentira —el
 * cache de Rust contesta lo que la prueba decide— y un `fetch` de mentira. El
 * estado es del módulo y arranca una sola vez, así que las pruebas van en
 * orden: primero lo guardado, después un pedido que sale bien y uno que falla.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { airQualityUrl, forecastUrl } from '@/tools/forecast-url';
import type { WeatherUnits } from '@/tools/weather-units';

type Handler = (args: Record<string, unknown>) => unknown;

const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
const handlers: Record<string, Handler> = {};
const requested: string[] = [];
/** Los pedidos a la API de calidad del aire (vasak-desktop#339), aparte de `requested`. */
const airRequested: string[] = [];
/** Qué contesta la calidad del aire; por omisión un error, que no altera lo guardado. */
const airQuality = { current: { time: '2026-03-22T12:00', european_aqi: 42, pm2_5: 8.4 } };
let respondAir: () => Promise<Response> = async () => new Response('no', { status: 503 });
/** Los escuchas de eventos que el módulo registró, por nombre de evento. */
const listeners: Record<string, Array<(event: { payload?: unknown }) => unknown>> = {};
const callbacks = new Map<number, (event: { payload?: unknown }) => unknown>();
let nextCallback = 1;
let respond: (url: string) => Promise<Response> = async () => new Response('{}');

const saved = {
	current: { temperature_2m: 10.6, is_day: 0, weather_code: 0 },
	daily: {
		time: ['2026-03-22', '2026-03-23', '2026-03-24'],
		temperature_2m_max: [12, 15, 14],
		temperature_2m_min: [3, 8, 6],
		weather_code: [0, 61, 3],
	},
};

const realFetch = globalThis.fetch;
let useWeather: typeof import('@/tools/composables/useWeather').useWeather;
let weather: ReturnType<typeof useWeather>;

/** Espera a que se terminen de encadenar las promesas del módulo. */
const settle = () => new Promise((done) => setTimeout(done, 20));

/**
 * El `window` que había antes, para devolverlo al terminar: con el DOM del
 * `preload` (`tests/support/dom.ts`) es el de happy-dom, y borrarlo deja sin
 * `window` a las pruebas que montan componentes después.
 */
const previousWindow = (globalThis as any).window;

beforeAll(async () => {
	(globalThis as any).window = {
		__TAURI_INTERNALS__: {
			transformCallback: (callback: (event: { payload?: unknown }) => unknown) => {
				const id = nextCallback++;
				callbacks.set(id, callback);
				return id;
			},
			invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
				calls.push({ cmd, args });
				if (cmd === 'plugin:event|listen') {
					const name = String(args.event);
					const callback = callbacks.get(args.handler as number);
					if (callback) {
						listeners[name] = [...(listeners[name] ?? []), callback];
					}
				}
				return handlers[cmd]?.(args) ?? null;
			},
		},
	};
	globalThis.fetch = (async (input: string) => {
		// La calidad del aire es un pedido secundario y paralelo: se registra aparte
		// para que las aserciones del pronóstico (orden, cantidad) sigan siendo las
		// del pedido principal.
		if (new URL(String(input)).hostname === 'air-quality-api.open-meteo.com') {
			airRequested.push(String(input));
			return respondAir();
		}
		requested.push(String(input));
		return respond(String(input));
	}) as typeof fetch;
	handlers.weather_cached = () => ({ datos: saved, edad_segundos: 10, vencido: false });
	handlers.weather_claim = () => false;

	({ useWeather } = await import('@/tools/composables/useWeather'));
	weather = useWeather();
	await settle();
});

afterAll(() => {
	(globalThis as any).window = previousWindow;
	globalThis.fetch = realFetch;
});

describe('el clima compartido', () => {
	test('arranca con lo guardado del lado de Rust y, si no le toca, no pide nada', () => {
		expect(calls.map((call) => call.cmd)).toEqual(
			expect.arrayContaining(['weather_cached', 'weather_claim'])
		);
		expect(requested).toEqual([]);
		expect(weather.current.value?.temperature_2m).toBe(10.6);
		expect(weather.dayOrNight.value).toBe('night');
		expect(weather.failed.value).toBe(false);
		expect(weather.loading.value).toBe(false);
	});

	test('el pronóstico de mañana en adelante viene aplanado', () => {
		expect(weather.upcoming.value).toEqual([
			{ date: '2026-03-23', min: 8, max: 15, code: 61 },
			{ date: '2026-03-24', min: 6, max: 14, code: 3 },
		]);
	});

	test('si le toca, pide el pronóstico con el pedido compartido y lo guarda para las demás ventanas', async () => {
		const fresh = { ...saved, current: { temperature_2m: 18, is_day: 1, weather_code: 2 } };
		handlers.weather_claim = () => true;
		handlers.weather_place = () => ({ lat: -34.6, lon: -58.38 });
		respond = async () => new Response(JSON.stringify(fresh));

		await weather.refresh();

		expect(requested).toEqual([forecastUrl({ lat: -34.6, lon: -58.38 })]);
		expect(weather.current.value?.temperature_2m).toBe(18);
		expect(weather.dayOrNight.value).toBe('day');
		const store = calls.find((call) => call.cmd === 'weather_store');
		expect(store?.args).toEqual({ datos: fresh, lugar: { lat: -34.6, lon: -58.38 } });
	});

	test('sin coordenadas guardadas, las deduce de la zona horaria con el mismo proveedor', async () => {
		handlers.weather_place = () => null;
		requested.length = 0;
		respond = async (url) =>
			new URL(url).hostname === 'geocoding-api.open-meteo.com'
				? new Response(JSON.stringify({ results: [{ latitude: 1, longitude: 2 }] }))
				: new Response(JSON.stringify(saved));

		await weather.refresh();

		expect(new URL(requested[0] as string).origin).toBe('https://geocoding-api.open-meteo.com');
		expect(requested[1]).toBe(forecastUrl({ lat: 1, lon: 2 }));
	});

	test('si el pedido falla devuelve el turno, y con algo ya mostrado no dice que falló', async () => {
		handlers.weather_place = () => ({ lat: 1, lon: 2 });
		respond = async () => new Response('no', { status: 503 });
		const before = calls.length;

		await weather.refresh();

		expect(calls.slice(before).map((call) => call.cmd)).toContain('weather_release');
		expect(weather.failed.value).toBe(false);
		expect(weather.current.value).not.toBeNull();
	});

	test('sin puente con Rust no pide nada: sería un pedido por ventana', async () => {
		handlers.weather_claim = () => {
			throw new Error('sin puente');
		};
		requested.length = 0;

		await weather.refresh();

		expect(requested).toEqual([]);
	});
});

/**
 * Las unidades de vasak-desktop#340: se leen de `vasak.conf` por el
 * config-manager y se le piden a Open-Meteo.
 */
describe('las unidades del clima', () => {
	const place = { lat: -34.6, lon: -58.38 };
	const imperial = { temperature: 'fahrenheit', wind_speed: 'mph' } as const;
	const readConfig = 'plugin:config-manager|read_config';

	const setUnits = (weather: Record<string, unknown>) => {
		handlers[readConfig] = () => JSON.stringify({ weather });
	};

	test('pide el pronóstico en la unidad configurada', async () => {
		setUnits(imperial);
		handlers.weather_claim = () => true;
		handlers.weather_place = () => place;
		respond = async () => new Response(JSON.stringify(saved));
		requested.length = 0;
		await weather.refresh();

		expect(requested).toEqual([forecastUrl(place, imperial)]);
		const query = new URL(requested[0] as string).searchParams;
		expect(query.get('temperature_unit')).toBe('fahrenheit');
		expect(query.get('wind_speed_unit')).toBe('mph');
	});

	test('sin la sección en la configuración, pide el sistema métrico', async () => {
		handlers[readConfig] = () => JSON.stringify({});
		requested.length = 0;

		await weather.refresh();

		const query = new URL(requested[0] as string).searchParams;
		expect(query.get('temperature_unit')).toBe('celsius');
		expect(query.get('wind_speed_unit')).toBe('kmh');
	});

	test('si no se puede leer la configuración, no pide, suelta el turno y conserva lo mostrado', async () => {
		handlers[readConfig] = () => {
			throw new Error('sin config-manager');
		};
		requested.length = 0;
		const shown = weather.current.value;
		const mark = calls.length;

		await weather.refresh();

		expect(requested).toEqual([]);
		expect(calls.slice(mark).map((call) => call.cmd)).toContain('weather_release');
		expect(weather.current.value).toBe(shown);
	});

	test('al cambiar la unidad vence lo guardado y vuelve a pedir; un cambio ajeno no toca la red', async () => {
		// Base: la última unidad usada es la métrica (el pedido anterior).
		const configChanged = () => Promise.all((listeners['config-changed'] ?? []).map((l) => l({})));
		expect(listeners['config-changed']?.length).toBeGreaterThan(0);

		// Un cambio de tema: la unidad sigue igual, no hay invalidación ni pedido.
		handlers[readConfig] = () => JSON.stringify({ ui: { theme: 'dark' } });
		requested.length = 0;
		const before = calls.length;
		await configChanged();
		await settle();
		expect(requested).toEqual([]);
		expect(calls.slice(before).map((call) => call.cmd)).not.toContain('weather_invalidate');

		// Un cambio de unidad: se vence el cache y se pide en la unidad nueva.
		setUnits(imperial);
		handlers.weather_claim = () => true;
		const mark = calls.length;
		await configChanged();
		await settle();
		expect(calls.slice(mark).map((call) => call.cmd)).toContain('weather_invalidate');
		expect(requested).toEqual([forecastUrl(place, imperial)]);
	});

	/**
	 * Un pedido en vuelo en la unidad `from` cuando la persona cambia a `to` en
	 * Ajustes. El cache de Rust se modela como en producción: el reclamo sólo entra
	 * si está vencido, `weather_store` lo deja fresco y `weather_invalidate` lo vence.
	 * `retry` es lo que contesta el servicio al segundo pedido.
	 */
	async function unitChangeInFlight(from: WeatherUnits, to: WeatherUnits, retry: () => Response) {
		const configChanged = () => Promise.all((listeners['config-changed'] ?? []).map((l) => l({})));
		setUnits(from);
		let fresh = false;
		handlers.weather_claim = () => !fresh;
		handlers.weather_store = () => {
			fresh = true;
			return null;
		};
		handlers.weather_invalidate = () => {
			fresh = false;
			return null;
		};
		handlers.weather_place = () => place;
		let finish: (response: Response) => void = () => {};
		const hung = new Promise<Response>((done) => {
			finish = done;
		});
		let first = true;
		respond = async () => {
			if (!first) return retry();
			first = false;
			return hung;
		};
		requested.length = 0;
		const mark = calls.length;

		const inFlight = weather.refresh();
		await settle();
		expect(requested).toEqual([forecastUrl(place, from)]);

		// Con el pedido colgado, la persona cambia la unidad en Ajustes.
		setUnits(to);
		await configChanged();
		await settle();
		expect(requested).toHaveLength(1);

		// El pedido viejo termina, en la unidad vieja.
		finish(new Response(JSON.stringify(staleForecast)));
		await inFlight;
		await settle();

		return calls.slice(mark);
	}

	const staleForecast = { ...saved, current: { temperature_2m: 77, is_day: 1, weather_code: 0 } };
	const newForecast = { ...saved, current: { temperature_2m: 25, is_day: 1, weather_code: 0 } };
	const metric = { temperature: 'celsius', wind_speed: 'kmh' } as const;

	test('si la unidad cambia con un pedido en vuelo, no publica el viejo y vuelve a pedir en la nueva', async () => {
		const run = await unitChangeInFlight(
			imperial,
			metric,
			() => new Response(JSON.stringify(newForecast))
		);

		// Se piden los dos: el viejo y el reintento en la unidad nueva.
		expect(requested).toEqual([forecastUrl(place, imperial), forecastUrl(place, metric)]);

		// Sólo se guarda y se avisa a las ventanas lo de la unidad nueva.
		const stores = run.filter((call) => call.cmd === 'weather_store');
		expect(stores).toHaveLength(1);
		expect(stores[0]?.args.datos).toEqual(newForecast);
		expect(weather.current.value?.temperature_2m).toBe(25);

		// El turno del pedido viejo se soltó, y el cache se venció antes de reclamar de nuevo.
		const cmds = run.map((call) => call.cmd);
		const release = cmds.indexOf('weather_release');
		expect(release).toBeGreaterThanOrEqual(0);
		expect(cmds.lastIndexOf('weather_invalidate')).toBeGreaterThan(release);
		expect(cmds.lastIndexOf('weather_invalidate')).toBeLessThan(cmds.indexOf('weather_store'));
	});

	test('si el reintento en la unidad nueva falla, el pronóstico viejo no queda a la vista', async () => {
		const before = weather.current.value?.temperature_2m;
		expect(before).toBe(25);

		const run = await unitChangeInFlight(
			metric,
			imperial,
			() => new Response('no', { status: 503 })
		);

		expect(requested).toEqual([forecastUrl(place, metric), forecastUrl(place, imperial)]);
		// Lo viejo (77) nunca se publicó: ni guardado ni a la vista.
		expect(run.filter((call) => call.cmd === 'weather_store')).toEqual([]);
		expect(weather.current.value?.temperature_2m).toBe(before);
		// Y el turno del REINTENTO quedó suelto para que otro intente: hay un
		// `weather_release` después del último reclamo (el del pedido original
		// descartado ocurre antes y no alcanza).
		const cmds = run.map((call) => call.cmd);
		expect(cmds.lastIndexOf('weather_release')).toBeGreaterThan(cmds.lastIndexOf('weather_claim'));
	});
});

/**
 * La ciudad elegida de vasak-desktop#337: se lee de `weather.place` en
 * `vasak.conf` y gana sobre la ubicación automática. Va al final: el estado del
 * módulo es único y esta sección arranca con la última ciudad en automática.
 */
describe('la ciudad elegida del clima', () => {
	const readConfig = 'plugin:config-manager|read_config';
	const cached = { lat: -34.6, lon: -58.38 };
	const cordoba = { name: 'Córdoba, Argentina', latitude: -31.4, longitude: -64.18 };
	const rosario = { name: 'Rosario, Argentina', latitude: -32.95, longitude: -60.64 };
	const configChanged = () => Promise.all((listeners['config-changed'] ?? []).map((l) => l({})));
	const setPlace = (place: unknown) => {
		handlers[readConfig] = () => JSON.stringify({ weather: { place } });
	};

	/** El cache de Rust modelado como en producción: el reclamo entra si está vencido. */
	function resetCache() {
		let fresh = false;
		handlers.weather_claim = () => !fresh;
		handlers.weather_store = () => {
			fresh = true;
			return null;
		};
		handlers.weather_invalidate = () => {
			fresh = false;
			return null;
		};
		handlers.weather_place = () => cached;
		respond = async () => new Response(JSON.stringify(saved));
		requested.length = 0;
	}

	test('pide el pronóstico en las coordenadas de la ciudad y no la guarda en el cache de Rust', async () => {
		resetCache();
		setPlace(cordoba);
		const mark = calls.length;

		await weather.refresh();

		expect(requested).toEqual([forecastUrl({ lat: cordoba.latitude, lon: cordoba.longitude })]);
		const store = calls.slice(mark).find((call) => call.cmd === 'weather_store');
		expect(store?.args.lugar).toBeNull();
		expect(store?.args.datos).toEqual(saved);
	});

	test('la ciudad de la configuración gana sobre las coordenadas guardadas por Rust', async () => {
		resetCache();
		setPlace(cordoba);

		await weather.refresh();

		const url = new URL(requested[0] as string).searchParams;
		expect(url.get('latitude')).toBe(String(cordoba.latitude));
		expect(url.get('longitude')).toBe(String(cordoba.longitude));
		expect(requested[0]).not.toBe(forecastUrl(cached));
	});

	test('al cambiar la ciudad vence lo guardado y vuelve a pedir en la nueva; un cambio ajeno no toca la red', async () => {
		resetCache();
		setPlace(cordoba);
		await weather.refresh(); // la base: Córdoba
		requested.length = 0;

		// La misma ciudad (p. ej. cambió el tema): ni invalidación ni pedido.
		const before = calls.length;
		await configChanged();
		await settle();
		expect(requested).toEqual([]);
		expect(calls.slice(before).map((call) => call.cmd)).not.toContain('weather_invalidate');

		// Otra ciudad: se vence y se pide en las coordenadas nuevas.
		setPlace(rosario);
		const mark = calls.length;
		await configChanged();
		await settle();
		expect(calls.slice(mark).map((call) => call.cmd)).toContain('weather_invalidate');
		expect(requested).toEqual([forecastUrl({ lat: rosario.latitude, lon: rosario.longitude })]);
		const store = calls.slice(mark).find((call) => call.cmd === 'weather_store');
		expect(store?.args.lugar).toBeNull();
	});

	test('al volver a automática vence, vuelve a las coordenadas de Rust y las guarda', async () => {
		// Viene de Rosario elegida (prueba anterior).
		handlers[readConfig] = () =>
			JSON.stringify({ weather: { place: { name: '', latitude: 0, longitude: 0 } } });
		requested.length = 0;
		const mark = calls.length;

		await configChanged();
		await settle();

		expect(calls.slice(mark).map((call) => call.cmd)).toContain('weather_invalidate');
		expect(requested).toEqual([forecastUrl(cached)]);
		const store = calls.slice(mark).find((call) => call.cmd === 'weather_store');
		expect(store?.args.lugar).toEqual(cached);
	});

	test('si la ciudad cambia con un pedido en vuelo, no publica el viejo y vuelve a pedir en la nueva', async () => {
		// La base: se elige Córdoba (viene de automática) y se pide en ella.
		resetCache();
		setPlace(cordoba);
		await configChanged();
		await settle();
		// Se vence el cache (diez minutos después) para que el próximo pedido salga.
		resetCache();
		requested.length = 0;
		const stale = { ...saved, current: { temperature_2m: 77, is_day: 1, weather_code: 0 } };
		const fresh = { ...saved, current: { temperature_2m: 31, is_day: 1, weather_code: 0 } };
		let finish: (response: Response) => void = () => {};
		const hung = new Promise<Response>((done) => {
			finish = done;
		});
		let first = true;
		respond = async () => {
			if (!first) return new Response(JSON.stringify(fresh));
			first = false;
			return hung;
		};
		const mark = calls.length;

		const inFlight = weather.refresh();
		await settle();
		expect(requested).toEqual([forecastUrl({ lat: cordoba.latitude, lon: cordoba.longitude })]);

		// Con el pedido colgado, la persona elige Rosario.
		setPlace(rosario);
		await configChanged();
		await settle();
		expect(requested).toHaveLength(1);

		finish(new Response(JSON.stringify(stale)));
		await inFlight;
		await settle();

		expect(requested).toEqual([
			forecastUrl({ lat: cordoba.latitude, lon: cordoba.longitude }),
			forecastUrl({ lat: rosario.latitude, lon: rosario.longitude }),
		]);
		const run = calls.slice(mark);
		const stores = run.filter((call) => call.cmd === 'weather_store');
		expect(stores).toHaveLength(1);
		expect(stores[0]?.args.datos).toEqual(fresh);
		expect(weather.current.value?.temperature_2m).toBe(31);
		expect(run.map((call) => call.cmd)).toContain('weather_release');
	});

	test('con una ciudad elegida y la configuración ilegible, no pide la ubicación automática y suelta el turno', async () => {
		resetCache();
		setPlace(cordoba);
		await weather.refresh(); // la ciudad elegida ya está en uso
		resetCache(); // vence: el próximo pedido saldría
		handlers[readConfig] = () => {
			throw new Error('sin config-manager');
		};
		const shown = weather.current.value;
		const mark = calls.length;

		await weather.refresh();

		expect(requested).toEqual([]);
		const run = calls.slice(mark).map((call) => call.cmd);
		expect(run).toContain('weather_release');
		expect(run).not.toContain('weather_store');
		expect(weather.current.value).toBe(shown);
	});

	test('si el config-changed no puede leer la configuración, no vence ni vuelve a pedir', async () => {
		resetCache();
		handlers[readConfig] = () => {
			throw new Error('sin config-manager');
		};
		const mark = calls.length;

		await configChanged();
		await settle();

		expect(requested).toEqual([]);
		expect(calls.slice(mark).map((call) => call.cmd)).not.toContain('weather_invalidate');

		// Y la base no se tocó: con la lectura de vuelta y la misma ciudad, no hay cambio.
		setPlace(cordoba);
		await configChanged();
		await settle();
		expect(requested).toEqual([]);
	});
});

describe('la calidad del aire en el clima compartido (vasak-desktop#339)', () => {
	const place = { lat: -34.6, lon: -58.38 };
	const forecast = { ...saved, current: { temperature_2m: 20, is_day: 1, weather_code: 1 } };

	const lastStore = () => calls.filter((call) => call.cmd === 'weather_store').at(-1);

	test('pide la calidad del aire del mismo lugar y la pega al pronóstico que guarda', async () => {
		// Ubicación automática: sin ciudad elegida en la configuración.
		handlers['plugin:config-manager|read_config'] = () => JSON.stringify({});
		handlers.weather_claim = () => true;
		handlers.weather_place = () => place;
		respond = async () => new Response(JSON.stringify(forecast));
		respondAir = async () => new Response(JSON.stringify(airQuality));
		requested.length = 0;
		airRequested.length = 0;
		calls.length = 0;

		await weather.refresh();

		expect(requested).toEqual([forecastUrl(place)]);
		expect(airRequested).toEqual([airQualityUrl(place)]);
		expect(lastStore()?.args).toEqual({
			datos: { ...forecast, air_quality: airQuality },
			lugar: place,
		});
	});

	test('si la calidad del aire contesta un error, el pronóstico se guarda igual y sin ella', async () => {
		respondAir = async () => new Response('no', { status: 503 });
		calls.length = 0;

		await weather.refresh();

		expect(lastStore()?.args).toEqual({ datos: forecast, lugar: place });
		expect(weather.current.value?.temperature_2m).toBe(20);
		expect(weather.failed.value).toBe(false);
	});

	test('si el pedido de la calidad del aire lanza, el pronóstico se guarda igual', async () => {
		respondAir = async () => {
			throw new Error('sin red');
		};
		calls.length = 0;

		await weather.refresh();

		expect(lastStore()?.args).toEqual({ datos: forecast, lugar: place });
		expect(weather.failed.value).toBe(false);
	});

	test('que la calidad del aire falle no suelta el turno: el pronóstico manda', async () => {
		respondAir = async () => new Response('no', { status: 500 });
		calls.length = 0;

		await weather.refresh();

		expect(calls.map((call) => call.cmd)).not.toContain('weather_release');
		expect(lastStore()).toBeDefined();
	});

	test('si falla el pronóstico, falla aunque la calidad del aire venga bien', async () => {
		respondAir = async () => new Response(JSON.stringify(airQuality));
		respond = async () => new Response('no', { status: 503 });
		calls.length = 0;

		await weather.refresh();

		expect(lastStore()).toBeUndefined();
		expect(calls.map((call) => call.cmd)).toContain('weather_release');
	});
});
