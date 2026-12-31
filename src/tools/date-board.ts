/**
 * Las cuentas del tablero de fecha (vasak-desktop#130), sin Vue.
 *
 * El tablero junta dos fuentes que ya tiene el escritorio —el clima de
 * `useWeather`, el mismo del widget y del menú, y los eventos del almacén
 * local de vasak-accounts (`calendar.service.ts`)— y las pasa a la forma que
 * piden los componentes de vue-libvasak: `CalendarEntry` para el calendario y
 * la lista, `ForecastHour` para el arco. Lo que se cuenta acá es lo que se
 * prueba: qué horas van en el arco, qué clima corresponde a un día y qué tan
 * lleno va cada anillo.
 */
import {
	addDays,
	type CalendarEntry,
	type ForecastHour,
	type IsoDate,
	type IsoMonth,
	monthGrid,
	parseIsoDate,
	toIsoDate,
} from '@vasakgroup/vue-libvasak';
import weatherCodes from '@/data/weatherCodes.json';
import type { CodeDataType } from '@/interfaces/weather';
import type { CalendarOccurrence } from '@/services/calendar.service';

// ── Los eventos ────────────────────────────────────────────────────────────

/** La clave de una vez de un evento: un evento que se repite tiene una por vez. */
export function occurrenceKey(
	occurrence: Pick<CalendarOccurrence, 'event_id' | 'occurrence_id'>
): string {
	return `${occurrence.event_id}#${occurrence.occurrence_id}`;
}

/**
 * La hora de una vez de evento como instante.
 *
 * El almacén manda todo en UTC. Un evento **flotante** —sin zona, «a las 10
 * donde esté»— viaja con su hora de pared escrita como si fuera UTC: las 10:00
 * flotantes llegan como `10:00Z`, y leídas como instante en Buenos Aires serían
 * las 7. Se arma la fecha local con esas mismas cifras.
 */
function instant(value: string, floating: boolean): Date | string {
	if (!value) return value;
	const date = new Date(value);
	if (Number.isNaN(date.getTime()) || !floating) return value;
	return new Date(
		date.getUTCFullYear(),
		date.getUTCMonth(),
		date.getUTCDate(),
		date.getUTCHours(),
		date.getUTCMinutes(),
		date.getUTCSeconds()
	);
}

/** Una vez de evento del almacén, como la dibujan el calendario y la lista. */
export function toCalendarEntry(occurrence: CalendarOccurrence, location?: string): CalendarEntry {
	const floating = occurrence.floating && !occurrence.all_day;
	return {
		id: occurrenceKey(occurrence),
		title: occurrence.title,
		start: instant(occurrence.start, floating),
		end: occurrence.end ? instant(occurrence.end, floating) : null,
		allDay: occurrence.all_day,
		location: location || null,
		calendar: occurrence.calendar ?? null,
		color: occurrence.color ?? null,
	};
}

/**
 * Lo que se le pide al almacén para dibujar un mes: las seis semanas de la
 * cuadrícula, de la medianoche local del primer día a la del día después del
 * último, en RFC 3339. Así los días de los meses vecinos que se ven también
 * llevan su punto.
 */
export function gridRange(month: IsoMonth, weekStart: number): { from: string; to: string } | null {
	const days = monthGrid(month, weekStart).flat();
	const first = days[0];
	const last = days.at(-1);
	if (!first || !last) return null;
	const from = parseIsoDate(first.date);
	const to = parseIsoDate(addDays(last.date, 1));
	if (!from || !to) return null;
	return { from: from.toISOString(), to: to.toISOString() };
}

/** «mañana», «hoy», «ayer» en el idioma, o nada si el día está más lejos. */
export function relativeDayLabel(date: IsoDate, today: IsoDate, locale?: string): string {
	const a = parseIsoDate(date);
	const b = parseIsoDate(today);
	if (!a || !b) return '';
	const diff = Math.round((a.getTime() - b.getTime()) / 86_400_000);
	if (Math.abs(diff) > 1) return '';
	return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(diff, 'day');
}

// ── El clima ───────────────────────────────────────────────────────────────

const CODES = weatherCodes as CodeDataType;

