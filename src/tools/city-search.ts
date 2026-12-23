/**
 * Buscar una ciudad por nombre contra el geocodificador de Open-Meteo.
 *
 * El widget del clima deja elegir la ciudad (vasak-desktop#337): esta persona
 * escribe un nombre y el servicio devuelve lugares con sus coordenadas. Es el
 * mismo proveedor que el pronóstico (`api.open-meteo.com`) y su geocodificador
 * (`geocoding-api.open-meteo.com`), sin clave y ya permitido por la CSP, así que
 * no se agrega ningún tercero.
 *
 * Vive aparte de la UI y del `fetch` para poder probar sin red lo único con
 * reglas: cómo se arma la dirección de la búsqueda y cómo se lee su respuesta.
 */

/** La base del geocodificador de Open-Meteo. */
export const GEOCODING_SEARCH = 'https://geocoding-api.open-meteo.com/v1/search';

/** Cuántos resultados pedir por omisión: suficientes para desambiguar una ciudad. */
export const DEFAULT_SEARCH_COUNT = 8;

/** Un lugar que devolvió la búsqueda, ya listo para mostrar y para guardar. */
export interface CityResult {
	/** El id de Open-Meteo, o las coordenadas si no vino, para la clave de la lista. */
	id: string;
	/** El nombre de la ciudad, tal cual lo da el servicio. */
	name: string;
	latitude: number;
	longitude: number;
	/** El país, si vino: desambigua dos ciudades con el mismo nombre. */
	country?: string;
	/** La región o provincia, si vino. */
	admin1?: string;
	/** Lo que se muestra y se guarda como nombre del lugar: «Córdoba, Córdoba, Argentina». */
	label: string;
}

interface SearchOptions {
	/** Cuántos resultados pedir. */
	count?: number;
	/** El idioma de los nombres (ISO 639-1); por omisión, inglés. */
	language?: string;
}

/**
 * La dirección de la búsqueda para un nombre.
 *
 * El nombre se recorta y se codifica; quien llama se asegura de no buscar en
 * vacío. `language` pide los nombres en el idioma de la persona cuando el
 * servicio lo tiene.
 */
export function citySearchUrl(query: string, options: SearchOptions = {}): string {
	const { count = DEFAULT_SEARCH_COUNT, language = 'en' } = options;
	const params = [
		`name=${encodeURIComponent(query.trim())}`,
		`count=${count}`,
		`language=${encodeURIComponent(language)}`,
		'format=json',
	];
	return `${GEOCODING_SEARCH}?${params.join('&')}`;
}

/** Un número finito, o `undefined`. */
function finiteNumber(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Una cadena no vacía, o `undefined`. */
function nonEmpty(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/**
 * Lee la respuesta del geocodificador en una lista de lugares usables.
 *
 * Tolerante: una respuesta sin `results`, o una entrada sin nombre o sin
 * coordenadas finitas, se descarta en vez de romper. El `label` junta nombre,
 * región y país —lo que haya— para que dos ciudades homónimas se distingan en la
 * lista.
 */
export function parseCityResults(json: unknown): CityResult[] {
	const results =
		json && typeof json === 'object' ? (json as Record<string, unknown>).results : undefined;
	if (!Array.isArray(results)) return [];

	const parsed: CityResult[] = [];
	for (const raw of results) {
		if (!raw || typeof raw !== 'object') continue;
		const item = raw as Record<string, unknown>;
		const name = nonEmpty(item.name);
		const latitude = finiteNumber(item.latitude);
		const longitude = finiteNumber(item.longitude);
		if (name === undefined || latitude === undefined || longitude === undefined) continue;

		const country = nonEmpty(item.country);
		const admin1 = nonEmpty(item.admin1);
		const label = [name, admin1, country].filter(Boolean).join(', ');
		const id =
			typeof item.id === 'string' || typeof item.id === 'number'
				? String(item.id)
				: `${latitude},${longitude}`;

		parsed.push({ id, name, latitude, longitude, country, admin1, label });
	}
	return parsed;
}
