/**
 * El menú de Connect refresca los íconos de las apps en vivo (vasak-connect#49).
 *
 * El demonio responde la lista al instante y extrae los íconos en segundo plano;
 * al terminar avisa `AppsUpdated(serial)` y la vista relee. Se monta la vista de
 * verdad; el servicio es doble (`connect-apps-doubles`) y el `invoke` de Tauri
 * es un stub mínimo para los `listen` de la ventana.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { type App, appsState, newGate, newReadyGate, resetAppsState } from './support/connect-apps-doubles';
import { loadView } from './support/load-view';
import { useDom } from './support/mount-sfc';

const dom = useDom();
const DOUBLES = join(import.meta.dir, 'support', 'connect-apps-doubles.ts');

type Internals = {
	invoke: (cmd: string, args: any) => Promise<unknown>;
	transformCallback: (cb: (event: unknown) => void) => number;
};
const internals = () => (globalThis as unknown as { __TAURI_INTERNALS__: Internals }).__TAURI_INTERNALS__;
const original: Partial<Internals> = {};
let nextId = 1;

async function until(condition: () => boolean) {
	let met = condition();
	for (let i = 0; i < 200 && !met; i++) {
		await nextTick();
		await new Promise((resolve) => setTimeout(resolve, 5));
		met = condition();
	}
	if (!met) throw new Error(`la condición no se cumplió: ${condition.toString()}`);
}
const settle = async (ms = 30) => {
	await nextTick();
	await new Promise((resolve) => setTimeout(resolve, ms));
	await nextTick();
};

const phone = (serial: string, model: string) => ({
	serial,
	model,
	transport: 'usb',
	state: 'ready',
	trusted: true,
	address: '',
});
const app = (pkg: string, label: string, icon = ''): App => ({ package: pkg, label, system: false, icon });

let Menu: any;
beforeAll(async () => {
	original.invoke = internals().invoke;
	original.transformCallback = internals().transformCallback;
	Menu = await loadView(dom.workdir(), 'src/views/ConnectMenuView.vue', DOUBLES, 'ConnectMenuView');
}, 60_000);

beforeEach(() => {
	resetAppsState();
	internals().transformCallback = () => nextId++;
	internals().invoke = async (cmd, args) => {
		if (cmd === 'plugin:event|listen') return args.handler;
		return original.invoke?.(cmd, args);
	};
});
afterEach(() => {
	internals().invoke = original.invoke as Internals['invoke'];
	internals().transformCallback = original.transformCallback as Internals['transformCallback'];
});

const labels = (view: ReturnType<typeof mount>) => view.findAll('.app-doble').map((el) => el.text());

describe('el refresco en vivo de los íconos en el menú de Connect', () => {
	test('al llegar AppsUpdated la lista no se desmonta ni muestra el cargando, y el ícono se actualiza', async () => {
		appsState.devices = [phone('A', 'Pixel')];
		appsState.appsBySerial.A = [app('a.uno', 'Uno'), app('a.dos', 'Dos')];
		const view = mount(Menu, { attachTo: document.body });
		await until(() => labels(view).length === 2);
		const ul = view.find('ul').element;
		const firstLi = view.findAll('li')[0].element; // «Dos»

		// El demonio terminó de extraer: la relectura llega con íconos y queda en vuelo.
		appsState.appsBySerial.A = [app('a.uno', 'Uno', 'file:///uno.png'), app('a.dos', 'Dos')];
		const gate = newGate();
		appsState.appsUpdatedHandler?.('A');
		await until(() => appsState.appsCalls.length === 2);

		// Con la lectura en vuelo: lista a la vista, sin LoadingState.
		expect(view.find('ul').exists()).toBe(true);
		expect(view.findComponent({ name: 'LoadingState' }).exists()).toBe(false);
		expect(labels(view)).toEqual(['Dos', 'Uno']);

		gate.resolve();
		await until(() => view.find('img[src="file:///uno.png"]').exists());
		// El mismo <ul> y los mismos <li>: sólo cambió el <img>.
		expect(view.find('ul').element).toBe(ul);
		expect(view.findAll('li')[0].element).toBe(firstLi);
		expect(appsState.appsCalls[1]).toEqual({ serial: 'A', refresh: false });
		view.unmount();
	});

	test('la respuesta tardía de un teléfono no pisa las apps del que se eligió después', async () => {
		appsState.devices = [phone('A', 'Pixel'), phone('B', 'Galaxy')];
		appsState.appsBySerial.A = [app('a.uno', 'Uno de A')];
		appsState.appsBySerial.B = [app('b.uno', 'Uno de B')];
		const view = mount(Menu, { attachTo: document.body });
		await until(() => labels(view).length === 1);
		expect(labels(view)).toEqual(['Uno de A']);

		// AppsUpdated(A) dispara la relectura de A, que queda en vuelo.
		appsState.appsBySerial.A = [app('a.uno', 'Uno de A'), app('a.dos', 'Dos de A')];
		const gateA = newGate();
		appsState.appsUpdatedHandler?.('A');
		await until(() => appsState.appsCalls.length === 2);

		// Mientras tanto la persona cambia a B, que carga su propia lista.
		view.findComponent({ name: 'SegmentedControl' }).vm.$emit('change', 'B');
		await until(() => labels(view).includes('Uno de B'));

		// Llega la respuesta tardía de A: no puede pisar a B.
		gateA.resolve();
		await settle();
		expect(labels(view)).toEqual(['Uno de B']);
		view.unmount();
	});

	test('dos refrescos del mismo teléfono que terminan fuera de orden dejan la lista del más nuevo', async () => {
		appsState.devices = [phone('A', 'Pixel')];
		appsState.appsBySerial.A = [app('a.uno', 'Uno')];
		const view = mount(Menu, { attachTo: document.body });
		await until(() => labels(view).length === 1);

		// Primer AppsUpdated(A): la lectura toma la lista vieja y queda en vuelo.
		appsState.appsBySerial.A = [app('a.uno', 'Vieja')];
		const gateOld = newGate();
		appsState.appsUpdatedHandler?.('A');
		await until(() => appsState.appsCalls.length === 2);

		// Segundo AppsUpdated(A): la lectura toma la lista nueva y también queda en vuelo.
		appsState.appsBySerial.A = [app('a.uno', 'Nueva')];
		const gateNew = newGate();
		appsState.appsUpdatedHandler?.('A');
		await until(() => appsState.appsCalls.length === 3);

		// Terminan en orden inverso: primero la más nueva, después la vieja.
		gateNew.resolve();
		await until(() => labels(view).includes('Nueva'));
		gateOld.resolve();
		await settle();

		expect(labels(view)).toEqual(['Nueva']);
		view.unmount();
	});

	test('un fallo del refresco deja la lista visible y no muestra error', async () => {
		appsState.devices = [phone('A', 'Pixel')];
		appsState.appsBySerial.A = [app('a.uno', 'Uno')];
		const view = mount(Menu, { attachTo: document.body });
		await until(() => labels(view).length === 1);

		Object.defineProperty(appsState.appsBySerial, 'A', {
			get() {
				throw new Error('el demonio no contestó');
			},
			configurable: true,
		});
		appsState.appsUpdatedHandler?.('A');
		await until(() => appsState.appsCalls.length === 2);
		await settle();

		expect(labels(view)).toEqual(['Uno']);
		expect(view.findComponent({ name: 'AlertMessage' }).exists()).toBe(false);
		view.unmount();
	});

	test('un refresco exitoso quita el error de la lectura inicial y muestra la lista recuperada', async () => {
		appsState.devices = [phone('A', 'Pixel')];
		appsState.appsBySerial.A = [app('a.uno', 'Uno')];
		// El teléfono todavía no aceptó la depuración: la lectura inicial falla.
		appsState.appsErrors.A = new Error('permiso de depuración pendiente');
		const view = mount(Menu, { attachTo: document.body });
		await until(() => view.findComponent({ name: 'AlertMessage' }).exists());
		expect(view.text()).toContain('permiso de depuración pendiente');
		expect(view.find('ul').exists()).toBe(false);

		// El demonio avisa y la relectura ya sale bien.
		appsState.appsUpdatedHandler?.('A');
		await until(() => labels(view).length === 1);

		expect(labels(view)).toEqual(['Uno']);
		expect(view.findComponent({ name: 'AlertMessage' }).exists()).toBe(false);
		expect(view.find('ul').exists()).toBe(true);
		view.unmount();
	});

	test('un fallo del refresco no limpia el error previo ni inventa una lista', async () => {
		appsState.devices = [phone('A', 'Pixel')];
		appsState.appsErrors.A = new Error('permiso de depuración pendiente');
		const view = mount(Menu, { attachTo: document.body });
		await until(() => view.findComponent({ name: 'AlertMessage' }).exists());

		appsState.appsErrors.A = new Error('otro fallo');
		appsState.appsUpdatedHandler?.('A');
		await until(() => appsState.appsCalls.length === 2);
		await settle();

		expect(view.text()).toContain('permiso de depuración pendiente');
		expect(view.find('ul').exists()).toBe(false);
		view.unmount();
	});

	test('una señal de otro teléfono no relee las apps', async () => {
		appsState.devices = [phone('A', 'Pixel')];
		appsState.appsBySerial.A = [app('a.uno', 'Uno')];
		const view = mount(Menu, { attachTo: document.body });
		await until(() => labels(view).length === 1);

		appsState.appsUpdatedHandler?.('Z');
		await settle();
		expect(appsState.appsCalls).toHaveLength(1);
		view.unmount();
	});

	test('espera a que el listener nativo enganche antes de la primera lectura de dispositivos', async () => {
		appsState.devices = [phone('A', 'Pixel')];
		appsState.appsBySerial.A = [app('a.uno', 'Uno')];
		const ready = newReadyGate();
		const view = mount(Menu, { attachTo: document.body });

		await until(() => appsState.appsUpdatedHandler !== null);
		await settle();
		// Suscripto pero sin enganchar: todavía no se lee nada, así no hay hueco donde perder la señal.
		expect(appsState.devicesCalls).toBe(0);
		expect(appsState.appsCalls).toHaveLength(0);

		ready.resolve();
		await until(() => labels(view).length === 1);
		expect(appsState.devicesCalls).toBe(1);
		view.unmount();
	});
});
