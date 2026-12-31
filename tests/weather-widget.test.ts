/**
 * Las cuentas del widget de clima (vasak-desktop#167).
 *
 * Qué día se muestra, qué entra según el tamaño de la celda y cómo se arman las
 * tarjetas pasantes viven en `tools/weather-widget.ts` para poder probarse sin
 * montar el componente.
 */
import { describe, expect, test } from 'bun:test';
import type { IsoDate } from '@vasakgroup/vue-libvasak';
import type { ForecastHour } from '@vasakgroup/vue-libvasak';
import type { DayWeather } from '../src/tools/date-board';
import {
	canStep,
	dayIndex,
	dayOptions,
	type HourlyArc,
	hourlyChart,
	stepDate,
	type WeatherTileLabels,
	weatherLayout,
	weatherTiles,
} from '../src/tools/weather-widget';

const DAYS = [
	'2026-10-06',
	'2026-10-07',
	'2026-10-08',
	'2026-10-09',
] as unknown as IsoDate[];

describe('ubicar y moverse entre días', () => {
	test('dayIndex encuentra la fecha, o −1', () => {
		expect(dayIndex(DAYS, DAYS[1])).toBe(1);
		expect(dayIndex(DAYS, '2020-01-01' as IsoDate)).toBe(-1);
	});

	test('stepDate avanza y retrocede, y se queda en los bordes', () => {
		expect(stepDate(DAYS, DAYS[1], 1)).toBe(DAYS[2]);
		expect(stepDate(DAYS, DAYS[1], -1)).toBe(DAYS[0]);
		// En el primero, un paso atrás se queda en el primero.
		expect(stepDate(DAYS, DAYS[0], -1)).toBe(DAYS[0]);
		// En el último, un paso adelante se queda en el último.
		expect(stepDate(DAYS, DAYS[3], 1)).toBe(DAYS[3]);
		// Una fecha que no está no da nada.
		expect(stepDate(DAYS, '2020-01-01' as IsoDate, 1)).toBeNull();
	});

	test('canStep dice si el paso cambia de día', () => {
		expect(canStep(DAYS, DAYS[0], -1)).toBe(false);
		expect(canStep(DAYS, DAYS[0], 1)).toBe(true);
		expect(canStep(DAYS, DAYS[3], 1)).toBe(false);
		expect(canStep(DAYS, DAYS[3], -1)).toBe(true);
		expect(canStep(DAYS, '2020-01-01' as IsoDate, 1)).toBe(false);
	});
});

describe('las tarjetas pasantes', () => {
	test('un día por opción, con el nombre corto y la máxima', () => {
		const options = dayOptions(
			DAYS,
			[24, 20, null, 25],
			(date) => `d-${date.slice(-2)}`,
			(value) => (value === null ? '–' : `${value}°`)
		);
		expect(options).toHaveLength(4);
		expect(options[0]).toEqual({ value: DAYS[0], label: 'd-06', badge: '24°' });
		// La máxima que falta sale como «–», no rompe.
		expect(options[2].badge).toBe('–');
	});
});

describe('qué entra según el tamaño de la celda', () => {
	test('baja y ancha (la fila de hoy): resumen en fila, sin anillos ni tarjetas', () => {
		const l = weatherLayout(240, 120, true, 7);
		expect(l.compactRow).toBe(true);
		expect(l.showRings).toBe(false);
		expect(l.showStrip).toBe(false);
	});

	test('con alto aparecen los anillos; en ancho van de a cuatro', () => {
		expect(weatherLayout(384, 300, false, 7).showRings).toBe(true);
		expect(weatherLayout(384, 300, false, 7).ringColumns).toBe(4);
		expect(weatherLayout(200, 300, false, 7).ringColumns).toBe(2);
	});

	test('las tarjetas pasantes, sólo con mucho alto, varias fechas y no en hoy', () => {
		expect(weatherLayout(400, 420, false, 7).showStrip).toBe(true);
		expect(weatherLayout(400, 420, true, 7).showStrip).toBe(false);
		expect(weatherLayout(400, 420, false, 1).showStrip).toBe(false);
		expect(weatherLayout(400, 380, false, 7).showStrip).toBe(false);
	});
});

describe('cuándo entran los mosaicos de métricas extra (vasak-desktop#339)', () => {
	test('entran con 320 de alto y 180 de ancho', () => {
		expect(weatherLayout(180, 320, false, 7).showTiles).toBe(true);
		expect(weatherLayout(400, 500, true, 1).showTiles).toBe(true);
	});

	test('con menos alto no entran', () => {
		expect(weatherLayout(400, 319, false, 7).showTiles).toBe(false);
		expect(weatherLayout(400, 150, false, 7).showTiles).toBe(false);
	});

	test('con menos ancho no entran', () => {
		expect(weatherLayout(179, 400, false, 7).showTiles).toBe(false);
	});
});

