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

async function until(condition: () => boolean) {
	for (let i = 0; i < 200 && !condition(); i++) {
		await nextTick();
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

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
		await until(() => handlers.has('connect-pairing-requested'));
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

		expect(pairingState.confirmed).toEqual([{ deviceId: 'dev-1', accept: true }]);
		expect(prompt(view).exists()).toBe(false);
		view.unmount();
	});

	test('Rechazar responde que no con el id del dispositivo y limpia el aviso', async () => {
		pairingState.pending = request;
		const view = mount(Menu, { attachTo: document.body });
		await until(() => view.text().includes('482 915'));

		await answer(view, 'pairingReject');
		await until(() => !view.text().includes('482 915'));

		expect(pairingState.confirmed).toEqual([{ deviceId: 'dev-1', accept: false }]);
		expect(prompt(view).exists()).toBe(false);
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
