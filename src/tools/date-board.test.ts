/**
 * Las cuentas del tablero de fecha: de dónde sale cada cosa que dibuja.
 *
 * Los componentes (el mes, la lista, el arco, los anillos) los prueba
 * vue-libvasak montados. Acá se prueba cómo el escritorio les arma los datos a
 * partir de lo que ya tiene: el pronóstico de Open-Meteo que comparte con el
 * widget y el menú, y las veces de eventos del almacén de vasak-accounts.
 *
 * La zona horaria se fija en la de Buenos Aires (UTC−3), donde un evento
 * flotante o de día completo leído como instante cae corrido.
 */

process.env.TZ = 'America/Argentina/Buenos_Aires';

import { describe, expect, test } from 'bun:test';
import { entriesOn, type ForecastHour, markedDates, toIsoDate } from '@vasakgroup/vue-libvasak';
import type { CalendarOccurrence } from '@/services/calendar.service';
import {
	ARC_HOURS,
	type DayWeather,
	dayWeather,
	type ForecastData,
	gridRange,
	occurrenceKey,
	placeNow,
	relativeDayLabel,
	ringFill,
	toCalendarEntry,
	upcomingHours,
	wallDate,
	weatherIcon,
	weatherRings,
} from '@/tools/date-board';
import { hourlyChart } from '@/tools/weather-widget';
import { hourLabel } from '../../tests/support/hour-label';

const occurrence = (extra: Partial<CalendarOccurrence> = {}): CalendarOccurrence => ({
	event_id: 'cuenta/7',
	occurrence_id: '',
	calendar_id: 'cuenta/1',
	title: 'Daily',
	start: '2026-03-23T13:00:00Z',
	end: '2026-03-23T13:30:00Z',
	all_day: false,
	floating: false,
	color: '#1e88e5',
	calendar: 'Trabajo',
	...extra,
});

describe('los eventos del almacén', () => {
	test('una vez de evento pasa a la forma del calendario, con su lugar y su calendario', () => {
		const entry = toCalendarEntry(occurrence(), 'Sala 3');

		expect(entry).toEqual({
			id: 'cuenta/7#',
			title: 'Daily',
			start: '2026-03-23T13:00:00Z',
			end: '2026-03-23T13:30:00Z',
			allDay: false,
			location: 'Sala 3',
			calendar: 'Trabajo',
			color: '#1e88e5',
		});
		expect(toCalendarEntry(occurrence({ calendar: null }), '').location).toBeNull();
	});

	test('cada vez de un evento que se repite tiene su clave', () => {
		expect(occurrenceKey(occurrence({ occurrence_id: '5' }))).not.toBe(
			occurrenceKey(occurrence({ occurrence_id: '6' }))
		);
	});

	test('un evento flotante se lee con su hora de pared, no corrido tres horas', () => {
		// «A las 10 donde esté»: el almacén lo manda como 10:00Z.
		const entry = toCalendarEntry(
			occurrence({ start: '2026-03-23T10:00:00Z', end: '2026-03-23T11:00:00Z', floating: true })
		);

		expect((entry.start as Date).getHours()).toBe(10);
		expect((entry.end as Date).getHours()).toBe(11);
	});

	test('uno de día completo cae en su día, no en el anterior', () => {
		const entry = toCalendarEntry(
			occurrence({
				start: '2026-03-23T00:00:00Z',
				end: '2026-03-24T00:00:00Z',
				all_day: true,
				floating: true,
			})
		);

		expect(markedDates([entry])).toEqual(['2026-03-23']);
		expect(entriesOn([entry], '2026-03-22')).toEqual([]);
	});

	test('se pide la cuadrícula entera del mes, de medianoche a medianoche local', () => {
		// Marzo de 2026 con la semana en lunes: del 23 de febrero al 5 de abril.
		const range = gridRange('2026-03', 1);

		expect(range?.from).toBe(new Date(2026, 1, 23).toISOString());
		expect(range?.to).toBe(new Date(2026, 3, 6).toISOString());
		expect(gridRange('no-es-un-mes', 1)).toBeNull();
	});

	test('mañana, hoy y ayer se dicen; lo demás no', () => {
		expect(relativeDayLabel('2026-03-23', '2026-03-22', 'es')).toBe('mañana');
		expect(relativeDayLabel('2026-03-22', '2026-03-22', 'es')).toBe('hoy');
		expect(relativeDayLabel('2026-03-21', '2026-03-22', 'es')).toBe('ayer');
		expect(relativeDayLabel('2026-03-25', '2026-03-22', 'es')).toBe('');
	});
});

