import { listen } from '@tauri-apps/api/event';
import { readConfig } from '@vasakgroup/plugin-config-manager';
import { computed, onUnmounted, ref } from 'vue';
import {
	type WeatherPlace,
	type WeatherSnapshot,
	weatherCached,
	weatherClaim,
	weatherInvalidate,
	weatherPlace,
	weatherRelease,
	weatherStore,
} from '@/services/weather.service';
import { citySearchUrl } from '@/tools/city-search';
import { createVisibilityListener } from '@/tools/composables/visibility-listener';
import { airQualityUrl, forecastUrl } from '@/tools/forecast-url';
import { type ChosenPlace, readChosenPlace, samePlace } from '@/tools/weather-place';
import {
	METRIC_UNITS,
	readWeatherUnits,
	sameWeatherUnits,
	type WeatherUnits,
} from '@/tools/weather-units';

/**
 * El clima de todo el escritorio, pedido una sola vez.
 *
 * Los errores van por `console`, que el logger del escritorio ya recoge:
 * importar el logger acá ataba el clima a una ventana (`window`) y no dejaba
 * probarlo.
 *
 * El estado es del módulo, no del componente: el widget del escritorio, el del
 * panel y el tablero de fecha viven en ventanas distintas, y dentro de cada
 * ventana puede haber más de uno mirando lo mismo. Acá se comparte entre los de
 * la misma ventana; entre ventanas lo comparte el cache de Rust, que es quien
 * decide cuál sale a pedir.
 */
const data = ref<any>(null);
const failed = ref(false);
const loading = ref(false);

/**
 * Las unidades con las que se pidió el pronóstico la última vez.
 *
 * Sirve para decidir si un `config-changed` tocó el clima: sólo si la unidad de
 * temperatura o de viento cambió hay que vencer lo guardado y volver a pedir. Un
 * cambio de tema o de fuente no dispara un pedido a la red. Arranca en métrico y
 * se pone al día en `start`, para que una ventana que sólo lee el cache también
 * reaccione a un cambio posterior.
 */
let lastUnits: WeatherUnits = METRIC_UNITS;

/**
 * La ciudad elegida la última vez que se pidió el pronóstico, o `null` si la
 * ubicación es automática. Como `lastUnits`, sirve para decidir si un
 * `config-changed` tocó el clima: si la ciudad cambió hay que vencer lo guardado
 * y volver a pedir. Se pone al día en `start`.
 */
let lastPlace: ChosenPlace | null = null;

/**
 * Un cambio de unidad o de ciudad que llegó mientras había un pedido en vuelo.
 * Ese pedido sale con la unidad o la ciudad anterior y, al guardarse, deja el
 * cache «fresco» así: nadie lo volvería a pedir hasta que expire (diez minutos).
 * Se marca acá para que, apenas termine, se venza lo guardado y se vuelva a pedir
 * con lo nuevo (ver el cierre de `refresh`).
 */
let inputsChangedWhileLoading = false;

/** La configuración entera, o `null` si no se pudo leer: nunca lanza. */
async function readConfigSafe(): Promise<unknown> {
	try {
		return await readConfig();
	} catch (error) {
		console.warn('[clima] No se pudo leer la configuración:', error);
		return null;
	}
}

/**
 * Cuánto se espera a cada pedido.
 *
 * Sin esto, un pedido que se cuelga —una red que acepta la conexión y después
 * no contesta— deja `loading` en verdadero para siempre: el turno queda tomado
 * y el clima no se vuelve a pedir en toda la sesión.
 */
const REQUEST_TIMEOUT = 10_000;

/** Cada cuánto se revisa si lo guardado venció. No toca la red. */
const CHECK_INTERVAL = 60_000;

/**
 * Si esta ventana está a la vista.
 *
 * La revisión del minuto no toca la red, pero sí cruza el IPC para preguntarle a
 * Rust si le toca pedir. Hacerlo mientras la ventana está escondida —el panel
 * cerrado, el menú sin abrir— es preguntar por un dato que nadie está mirando: el
 * clima no cambia en un minuto, y al volver a mostrarse se revisa igual.
 */
