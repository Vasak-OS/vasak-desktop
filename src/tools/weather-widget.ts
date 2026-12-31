/**
 * Las cuentas del widget de clima, sin Vue (vasak-desktop#167).
 *
 * Lo que decide qué día se muestra, qué entra según el tamaño de la celda y cómo
 * se arman las tarjetas pasantes vive acá para poder probarse; el componente sólo
 * las dibuja. El clima de cada día y los anillos salen de `date-board.ts`, que lo
 * comparte con el tablero de fecha.
 */
import type { ForecastHour, IsoDate, SegmentedOption } from '@vasakgroup/vue-libvasak';
import type { DayWeather } from '@/tools/date-board';

/** Dónde está una fecha en la lista del pronóstico, o −1. */
export function dayIndex(days: readonly IsoDate[], date: IsoDate): number {
	return days.indexOf(date);
}

/**
 * La fecha a `amount` días de la actual, acotada a la lista; `null` si la actual
 * no está. En los bordes se queda en el primero o el último, no se sale.
 */
export function stepDate(
	days: readonly IsoDate[],
	current: IsoDate,
	amount: number
): IsoDate | null {
	const index = days.indexOf(current);
	if (index < 0) return null;
	const next = days[Math.min(days.length - 1, Math.max(0, index + amount))];
	return next ?? null;
}

/** Si se puede dar un paso de `amount` días sin salirse de la lista. */
export function canStep(days: readonly IsoDate[], current: IsoDate, amount: number): boolean {
	const index = days.indexOf(current);
	if (index < 0) return false;
	const target = index + amount;
	return target >= 0 && target < days.length && target !== index;
}

/**
 * Los días como opciones del control segmentado: el nombre corto y la máxima.
 *
 * Los textos los arma quien llama —dependen del idioma y de la unidad—, así que
 * se pasan las dos funciones de formato.
 */
export function dayOptions(
	days: readonly IsoDate[],
	maxTemps: readonly (number | null | undefined)[],
	shortWeekday: (date: IsoDate) => string,
	formatTemp: (value: number | null) => string
): SegmentedOption<IsoDate>[] {
	return days.map((date, index) => ({
		value: date,
		label: shortWeekday(date),
		badge: formatTemp(maxTemps[index] ?? null),
	}));
}

/** Qué partes del widget entran, según el tamaño medido de la celda. */
export interface WeatherLayout {
	/** Los cuatro anillos entran cuando la celda tiene alto. */
	showRings: boolean;
	/** El gráfico de las próximas horas, con un poco más de alto (vasak-desktop#338). */
	showHourly: boolean;
	/** Los mosaicos de métricas extra, con un poco más de alto (vasak-desktop#339). */
	showTiles: boolean;
	/** Las tarjetas pasantes, con más alto todavía y más de un día. */
	showStrip: boolean;
	/** En celda angosta los anillos van de a dos; con ancho, los cuatro en fila. */
	ringColumns: number;
	/** En celda muy baja —la variante de hoy— el resumen va en fila. */
	compactRow: boolean;
}

export function weatherLayout(
	width: number,
	height: number,
	soloHoy: boolean,
	dayCount: number
): WeatherLayout {
	return {
		showRings: height >= 260,
		// El gráfico por hora es la franja más opcional: va por encima de los
		// anillos, los mosaicos y las tarjetas pasantes, así que sólo entra cuando
		// la celda tiene alto de sobra para todos ellos y además el suyo (la franja
		// no se encoge: reserva su alto, ver `shrink-0` en el componente). Por eso
		// su umbral queda por encima del de las tarjetas pasantes (400) más lo que
		// ocupa el gráfico; si no, en la celda de 6×6 el gráfico y los mosaicos se
		// pisaban y las bandas del gráfico quedaban en nada. Pide algo de ancho para
		// que las siete columnas de las horas no se peguen.
		showHourly: height >= 470 && width >= 200,
		// Los mosaicos van en una fila que se desplaza de costado: cuesta poco
		// alto, así que aparecen apenas por encima de los anillos y conviven con las
		// tarjetas pasantes sin desbordar la celda.
		showTiles: height >= 320 && width >= 180,
		showStrip: !soloHoy && height >= 400 && dayCount > 1,
		ringColumns: width >= 260 ? 4 : 2,
		compactRow: height < 150,
	};
}

/** Un mosaico de una métrica extra del clima, como lo dibuja el widget. */
export interface WeatherTile {
	key: string;
	/** El nombre arriba, ya traducido: «UV», «Presión». */
	label: string;
	/** El valor: «6», «1013», «05:42». */
	display: string;
	/** La unidad, si la tiene: «hPa», «mm», «km». Sin unidad, nada. */
	unit?: string;
}

/** Los textos de los mosaicos, ya traducidos. */
export interface WeatherTileLabels {
	uv: string;
	aqi: string;
	pm25: string;
	precipitation: string;
	gusts: string;
	pressure: string;
	visibility: string;
	sunrise: string;
	sunset: string;
	/** La unidad de la visibilidad —kilómetros—, ya traducida. */
	km: string;
}

const round = (value: number) => String(Math.round(value));
const oneDecimal = (value: number) => value.toFixed(1);

/**
 * Los mosaicos de métricas extra de un día (vasak-desktop#339), ya formateados.
 *
 * Son los que no entran en los cuatro anillos: el amanecer y el atardecer, el
 * índice UV, la calidad del aire (EAQI) y el PM2.5, la precipitación en mm, las
 * ráfagas, la presión y la visibilidad. Se omite el que no tiene dato —un día que
 * no es hoy no trae calidad del aire, un pronóstico viejo puede no traer alguna—,
 * así la fila muestra sólo lo que hay. Los números se formatean acá, sin
 * separador de miles, para que no dependan del idioma; las horas las formatea
 * quien llama (dependen del reloj de 12 o 24 horas), y un formateo vacío quita el
 * mosaico. La visibilidad llega en metros y se muestra en kilómetros.
 */