/** Un pronóstico como el de Open-Meteo con `timezone=auto`, desde el 22/03 a las 00. */
function forecast(): ForecastData {
	const time: string[] = [];
	const temperature_2m: number[] = [];
	const weather_code: number[] = [];
	const is_day: number[] = [];
	const precipitation_probability: number[] = [];
	const relative_humidity_2m: number[] = [];
	const apparent_temperature: number[] = [];
	const wind_speed_10m: number[] = [];
	for (let h = 0; h < 48; h += 1) {
		const day = 22 + Math.floor(h / 24);
		const hour = h % 24;
		time.push(`2026-03-${day}T${String(hour).padStart(2, '0')}:00`);
		temperature_2m.push(h);
		weather_code.push(h < 24 ? 0 : 61);
		is_day.push(hour >= 7 && hour < 20 ? 1 : 0);
		precipitation_probability.push(h < 24 ? 10 : 80);
		relative_humidity_2m.push(h < 24 ? 50 : 90);
		apparent_temperature.push(h - 2);
		wind_speed_10m.push(h < 24 ? 10 : 30);
	}
	return {
		current: {
			temperature_2m: 10.6,
			is_day: 0,
			weather_code: 0,
			relative_humidity_2m: 71,
			apparent_temperature: 9.1,
			wind_speed_10m: 6,
		},
		current_units: { temperature_2m: '°C', wind_speed_10m: 'km/h' },
		hourly: {
			time,
			temperature_2m,
			weather_code,
			is_day,
			precipitation_probability,
			relative_humidity_2m,
			apparent_temperature,
			wind_speed_10m,
		},
		daily: {
			time: ['2026-03-22', '2026-03-23'],
			weather_code: [0, 61],
			temperature_2m_max: [12, 15],
			temperature_2m_min: [3, 8],
			precipitation_probability_max: [10, 80],
			wind_speed_10m_max: [14, 35],
		},
	};
}

/** «Ahora» como lo recibe el arco: el reloj de la máquina puesto en el marco de `placeNow`, sin desfase de lugar. */
const here = (...parts: [number, number, number, number?, number?]): Date =>
	placeNow(null, new Date(...parts));

/** Las etiquetas que verá quien usa el sistema: `HourlyForecast` las formatea con este mismo helper. */
const labelsOf = (hours: ForecastHour[], utcOffsetSeconds: number): string[] =>
	hours.map((hour) => hourLabel(hour.time, utcOffsetSeconds));