function isVisible(): boolean {
	return typeof document === 'undefined' || !document.hidden;
}

let started = false;
let timer: ReturnType<typeof setInterval> | undefined;
let consumers = 0;
/**
 * El escucha que refresca al volver la ventana a la vista.
 *
 * Se suelta cuando se desmonta el último consumidor. Con un booleano marcando
 * «ya enganché» no había forma de soltarlo: quedaba vivo para siempre, y un ciclo
 * de esconder y mostrar seguía disparando un IPC —y a veces un pedido a la red—
 * sin que hubiera nadie mirando el clima. Ver `visibility-listener.ts`.
 */
const visibility = createVisibilityListener(
	typeof document === 'undefined' ? undefined : document,
	() => void refresh()
);

/**
 * El lugar para pedir el pronóstico: la ciudad elegida si hay, si no la
 * compartida, si no la deducida de la zona horaria.
 *
 * `chosen` es lo que leyó la configuración (`weather.place`, ver
 * `weather-place.ts`). Si hay ciudad elegida gana sobre todo y se devuelve
 * `chosen: true`: con eso `refresh` sabe que **no** debe guardar ese lugar en el
 * cache compartido de Rust —ese cache es sólo para la ubicación automática—, así
 * volver a automática revierte de verdad y no reusa las coordenadas de la ciudad
 * que se había elegido.
 *
 * Sin ciudad elegida, las coordenadas salen del cache de Rust si alguna ventana
 * ya las averiguó; si no, de la zona horaria. Antes esto mandaba la IP del
 * usuario a `http://ip-api.com` —en texto plano, a un tercero, cada vez que se
 * abría el menú—. La zona horaria ya nombra una ciudad cercana y es información
 * local, así que geocodificarla contra el mismo proveedor del pronóstico no
 * agrega ningún tercero y no manda la IP a ninguna parte.
 */
async function resolvePlace(
	chosen: ChosenPlace | null
): Promise<{ place: WeatherPlace; chosen: boolean }> {
	if (chosen) {
		return { place: { lat: chosen.latitude, lon: chosen.longitude }, chosen: true };
	}

	const saved = await weatherPlace();
	if (saved) return { place: saved, chosen: false };

	const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const city = zone?.split('/').pop()?.replaceAll('_', ' ');

	if (!city) throw new Error(`No se pudo deducir la ciudad de la zona horaria: ${zone}`);

	const response = await fetch(citySearchUrl(city, { count: 1 }), {
		signal: AbortSignal.timeout(REQUEST_TIMEOUT),
	});
	const places = await response.json();
	const place = places?.results?.[0];

	if (!place) throw new Error(`Sin coordenadas para ${city}`);

	return { place: { lat: place.latitude, lon: place.longitude }, chosen: false };
}

async function fetchForecast(place: WeatherPlace, units: WeatherUnits) {
	const response = await fetch(forecastUrl(place, units), {
		signal: AbortSignal.timeout(REQUEST_TIMEOUT),
	});

	if (!response.ok) throw new Error(`El servicio del clima contestó ${response.status}`);

	return await response.json();
}

/**
 * La calidad del aire de ahora (EAQI, PM2.5), o `null` si no se pudo traer
 * (vasak-desktop#339).
 *
 * Es un pedido aparte, a otra API del mismo proveedor. Es secundario: si falla,
 * el pronóstico se muestra igual sin estos mosaicos, así que nunca lanza —quien
 * llama lo trae en paralelo con el pronóstico y, si volvió, lo pega al mismo
 * objeto para que viaje por el cache compartido como todo lo demás. Devuelve
 * `unknown` —que ya incluye `null`— y no `unknown | null`, que colapsaría en lo
 * mismo: quien llama sólo mira si vino algo.
 */