/** El icono del tema para un código de condición de Open-Meteo, de día o de noche. */
export function weatherIcon(code: number | null | undefined, isDay: boolean): string {
	const info = code === null || code === undefined ? undefined : CODES[String(code)];
	if (!info) return 'weather-severe-alert';
	return isDay ? info.day.image : info.night.image;
}

/** Lo que el tablero lee de la respuesta de Open-Meteo. Todo puede faltar: lo guardado puede ser de una versión anterior del pedido. */
export interface ForecastData {
	/**
	 * El desfase de la zona horaria del lugar respecto a UTC, en segundos, que
	 * `timezone=auto` devuelve junto al pronóstico. Con él se resuelve «ahora» y
	 * «hoy» en la zona del lugar elegido, no en la del reloj de la máquina (ver
	 * `placeNow`): sin esto, una ciudad lejana resaltaba la hora y el día del
	 * pronóstico contra la hora local, corridos.
	 */
	utc_offset_seconds?: number;
	current?: {
		time?: string;
		temperature_2m?: number;
		is_day?: number;
		weather_code?: number;
		relative_humidity_2m?: number;
		apparent_temperature?: number;
		wind_speed_10m?: number;
		wind_gusts_10m?: number;
		surface_pressure?: number;
		uv_index?: number;
		precipitation?: number;
	};
	current_units?: Record<string, string>;
	hourly?: {
		time?: string[];
		temperature_2m?: number[];
		weather_code?: number[];
		is_day?: number[];
		precipitation_probability?: number[];
		relative_humidity_2m?: number[];
		apparent_temperature?: number[];
		wind_speed_10m?: number[];
		wind_gusts_10m?: number[];
		surface_pressure?: number[];
		uv_index?: number[];
		precipitation?: number[];
		visibility?: number[];
	};
	hourly_units?: Record<string, string>;
	daily?: {
		time?: string[];
		weather_code?: number[];
		temperature_2m_max?: number[];
		temperature_2m_min?: number[];
		precipitation_probability_max?: number[];
		wind_speed_10m_max?: number[];
		wind_gusts_10m_max?: number[];
		uv_index_max?: number[];
		precipitation_sum?: number[];
		sunrise?: string[];
		sunset?: string[];
	};
	/**
	 * La calidad del aire de ahora (vasak-desktop#339), de un pedido aparte a la
	 * API de calidad del aire de Open-Meteo. `useWeather` la pega acá al objeto
	 * del pronóstico para que viaje por el mismo cache; puede faltar si ese
	 * pedido falló o si lo guardado es de una versión anterior.
	 */
	air_quality?: {
		current?: {
			time?: string;
			european_aqi?: number;
			pm2_5?: number;
		};
		current_units?: Record<string, string>;
	};
}

/**
 * «Ahora» en la zona horaria del lugar del pronóstico, con las cifras de pared en
 * los campos **UTC** de la fecha.
 *
 * Con `timezone=auto` las horas del pronóstico llegan en la zona del lugar. Si el
 * lugar elegido está en otra zona, el instante de la máquina —`now`— cae en otra
 * hora de pared que esas horas, y el arco y el día de «hoy» se resaltaban corridos
 * (vasak-desktop#357).
 *
 * Esto corre `now` por el desfase del lugar y guarda las cifras de pared en los
 * campos UTC —`Date.UTC`, no `new Date(y, m, d, …)`—. UTC no tiene horario de
 * verano, así que no hay hora de pared inexistente ni repetida: dos horas
 * distintas del pronóstico nunca colapsan en la misma, cosa que sí pasaba al
 * rearmarlas en la zona de la máquina si esa zona estaba en su salto de horario de
 * verano. `wallDate` y `hourIndexOf` leen estas cifras por UTC. Sin desfase —un
 * pronóstico viejo, o la máquina sin red al arrancar— se usan las cifras del reloj
 * de la máquina: es el comportamiento de antes, correcto para la ubicación
 * automática.
 */
export function placeNow(weather: ForecastData | null | undefined, now: Date): Date {
	const offset = weather?.utc_offset_seconds;
	if (typeof offset !== 'number' || !Number.isFinite(offset)) {
		return new Date(
			Date.UTC(
				now.getFullYear(),
				now.getMonth(),
				now.getDate(),
				now.getHours(),
				now.getMinutes(),
				now.getSeconds()
			)
		);
	}
	const wall = new Date(now.getTime() + offset * 1000);
	return new Date(
		Date.UTC(
			wall.getUTCFullYear(),
			wall.getUTCMonth(),
			wall.getUTCDate(),
			wall.getUTCHours(),
			wall.getUTCMinutes(),
			wall.getUTCSeconds()
		)
	);
}