describe('el arco de las próximas horas', () => {
	test('empieza en la hora en curso, que es la resaltada, y sigue seis más', () => {
		const { hours, current, utcOffsetSeconds } = upcomingHours(
			forecast(),
			here(2026, 2, 22, 22, 41),
			(code) => (code === 0 ? 'Despejado' : 'Lluvia')
		);

		expect(hours).toHaveLength(ARC_HOURS);
		expect(ARC_HOURS).toBe(7);
		expect(current).toBe(0);
		expect(labelsOf(hours, utcOffsetSeconds)[0]).toBe('22:00');
		expect(hours[0]?.temperature).toBe(22);
		expect(hours[0]?.description).toBe('Despejado');
		// De noche, el icono de noche; y pasada la medianoche, el día siguiente.
		expect(hours[0]?.icon).toBe('weather-clear-night');
		expect(labelsOf(hours, utcOffsetSeconds)[2]).toBe('00:00');
		expect(hours[2]?.temperature).toBe(24);
		expect(hours[2]?.description).toBe('Lluvia');
	});

	test('cerca del final del pronóstico trae las que queden', () => {
		expect(upcomingHours(forecast(), here(2026, 2, 23, 21, 5)).hours).toHaveLength(3);
	});

	test('sin horas guardadas, o sin la hora en curso, no hay arco', () => {
		const old: ForecastData = {
			current: { temperature_2m: 10 },
			daily: { time: ['2026-03-22'], temperature_2m_max: [12] },
		};

		const empty = { hours: [], current: null, utcOffsetSeconds: 0, rain: [] };
		expect(upcomingHours(old, here(2026, 2, 22, 22))).toEqual(empty);
		expect(upcomingHours(forecast(), here(2026, 2, 25, 10))).toEqual(empty);
		expect(upcomingHours(null, here(2026, 2, 22))).toEqual(empty);
	});

	test('el icono sale del tema, con un respaldo estándar para un código que no se conoce', () => {
		expect(weatherIcon(0, true)).toBe('weather-clear');
		expect(weatherIcon(0, false)).toBe('weather-clear-night');
		expect(weatherIcon(1234, true)).toBe('weather-severe-alert');
		expect(weatherIcon(null, true)).toBe('weather-severe-alert');
	});
});

describe('el clima de un día', () => {
	test('hoy es lo de ahora: la temperatura, el viento, la humedad y la sensación de current', () => {
		const day = dayWeather(forecast(), '2026-03-22', here(2026, 2, 22, 22, 41));

		expect(day).toMatchObject({
			temperature: 10.6,
			max: 12,
			min: 3,
			code: 0,
			isDay: false,
			wind: 6,
			humidity: 71,
			feelsLike: 9.1,
			units: { temperature: '°C', wind: 'km/h' },
		});
		// La lluvia, de la hora en curso.
		expect(day?.rain).toBe(10);
	});

	test('otro día es su resumen: la máxima, el viento máximo, la humedad media y la lluvia más probable', () => {
		const day = dayWeather(forecast(), '2026-03-23', here(2026, 2, 22, 22, 41));

		expect(day).toMatchObject({
			temperature: 15,
			max: 15,
			min: 8,
			code: 61,
			wind: 35,
			humidity: 90,
			rain: 80,
		});
		// La sensación máxima de sus horas: la última, 47 − 2.
		expect(day?.feelsLike).toBe(45);
	});

	test('un día fuera del pronóstico no tiene clima', () => {
		expect(dayWeather(forecast(), '2026-04-10', here(2026, 2, 22))).toBeNull();
		expect(dayWeather(null, '2026-03-22', here(2026, 2, 22))).toBeNull();
	});

	test('lo guardado por una versión anterior, sin horas ni viento, igual da el día', () => {
		const old: ForecastData = {
			current: { temperature_2m: 10, is_day: 1, weather_code: 3 },
			current_units: { temperature_2m: '°C' },
			daily: {
				time: ['2026-03-22'],
				weather_code: [3],
				temperature_2m_max: [12],
				temperature_2m_min: [3],
			},
		};
		const day = dayWeather(old, '2026-03-22', here(2026, 2, 22, 12));

		expect(day).toMatchObject({
			temperature: 10,
			code: 3,
			wind: null,
			humidity: null,
			rain: null,
			feelsLike: null,
		});
	});
});

/**
 * Las métricas extra del día (vasak-desktop#339): el pronóstico de `forecast()` más
 * lo que suma el pedido nuevo —ráfagas, presión, UV, visibilidad, precipitación,
 * amanecer y atardecer— y la calidad del aire de «ahora».
 */
