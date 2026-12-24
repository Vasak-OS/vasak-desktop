/**
 * El menú de Connect con un pedido de vinculación (vasak-desktop, UI de pareo).
 *
 * El código de verificación llega por la señal `connect-pairing-requested`, y la
 * ventana se crea después de emitirla: al abrir se pregunta por el pedido
 * pendiente y, con la ventana abierta, se escucha el evento. Se monta la vista
 * de verdad; el servicio es doble y el `invoke` de Tauri anota los listeners.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { pairingState, realPrompt } from './support/connect-pairing-doubles';
import { loadView } from './support/load-view';
import { loadComponent, useDom } from './support/mount-sfc';

const dom = useDom();
const DOUBLES = join(import.meta.dir, 'support', 'connect-pairing-doubles.ts');

type Internals = {
	invoke: (cmd: string, args: any) => Promise<unknown>;
	transformCallback: (cb: (event: unknown) => void) => number;
};
const internals = () => (globalThis as unknown as { __TAURI_INTERNALS__: Internals }).__TAURI_INTERNALS__;

/** Los handlers que la vista registró con `listen`, por nombre de evento. */
const handlers = new Map<string, (event: unknown) => void>();
const callbacks = new Map<number, (event: unknown) => void>();
let nextId = 1;
const original: Partial<Internals> = {};

/** Emite un evento de Tauri como lo haría el backend. */
const emit = (event: string, payload: unknown) => handlers.get(event)?.({ event, id: 0, payload });

/** Espera a que se cumpla la condición; si tras 200 vueltas no, lanza (una espera vencida no es un éxito). */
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

/** Las veces que la vista pidió esconder la ventana. */
let hides = 0;

const request = { device_id: 'dev-1', name: 'Pixel de Ana', verification: '482 915' };

let Menu: any;
beforeAll(async () => {
	original.invoke = internals().invoke;
	original.transformCallback = internals().transformCallback;
	realPrompt.component = await loadComponent(
		dom.workdir(),
		'src/components/connect/ConnectPairingPrompt.vue',
		DOUBLES,
		'ConnectPairingPrompt'
	);
	Menu = await loadView(dom.workdir(), 'src/views/ConnectMenuView.vue', DOUBLES, 'ConnectMenuView');
}, 60_000);

beforeEach(() => {
	handlers.clear();
	callbacks.clear();
	pairingState.pending = null;
	pairingState.confirmed.length = 0;
	pairingState.pendingCalls = 0;
	pairingState.pendingGate = null;
	pairingState.confirmError = null;
	pairingState.confirmGate = null;
	pairingState.confirmCalls = 0;
	hides = 0;
	internals().transformCallback = (cb) => {
		const id = nextId++;
		callbacks.set(id, cb);
		return id;
	};
	internals().invoke = async (cmd, args) => {
		if (cmd === 'plugin:event|listen') {
			handlers.set(args.event, callbacks.get(args.handler) as (event: unknown) => void);
			return args.handler;
		}
		if (cmd === 'plugin:window|hide') hides++;
		return original.invoke?.(cmd, args);
	};
});

afterEach(() => {
	internals().invoke = original.invoke as Internals['invoke'];
	internals().transformCallback = original.transformCallback as Internals['transformCallback'];
});

const prompt = (view: ReturnType<typeof mount>) => view.findComponent({ name: 'ConnectPairingPrompt' });
const answer = async (view: ReturnType<typeof mount>, key: string) => {
	const found = view.findAll('button').find((b) => `${b.text()} ${b.attributes('aria-label') ?? ''}`.includes(key));
	if (!found) throw new Error(`no hay un botón «${key}»`);
	await found.trigger('click');
	await nextTick();
};