async function fetchAirQuality(place: WeatherPlace): Promise<unknown> {
	try {
		const response = await fetch(airQualityUrl(place), {
			signal: AbortSignal.timeout(REQUEST_TIMEOUT),
		});
		if (!response.ok) {
			console.warn('[clima] La calidad del aire contestó', response.status);
			return null;
		}
		return await response.json();
	} catch (error) {
		console.warn('[clima] No se pudo obtener la calidad del aire:', error);
		return null;
	}
}

/**
 * Pide el pronóstico sólo si a esta ventana le toca. Si le toca a otra, lo que
 * traiga llega por el evento `weather-updated`.
 */
async function refresh() {
	if (loading.value) return;

	try {
		if (!(await weatherClaim())) return;
	} catch (error) {
		// Sin el puente con Rust no hay coordinación posible; pedir igual sería
		// multiplicar los pedidos por la cantidad de ventanas abiertas.
		console.error('[clima] No se pudo consultar el turno:', error);
		return;
	}

	loading.value = true;

	try {
		// Sin fallback silencioso: si la configuración no se puede leer no se sabe
		// qué ciudad eligió la persona, y tratarla como automática pediría —y
		// publicaría como fresco— el clima de otro lugar, tapando su elección por
		// diez minutos. Que lance: el `catch` de abajo suelta el turno y deja lo
		// que ya se mostraba.
		const config = await readConfig();
		const units = readWeatherUnits(config);
		lastUnits = units;
		const chosenPlace = readChosenPlace(config);
		lastPlace = chosenPlace;
		const { place, chosen } = await resolvePlace(chosenPlace);
		// El pronóstico y la calidad del aire van en paralelo: son dos API del
		// mismo proveedor. El pronóstico manda —si falla, cae al `catch`—; la
		// calidad del aire es secundaria y, si no vino, se sigue sin ella. Lo que
		// vino se pega al mismo objeto para que viaje por el cache compartido.
		const [forecast, airQuality] = await Promise.all([
			fetchForecast(place, units),
			fetchAirQuality(place),
		]);
		if (airQuality) forecast.air_quality = airQuality;

		if (inputsChangedWhileLoading) {
			// La unidad o la ciudad cambió mientras se pedía: este pronóstico salió
			// con lo anterior. No se publica —ni local ni por `weather-updated`—
			// porque sería un parpadeo y, si el reintento fallara, quedaría a la
			// vista en todas las ventanas. Se suelta el turno para que el reintento
			// del cierre pueda reclamar y pedir ya con lo nuevo.
			await weatherRelease().catch(() => {});
		} else {
			data.value = forecast;
			failed.value = false;
			// La ciudad elegida no va al cache compartido de Rust: ese cache es
			// sólo para la ubicación automática, así volver a automática no reusa
			// las coordenadas de la ciudad que se había elegido.
			await weatherStore(forecast, chosen ? null : place);
		}
	} catch (error) {
		// Estar sin red es lo normal acá, no una excepción para gritar.
		if (!data.value) failed.value = true;
		console.warn('No se pudo obtener el clima:', error);
		await weatherRelease().catch(() => {});
	} finally {
		loading.value = false;
	}

	// La unidad o la ciudad cambió mientras se pedía: el pedido en vuelo no se
	// publicó y ya soltó el turno (ver arriba). Se vence lo que hubiera en cache y
	// se vuelve a pedir, ahora con `loading` en falso y con lo nuevo.
	if (inputsChangedWhileLoading) {
		inputsChangedWhileLoading = false;
		await weatherInvalidate().catch(() => {});
		void refresh();
	}
}

