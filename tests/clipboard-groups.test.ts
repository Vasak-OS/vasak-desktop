/**
 * El agrupado del historial del portapapeles por día (vasak-desktop#349).
 *
 * Los límites son medianoches **locales**, no un resto fijo de 24 h: todos los
 * instantes se construyen con `new Date(año, mes, día, h, m)` (hora local), así
 * la prueba vale en cualquier zona horaria de la máquina.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { bucketOf, groupByDay, groupClipboard } from '../src/tools/clipboard-groups';

/** Un instante en hora local. */
const local = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0, ms = 0) =>
	new Date(y, mo - 1, d, h, mi, s, ms).getTime();

// «Ahora»: 15 de junio de 2026, 10:30 locales. Sus medianoches: hoy 15, ayer 14.
const NOW = local(2026, 6, 15, 10, 30);
const TODAY_START = local(2026, 6, 15, 0, 0);
const YESTERDAY_START = local(2026, 6, 14, 0, 0);

describe('bucketOf: los bordes de la medianoche local', () => {
	test('lo copiado hace un rato cae en hoy', () => {
		expect(bucketOf(NOW - 60_000, NOW)).toBe('today');
		expect(bucketOf(NOW, NOW)).toBe('today');
	});

	test('a las 00:01 de hoy es de hoy', () => {
		expect(bucketOf(local(2026, 6, 15, 0, 1), NOW)).toBe('today');
	});

	test('justo en la medianoche local de hoy es de hoy', () => {
		expect(bucketOf(TODAY_START, NOW)).toBe('today');
	});

	test('a las 23:59 de ayer es de ayer', () => {
		expect(bucketOf(local(2026, 6, 14, 23, 59), NOW)).toBe('yesterday');
	});

	test('un milisegundo antes de la medianoche de hoy es de ayer', () => {
		expect(bucketOf(TODAY_START - 1, NOW)).toBe('yesterday');
	});

	test('la medianoche local de ayer (su piso) es de ayer', () => {
		expect(bucketOf(YESTERDAY_START, NOW)).toBe('yesterday');
	});

	test('un milisegundo antes del piso de ayer es de antes', () => {
		expect(bucketOf(YESTERDAY_START - 1, NOW)).toBe('before');
	});

	test('lo de hace una semana es de antes', () => {
		expect(bucketOf(local(2026, 6, 8, 12, 0), NOW)).toBe('before');
	});

	test('con `now` pasadas las 00:00 por poco, lo de las 23:00 de ayer sigue siendo de ayer', () => {
		const justAfterMidnight = local(2026, 6, 15, 0, 5);
		expect(bucketOf(local(2026, 6, 14, 23, 0), justAfterMidnight)).toBe('yesterday');
	});

	test('no es un resto de 24 h: 30 h atrás, a las 04:30 de ayer, sigue siendo de ayer', () => {
		// NOW - 30 h cae el 14 a las 04:30 local (si no hay cambio de hora ese día).
		expect(bucketOf(local(2026, 6, 14, 4, 30), NOW)).toBe('yesterday');
		// Y 23 h atrás desde las 00:30 de hoy ya es de ayer, aunque no pasaron 24 h.
		expect(bucketOf(local(2026, 6, 14, 1, 30), local(2026, 6, 15, 0, 30))).toBe('yesterday');
	});
});

describe('bucketOf: degrada a «antes» lo que no tiene fecha usable', () => {
	test.each([
		['ausente', undefined],
		['cero', 0],
		['negativa', -5],
		['NaN', Number.NaN],
		['infinita', Number.POSITIVE_INFINITY],
		['menos infinito', Number.NEGATIVE_INFINITY],
	])('una fecha %s cae en antes sin romper', (_name, value) => {
		expect(bucketOf(value as number | undefined, NOW)).toBe('before');
	});
});