export function weatherTiles(
	day: DayWeather | null,
	labels: WeatherTileLabels,
	formatTime: (iso: string) => string
): WeatherTile[] {
	if (!day) return [];

	const tiles: WeatherTile[] = [];
	const push = (key: string, label: string, display: string, unit?: string) => {
		if (display !== '') tiles.push({ key, label, display, unit });
	};

	if (day.sunrise) push('sunrise', labels.sunrise, formatTime(day.sunrise));
	if (day.sunset) push('sunset', labels.sunset, formatTime(day.sunset));
	if (day.uv != null) push('uv', labels.uv, round(day.uv));
	if (day.aqi != null) push('aqi', labels.aqi, round(day.aqi));
	if (day.pm25 != null) push('pm25', labels.pm25, round(day.pm25), 'µg/m³');
	if (day.precipitation != null)
		push(
			'precipitation',
			labels.precipitation,
			oneDecimal(day.precipitation),
			day.units.precipitation ?? 'mm'
		);
	if (day.gusts != null) push('gusts', labels.gusts, round(day.gusts), day.units.wind);
	if (day.pressure != null)
		push('pressure', labels.pressure, round(day.pressure), day.units.pressure ?? 'hPa');
	if (day.visibility != null)
		push('visibility', labels.visibility, formatVisibility(day.visibility), labels.km);

	return tiles;
}

/** La visibilidad, de metros a kilómetros: un decimal por debajo de diez, entero por encima. */
function formatVisibility(meters: number): string {
	const km = meters / 1000;
	return km >= 10 ? round(km) : oneDecimal(km);
}

// ── El gráfico de las próximas horas (vasak-desktop#338) ─────────────────────────

/** Lo que `upcomingHours` de `date-board` devuelve y alimenta al gráfico. */
export interface HourlyArc {
	hours: readonly ForecastHour[];
	current: number | null;
	rain: readonly (number | null)[];
}

/** Un punto del gráfico por hora, ya ubicado, como lo dibuja el widget. */
export interface HourlyChartPoint {
	/** Posición en la ventana: 0 es la hora actual. */
	index: number;
	/** El instante de la hora; la etiqueta la formatea el componente (zona del lugar). */
	time: Date | string;
	/** La temperatura, en la unidad que ya trae el pronóstico. */
	temperature: number;
	/** La probabilidad de lluvia de 0 a 100, o `null` si el pronóstico no la trae. */
	rain: number | null;
	/** Si es la hora de ahora, para resaltarla. */
	isNow: boolean;
	/** La coordenada horizontal de 0 a 1, repartida pareja a lo ancho de la ventana. */
	x: number;
	/**
	 * La coordenada vertical de la temperatura de 0 a 1: 0 es la máxima de la
	 * ventana (arriba) y 1 la mínima (abajo), lista para multiplicar por el alto
	 * del trazo. Con una sola temperatura —o todas iguales— va al medio (0,5).
	 */
	y: number;
}

/** El gráfico por hora armado: los puntos y el rango de temperatura que abarcan. */
export interface HourlyChart {
	points: HourlyChartPoint[];
	/** La temperatura más baja de la ventana, para la escala y la etiqueta. */
	minTemp: number;
	/** La más alta. */
	maxTemp: number;
	/** Si alguna hora trae probabilidad de lluvia: sin ninguna, el widget no dibuja las barras. */
	hasRain: boolean;
}

/**
 * Las próximas horas convertidas en puntos del gráfico (vasak-desktop#338).
 *
 * Toma lo que arma `upcomingHours` —las mismas horas del arco del tablero de
 * fecha, para no repetir la elección de la ventana ni el cálculo de «ahora»— y
 * las ubica: la `x` reparte las horas parejo a lo ancho, la `y` sitúa la
 * temperatura entre la máxima y la mínima de la ventana (arriba la más alta). La
 * probabilidad de lluvia viaja tal cual para las barras. El componente sólo
 * escala estos valores al tamaño del trazo; así la cuenta se prueba sin dibujar.
 *
 * Sin horas no hay gráfico. Con una sola —o con la ventana entera a la misma
 * temperatura— la línea quedaría sin pendiente: se centra en 0,5 en vez de
 * dividir por cero.
 */
export function hourlyChart(arc: HourlyArc): HourlyChart {
	const hours = arc.hours;
	const count = hours.length;
	if (count === 0) return { points: [], minTemp: 0, maxTemp: 0, hasRain: false };

	const temperatures = hours.map((hour) => hour.temperature);
	const minTemp = Math.min(...temperatures);
	const maxTemp = Math.max(...temperatures);
	const span = maxTemp - minTemp;

	const points = hours.map((hour, index) => {
		const rawRain = arc.rain[index];
		const rain = typeof rawRain === 'number' && Number.isFinite(rawRain) ? rawRain : null;
		return {
			index,
			time: hour.time,
			temperature: hour.temperature,
			rain,
			isNow: arc.current === index,
			x: count === 1 ? 0.5 : index / (count - 1),
			y: span === 0 ? 0.5 : (maxTemp - hour.temperature) / span,
		};
	});

	return {
		points,
		minTemp,
		maxTemp,
		hasRain: points.some((point) => point.rain !== null),
	};
}