describe('los mosaicos de métricas extra', () => {
	const labels: WeatherTileLabels = {
		uv: 'UV',
		aqi: 'Aire',
		pm25: 'PM2.5',
		precipitation: 'Lluvia',
		gusts: 'Ráfagas',
		pressure: 'Presión',
		visibility: 'Visibilidad',
		sunrise: 'Amanecer',
		sunset: 'Atardecer',
		km: 'km',
	};
	const hhmm = (iso: string) => iso.slice(11, 16);

	const day = (extra: Partial<DayWeather> = {}): DayWeather => ({
		date: '2026-03-22' as IsoDate,
		temperature: 20,
		max: 22,
		min: 10,
		code: 0,
		isDay: true,
		wind: 10,
		humidity: 50,
		rain: 10,
		feelsLike: 19,
		units: { temperature: '°C', wind: 'km/h', pressure: 'hPa', precipitation: 'mm' },
		pressure: 1013.4,
		gusts: 22.6,
		uv: 5.6,
		visibility: 12000,
		precipitation: 1.54,
		sunrise: '2026-03-22T06:48',
		sunset: '2026-03-22T19:07',
		aqi: 38.4,
		pm25: 9.7,
		...extra,
	});

	const byKey = (tiles: ReturnType<typeof weatherTiles>, key: string) =>
		tiles.find((tile) => tile.key === key);

	test('sin día no hay mosaicos', () => {
		expect(weatherTiles(null, labels, hhmm)).toEqual([]);
	});

	test('van en orden: sol, UV, aire, PM2.5, lluvia, ráfagas, presión y visibilidad', () => {
		expect(weatherTiles(day(), labels, hhmm).map((tile) => tile.key)).toEqual([
			'sunrise',
			'sunset',
			'uv',
			'aqi',
			'pm25',
			'precipitation',
			'gusts',
			'pressure',
			'visibility',
		]);
	});

	test('los números se redondean, sin separador de miles', () => {
		const tiles = weatherTiles(day({ pressure: 1013.6, gusts: 22.6, uv: 5.6, aqi: 38.4 }), labels, hhmm);

		expect(byKey(tiles, 'pressure')).toMatchObject({ display: '1014', unit: 'hPa' });
		expect(byKey(tiles, 'gusts')).toMatchObject({ display: '23', unit: 'km/h' });
		expect(byKey(tiles, 'uv')?.display).toBe('6');
		expect(byKey(tiles, 'aqi')?.display).toBe('38');
	});

	test('la precipitación lleva un decimal y la unidad del pronóstico, o mm', () => {
		expect(byKey(weatherTiles(day({ precipitation: 1.54 }), labels, hhmm), 'precipitation')).toMatchObject({
			display: '1.5',
			unit: 'mm',
		});
		const sinUnidad = day({ precipitation: 0, units: { temperature: '°C', wind: 'km/h' } });
		expect(byKey(weatherTiles(sinUnidad, labels, hhmm), 'precipitation')).toMatchObject({
			display: '0.0',
			unit: 'mm',
		});
	});

	test('el PM2.5 lleva la unidad µg/m³', () => {
		expect(byKey(weatherTiles(day(), labels, hhmm), 'pm25')).toMatchObject({
			display: '10',
			unit: 'µg/m³',
		});
	});

	test('la visibilidad pasa de metros a kilómetros: entera desde 10 km, con un decimal por debajo', () => {
		const km = (meters: number) =>
			byKey(weatherTiles(day({ visibility: meters }), labels, hhmm), 'visibility');

		expect(km(12000)).toMatchObject({ display: '12', unit: 'km' });
		expect(km(10000)?.display).toBe('10');
		expect(km(8400)).toMatchObject({ display: '8.4', unit: 'km' });
		expect(km(9960)?.display).toBe('10.0');
		expect(km(500)?.display).toBe('0.5');
	});

	test('el amanecer y el atardecer los formatea quien llama', () => {
		const seen: string[] = [];
		const tiles = weatherTiles(day(), labels, (iso) => {
			seen.push(iso);
			return `<${iso.slice(11)}>`;
		});

		expect(seen).toEqual(['2026-03-22T06:48', '2026-03-22T19:07']);
		expect(byKey(tiles, 'sunrise')).toEqual({
			key: 'sunrise',
			label: 'Amanecer',
			display: '<06:48>',
			unit: undefined,
		});
		expect(byKey(tiles, 'sunset')?.display).toBe('<19:07>');
	});

	test('si el formateo de la hora da vacío, ese mosaico se omite', () => {
		const tiles = weatherTiles(day(), labels, () => '');

		expect(byKey(tiles, 'sunrise')).toBeUndefined();
		expect(byKey(tiles, 'sunset')).toBeUndefined();
		expect(byKey(tiles, 'uv')).toBeDefined();
	});

	test('el mosaico que no tiene dato se omite: otro día no trae calidad del aire', () => {
		const tiles = weatherTiles(day({ aqi: null, pm25: null }), labels, hhmm);

		expect(byKey(tiles, 'aqi')).toBeUndefined();
		expect(byKey(tiles, 'pm25')).toBeUndefined();
		expect(tiles).toHaveLength(7);
	});

	test('un pronóstico viejo, sin ninguna métrica extra, no da mosaicos', () => {
		const old = day({
			pressure: undefined,
			gusts: undefined,
			uv: undefined,
			visibility: undefined,
			precipitation: undefined,
			sunrise: undefined,
			sunset: undefined,
			aqi: undefined,
			pm25: undefined,
		});

		expect(weatherTiles(old, labels, hhmm)).toEqual([]);
	});

	test('un cero es un dato: UV 0 de noche se muestra', () => {
		expect(byKey(weatherTiles(day({ uv: 0 }), labels, hhmm), 'uv')?.display).toBe('0');
	});
});

