/**
 * Las unidades del clima que elige la persona, y su lugar en `vasak.conf`.
 *
 * La unidad de temperatura (°C/°F) y la de viento (km/h / mph) viven en la
 * sección `weather` del archivo de configuración (vasak-desktop#340), que
 * escribe la aplicación de Ajustes y lee el escritorio por el config-manager.
 * El valor de fábrica —métrico— está en `etc/skel/.config/vasak/vasak.conf` de
 * `vasak-desktop-settings`; acá se repite como [`METRIC_UNITS`] para que un
 * archivo sin la sección, o con un valor que esta versión no conoce, no deje el
 * clima sin unidad en vez de caer en métrico.
 *
 * El vocabulario —`celsius`/`fahrenheit`, `kmh`/`mph`— es a propósito el mismo
 * que entiende Open-Meteo en `temperature_unit` y `wind_speed_unit`: estas son
 * las unidades que se le piden al servicio, así que el pronóstico ya llega en la
 * unidad elegida (con su `*_units` a juego) y el escritorio sólo lo muestra.
 *
 * Vive aparte de `forecast-url.ts` y de `useWeather.ts` para poder probar el
 * mapeo sin Tauri ni red: es un contrato entre este repositorio, Ajustes y el
 * `vasak.conf` de fábrica.
 */

/** La sección de `vasak.conf` donde viven las unidades del clima. */
export const WEATHER_SECTION = 'weather';

export type TemperatureUnit = 'celsius' | 'fahrenheit';
export type WindSpeedUnit = 'kmh' | 'mph';

/** La unidad de temperatura y la de viento, juntas. */
export interface WeatherUnits {
	temperature: TemperatureUnit;
	wind_speed: WindSpeedUnit;
}

/** Lo que vale cuando el archivo no dice nada: el sistema métrico. */
export const METRIC_UNITS: WeatherUnits = Object.freeze({
	temperature: 'celsius',
	wind_speed: 'kmh',
});

const TEMPERATURE_UNITS: readonly TemperatureUnit[] = ['celsius', 'fahrenheit'];
const WIND_SPEED_UNITS: readonly WindSpeedUnit[] = ['kmh', 'mph'];

/** El valor si es uno de los conocidos; si no —falta, o es una errata—, el de fábrica. */
function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
	return typeof value === 'string' && (allowed as readonly string[]).includes(value)
		? (value as T)
		: fallback;
}

/**
 * Las unidades escritas en `vasak.conf`, o las métricas si no están.
 *
 * Tolerante clave por clave: una sección ausente, un valor que no es una cadena
 * o una unidad que esta versión no conoce valen el valor de fábrica de **esa**
 * clave, no de las dos. Así un archivo a medio migrar —temperatura en °F, viento
 * sin escribir— muestra lo que la persona eligió y cae en métrico sólo donde
 * falta.
 */
export function readWeatherUnits(config: unknown): WeatherUnits {
	const section =
		config && typeof config === 'object'
			? (config as Record<string, unknown>)[WEATHER_SECTION]
			: undefined;
	const weather =
		section && typeof section === 'object' ? (section as Record<string, unknown>) : {};
	return {
		temperature: oneOf(weather.temperature, TEMPERATURE_UNITS, METRIC_UNITS.temperature),
		wind_speed: oneOf(weather.wind_speed, WIND_SPEED_UNITS, METRIC_UNITS.wind_speed),
	};
}

/** Si dos unidades son la misma: decide si hay que volver a pedir el pronóstico. */
export function sameWeatherUnits(a: WeatherUnits, b: WeatherUnits): boolean {
	return a.temperature === b.temperature && a.wind_speed === b.wind_speed;
}