function withExtras(): ForecastData {
	const base = forecast();
	const hours = base.hourly?.time?.length ?? 0;
	const hourly = base.hourly;
	if (!hourly || !base.daily) throw new Error('el pronóstico de prueba no trae horas');
	// Hoy (0-23): presión 1000, ráfagas 20 (pico 40), UV 2 (pico 7), visibilidad 10000.
	// Mañana (24-47): presión 1010, ráfagas 50 (pico 90), UV 3 (pico 5), visibilidad 6000.
	const today = (h: number) => h < 24;
	return {
		...base,
		current: {
			...(base.current ?? {}),
			wind_gusts_10m: 22.4,
			surface_pressure: 1013.4,
			uv_index: 5.6,
			precipitation: 0.2,
		},
		current_units: {
			...(base.current_units ?? {}),
			surface_pressure: 'hPa',
		},
		hourly: {
			...hourly,
			wind_gusts_10m: Array.from({ length: hours }, (_, h) =>
				today(h) ? (h === 15 ? 40 : 20) : h === 40 ? 90 : 50
			),
			surface_pressure: Array.from({ length: hours }, (_, h) => (today(h) ? 1000 : 1010)),
			uv_index: Array.from({ length: hours }, (_, h) =>
				today(h) ? (h === 13 ? 7 : 2) : h === 13 + 24 ? 5 : 3
			),
			visibility: Array.from({ length: hours }, (_, h) => (today(h) ? 10000 : 6000)),
		},
		daily: {
			...base.daily,
			sunrise: ['2026-03-22T06:48', '2026-03-23T06:49'],
			sunset: ['2026-03-22T19:07', '2026-03-23T19:05'],
			precipitation_sum: [1.5, 12.25],
			wind_gusts_10m_max: [44, 95],
			uv_index_max: [7.3, 5.1],
		},
		air_quality: { current: { time: '2026-03-22T22:00', european_aqi: 38, pm2_5: 9.7 } },
	};
}

