import { describe, expect, test } from 'bun:test';
import { isDaytime, weatherDaylight, weatherGroup, weatherScene } from '@/tools/weather-scene';

/**
 * El fondo dinámico del widget de clima (vasak-desktop#341).
 *
 * El `now` se arma siempre con `Date.UTC`, como lo hace `placeNow`: las cifras de
 * pared del lugar viven en los campos UTC, así la prueba no depende de la zona de
 * la máquina.
 */
const wall = (h: number, min = 0): Date => new Date(Date.UTC(2026, 5, 15, h, min, 0));

describe('el grupo de condición de un código de Open-Meteo', () => {
	test('0 y 1 son despejado', () => {
		expect(weatherGroup(0)).toBe('clear');
		expect(weatherGroup(1)).toBe('clear');
	});

	test('2 y 3 son nublado, y el borde con despejado no se corre', () => {
		expect(weatherGroup(2)).toBe('clouds');
		expect(weatherGroup(3)).toBe('clouds');
	});

	test('45 y 48 son niebla, y el 4 al 44 no lo son', () => {
		expect(weatherGroup(45)).toBe('fog');
		expect(weatherGroup(48)).toBe('fog');
		expect(weatherGroup(46)).toBe('clouds');
	});

	test('llovizna, lluvia y chaparrones son lluvia', () => {
		for (const code of [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82]) {
			expect(weatherGroup(code)).toBe('rain');
		}
	});

	test('la nieve y los chubascos de nieve son nieve', () => {
		for (const code of [71, 73, 75, 77, 85, 86]) {
			expect(weatherGroup(code)).toBe('snow');
		}
	});

	test('la tormenta, con o sin granizo, es tormenta', () => {
		for (const code of [95, 96, 99]) {
			expect(weatherGroup(code)).toBe('storm');
		}
	});

	test('los bordes entre rangos no se corren', () => {
		expect(weatherGroup(3)).toBe('clouds');
		expect(weatherGroup(45)).toBe('fog');
		expect(weatherGroup(67)).toBe('rain');
		expect(weatherGroup(71)).toBe('snow');
		expect(weatherGroup(82)).toBe('rain');
		expect(weatherGroup(85)).toBe('snow');
		expect(weatherGroup(86)).toBe('snow');
		expect(weatherGroup(95)).toBe('storm');
	});

	test('un código desconocido, ausente o inválido cae a nublado', () => {
		expect(weatherGroup(null)).toBe('clouds');
		expect(weatherGroup(undefined)).toBe('clouds');
		expect(weatherGroup(Number.NaN)).toBe('clouds');
		expect(weatherGroup(Number.POSITIVE_INFINITY)).toBe('clouds');
		expect(weatherGroup(50)).toBe('clouds');
	});

	test('un código fuera de rango o que el servicio no emite cae a nublado', () => {
		for (const code of [-1, 70, 83, 84, 100]) {
			expect(weatherGroup(code)).toBe('clouds');
		}
		expect(weatherScene(70, true)).toBe('clouds-day');
		expect(weatherScene(100, false)).toBe('clouds-night');
	});
});

describe('la escena de la tarjeta', () => {
	test('despejado de día y de noche', () => {
		expect(weatherScene(0, true)).toBe('clear-day');
		expect(weatherScene(0, false)).toBe('clear-night');
	});

	test('nublado, lluvia, nieve, tormenta y niebla', () => {
		expect(weatherScene(3, true)).toBe('clouds-day');
		expect(weatherScene(61, false)).toBe('rain-night');
		expect(weatherScene(73, true)).toBe('snow-day');
		expect(weatherScene(95, false)).toBe('storm-night');
		expect(weatherScene(45, true)).toBe('fog-day');
	});

	test('sin código, es nublado', () => {
		expect(weatherScene(null, true)).toBe('clouds-day');
		expect(weatherScene(undefined, false)).toBe('clouds-night');
	});
});

