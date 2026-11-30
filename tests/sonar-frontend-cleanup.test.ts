/**
 * La limpieza de SonarCloud del frontend: lo que cambió de comportamiento y lo
 * que se tocó con cuidado de no cambiarlo.
 *
 * - `WeatherIcon` calculaba `weatherInfo` como efecto dentro de un `computed`
 *   (S8988): la descripción se leía antes de que el icono la llenara y el primer
 *   dibujo salía con «desconocido». Ahora es derivado puro.
 * - Los cálculos que se reescribieron sin `!(x > 0)` (S1940) siguen contestando
 *   cero con un NaN, que es para lo que estaban escritos así.
 * - Los atajos de teclado y las filas del menú de la bandeja, y las clases del
 *   panel, dan lo mismo tras reemplazar ternarios y `push` encadenados.
 */
import { beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { entryRole, menuFocusTarget, trayMenuRows } from '../src/tools/tray-menu';
import { cpuPercent, formatRate, memoryPercent } from '../src/tools/system-stats';
import { loadComponent, useDom } from './support/mount-sfc';

const DOUBLES = join(import.meta.dir, 'support', 'weather-icon-doubles.ts');
const dom = useDom();

describe('WeatherIcon: el estado se deriva, no se escribe dentro de un computed', () => {
	let WeatherIcon: any;
	beforeAll(async () => {
		WeatherIcon = await loadComponent(dom.workdir(), 'src/components/icon/WeatherIcon.vue', DOUBLES, 'WeatherIconPure');
	}, 60_000);

	test('el primer dibujo ya trae la descripción del código conocido', () => {
		const view = mount(WeatherIcon, { props: { code: 0, dayOrNight: 'day' } });
		expect(view.find('span[title]').attributes('title')).toBe('Soleado');
		view.unmount();
	});

	test('cambiar el código o el momento del día actualiza la descripción', async () => {
		const view = mount(WeatherIcon, { props: { code: 0, dayOrNight: 'day' } });
		await view.setProps({ dayOrNight: 'night' });
		await nextTick();
		expect(view.find('span[title]').attributes('title')).toBe('Despejado');
		await view.setProps({ code: 999 });
		await nextTick();
		expect(view.find('span[title]').attributes('title')).not.toBe('Despejado');
		view.unmount();
	});
});

describe('las cuentas con NaN siguen dando cero', () => {
	test('cpuPercent, memoryPercent y formatRate', () => {
		const base = { cpu_total: 0, cpu_idle: 0, mem_total_kib: 0, mem_available_kib: 0 } as any;
		expect(cpuPercent(base, { ...base, cpu_total: Number.NaN })).toBe(0);
		expect(cpuPercent(base, { ...base, cpu_total: 0 })).toBe(0);
		expect(cpuPercent(base, { ...base, cpu_total: 100, cpu_idle: 25 })).toBe(75);
		expect(memoryPercent({ ...base, mem_total_kib: Number.NaN })).toBe(0);
		expect(memoryPercent({ ...base, mem_total_kib: 200, mem_available_kib: 50 })).toBe(75);
		expect(formatRate(Number.NaN)).toBe('0 kB/s');
		expect(formatRate(1023)).toBe('0 kB/s');
		expect(formatRate(2048)).toBe('2 kB/s');
	});
});

describe('el menú de la bandeja', () => {
	test('entryRole: una casilla en cualquier estado, y radio sin «mixed»', () => {
		const item = (kind: string, state: string) => ({ toggle: { kind, state } }) as any;
		expect(entryRole(item('checkmark', 'on'))).toEqual({ role: 'menuitemcheckbox', checked: 'true' });
		expect(entryRole(item('checkmark', 'off'))).toEqual({ role: 'menuitemcheckbox', checked: 'false' });
		expect(entryRole(item('checkmark', 'indeterminate'))).toEqual({ role: 'menuitemcheckbox', checked: 'mixed' });
		expect(entryRole(item('radio', 'on'))).toEqual({ role: 'menuitemradio', checked: 'true' });
		expect(entryRole({} as any)).toEqual({ role: 'menuitem' });
	});

	test('menuFocusTarget: Fin, y vuelta en los extremos', () => {
		const enabled = [true, false, true, true];
		expect(menuFocusTarget(enabled, 0, 'End')).toBe(3);
		expect(menuFocusTarget(enabled, 0, 'ArrowUp')).toBe(3);
		expect(menuFocusTarget(enabled, 3, 'ArrowDown')).toBe(0);
		expect(menuFocusTarget(enabled, 3, 'ArrowUp')).toBe(2);
		expect(menuFocusTarget([false], -1, 'End')).toBeNull();
	});

	test('trayMenuRows: un submenú es título y sus hijos van después, en orden', () => {
		const rows = trayMenuRows(
			[
				{ id: 1, visible: true, enabled: true, type: 'submenu', children: [{ id: 2, visible: true, enabled: true, type: 'standard' }] },
			] as any,
			0,
			true
		);
		expect(rows.map((row) => row.kind)).toEqual(['caption', 'item']);
	});
});