describe('las métricas extra del clima de un día (vasak-desktop#339)', () => {
	const now = here(2026, 2, 22, 22, 41);

	test('hoy trae lo de ahora: presión, ráfagas y UV de current, y la calidad del aire', () => {
		const day = dayWeather(withExtras(), '2026-03-22', now);

		expect(day).toMatchObject({
			pressure: 1013.4,
			gusts: 22.4,
			uv: 5.6,
			aqi: 38,
			pm25: 9.7,
		});
	});

	test('hoy trae la visibilidad de la hora en curso, la lluvia del día y el sol', () => {
		const day = dayWeather(withExtras(), '2026-03-22', now);

		expect(day).toMatchObject({
			visibility: 10000,
			precipitation: 1.5,
			sunrise: '2026-03-22T06:48',
			sunset: '2026-03-22T19:07',
		});
	});

	test('otro día es su resumen: presión y visibilidad medias, ráfagas y UV máximos', () => {
		const day = dayWeather(withExtras(), '2026-03-23', now);

		expect(day).toMatchObject({
			pressure: 1010,
			gusts: 95,
			uv: 5.1,
			visibility: 6000,
			precipitation: 12.25,
			sunrise: '2026-03-23T06:49',
			sunset: '2026-03-23T19:05',
		});
	});

	test('la calidad del aire es de «ahora»: otro día no la trae', () => {
		const day = dayWeather(withExtras(), '2026-03-23', now);

		expect(day?.aqi).toBeNull();
		expect(day?.pm25).toBeNull();
	});

	test('si el resumen diario no trae ráfagas ni UV máximos, salen de las horas del día', () => {
		const weather = withExtras();
		if (weather.daily) {
			weather.daily.wind_gusts_10m_max = undefined;
			weather.daily.uv_index_max = undefined;
		}
		const day = dayWeather(weather, '2026-03-23', now);

		expect(day?.gusts).toBe(90);
		expect(day?.uv).toBe(5);
	});

	test('lo que falta queda en null y no rompe el día', () => {
		// El pronóstico de siempre, sin ninguna de las métricas nuevas.
		const today = dayWeather(forecast(), '2026-03-22', now);
		const other = dayWeather(forecast(), '2026-03-23', now);

		for (const day of [today, other]) {
			expect(day).not.toBeNull();
			expect(day?.gusts ?? null).toBeNull();
			expect(day?.uv ?? null).toBeNull();
			expect(day?.visibility ?? null).toBeNull();
			expect(day?.precipitation ?? null).toBeNull();
			expect(day?.sunrise ?? null).toBeNull();
			expect(day?.sunset ?? null).toBeNull();
			expect(day?.aqi ?? null).toBeNull();
			expect(day?.pm25 ?? null).toBeNull();
		}
		expect(today?.pressure ?? null).toBeNull();
	});

	test('un valor que no es número (NaN) no se muestra', () => {
		const weather = withExtras();
		if (weather.current) weather.current.uv_index = Number.NaN;
		if (weather.air_quality?.current) weather.air_quality.current.pm2_5 = Number.NaN;
		const day = dayWeather(weather, '2026-03-22', now);

		expect(day?.uv).toBeNull();
		expect(day?.pm25).toBeNull();
		expect(day?.aqi).toBe(38);
	});

	test('las unidades de presión y precipitación salen del pronóstico, o de hPa y mm', () => {
		const custom = withExtras();
		custom.current_units = { ...custom.current_units, surface_pressure: 'inHg' };
		custom.hourly_units = { precipitation: 'inch' };

		expect(dayWeather(custom, '2026-03-22', now)?.units).toMatchObject({
			pressure: 'inHg',
			precipitation: 'inch',
		});
		expect(dayWeather(forecast(), '2026-03-22', now)?.units).toMatchObject({
			pressure: 'hPa',
			precipitation: 'mm',
		});
	});

	test('los cuatro anillos no cambian con las métricas extra', () => {
		const labels = { wind: 'Viento', humidity: 'Humedad', rain: 'Lluvia', feelsLike: 'Sensación' };
		const rings = weatherRings(dayWeather(withExtras(), '2026-03-22', now), labels);

		expect(rings.map((ring) => ring.key)).toEqual(['wind', 'humidity', 'rain', 'feelsLike']);
		expect(rings).toEqual(weatherRings(dayWeather(forecast(), '2026-03-22', now), labels));
	});
});