describe('si ahora es de día en el lugar', () => {
	const SUNRISES = ['2026-06-15T07:30'];
	const SUNSETS = ['2026-06-14T18:44', '2026-06-15T18:45'];

	test('antes del primer evento del sol no se sabe', () => {
		expect(isDaytime(wall(3), ['2026-06-15T07:30'], ['2026-06-15T18:45'])).toBeNull();
	});

	test('con el atardecer de ayer a la vista, antes del amanecer es de noche', () => {
		expect(isDaytime(wall(7, 29), SUNRISES, SUNSETS)).toBe(false);
		expect(isDaytime(wall(3), SUNRISES, SUNSETS)).toBe(false);
	});

	test('justo en el amanecer ya es de día', () => {
		expect(isDaytime(wall(7, 30), SUNRISES, SUNSETS)).toBe(true);
	});

	test('al mediodía es de día', () => {
		expect(isDaytime(wall(12), SUNRISES, SUNSETS)).toBe(true);
	});

	test('un minuto antes del atardecer es de día', () => {
		expect(isDaytime(wall(18, 44), SUNRISES, SUNSETS)).toBe(true);
	});

	test('justo en el atardecer ya es de noche', () => {
		expect(isDaytime(wall(18, 45), SUNRISES, SUNSETS)).toBe(false);
	});

	test('después del atardecer es de noche', () => {
		expect(isDaytime(wall(22), SUNRISES, SUNSETS)).toBe(false);
	});

	test('si un amanecer y un atardecer caen en el mismo instante, gana la noche', () => {
		expect(isDaytime(wall(10), ['2026-06-15T10:00'], ['2026-06-15T10:00'])).toBe(false);
	});

	test('el tramo de luz polar que cruza la medianoche sigue siendo de día', () => {
		const now = new Date(Date.UTC(2026, 11, 24, 0, 0));
		const sunrises = ['2026-12-23T02:20', '2026-12-24T02:23'];
		const sunsets = ['2026-12-24T00:07', '2026-12-25T00:07'];
		// El último evento que ya ocurrió es el amanecer del 23: sigue de día...
		expect(isDaytime(now, sunrises, sunsets)).toBe(true);
		// ...y pasado el atardecer del 24 a las 00:07 ya es de noche.
		expect(isDaytime(new Date(Date.UTC(2026, 11, 24, 0, 8)), sunrises, sunsets)).toBe(false);
	});

	test('las horas que no se pueden leer y los arreglos vacíos dan null', () => {
		expect(isDaytime(wall(12), ['mañana'], ['', null, undefined])).toBeNull();
		expect(isDaytime(wall(12), [], [])).toBeNull();
		expect(isDaytime(wall(12), [null], [undefined])).toBeNull();
	});

	test('una hora ilegible se ignora y las otras deciden', () => {
		expect(isDaytime(wall(12), ['mañana', '2026-06-15T07:30'], [null])).toBe(true);
	});
});

describe('el día o la noche del fondo según el día que se muestra', () => {
	const sun = { sunrises: ['2026-06-15T07:30'], sunsets: ['2026-06-14T18:44', '2026-06-15T18:45'] };

	test('hoy decide el sol del lugar, de día y de noche, aunque el fallback diga otra cosa', () => {
		expect(weatherDaylight({ isToday: true, fallback: false, now: wall(12), ...sun })).toBe(true);
		expect(weatherDaylight({ isToday: true, fallback: true, now: wall(22), ...sun })).toBe(false);
	});

	test('hoy sin eventos del sol, o sin ninguno anterior a ahora, cae al fallback', () => {
		expect(weatherDaylight({ isToday: true, fallback: true, now: wall(22) })).toBe(true);
		expect(weatherDaylight({ isToday: true, fallback: false, now: wall(12) })).toBe(false);
		expect(
			weatherDaylight({ isToday: true, fallback: true, now: wall(12), sunrises: [], sunsets: [] })
		).toBe(true);
		expect(
			weatherDaylight({
				isToday: true,
				fallback: false,
				now: wall(3),
				sunrises: ['2026-06-15T07:30'],
				sunsets: ['2026-06-15T18:45'],
			})
		).toBe(false);
		expect(
			weatherDaylight({
				isToday: true,
				fallback: true,
				now: wall(3),
				sunrises: ['2026-06-15T07:30'],
				sunsets: ['2026-06-15T18:45'],
			})
		).toBe(true);
	});

	test('otro día ignora el sol y usa el fallback', () => {
		expect(weatherDaylight({ isToday: false, fallback: true, now: wall(22), ...sun })).toBe(true);
		expect(weatherDaylight({ isToday: false, fallback: false, now: wall(12), ...sun })).toBe(false);
	});
});
