import type { WeatherPlace } from '@/services/weather.service';
import { METRIC_UNITS, type WeatherUnits } from '@/tools/weather-units';

/**
 * Lo que se le pide a Open-Meteo, en un solo pedido.
 *
 * `current` y `daily` son lo de siempre —el widget, el panel y el menú—, más lo
 * que necesita el tablero de fecha (vasak-desktop#130): el viento, la humedad y
 * la sensación térmica de ahora, y **por hora** la temperatura, la condición, la
 * probabilidad de lluvia, la humedad, la sensación y el viento, de donde salen
 * el arco de las próximas horas y los anillos de cualquier día del pronóstico.
 * Todo es del mismo servicio y del mismo pedido: no hay un tercero nuevo, y la
 * política de contenido ya permite `api.open-meteo.com`.
 *
 * Las métricas extra (vasak-desktop#339) viajan en este mismo pedido: el índice
 * UV, la presión en superficie, las ráfagas, la precipitación en mm y —sólo por
 * día— el amanecer, el atardecer y la máxima de UV. La visibilidad es por hora,
 * que es como la publica el servicio. La calidad del aire (EAQI, PM2.5) sí es un
 * pedido aparte, a otra API del mismo proveedor: ver `airQualityUrl`.
 */
export const FORECAST_FIELDS = {
	current: [
		'temperature_2m',
		'is_day',
		'weather_code',
		'relative_humidity_2m',
		'apparent_temperature',
		'wind_speed_10m',
		'wind_gusts_10m',
		'surface_pressure',
		'uv_index',
		'precipitation',
	],
	hourly: [
		'temperature_2m',
		'weather_code',
		'is_day',
		'precipitation_probability',
		'relative_humidity_2m',
		'apparent_temperature',
		'wind_speed_10m',
		'wind_gusts_10m',
		'surface_pressure',
		'uv_index',
		'precipitation',
		'visibility',
	],
	daily: [
		'weather_code',
		'temperature_2m_max',
		'temperature_2m_min',
		'precipitation_probability_max',
		'wind_speed_10m_max',
		'wind_gusts_10m_max',
		'uv_index_max',
		'precipitation_sum',
		'sunrise',
		'sunset',
	],
} as const;

/**
 * Lo que se le pide a la API de calidad del aire de Open-Meteo, en un solo
 * pedido: el índice europeo de calidad del aire (EAQI) y el PM2.5 de ahora
 * (vasak-desktop#339).
 *
 * Es una API aparte —`air-quality-api.open-meteo.com`, hay que permitirla en la
 * CSP— porque la calidad del aire no viene con el pronóstico del tiempo. Del
 * mismo proveedor, sin clave, igual que el pronóstico y el geocodificador.
 */
export const AIR_QUALITY_FIELDS = {
	current: ['european_aqi', 'pm2_5'],
} as const;

/**
 * La dirección del pronóstico para un lugar, en las unidades elegidas.
 *
 * `units` son las de la sección `weather` de `vasak.conf` (ver `weather-units.ts`),
 * y su vocabulario es el que entiende Open-Meteo: así el servicio devuelve los
 * valores —y su `*_units`— ya en °C/°F y km/h / mph, y el escritorio los muestra
 * sin convertir. Sin `units`, el sistema métrico: la dirección queda idéntica a
 * la de antes de que la unidad fuera configurable (Open-Meteo ya daba métrico
 * por omisión), así que el cache compartido no depende de quién la arme.
 */
export function forecastUrl(place: WeatherPlace, units: WeatherUnits = METRIC_UNITS): string {
	const query = [
		`latitude=${place.lat}`,
		`longitude=${place.lon}`,
		`current=${FORECAST_FIELDS.current.join(',')}`,
		`hourly=${FORECAST_FIELDS.hourly.join(',')}`,
		`daily=${FORECAST_FIELDS.daily.join(',')}`,
		`temperature_unit=${units.temperature}`,
		`wind_speed_unit=${units.wind_speed}`,
		'timezone=auto',
	];
	return `https://api.open-meteo.com/v1/forecast?${query.join('&')}`;
}

/**
 * La dirección del pedido de calidad del aire para un lugar (vasak-desktop#339).
 *
 * No lleva unidades: el EAQI es un índice sin unidad y el PM2.5 va en µg/m³. La
 * zona horaria es `auto`, como el pronóstico, para que «ahora» case con el resto.
 * Es un pedido independiente —si falla, el clima se muestra igual— y por eso vive
 * en su propia función.
 */
export function airQualityUrl(place: WeatherPlace): string {
	const query = [
		`latitude=${place.lat}`,
		`longitude=${place.lon}`,
		`current=${AIR_QUALITY_FIELDS.current.join(',')}`,
		'timezone=auto',
	];
	return `https://air-quality-api.open-meteo.com/v1/air-quality?${query.join('&')}`;
}