describe('«ahora» y «hoy» en la zona del lugar elegido (vasak-desktop#357)', () => {
	// La máquina está en Buenos Aires (UTC−3). Este instante es el 22/03 12:30
	// allá, pero ya el 23/03 00:30 en Tokio (+9 h).
	const tokyoInstant = new Date('2026-03-22T15:30:00Z');
	// Y éste es el 23/03 02:30 en Buenos Aires, pero todavía el 22/03 19:30 en Honolulu (−10 h).
	const honoluluInstant = new Date('2026-03-23T05:30:00Z');
	const tokyo = (): ForecastData => ({ ...forecast(), utc_offset_seconds: 32400 });
	const honolulu = (): ForecastData => ({ ...forecast(), utc_offset_seconds: -36000 });

	test('una ciudad adelantada cruza al día siguiente que marca la máquina', () => {
		const placed = placeNow(tokyo(), tokyoInstant);

		expect(toIsoDate(tokyoInstant)).toBe('2026-03-22');
		expect(wallDate(placed)).toBe('2026-03-23');
		expect([placed.getUTCHours(), placed.getUTCMinutes()]).toEqual([0, 30]);
	});

	test('una ciudad atrasada se queda en el día anterior al que marca la máquina', () => {
		const placed = placeNow(honolulu(), honoluluInstant);

		expect(toIsoDate(honoluluInstant)).toBe('2026-03-23');
		expect(wallDate(placed)).toBe('2026-03-22');
		expect([placed.getUTCHours(), placed.getUTCMinutes()]).toEqual([19, 30]);
	});

	test('sin desfase guardado, ahora y hoy son los de la máquina, como antes', () => {
		for (const weather of [forecast(), null, { ...forecast(), utc_offset_seconds: Number.NaN }]) {
			const placed = placeNow(weather, tokyoInstant);

			// 12:30 del 22/03 en Buenos Aires.
			expect(wallDate(placed)).toBe('2026-03-22');
			expect([placed.getUTCHours(), placed.getUTCMinutes()]).toEqual([12, 30]);
			const { hours, current, utcOffsetSeconds } = upcomingHours(forecast(), placed);
			expect(current).toBe(0);
			expect(utcOffsetSeconds).toBe(0);
			expect(labelsOf(hours, utcOffsetSeconds)[0]).toBe('12:00');
		}
	});

	test('el arco resalta la hora en curso del lugar, no la de la máquina', () => {
		const weather = tokyo();
		const { hours, current, utcOffsetSeconds } = upcomingHours(
			weather,
			placeNow(weather, tokyoInstant)
		);

		expect(current).toBe(0);
		expect(utcOffsetSeconds).toBe(32400);
		// 00:00 del 23/03 en Tokio = 15:00Z del 22/03.
		expect(hours[0]?.time.toISOString()).toBe('2026-03-22T15:00:00.000Z');
		expect(labelsOf(hours, utcOffsetSeconds)[0]).toBe('00:00');
	});

	test('el arco de una ciudad atrasada también encuentra su hora', () => {
		const weather = honolulu();
		const { hours, current, utcOffsetSeconds } = upcomingHours(
			weather,
			placeNow(weather, honoluluInstant)
		);

		expect(current).toBe(0);
		expect(utcOffsetSeconds).toBe(-36000);
		// 19:00 del 22/03 en Honolulu = 05:00Z del 23/03.
		expect(hours[0]?.time.toISOString()).toBe('2026-03-23T05:00:00.000Z');
		expect(labelsOf(hours, utcOffsetSeconds)[0]).toBe('19:00');
	});

	test('hoy es el día de ahora del lugar, con la temperatura de current', () => {
		const weather = tokyo();
		const placed = placeNow(weather, tokyoInstant);
		const today = dayWeather(weather, wallDate(placed), placed);

		expect(today?.date).toBe('2026-03-23');
		// La temperatura de ahora, no el resumen de máxima y mínima del día.
		expect(today?.temperature).toBe(10.6);
		expect(today?.max).toBe(15);
	});

	test('el día de la máquina, con el desfase del lugar, ya no es hoy', () => {
		const weather = tokyo();
		const placed = placeNow(weather, tokyoInstant);
		const machineDay = dayWeather(weather, '2026-03-22', placed);

		// El 22 es ayer en Tokio: su resumen (la máxima), no la temperatura de ahora.
		expect(machineDay?.temperature).toBe(12);
	});
});

describe('qué tan lleno va cada anillo', () => {
	test('humedad y lluvia son porcentajes; sin dato, sin anillo', () => {
		expect(ringFill('humidity', 71)).toBe(71);
		expect(ringFill('rain', 140)).toBe(100);
		expect(ringFill('rain', null)).toBeNull();
	});

	test('el viento va contra 60 km/h, y el mismo viento llena lo mismo en otra unidad', () => {
		expect(ringFill('wind', 30, 'km/h')).toBe(50);
		expect(ringFill('wind', 30 / 3.6, 'm/s')).toBeCloseTo(50, 5);
		expect(ringFill('wind', 200, 'km/h')).toBe(100);
	});

	test('la sensación, de −10° a 40°, también en Fahrenheit', () => {
		expect(ringFill('feelsLike', 15, '°C')).toBe(50);
		expect(ringFill('feelsLike', 59, '°F')).toBeCloseTo(50, 5);
		expect(ringFill('feelsLike', -30, '°C')).toBe(0);
	});
});