async function start() {
	if (started) return;
	started = true;

	// Lo guardado primero: si otra ventana ya lo trajo, esta muestra el clima
	// sin pedir nada.
	try {
		const saved = await weatherCached();
		if (saved) data.value = saved.datos;
	} catch (error) {
		console.error('[clima] No se pudo leer el cache:', error);
	}

	// El evento no se desengancha: mientras la ventana viva, lo que traiga
	// cualquier otra tiene que llegar acá.
	listen<WeatherSnapshot>('weather-updated', (event) => {
		data.value = event.payload.datos;
		failed.value = false;
	}).catch((error) => console.error('[clima] No se pudo escuchar las actualizaciones:', error));

	// La unidad y la ciudad al arrancar: la base contra la que se compara un
	// cambio posterior. Así esta ventana reacciona aunque sólo haya leído el cache.
	readConfigSafe()
		.then((config) => {
			lastUnits = readWeatherUnits(config);
			lastPlace = readChosenPlace(config);
		})
		.catch(() => {});

	// Al cambiar la unidad o la ciudad en Ajustes o en el widget, el pronóstico en
	// cache quedó con lo anterior: se lo vence y se vuelve a pedir con lo nuevo. Un
	// `config-changed` de otra cosa —tema, fuente— no toca la red. La coordinación
	// la hace el turno de Rust: `weather_invalidate` no lo suelta, así que una sola
	// ventana sale a pedir y el resto recibe el resultado por `weather-updated`.
	listen('config-changed', async () => {
		// Si no se puede leer la configuración del cambio, no se toca nada: tomarla
		// como vacía vencería el cache y volvería a pedir en la ubicación automática,
		// tapando la ciudad elegida. Mejor mantener lo que había hasta poder leerla.
		let config: unknown;
		try {
			config = await readConfig();
		} catch (error) {
			console.warn(
				'[clima] No se pudo leer la configuración tras un cambio; se mantiene lo anterior:',
				error
			);
			return;
		}
		const units = readWeatherUnits(config);
		const place = readChosenPlace(config);
		if (sameWeatherUnits(units, lastUnits) && samePlace(place, lastPlace)) return;
		lastUnits = units;
		lastPlace = place;
		// Si justo hay un pedido en vuelo, sale con la unidad y la ciudad
		// anteriores: se marca para vencer y volver a pedir cuando termine (ver el
		// cierre de `refresh`).
		if (loading.value) inputsChangedWhileLoading = true;
		try {
			await weatherInvalidate();
		} catch (error) {
			console.warn('[clima] No se pudo vencer el cache tras cambiar la configuración:', error);
		}
		void refresh();
	}).catch((error) =>
		console.error('[clima] No se pudo escuchar los cambios de configuración:', error)
	);

	void refresh();
}

export function useWeather() {
	consumers += 1;
	void start();

	if (!timer) {
		timer = setInterval(() => {
			if (isVisible()) void refresh();
		}, CHECK_INTERVAL);
	}

	// Al volver a la vista se revisa enseguida, sin esperar hasta un minuto: si
	// estuvo escondida un rato largo, lo guardado puede haber vencido hace mucho.
	visibility.attach();

	onUnmounted(() => {
		consumers -= 1;
		if (consumers > 0) return;

		if (timer) {
			clearInterval(timer);
			timer = undefined;
		}
		// Y el escucha con él: sin nadie mirando, esconder y mostrar la ventana no
		// tiene que disparar ningún trabajo.
		visibility.detach();
	});

	const current = computed(() => data.value?.current ?? null);
	const dayOrNight = computed<'day' | 'night'>(() => (current.value?.is_day ? 'day' : 'night'));

	/** El pronóstico de mañana en adelante, aplanado: así la plantilla no
	 * indexa cuatro arreglos paralelos a mano. */
	const upcoming = computed(() => {
		const daily = data.value?.daily;
		if (!daily) return [];

		return daily.time.slice(1).map((date: string, i: number) => ({
			date,
			min: daily.temperature_2m_min[i + 1],
			max: daily.temperature_2m_max[i + 1],
			code: daily.weather_code[i + 1],
		}));
	});

	return {
		weather: data,
		current,
		failed: computed(() => failed.value && !data.value),
		loading: computed(() => loading.value && !data.value),
		dayOrNight,
		upcoming,
		refresh,
	};
}
