import {
	readConfig,
	useConfigStore,
	type VSKConfig,
	writeConfig,
} from '@vasakgroup/plugin-config-manager';
import { computed, ref } from 'vue';
import { type CityResult, citySearchUrl, parseCityResults } from '@/tools/city-search';
import { type ChosenPlace, readChosenPlace, withChosenPlace } from '@/tools/weather-place';
import { logError, logWarning } from '@/utils/logger';

/**
 * Buscar y elegir la ciudad del clima (vasak-desktop#337).
 *
 * El buscador vive en el widget, pero la ciudad elegida es una preferencia de
 * usuario: se guarda en `weather.place` de `vasak.conf` por el config-manager
 * (ver `weather-place.ts`), no en un almacén aparte. Escribirla dispara
 * `config-changed`, y `useWeather` vuelve a pedir el pronóstico para la ciudad
 * nueva: acá no se toca el clima, sólo la preferencia.
 *
 * La búsqueda usa el geocodificador de Open-Meteo (`city-search.ts`), el mismo
 * proveedor del pronóstico y sin clave. El estado —texto, resultados, si está
 * buscando o falló— es del composable para que el widget sólo lo muestre.
 */

/** Cuánto se espera a la búsqueda antes de darla por fallida. */
const SEARCH_TIMEOUT = 8_000;

/** El idioma de los nombres de ciudad: el de la interfaz, o inglés. */
function uiLanguage(): string {
	try {
		const locale = Intl.DateTimeFormat().resolvedOptions().locale;
		const language = locale?.split('-')[0];
		return language && language.length >= 2 ? language : 'en';
	} catch {
		return 'en';
	}
}

/** La configuración entera para escribir encima, o un objeto vacío. */
async function configToWriteOn(): Promise<VSKConfig> {
	const config = await readConfig();
	return (config ?? {}) as VSKConfig;
}

export function useWeatherPlace() {
	const configStore = useConfigStore();

	/** La ciudad elegida reactiva, o `null` si la ubicación es automática. */
	const chosen = computed<ChosenPlace | null>(() => readChosenPlace((configStore as any).config));

	const query = ref('');
	const results = ref<CityResult[]>([]);
	const searching = ref(false);
	const searchFailed = ref(false);
	/** El último guardado falló: el widget lo muestra y deja reintentar. */
	const saveFailed = ref(false);

	/**
	 * Busca ciudades por el texto actual. En vacío no pide nada y limpia la
	 * lista; un token nuevo por pedido evita que una respuesta lenta pise a una
	 * búsqueda posterior.
	 */
	let token = 0;
	async function search(term: string = query.value): Promise<void> {
		const name = term.trim();
		if (!name) {
			// Invalida cualquier búsqueda en vuelo: al vaciar el campo, la respuesta
			// que todavía estaba viajando no debe reponer la lista ni el error.
			token += 1;
			results.value = [];
			searchFailed.value = false;
			searching.value = false;
			return;
		}

		const mine = ++token;
		searching.value = true;
		searchFailed.value = false;
		saveFailed.value = false;
		try {
			const response = await fetch(citySearchUrl(name, { language: uiLanguage() }), {
				signal: AbortSignal.timeout(SEARCH_TIMEOUT),
			});
			if (!response.ok) throw new Error(`El geocodificador contestó ${response.status}`);
			const parsed = parseCityResults(await response.json());
			if (mine !== token) return; // llegó una respuesta de una búsqueda vieja
			results.value = parsed;
		} catch (error) {
			if (mine !== token) return;
			logWarning('[clima] No se pudo buscar la ciudad:', error);
			results.value = [];
			searchFailed.value = true;
		} finally {
			if (mine === token) searching.value = false;
		}
	}

	/**
	 * Elige una ciudad de los resultados y la persiste; el clima la toma solo.
	 * Devuelve si se guardó: el widget sólo se cierra cuando sí, y si falla deja
	 * la búsqueda a la vista para reintentar.
	 */
	async function choose(result: CityResult): Promise<boolean> {
		try {
			const config = await configToWriteOn();
			await writeConfig(
				withChosenPlace(config, {
					name: result.label,
					latitude: result.latitude,
					longitude: result.longitude,
				})
			);
			query.value = '';
			results.value = [];
			searchFailed.value = false;
			saveFailed.value = false;
			return true;
		} catch (error) {
			logError('[clima] No se pudo guardar la ciudad elegida:', error);
			saveFailed.value = true;
			return false;
		}
	}

	/** Vuelve a la ubicación automática (la deducida de la zona horaria). */
	async function useAutomatic(): Promise<boolean> {
		try {
			const config = await configToWriteOn();
			await writeConfig(withChosenPlace(config, null));
			query.value = '';
			results.value = [];
			searchFailed.value = false;
			saveFailed.value = false;
			return true;
		} catch (error) {
			logError('[clima] No se pudo volver a la ubicación automática:', error);
			saveFailed.value = true;
			return false;
		}
	}

	return {
		chosen,
		query,
		results,
		searching,
		searchFailed,
		saveFailed,
		search,
		choose,
		useAutomatic,
	};
}