describe('bucketOf: horario de verano', () => {
	// Se restaura con la zona efectiva de la máquina: borrar `TZ` no hace que
	// el runtime vuelva a la del sistema.
	const original = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
	afterEach(() => {
		process.env.TZ = original;
	});

	test('un día de 23 h (salto adelante) no desplaza el piso de ayer', () => {
		process.env.TZ = 'America/New_York';
		// 8 de marzo de 2026: el reloj salta 02:00 -> 03:00; ese día dura 23 h.
		const now = local(2026, 3, 9, 0, 30);
		expect(bucketOf(local(2026, 3, 8, 0, 0), now)).toBe('yesterday');
		expect(bucketOf(local(2026, 3, 8, 0, 0) - 1, now)).toBe('before');
	});

	test('un día de 25 h (salto atrás) no desplaza el piso de ayer', () => {
		process.env.TZ = 'America/New_York';
		// 1 de noviembre de 2026: el reloj vuelve 02:00 -> 01:00; ese día dura 25 h.
		const now = local(2026, 11, 2, 0, 30);
		expect(bucketOf(local(2026, 11, 1, 0, 0), now)).toBe('yesterday');
		expect(bucketOf(local(2026, 11, 1, 0, 0) - 1, now)).toBe('before');
	});
});

describe('groupByDay', () => {
	const entry = (id: number, created?: number) => ({ id, text: `t${id}`, created });

	test('ordena los grupos Hoy, Ayer, Antes y conserva el orden dentro de cada uno', () => {
		const entries = [
			entry(1, NOW - 1000),
			entry(2, NOW - 2000),
			entry(3, YESTERDAY_START + 5000),
			entry(4, YESTERDAY_START + 1000),
			entry(5, YESTERDAY_START - 1000),
			entry(6, YESTERDAY_START - 99_999),
		];
		const groups = groupByDay(entries, NOW);
		expect(groups.map((g) => g.bucket)).toEqual(['today', 'yesterday', 'before']);
		expect(groups.map((g) => g.entries.map((e) => e.id))).toEqual([[1, 2], [3, 4], [5, 6]]);
	});

	test('omite los grupos vacíos', () => {
		const groups = groupByDay([entry(1, NOW - 1000), entry(2, YESTERDAY_START - 1000)], NOW);
		expect(groups.map((g) => g.bucket)).toEqual(['today', 'before']);
	});

	test('sin entradas no hay grupos', () => {
		expect(groupByDay([], NOW)).toEqual([]);
	});

	test('las entradas sin fecha usable van a antes, sin romper', () => {
		const groups = groupByDay([entry(1), entry(2, 0), entry(3, -1), entry(4, Number.NaN), entry(5, NOW)], NOW);
		expect(groups.map((g) => g.bucket)).toEqual(['today', 'before']);
		expect(groups[1].entries.map((e) => e.id)).toEqual([1, 2, 3, 4]);
	});
});

describe('groupClipboard: fijadas arriba y días debajo (vasak-desktop#348)', () => {
	const entry = (id: number, created?: number, pinned?: boolean) => ({
		id,
		text: `t${id}`,
		created,
		pinned,
	});

	test('la sección de fijadas va primero, con las fijadas en su orden', () => {
		const entries = [
			entry(1, NOW - 1000),
			entry(2, NOW - 2000, true),
			entry(3, YESTERDAY_START + 1000),
			entry(4, YESTERDAY_START - 1000, true),
		];
		const groups = groupClipboard(entries, NOW);
		expect(groups.map((g) => g.bucket)).toEqual(['pinned', 'today', 'yesterday']);
		expect(groups[0].entries.map((e) => e.id)).toEqual([2, 4]);
	});

	test('una fijada va sólo en la sección de fijadas, no también en su día', () => {
		const groups = groupClipboard([entry(1, NOW - 1000, true), entry(2, NOW - 2000)], NOW);
		const today = groups.find((g) => g.bucket === 'today');
		expect(today?.entries.map((e) => e.id)).toEqual([2]);
		expect(groups.flatMap((g) => g.entries).filter((e) => e.id === 1)).toHaveLength(1);
	});

	test('sin fijadas no hay sección de fijadas y los días salen como en groupByDay', () => {
		const entries = [
			entry(1, NOW - 1000),
			entry(2, YESTERDAY_START + 1000),
			entry(3, YESTERDAY_START - 1000),
			entry(4, undefined, false),
		];
		const groups = groupClipboard(entries, NOW);
		expect(groups.some((g) => g.bucket === 'pinned')).toBe(false);
		expect(groups).toEqual(groupByDay(entries, NOW));
	});

	test('con todo fijado queda sólo la sección de fijadas', () => {
		const groups = groupClipboard([entry(1, NOW, true), entry(2, 0, true)], NOW);
		expect(groups.map((g) => g.bucket)).toEqual(['pinned']);
		expect(groups[0].entries.map((e) => e.id)).toEqual([1, 2]);
	});

	test('sin entradas no hay grupos', () => {
		expect(groupClipboard([], NOW)).toEqual([]);
	});
});