/**
 * El día de pared de un «ahora» de `placeNow`, como `IsoDate`.
 *
 * Las cifras de pared viven en los campos UTC (ver `placeNow`); se arma con ellas
 * una medianoche local —donde no hay salto de horario de verano— para reusar
 * `toIsoDate` sin que la zona de la máquina las corra.
 */
export function wallDate(now: Date): IsoDate {
	return toIsoDate(new Date(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** La clave «AAAA-MM-DDThh» de pared de un «ahora» de `placeNow`, leída por UTC. */
function wallHourKey(now: Date): string {
	const pad = (value: number) => String(value).padStart(2, '0');
	return `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}T${pad(now.getUTCHours())}`;
}

/** La misma clave «AAAA-MM-DDThh» de una hora del pronóstico, o `null`. */
function forecastHourKey(value: string): string | null {
	return /^\d{4}-\d{2}-\d{2}T\d{2}/.exec(value)?.[0] ?? null;
}

/**
 * El desfase efectivo del lugar para las horas del arco, en segundos: el
 * `utc_offset_seconds` del pronóstico si es un número finito, si no 0.
 *
 * El mismo valor arma el instante de cada hora (`forecastInstant`) y se le pasa a
 * `HourlyForecast`, que la formatea en ese desfase: los dos tienen que usar el
 * MISMO, o la etiqueta se corre. Sin desfase —un pronóstico viejo, o la máquina
 * sin red al arrancar— 0 deja la hora de pared tal cual (la librería la formatea
 * en «+00:00»), que es la hora del lugar en la detección automática: comportamiento
 * de antes, sin regresión.
 */
function placeOffsetSeconds(weather: ForecastData | null | undefined): number {
	const offset = weather?.utc_offset_seconds;
	return typeof offset === 'number' && Number.isFinite(offset) ? offset : 0;
}

/**
 * Una hora de Open-Meteo como instante absoluto.
 *
 * Con `timezone=auto` las horas llegan sin zona («2026-03-22T22:00»), ya en la del
 * lugar. Se corre esa hora de pared por el desfase del lugar —`Date.UTC(pared) −
 * desfase`— para obtener el instante absoluto, que `HourlyForecast` formatea de
 * vuelta en la zona del lugar (vue-libvasak#128): así la etiqueta muestra la hora
 * del lugar sin importar la zona de la máquina ni su salto de horario de verano,
 * que antes corría la etiqueta una hora en el borde del salto. El emparejamiento de
 * «la hora en curso» NO usa esto —va por clave de texto, ver `hourIndexOf`—.
 */
function forecastInstant(value: string, offsetSeconds: number): Date | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
	if (!match) return null;
	const wall = Date.UTC(
		Number(match[1]),
		Number(match[2]) - 1,
		Number(match[3]),
		Number(match[4]),
		Number(match[5])
	);
	return new Date(wall - offsetSeconds * 1000);
}

/**
 * En qué posición de `hourly.time` está la hora en curso del lugar, o −1.
 *
 * Empareja por la clave de pared «AAAA-MM-DDThh» (ver `wallHourKey`), no por
 * instante: así no depende de la zona de la máquina ni de su salto de horario de
 * verano, donde rearmar las horas colapsaba dos del pronóstico en una.
 */
function hourIndexOf(weather: ForecastData | null | undefined, now: Date): number {
	const key = wallHourKey(now);
	return (weather?.hourly?.time ?? []).findIndex((time) => forecastHourKey(time) === key);
}

/** Cuántas horas van en el arco: la actual y las seis que siguen. Con nueve, en la columna de 330 px del centro se pisaban. */
export const ARC_HOURS = 7;

/**
 * Las horas del arco: la actual y las que siguen, con su icono y su
 * temperatura, cuál es la actual y la probabilidad de lluvia de cada una.
 *
 * Una ventana fija y no «lo que queda del día»: a las 23 lo que queda del día
 * es una hora, y el arco quedaría vacío justo cuando se mira el pronóstico de
 * la noche. Si lo guardado no tiene horas —un pronóstico pedido antes de que el
 * escritorio las pidiera— o la hora actual ya no está, no hay arco.
 *
 * `utcOffsetSeconds` es el desfase con el que se armaron los instantes de las
 * horas: la vista se lo pasa igual a `HourlyForecast` para que formatee la
 * etiqueta en la zona del lugar (ver `placeOffsetSeconds`, `forecastInstant`).
 *
 * `rain` va en paralelo con `hours` —`rain[i]` es la probabilidad de lluvia de
 * `hours[i]`, de 0 a 100, o `null` si el pronóstico no la trae— y se arma en el
 * mismo paso que las horas para que no se corra respecto de ellas. El tablero de
 * fecha no la usa; el gráfico por hora del widget sí (vasak-desktop#338).
 */
export function upcomingHours(
	weather: ForecastData | null | undefined,
	now: Date,
	describe: (code: number) => string = () => '',
	count = ARC_HOURS
): {
	hours: ForecastHour[];
	current: number | null;
	utcOffsetSeconds: number;
	rain: (number | null)[];
} {
	const hourly = weather?.hourly;
	const times = hourly?.time ?? [];
	const temperatures = hourly?.temperature_2m ?? [];
	const codes = hourly?.weather_code ?? [];
	const probabilities = hourly?.precipitation_probability ?? [];
	const utcOffsetSeconds = placeOffsetSeconds(weather);
	if (times.length === 0 || temperatures.length === 0)
		return { hours: [], current: null, utcOffsetSeconds, rain: [] };

	const start = hourIndexOf(weather, now);
	if (start < 0) return { hours: [], current: null, utcOffsetSeconds, rain: [] };

	const hours: ForecastHour[] = [];
	const rain: (number | null)[] = [];
	for (let index = start; index < Math.min(times.length, start + count); index += 1) {
		const time = forecastInstant(times[index] as string, utcOffsetSeconds);
		const temperature = temperatures[index];
		if (!time || typeof temperature !== 'number') continue;
		const code = codes[index];
		const isDay = (hourly?.is_day?.[index] ?? 1) === 1;
		hours.push({
			time,
			icon: weatherIcon(code, isDay),
			temperature,
			description: typeof code === 'number' ? describe(code) : '',
		});
		const probability = probabilities[index];
		rain.push(typeof probability === 'number' && Number.isFinite(probability) ? probability : null);
	}
	return { hours, current: hours.length > 0 ? 0 : null, utcOffsetSeconds, rain };
}

/** El clima de un día, como lo dibuja la columna de la derecha. */
export interface DayWeather {
	date: IsoDate;
	/** La de ahora para hoy; la máxima para otro día. */
	temperature: number;
	max: number | null;
	min: number | null;
	code: number | null;
	isDay: boolean;
	wind: number | null;
	humidity: number | null;
	rain: number | null;
	feelsLike: number | null;
	/**
	 * Las métricas extra (vasak-desktop#339), todas opcionales: el pronóstico
	 * guardado puede ser de una versión anterior del pedido, o un día del
	 * pronóstico puede no traer alguna. El índice UV, la presión, las ráfagas, la
	 * visibilidad (en metros, como la da el servicio), la precipitación en mm y el
	 * amanecer y el atardecer como los devuelve Open-Meteo (`AAAA-MM-DDThh:mm`, sin
	 * zona, en la del lugar). El AQI europeo y el PM2.5 son de «ahora»: sólo van en
	 * el día de hoy, `null` en los demás.
	 */
	pressure?: number | null;
	gusts?: number | null;
	uv?: number | null;
	visibility?: number | null;
	precipitation?: number | null;
	sunrise?: string | null;
	sunset?: string | null;
	aqi?: number | null;
	pm25?: number | null;
	units: { temperature: string; wind: string; pressure?: string; precipitation?: string };
}

function numbers(values: Array<number | null | undefined>): number[] {
	return values.filter(
		(value): value is number => typeof value === 'number' && Number.isFinite(value)
	);
}

/** Un número utilizable, o `null`: descarta `undefined`, `null` y `NaN`. */
function finite(value: number | null | undefined): number | null {
	return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Los valores por hora de un día, de un arreglo paralelo a `hourly.time`. */
function hoursOf(
	weather: ForecastData,
	date: IsoDate,
	key: keyof NonNullable<ForecastData['hourly']>
): number[] {
	const times = weather.hourly?.time ?? [];
	const values = (weather.hourly?.[key] ?? []) as Array<number | null | undefined>;
	return numbers(times.map((time, index) => (time.startsWith(date) ? values[index] : null)));
}

const mean = (values: number[]) =>
	values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const maxOf = (values: number[]) => (values.length ? Math.max(...values) : null);

/**
 * El clima de un día del pronóstico, o `null` si el día no está en él.
 *
 * **Hoy** es lo de ahora: la temperatura, la condición, el viento, la humedad y
 * la sensación de `current`, y la lluvia de la hora actual. **Otro día** es su
 * resumen: la máxima, la condición del día, el viento máximo, la humedad media
 * de sus horas, la probabilidad máxima de lluvia y la sensación máxima.
 */
export function dayWeather(
	weather: ForecastData | null | undefined,
	date: IsoDate,
	now: Date
): DayWeather | null {
	const daily = weather?.daily;
	const index = daily?.time?.indexOf(date) ?? -1;
	if (!weather || !daily || index < 0) return null;

	const max = daily.temperature_2m_max?.[index] ?? null;
	const min = daily.temperature_2m_min?.[index] ?? null;
	const units = {
		temperature:
			weather.current_units?.temperature_2m ?? weather.hourly_units?.temperature_2m ?? '°C',
		wind: weather.current_units?.wind_speed_10m ?? weather.hourly_units?.wind_speed_10m ?? 'km/h',
		pressure:
			weather.current_units?.surface_pressure ?? weather.hourly_units?.surface_pressure ?? 'hPa',
		precipitation:
			weather.hourly_units?.precipitation ?? weather.current_units?.precipitation ?? 'mm',
	};
	const current = weather.current;

	// Métricas extra que se leen igual para hoy y para cualquier otro día: la
	// precipitación acumulada del día y las horas de sol las da `daily`
	// (vasak-desktop#339). El amanecer y el atardecer llegan como `AAAA-MM-DDThh:mm`
	// en la zona del lugar; se guardan tal cual y se formatean al mostrarlos.
	const precipitation = finite(daily.precipitation_sum?.[index]);
	const sunrise = daily.sunrise?.[index] ?? null;
	const sunset = daily.sunset?.[index] ?? null;

	if (date === wallDate(now) && typeof current?.temperature_2m === 'number') {
		const hourIndex = hourIndexOf(weather, now);
		const air = weather.air_quality?.current;
		return {
			date,
			temperature: current.temperature_2m,
			max,
			min,
			code: current.weather_code ?? daily.weather_code?.[index] ?? null,
			isDay: (current.is_day ?? 1) === 1,
			wind: current.wind_speed_10m ?? null,
			humidity: current.relative_humidity_2m ?? null,
			rain:
				(hourIndex >= 0 ? weather.hourly?.precipitation_probability?.[hourIndex] : undefined) ??
				daily.precipitation_probability_max?.[index] ??
				null,
			feelsLike: current.apparent_temperature ?? null,
			// Lo de ahora: presión y ráfagas de `current`, la visibilidad de la hora
			// en curso. La calidad del aire es de «ahora» y por eso sólo va hoy.
			pressure: finite(current.surface_pressure),
			gusts: finite(current.wind_gusts_10m),
			uv: finite(current.uv_index),
			visibility: hourIndex >= 0 ? finite(weather.hourly?.visibility?.[hourIndex]) : null,
			precipitation,
			sunrise,
			sunset,
			aqi: finite(air?.european_aqi),
			pm25: finite(air?.pm2_5),
			units,
		};
	}

	if (typeof max !== 'number') return null;
	return {
		date,
		temperature: max,
		max,
		min,
		code: daily.weather_code?.[index] ?? null,
		isDay: true,
		wind: daily.wind_speed_10m_max?.[index] ?? maxOf(hoursOf(weather, date, 'wind_speed_10m')),
		humidity: mean(hoursOf(weather, date, 'relative_humidity_2m')),
		rain:
			daily.precipitation_probability_max?.[index] ??
			maxOf(hoursOf(weather, date, 'precipitation_probability')),
		feelsLike: maxOf(hoursOf(weather, date, 'apparent_temperature')),
		// El resumen del día: las ráfagas y el UV máximos, la presión media de sus
		// horas, la visibilidad media. La calidad del aire es de «ahora», no hay
		// pronóstico por día en este pedido, así que no va en los días que no son hoy.
		pressure: mean(hoursOf(weather, date, 'surface_pressure')),
		gusts: daily.wind_gusts_10m_max?.[index] ?? maxOf(hoursOf(weather, date, 'wind_gusts_10m')),
		uv: daily.uv_index_max?.[index] ?? maxOf(hoursOf(weather, date, 'uv_index')),
		visibility: mean(hoursOf(weather, date, 'visibility')),
		precipitation,
		sunrise,
		sunset,
		aqi: null,
		pm25: null,
		units,
	};
}

/** Cuántos km/h es una unidad de viento de Open-Meteo. */
const TO_KMH: Record<string, number> = { 'm/s': 3.6, 'mp/h': 1.609, mph: 1.609, kn: 1.852 };

/**
 * Qué tan lleno va cada anillo, de 0 a 100.
 *
 * La humedad y la lluvia ya son porcentajes. El viento va contra 60 km/h —un
 * temporal fuerte llena el anillo— y la sensación, de −10° a 40°: un anillo de
 * temperatura que se llena con calor y se vacía con frío se lee sin número.
 * En m/s o °F se convierte antes, para que el mismo viento llene lo mismo.
 */
export function ringFill(
	kind: 'wind' | 'humidity' | 'rain' | 'feelsLike',
	value: number | null,
	unit = ''
): number | null {
	if (value === null || !Number.isFinite(value)) return null;
	const clamp = (n: number) => Math.min(100, Math.max(0, n));
	switch (kind) {
		case 'humidity':
		case 'rain':
			return clamp(value);
		case 'wind': {
			const kmh = value * (TO_KMH[unit] ?? 1);
			return clamp((kmh / 60) * 100);
		}
		case 'feelsLike': {
			const celsius = unit.includes('F') ? ((value - 32) * 5) / 9 : value;
			return clamp(((celsius + 10) / 50) * 100);
		}
	}
}

/** Un anillo del clima del día, como lo dibuja `ProgressRing`. */
export interface WeatherRing {
	key: 'wind' | 'humidity' | 'rain' | 'feelsLike';
	/** El nombre debajo, ya traducido: «Viento». */
	label: string;
	/** Lo que va adentro: «12», «54%», «24°». */
	display: string;
	/** La unidad, en un renglón propio: «km/h». Sin unidad, nada. */
	unit?: string;
	/** Qué tan lleno va, de 0 a 100, o `null` si no hay dato. */
	value: number | null;
}

/** Los textos de los cuatro anillos, ya traducidos. */
export interface WeatherRingLabels {
	wind: string;
	humidity: string;
	rain: string;
	feelsLike: string;
}

/**
 * Los cuatro anillos del clima de un día: viento, humedad, lluvia y sensación.
 *
 * Lo comparten el tablero de fecha y el widget de clima, para que digan lo mismo
 * y se dibujen igual (vasak-desktop#167). El viento lleva su unidad en un renglón
 * aparte; la humedad y la lluvia son porcentajes y la sensación, grados.
 */
export function weatherRings(day: DayWeather | null, labels: WeatherRingLabels): WeatherRing[] {
	if (!day) return [];
	const whole = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
	const n = (value: number | null) => (value === null ? '–' : whole.format(value));
	return [
		{
			key: 'wind',
			label: labels.wind,
			display: n(day.wind),
			unit: day.units.wind,
			value: ringFill('wind', day.wind, day.units.wind),
		},
		{
			key: 'humidity',
			label: labels.humidity,
			display: day.humidity === null ? '–' : `${n(day.humidity)}%`,
			value: ringFill('humidity', day.humidity),
		},
		{
			key: 'rain',
			label: labels.rain,
			display: day.rain === null ? '–' : `${n(day.rain)}%`,
			value: ringFill('rain', day.rain),
		},
		{
			key: 'feelsLike',
			label: labels.feelsLike,
			display: day.feelsLike === null ? '–' : `${n(day.feelsLike)}°`,
			value: ringFill('feelsLike', day.feelsLike, day.units.temperature),
		},
	];
}