describe('cuándo entra el gráfico por hora (vasak-desktop#338)', () => {
	test('entra con 470 de alto y 200 de ancho', () => {
		expect(weatherLayout(200, 470, false, 7).showHourly).toBe(true);
		expect(weatherLayout(300, 500, true, 1).showHourly).toBe(true);
		expect(weatherLayout(520, 600, false, 7).showHourly).toBe(true);
	});

	test('con menos alto no entra', () => {
		expect(weatherLayout(300, 469, false, 7).showHourly).toBe(false);
		expect(weatherLayout(400, 300, false, 7).showHourly).toBe(false);
	});

	test('con menos ancho no entra', () => {
		expect(weatherLayout(199, 470, false, 7).showHourly).toBe(false);
	});
});

describe('el gráfico por hora', () => {
	const hour = (temperature: number, index = 0): ForecastHour => ({
		time: new Date(Date.UTC(2026, 2, 22, index)),
		icon: 'weather-clear',
		temperature,
		description: '',
	});
	const arcOf = (temps: number[], rain: (number | null)[], current: number | null = 0): HourlyArc => ({
		hours: temps.map((t, i) => hour(t, i)),
		current,
		rain,
	});

	test('sin horas no hay gráfico', () => {
		expect(hourlyChart({ hours: [], current: null, rain: [] })).toEqual({
			points: [],
			minTemp: 0,
			maxTemp: 0,
			hasRain: false,
		});
	});

	test('las horas se reparten parejo de 0 a 1 a lo ancho', () => {
		const chart = hourlyChart(arcOf([10, 12, 14, 16, 18], [0, 0, 0, 0, 0]));
		expect(chart.points.map((p) => p.x)).toEqual([0, 0.25, 0.5, 0.75, 1]);
		expect(chart.points.map((p) => p.index)).toEqual([0, 1, 2, 3, 4]);
	});

	test('la temperatura máxima va arriba (0), la mínima abajo (1) y el resto en proporción', () => {
		const chart = hourlyChart(arcOf([10, 20, 15, 12.5], [null, null, null, null]));
		expect(chart.minTemp).toBe(10);
		expect(chart.maxTemp).toBe(20);
		expect(chart.points.map((p) => p.y)).toEqual([1, 0, 0.5, 0.75]);
	});

	test('con todas las temperaturas iguales la línea queda al medio, sin dividir por cero', () => {
		const chart = hourlyChart(arcOf([18, 18, 18], [null, null, null]));
		expect(chart.points.map((p) => p.y)).toEqual([0.5, 0.5, 0.5]);
		expect(chart.points.every((p) => Number.isFinite(p.y))).toBe(true);
		expect(chart.minTemp).toBe(18);
		expect(chart.maxTemp).toBe(18);
	});

	test('con una sola hora el punto queda centrado', () => {
		const chart = hourlyChart(arcOf([21], [30]));
		expect(chart.points).toHaveLength(1);
		expect(chart.points[0]).toMatchObject({ x: 0.5, y: 0.5, temperature: 21, rain: 30, isNow: true });
	});

	test('sólo la hora actual está marcada como ahora', () => {
		const chart = hourlyChart(arcOf([1, 2, 3], [0, 0, 0], 1));
		expect(chart.points.map((p) => p.isNow)).toEqual([false, true, false]);
		expect(hourlyChart(arcOf([1, 2], [0, 0], null)).points.some((p) => p.isNow)).toBe(false);
	});

	test('la lluvia viaja tal cual, y un dato que falta o no es número queda en null', () => {
		const chart = hourlyChart(
			arcOf([1, 2, 3, 4, 5], [0, 45, null, Number.NaN, '70' as unknown as number])
		);
		expect(chart.points.map((p) => p.rain)).toEqual([0, 45, null, null, null]);
		// Un arco con menos lluvias que horas tampoco se rompe.
		expect(hourlyChart(arcOf([1, 2, 3], [50])).points.map((p) => p.rain)).toEqual([50, null, null]);
	});

	test('hasRain es verdadero si alguna hora trae lluvia, aunque sea 0 %', () => {
		expect(hourlyChart(arcOf([1, 2], [null, 0])).hasRain).toBe(true);
		expect(hourlyChart(arcOf([1, 2], [null, null])).hasRain).toBe(false);
		expect(hourlyChart(arcOf([1, 2], [])).hasRain).toBe(false);
	});

	test('cada punto conserva la hora y la temperatura de su hora', () => {
		const arc = arcOf([3, 9], [1, 2]);
		const chart = hourlyChart(arc);
		expect(chart.points.map((p) => p.time)).toEqual(arc.hours.map((h) => h.time));
		expect(chart.points.map((p) => p.temperature)).toEqual([3, 9]);
	});
});
