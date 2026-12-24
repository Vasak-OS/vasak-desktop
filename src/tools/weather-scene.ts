/**
 * El fondo dinámico del widget de clima (vasak-desktop#341), sin Vue.
 *
 * Decide, a partir del código de condición de Open-Meteo y de si es de día o de
 * noche, qué «escena» pinta la tarjeta: `clear-day`, `rain-night`, etc. La escena
 * es sólo una clave; el gradiente que le corresponde vive en el `<style>` de
 * `WeatherWidget.vue`, derivado de las variables del esquema de VasakOS
 * (`--use-*`) con `color-mix`, nunca de colores literales ni de una paleta ajena
 * (decisión 8). Acá se cuenta lo que se prueba: a qué grupo cae cada código y si
 * el día del clima es de día o de noche en la zona horaria del lugar.
 *
 * El día y la noche se deciden con el amanecer y el atardecer que agregó
 * vasak-desktop#339, leídos en la zona del lugar (vasak-desktop#357): el límite es
 * el sol del lugar elegido, no `is_day` del reloj de la máquina. Para un día que
 * no es hoy —un pronóstico, sin un «ahora» adentro— se usa su cara diurna, la
 * misma que muestra el icono del tablero.
 */

/** Los grupos de condición que tienen su propio fondo. */
export type WeatherGroup = 'clear' | 'clouds' | 'fog' | 'rain' | 'snow' | 'storm';

/**
 * El grupo de un código de condición de Open-Meteo.
 *
 * Los códigos son los de `weatherCodes.json`: 0–1 despejado, 2–3 nubosidad,
 * 45/48 niebla, 51–67 y 80–82 lluvia (llovizna, lluvia y chaparrones, con o sin
 * congelación), 71–77 y 85–86 nieve, 95–99 tormenta. Un código desconocido o
 * ausente cae a `clouds`, el fondo más neutro: nunca uno alarmante por un dato
 * que no se entiende.
 */
export function weatherGroup(code: number | null | undefined): WeatherGroup {
	if (code === null || code === undefined || !Number.isFinite(code)) return 'clouds';
	if (code <= 1) return 'clear';
	if (code <= 3) return 'clouds';
	if (code === 45 || code === 48) return 'fog';
	if (code >= 71 && code <= 77) return 'snow';
	if (code === 85 || code === 86) return 'snow';
	if (code >= 95) return 'storm';
	// 51–67 (llovizna y lluvia, con y sin congelación) y 80–82 (chaparrones).
	if (code >= 51 && code <= 82) return 'rain';
	return 'clouds';
}

/** La clave de escena de la tarjeta: el grupo más `-day` o `-night`. */
export function weatherScene(code: number | null | undefined, isDay: boolean): string {
	return `${weatherGroup(code)}-${isDay ? 'day' : 'night'}`;
}

/** Las cifras de pared «AAAA-MM-DDThh:mm» como instante comparable, o `null`. */
function wallInstant(iso: string | null | undefined): number | null {
	if (!iso) return null;
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
	if (!match) return null;
	return Date.UTC(
		Number(match[1]),
		Number(match[2]) - 1,
		Number(match[3]),
		Number(match[4]),
		Number(match[5])
	);
}

/**
 * Si un «ahora» cae entre el amanecer y el atardecer de su día, en la zona del
 * lugar; `null` si no se puede saber.
 *
 * El `now` viene de `placeNow` (vasak-desktop#357): sus cifras de pared del lugar
 * están en los campos **UTC** de la fecha. El amanecer y el atardecer llegan como
 * «AAAA-MM-DDThh:mm» sin zona, en la del lugar (vasak-desktop#339). Se los lee con
 * las mismas cifras de pared por UTC —`Date.UTC`— para compararlos sin que la zona
 * de la máquina los corra, el mismo recurso que usa `placeNow`. Es de día desde el
 * amanecer (inclusive) hasta el atardecer (exclusive). Si alguna hora no se puede
 * leer, `null`: quien llama decide con qué quedarse.
 */
export function isDaytime(
	now: Date,
	sunrise: string | null | undefined,
	sunset: string | null | undefined
): boolean | null {
	const dawn = wallInstant(sunrise);
	const dusk = wallInstant(sunset);
	if (dawn === null || dusk === null) return null;
	const t = now.getTime();
	return t >= dawn && t < dusk;
}

/** Lo que `weatherDaylight` necesita para decidir si el día del clima es de día. */
export interface DaylightInput {
	/** Si el día que se muestra es hoy: sólo entonces hay un «ahora» adentro. */
	isToday: boolean;
	/** Con qué quedarse si no se puede leer el sol: la cara diurna/nocturna del día. */
	fallback: boolean;
	/** «Ahora» en la zona del lugar, de `placeNow`. */
	now: Date;
	sunrise?: string | null;
	sunset?: string | null;
}

/**
 * Si el fondo del día que se muestra va en su cara diurna.
 *
 * Para **hoy** se decide con el sol del lugar (`isDaytime`): el fondo sigue al
 * amanecer y al atardecer de la ciudad elegida, no al reloj de la máquina. Si ese
 * día no trae sus horas de sol —un pronóstico guardado de una versión anterior del
 * pedido—, o para cualquier **otro día** —un resumen, sin un «ahora» adentro—, se
 * usa la cara que ya trae el día (`fallback`), la misma con la que el tablero
 * elige el icono.
 */
export function weatherDaylight(input: DaylightInput): boolean {
	if (input.isToday) {
		const day = isDaytime(input.now, input.sunrise, input.sunset);
		if (day !== null) return day;
	}
	return input.fallback;
}
