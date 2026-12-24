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
 * el sol del lugar elegido, no el reloj de la máquina. Para un día que no es hoy
 * —un pronóstico, sin un «ahora» adentro— se usa su cara diurna, la misma que
 * muestra el icono del tablero.
 */
import weatherCodes from '@/data/weatherCodes.json';

/** Los grupos de condición que tienen su propio fondo. */
export type WeatherGroup = 'clear' | 'clouds' | 'fog' | 'rain' | 'snow' | 'storm';

/**
 * Los códigos que el servicio conoce: las claves de `weatherCodes.json`, los
 * únicos que Open-Meteo emite. Un valor fuera de este conjunto no se clasifica por
 * rango —`-1`, `70` o `100` caerían en despejado, lluvia o tormenta sin ser
 * ninguno—: cae al fondo neutro de `clouds`, como dice `weatherGroup`.
 */
const KNOWN_CODES = new Set(Object.keys(weatherCodes).map(Number));

/**
 * El grupo de un código de condición de Open-Meteo.
 *
 * Los códigos son los de `weatherCodes.json`: 0–1 despejado, 2–3 nubosidad,
 * 45/48 niebla, 51–67 y 80–82 lluvia (llovizna, lluvia y chaparrones, con o sin
 * congelación), 71–77 y 85–86 nieve, 95–99 tormenta. Un código que el servicio no
 * emite —desconocido, ausente, fuera de rango o no finito— cae a `clouds`, el
 * fondo más neutro: nunca uno alarmante por un dato que no se entiende.
 */
export function weatherGroup(code: number | null | undefined): WeatherGroup {
	if (code === null || code === undefined || !Number.isFinite(code)) return 'clouds';
	if (!KNOWN_CODES.has(code)) return 'clouds';
	if (code <= 1) return 'clear';
	if (code <= 3) return 'clouds';
	if (code === 45 || code === 48) return 'fog';
	if (code >= 71 && code <= 77) return 'snow';
	if (code === 85 || code === 86) return 'snow';
	if (code >= 95) return 'storm';
	// 51–67 (llovizna y lluvia, con y sin congelación) y 80–82 (chaparrones).
	return 'rain';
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
 * Si un «ahora» cae en un tramo de luz del lugar, por el último evento del sol que
 * ya ocurrió; `null` si ninguno ocurrió todavía (no se puede saber de estos datos).
 *
 * El `now` viene de `placeNow` (vasak-desktop#357): sus cifras de pared del lugar
 * están en los campos **UTC** de la fecha. Los amaneceres y atardeceres llegan como
 * «AAAA-MM-DDThh:mm» sin zona, en la del lugar (vasak-desktop#339); se los lee con
 * las mismas cifras de pared por UTC —`Date.UTC`— para compararlos sin que la zona
 * de la máquina los corra, el mismo recurso que `placeNow`.
 *
 * Es de día si el evento más reciente que ya ocurrió fue un amanecer, y de noche si
 * fue un atardecer. Mirar el último evento, y no «entre el amanecer y el atardecer
 * de hoy», es lo que hace bien el caso polar: cerca de los polos un tramo de luz
 * empieza un día y termina pasada la medianoche del siguiente (Open-Meteo da el
 * atardecer en la fecha de al lado), así que a la medianoche puede seguir siendo de
 * día aunque el amanecer de ese día sea más tarde. Un atardecer justo en `now`
 * cuenta como noche (el tramo de luz es abierto por ese lado). Si ningún evento
 * ocurrió —los datos empiezan después de `now`—, `null`: quien llama se queda con
 * la cara que ya trae el día.
 */
export function isDaytime(
	now: Date,
	sunrises: ReadonlyArray<string | null | undefined>,
	sunsets: ReadonlyArray<string | null | undefined>
): boolean | null {
	const t = now.getTime();
	let latest = Number.NEGATIVE_INFINITY;
	let day: boolean | null = null;
	for (const iso of sunrises) {
		const at = wallInstant(iso);
		if (at !== null && at <= t && at >= latest) {
			latest = at;
			day = true;
		}
	}
	for (const iso of sunsets) {
		const at = wallInstant(iso);
		// `>=` para que, con un amanecer y un atardecer en el mismo instante (no
		// debería pasar), gane la noche: el tramo de luz es abierto en el atardecer.
		if (at !== null && at <= t && at >= latest) {
			latest = at;
			day = false;
		}
	}
	return day;
}

/** Lo que `weatherDaylight` necesita para decidir si el día del clima es de día. */
export interface DaylightInput {
	/** Si el día que se muestra es hoy: sólo entonces hay un «ahora» adentro. */
	isToday: boolean;
	/** Con qué quedarse si no se puede leer el sol: la cara diurna/nocturna del día. */
	fallback: boolean;
	/** «Ahora» en la zona del lugar, de `placeNow`. */
	now: Date;
	/** Los amaneceres del pronóstico (`daily.sunrise`), para ubicar el tramo de luz. */
	sunrises?: ReadonlyArray<string | null | undefined>;
	/** Los atardeceres del pronóstico (`daily.sunset`). */
	sunsets?: ReadonlyArray<string | null | undefined>;
}

/**
 * Si el fondo del día que se muestra va en su cara diurna.
 *
 * Para **hoy** se decide con el sol del lugar (`isDaytime`): el fondo sigue al
 * amanecer y al atardecer de la ciudad elegida, no al reloj de la máquina. Si antes
 * de `now` no hay ningún evento del sol en el pronóstico —uno guardado de una
 * versión anterior del pedido, o `now` antes del primer amanecer que trae—, o para
 * cualquier **otro día** —un resumen, sin un «ahora» adentro—, se usa la cara que ya
 * trae el día (`fallback`), la misma con la que el tablero elige el icono (`is_day`
 * de Open-Meteo, que acierta en el día polar).
 */
export function weatherDaylight(input: DaylightInput): boolean {
	if (input.isToday) {
		const day = isDaytime(input.now, input.sunrises ?? [], input.sunsets ?? []);
		if (day !== null) return day;
	}
	return input.fallback;
}