describe('los cuatro anillos del día', () => {
	const labels = { wind: 'Viento', humidity: 'Humedad', rain: 'Lluvia', feelsLike: 'Sensación' };
	const day: DayWeather = {
		date: '2026-03-22',
		temperature: 20,
		max: 24,
		min: 14,
		code: 2,
		isDay: true,
		wind: 30,
		humidity: 54,
		rain: 10,
		feelsLike: 15,
		units: { temperature: '°C', wind: 'km/h' },
	};

	test('sin día, ninguno', () => {
		expect(weatherRings(null, labels)).toEqual([]);
	});

	test('viento con su unidad, humedad y lluvia en %, sensación en grados', () => {
		const rings = weatherRings(day, labels);
		expect(rings.map((r) => r.key)).toEqual(['wind', 'humidity', 'rain', 'feelsLike']);
		expect(rings[0]).toMatchObject({ label: 'Viento', display: '30', unit: 'km/h', value: 50 });
		expect(rings[1]).toMatchObject({ display: '54%', value: 54 });
		expect(rings[2]).toMatchObject({ display: '10%', value: 10 });
		expect(rings[3]).toMatchObject({ display: '15°', value: 50 });
	});

	test('un dato que falta sale como «–» y sin anillo', () => {
		const rings = weatherRings({ ...day, wind: null, humidity: null }, labels);
		expect(rings[0]).toMatchObject({ display: '–', value: null });
		expect(rings[1]).toMatchObject({ display: '–', value: null });
	});
});

describe('las horas del arco se muestran en la zona del lugar (vasak-desktop#371)', () => {
	// La máquina está en Buenos Aires (UTC−3): ninguna etiqueta debe salir en su hora.
	const tokyo = (): ForecastData => ({ ...forecast(), utc_offset_seconds: 32400 });
	const honolulu = (): ForecastData => ({ ...forecast(), utc_offset_seconds: -36000 });

	test('una ciudad adelantada muestra la hora de pared de Open-Meteo, no la de la máquina', () => {
		const weather = tokyo();
		const now = placeNow(weather, new Date('2026-03-22T13:30:00Z')); // 22:30 en Tokio
		const { hours, utcOffsetSeconds } = upcomingHours(weather, now);

		expect(utcOffsetSeconds).toBe(32400);
		expect(labelsOf(hours, utcOffsetSeconds)).toEqual([
			'22:00',
			'23:00',
			'00:00',
			'01:00',
			'02:00',
			'03:00',
			'04:00',
		]);
		expect(hours[0]?.time.toISOString()).toBe('2026-03-22T13:00:00.000Z');
	});

	test('una ciudad atrasada muestra la hora de pared de Open-Meteo, no la de la máquina', () => {
		const weather = honolulu();
		const now = placeNow(weather, new Date('2026-03-23T08:30:00Z')); // 22:30 en Honolulu
		const { hours, utcOffsetSeconds } = upcomingHours(weather, now);

		expect(utcOffsetSeconds).toBe(-36000);
		expect(labelsOf(hours, utcOffsetSeconds).slice(0, 3)).toEqual(['22:00', '23:00', '00:00']);
		expect(hours[0]?.time.toISOString()).toBe('2026-03-23T08:00:00.000Z');
	});

	test('al cruzar la medianoche del lugar las etiquetas siguen 23:00, 00:00, 01:00 y los instantes son consecutivos', () => {
		const weather = tokyo();
		const now = placeNow(weather, new Date('2026-03-22T13:30:00Z'));
		const { hours, utcOffsetSeconds } = upcomingHours(weather, now);
		const labels = labelsOf(hours, utcOffsetSeconds);

		expect(labels.slice(1, 4)).toEqual(['23:00', '00:00', '01:00']);
		// Una hora exacta entre una y otra, también al cruzar el límite de día.
		for (let i = 1; i < hours.length; i += 1) {
			expect(hours[i]?.time.getTime() - (hours[i - 1]?.time.getTime() ?? 0)).toBe(3_600_000);
		}
		expect(hours[1]?.time.toISOString()).toBe('2026-03-22T14:00:00.000Z');
		expect(hours[2]?.time.toISOString()).toBe('2026-03-22T15:00:00.000Z');
	});

	test('sin desfase guardado el arco queda en 0 y muestra la hora de pared cruda', () => {
		for (const weather of [forecast(), { ...forecast(), utc_offset_seconds: Number.NaN }]) {
			const { hours, utcOffsetSeconds } = upcomingHours(weather, here(2026, 2, 22, 22, 41));

			expect(utcOffsetSeconds).toBe(0);
			expect(labelsOf(hours, utcOffsetSeconds).slice(0, 3)).toEqual(['22:00', '23:00', '00:00']);
		}
	});
});