describe('el menú de Connect con un pedido de vinculación', () => {
	test('sin pedido pendiente no muestra el aviso', async () => {
		const view = mount(Menu, { attachTo: document.body });
		// Con la consulta del pendiente ya contestada: sin esto la ausencia sería trivial.
		await until(() => handlers.has('connect-pairing-requested') && pairingState.pendingCalls > 0);
		await settle();
		expect(view.text()).not.toContain('482 915');
		expect(view.text()).not.toContain('pairingTitle');
		view.unmount();
	});

	test('al abrir muestra el pedido que quedó pendiente, con nombre y código', async () => {
		pairingState.pending = request;
		const view = mount(Menu, { attachTo: document.body });
		await until(() => view.text().includes('482 915'));
		expect(view.text()).toContain('Pixel de Ana');
		expect(view.text()).toContain('482 915');
		view.unmount();
	});

	test('un pedido que llega por el evento con la ventana abierta muestra el aviso', async () => {
		const view = mount(Menu, { attachTo: document.body });
		await until(() => handlers.has('connect-pairing-requested'));
		expect(view.text()).not.toContain('482 915');

		emit('connect-pairing-requested', request);
		await until(() => view.text().includes('482 915'));

		expect(view.text()).toContain('Pixel de Ana');
		expect(view.text()).toContain('482 915');
		view.unmount();
	});

	test('Vincular responde que sí con el id del dispositivo y limpia el aviso', async () => {
		pairingState.pending = request;
		const view = mount(Menu, { attachTo: document.body });
		await until(() => view.text().includes('482 915'));

		await answer(view, 'pairingConfirm');
		await until(() => !view.text().includes('482 915'));

		expect(pairingState.confirmed).toEqual([{ deviceId: 'dev-1', verification: '482 915', accept: true }]);
		expect(prompt(view).exists()).toBe(false);
		view.unmount();
	});

	test('Rechazar responde que no con el id del dispositivo y limpia el aviso', async () => {
		pairingState.pending = request;
		const view = mount(Menu, { attachTo: document.body });
		await until(() => view.text().includes('482 915'));

		await answer(view, 'pairingReject');
		await until(() => !view.text().includes('482 915'));

		expect(pairingState.confirmed).toEqual([{ deviceId: 'dev-1', verification: '482 915', accept: false }]);
		expect(prompt(view).exists()).toBe(false);
		view.unmount();
	});

	test('si la respuesta falla el aviso sigue a la vista con el error y se puede reintentar', async () => {
		pairingState.pending = request;
		pairingState.confirmError = new Error('el demonio no contestó');
		const view = mount(Menu, { attachTo: document.body });
		await until(() => view.text().includes('482 915'));

		await answer(view, 'pairingConfirm');
		await until(() => view.text().includes('pairingError'));

		expect(view.text()).toContain('482 915');
		expect(prompt(view).exists()).toBe(true);

		pairingState.confirmError = null;
		await answer(view, 'pairingConfirm');
		await until(() => !view.text().includes('482 915'));
		expect(pairingState.confirmed).toEqual([{ deviceId: 'dev-1', verification: '482 915', accept: true }]);
		expect(view.text()).not.toContain('pairingError');
		view.unmount();
	});

	test('un segundo click con la decisión en vuelo no dispara otra llamada', async () => {
		pairingState.pending = request;
		let release: () => void = () => {};
		pairingState.confirmGate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const view = mount(Menu, { attachTo: document.body });
		await until(() => view.text().includes('482 915'));

		await answer(view, 'pairingConfirm');
		await answer(view, 'pairingConfirm');
		await answer(view, 'pairingReject');
		expect(pairingState.confirmCalls).toBe(1);
		expect(view.text()).toContain('482 915');

		release();
		await until(() => !view.text().includes('482 915'));
		expect(pairingState.confirmCalls).toBe(1);
		view.unmount();
	});

	test('un pedido nuevo que llega con la confirmación en vuelo no se borra al resolverla', async () => {
		pairingState.pending = request;
		let release: () => void = () => {};
		pairingState.confirmGate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const view = mount(Menu, { attachTo: document.body });
		await until(() => view.text().includes('482 915'));

		await answer(view, 'pairingConfirm');
		expect(pairingState.confirmCalls).toBe(1);

		// Mientras la confirmación de A está en vuelo llega el pedido B.
		emit('connect-pairing-requested', { device_id: 'dev-2', name: 'Galaxy de Beto', verification: '731 064' });
		await until(() => view.text().includes('731 064'));

		release();
		await until(() => pairingState.confirmed.length === 1);
		await settle();

		expect(pairingState.confirmed).toEqual([{ deviceId: 'dev-1', verification: '482 915', accept: true }]);
		expect(view.text()).toContain('Galaxy de Beto');
		expect(view.text()).toContain('731 064');
		expect(prompt(view).exists()).toBe(true);
		view.unmount();
	});

	test('sin un pedido nuevo en medio, confirmar con éxito baja el aviso igual', async () => {
		pairingState.pending = request;
		let release: () => void = () => {};
		pairingState.confirmGate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const view = mount(Menu, { attachTo: document.body });
		await until(() => view.text().includes('482 915'));

		await answer(view, 'pairingConfirm');
		release();
		await until(() => !view.text().includes('482 915'));

		expect(prompt(view).exists()).toBe(false);
		view.unmount();
	});

	test('si la ventana iba a esconderse y llega un pedido, el código queda a la vista', async () => {
		const view = mount(Menu, { attachTo: document.body });
		await until(() => handlers.has('connect-pairing-requested') && handlers.has('tauri://blur'));
		await settle();
		const card = view.find('.window-border');

		// Pierde el foco: se agenda el cierre y la tarjeta se esconde.
		emit('tauri://blur', { payload: false });
		await nextTick();
		expect((card.element as HTMLElement).style.display).toBe('none');

		emit('connect-pairing-requested', request);
		await until(() => view.text().includes('482 915'));
		await settle(400); // más que los 200 ms del cierre agendado

		expect(hides).toBe(0);
		expect(view.text()).toContain('482 915');
		expect((card.element as HTMLElement).style.display).not.toBe('none');
		view.unmount();
	});

	test('un pedido que llega por evento durante el arranque no se pierde', async () => {
		let release: () => void = () => {};
		pairingState.pendingGate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const view = mount(Menu, { attachTo: document.body });
		// El arranque sigue a medias: la consulta del pendiente no contestó.
		await until(() => pairingState.pendingCalls > 0);
		await until(() => handlers.has('connect-pairing-requested'));

		emit('connect-pairing-requested', request);
		await until(() => view.text().includes('482 915'));

		release();
		await settle();
		expect(view.text()).toContain('Pixel de Ana');
		expect(view.text()).toContain('482 915');
		view.unmount();
	});

	test('un pendiente que contesta tarde no pisa un pedido ya recibido por evento', async () => {
		let release: () => void = () => {};
		pairingState.pendingGate = new Promise<void>((resolve) => {
			release = resolve;
		});
		pairingState.pending = { device_id: 'dev-old', name: 'Tablet vieja', verification: '111 111' };
		const view = mount(Menu, { attachTo: document.body });
		await until(() => pairingState.pendingCalls > 0);
		await until(() => handlers.has('connect-pairing-requested'));

		emit('connect-pairing-requested', request);
		await until(() => view.text().includes('482 915'));

		release();
		await settle();
		expect(view.text()).toContain('482 915');
		expect(view.text()).not.toContain('111 111');
		view.unmount();
	});

	test('mientras hay un pedido a la vista Escape no esconde la ventana', async () => {
		pairingState.pending = request;
		const view = mount(Menu, { attachTo: document.body });
		await until(() => view.text().includes('482 915'));
		const card = view.find('.window-border');

		for (let i = 0; i < 20; i++) {
			document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
			await nextTick();
			await new Promise((resolve) => setTimeout(resolve, 5));
		}

		expect((card.element as HTMLElement).style.display).not.toBe('none');
		expect(view.text()).toContain('482 915');
		view.unmount();
	});

	test('sin pedido, Escape sí esconde la ventana (la guarda no la deja siempre abierta)', async () => {
		const view = mount(Menu, { attachTo: document.body });
		await until(() => view.find('.window-border').exists() && handlers.has('connect-pairing-requested'));
		const card = view.find('.window-border');

		await until(() => {
			document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
			return (card.element as HTMLElement).style.display === 'none';
		});

		expect((card.element as HTMLElement).style.display).toBe('none');
		view.unmount();
	});
});
