/**
 * La ciudad que elige la persona para el clima, y su lugar en `vasak.conf`.
 *
 * El widget del clima deja buscar y elegir una ciudad (vasak-desktop#337). Esa
 * elección es una preferencia de usuario, así que persiste en la sección
 * `weather` de `vasak.conf` —la misma de las unidades (vasak-desktop#340)— por el
 * config-manager, no en un almacén aparte. El escritorio la lee de ahí y le pide
 * el pronóstico a Open-Meteo para esas coordenadas.
 *
 * Sin ciudad elegida —la clave ausente, el nombre vacío o un valor que esta
 * versión no entiende— el clima vuelve a la ubicación **automática**: la deducida
 * de la zona horaria, que es como venía antes. El valor de fábrica, con el nombre
 * vacío, vive en `etc/skel/.config/vasak/vasak.conf` de `vasak-desktop-settings`.
 *
 * Vive aparte de `useWeather.ts` para poder probar el contrato —leer y escribir
 * la clave— sin Tauri ni red.
 */

import { WEATHER_SECTION } from '@/tools/weather-units';

/** La clave de la sección `weather` donde vive la ciudad elegida. */
export const PLACE_KEY = 'place';

/** Una ciudad elegida: lo que se muestra y las coordenadas para pedir el clima. */
export interface ChosenPlace {
	/** El nombre a mostrar, p. ej. «Córdoba, Argentina». No vacío. */
	name: string;
	latitude: number;
	longitude: number;
}

/**
 * El valor de fábrica: ubicación automática.
 *
 * Es el que va en el skel y el que escribe [`withChosenPlace`] al volver a
 * automática. El nombre vacío es la marca de «sin ciudad elegida»; las
 * coordenadas en cero no se usan mientras el nombre esté vacío.
 */
export const AUTOMATIC_PLACE: Readonly<{ name: string; latitude: number; longitude: number }> =
	Object.freeze({ name: '', latitude: 0, longitude: 0 });

function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

function section(config: unknown): Record<string, unknown> {
	const weather =
		config && typeof config === 'object'
			? (config as Record<string, unknown>)[WEATHER_SECTION]
			: undefined;
	return weather && typeof weather === 'object' ? (weather as Record<string, unknown>) : {};
}

/**
 * La ciudad elegida escrita en `vasak.conf`, o `null` si la ubicación es
 * automática.
 *
 * Exige un nombre no vacío y coordenadas finitas en rango: así un archivo viejo,
 * a medio escribir o con una errata cae en automática en vez de pedir el clima de
 * unas coordenadas basura.
 */
export function readChosenPlace(config: unknown): ChosenPlace | null {
	const place = section(config)[PLACE_KEY];
	if (!place || typeof place !== 'object') return null;

	const { name, latitude, longitude } = place as Record<string, unknown>;
	if (typeof name !== 'string' || name.trim() === '') return null;
	if (!isFiniteNumber(latitude) || latitude < -90 || latitude > 90) return null;
	if (!isFiniteNumber(longitude) || longitude < -180 || longitude > 180) return null;

	return { name, latitude, longitude };
}

/**
 * Deja `config` con la ciudad elegida —o con la ubicación automática si `place`
 * es `null`—, conservando el resto de la sección `weather` y del archivo.
 *
 * Parte de lo que ya hay para no pisar las unidades ni ninguna otra clave: la
 * misma regla que el resto de `vasak.conf` («nunca se reescribe la sección
 * entera»).
 */
export function withChosenPlace<T>(config: T, place: ChosenPlace | null): T {
	const base = config && typeof config === 'object' ? (config as Record<string, unknown>) : {};
	const value: ChosenPlace | typeof AUTOMATIC_PLACE = place
		? { name: place.name, latitude: place.latitude, longitude: place.longitude }
		: AUTOMATIC_PLACE;

	return {
		...base,
		[WEATHER_SECTION]: { ...section(config), [PLACE_KEY]: value },
	} as T;
}

/** Si dos elecciones son la misma: decide si hay que volver a pedir el pronóstico. */
export function samePlace(a: ChosenPlace | null, b: ChosenPlace | null): boolean {
	if (a === null || b === null) return a === b;
	return a.name === b.name && a.latitude === b.latitude && a.longitude === b.longitude;
}