describe('la lluvia de cada hora del arco y el gráfico por hora (vasak-desktop#338)', () => {
	test('rain va en paralelo con hours: la probabilidad de cada hora, hora a hora', () => {
		// 22:00 del 22/03: dos horas del primer día (10 %) y cinco del segundo (80 %).
		const { hours, rain } = upcomingHours(forecast(), here(2026, 2, 22, 22));
		expect(hours).toHaveLength(ARC_HOURS);
		expect(rain).toHaveLength(hours.length);
		expect(rain).toEqual([10, 10, 80, 80, 80, 80, 80]);
	});

	test('rain no se desalinea cuando la ventana se recorta al final del pronóstico', () => {
		const { hours, rain } = upcomingHours(forecast(), here(2026, 2, 23, 21, 5));
		expect(hours).toHaveLength(3);
		expect(rain).toEqual([80, 80, 80]);
	});

	test('sin probabilidad en el pronóstico, cada hora lleva null', () => {
		const weather = forecast();
		delete weather.hourly?.precipitation_probability;
		const { hours, rain } = upcomingHours(weather, here(2026, 2, 22, 10));
		expect(rain).toHaveLength(hours.length);
		expect(rain.every((value) => value === null)).toBe(true);
	});

	test('con menos probabilidades que horas, las que faltan son null y no se corren', () => {
		const weather = forecast();
		const hourly = weather.hourly;
		if (!hourly) throw new Error('el pronóstico de prueba trae horas');
		hourly.precipitation_probability = [5, 6, 7];
		const { hours, rain } = upcomingHours(weather, here(2026, 2, 22, 1));
		expect(rain).toHaveLength(hours.length);
		expect(rain).toEqual([6, 7, null, null, null, null, null]);
	});

	test('el gráfico armado con la salida real del arco queda alineado con las horas', () => {
		const arc = upcomingHours(forecast(), here(2026, 2, 22, 22));
		const chart = hourlyChart(arc);

		expect(chart.points).toHaveLength(ARC_HOURS);
		expect(chart.points[0]?.x).toBe(0);
		expect(chart.points[ARC_HOURS - 1]?.x).toBe(1);
		expect(chart.points.map((point) => point.isNow)).toEqual([
			true,
			false,
			false,
			false,
			false,
			false,
			false,
		]);
		expect(chart.points.map((point) => point.rain)).toEqual(arc.rain);
		expect(chart.points.map((point) => point.temperature)).toEqual(
			arc.hours.map((hour) => hour.temperature)
		);
		// El fixture sube un grado por hora: 22 °C a las 22 y 28 °C seis horas después.
		expect(chart.minTemp).toBe(22);
		expect(chart.maxTemp).toBe(28);
		expect(chart.hasRain).toBe(true);
	});
});
