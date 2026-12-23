/**
 * La superposición del historial del portapapeles (vasak-desktop#217).
 *
 * Se monta con los servicios de verdad y el `invoke` de mentira: lo que se mira
 * es qué comando le llega al backend. Las imágenes y la persistencia quedan para
 * después; v1 es sólo texto en memoria.
 */
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { loadComponent, ROOT, tauriCalls, useDom } from './support/mount-sfc';
import { logged, shownHandlers } from './support/clipboard-doubles';

const DOUBLES = join(import.meta.dir, 'support', 'clipboard-doubles.ts');
const dom = useDom();
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

type Internals = { invoke: (cmd: string, args: unknown) => Promise<unknown> };

/** Lo que el backend de mentira tiene en el historial. La prueba lo cambia. */
let history: Array<{ id: number; text: string; created?: number; pinned?: boolean }> = [];

/** Ids que el backend de mentira poda al soltarlos (simula el tope al perder la exención). */
let prunedOnUnpin = new Set<number>();

/** Si está puesta, `clipboard_set_pinned` espera a que la prueba la resuelva. */
let holdSetPinned: Promise<void> | null = null;

const settle = async () => {
	for (let i = 0; i < 6; i++) await nextTick();
	await new Promise((resolve) => setTimeout(resolve, 0));
	for (let i = 0; i < 6; i++) await nextTick();
};

const commands = () => tauriCalls.map((call) => call.cmd).filter((cmd) => !cmd.startsWith('plugin:'));

let View: any;
beforeAll(async () => {
	const internals = (globalThis as unknown as { __TAURI_INTERNALS__: Internals }).__TAURI_INTERNALS__;
	const original = internals.invoke;
	internals.invoke = async (cmd, args) => {
		if (cmd === 'clipboard_history') {
			tauriCalls.push({ cmd, args });
			return history.map((entry) => ({ ...entry }));
		}
		// El backend de mentira tiene estado: fijar, soltar y borrar cambian `history`,
		// así un `clipboard_history` posterior refleja lo que de verdad pasó.
		if (cmd === 'clipboard_set_pinned') {
			tauriCalls.push({ cmd, args });
			if (holdSetPinned) await holdSetPinned;
			const { id, pinned } = args as { id: number; pinned: boolean };
			const target = history.find((entry) => entry.id === id);
			if (target) target.pinned = pinned;
			if (!pinned && prunedOnUnpin.has(id)) history = history.filter((entry) => entry.id !== id);
			return undefined;
		}
		if (cmd === 'clipboard_delete') {
			tauriCalls.push({ cmd, args });
			const { id } = args as { id: number };
			history = history.filter((entry) => entry.id !== id);
			return undefined;
		}
		return original(cmd, args);
	};
	View = await loadComponent(dom.workdir(), 'src/views/ClipboardView.vue', DOUBLES, 'ClipboardView');
}, 60_000);

afterEach(() => {
	tauriCalls.length = 0;
	logged.length = 0;
	shownHandlers.length = 0;
	history = [];
	prunedOnUnpin = new Set();
	holdSetPinned = null;
	document.body.innerHTML = '';
});

async function mountView() {
	const view = mount(View, { attachTo: document.body });
	await settle();
	return view;
}

const rows = (view: Awaited<ReturnType<typeof mountView>>) => view.findAll('[data-list] [role="button"]');

describe('al abrirse pide el historial', () => {
	test('lo pide al montar', async () => {
		history = [{ id: 1, text: 'hola' }];
		const view = await mountView();
		expect(commands()).toContain('clipboard_history');
		expect(view.text()).toContain('hola');
		view.unmount();
	});

	test('lo vuelve a pedir en cada `window-shown` (la ventana se esconde, no se destruye)', async () => {
		const view = await mountView();
		tauriCalls.length = 0;
		history = [{ id: 7, text: 'copiado nuevo' }];
		for (const handler of shownHandlers) handler();
		await settle();
		expect(commands()).toContain('clipboard_history');
		expect(view.text()).toContain('copiado nuevo');
		view.unmount();
	});
});

describe('la lista y el filtro', () => {
	test('sin nada muestra el estado vacío y ninguna fila', async () => {
		history = [];
		const view = await mountView();
		expect(rows(view)).toHaveLength(0);
		expect(view.find('[data-list]').exists()).toBe(false);
		expect(view.find('[data-clear]').exists()).toBe(false);
		view.unmount();
	});

	test('muestra una fila por entrada', async () => {
		history = [
			{ id: 2, text: 'segundo' },
			{ id: 1, text: 'primero' },
		];
		const view = await mountView();
		expect(rows(view)).toHaveLength(2);
		view.unmount();
	});
});

describe('el agrupado por día', () => {
	// Instantes calculados desde la medianoche local de hoy, para que no dependan
	// de la hora a la que corra la prueba.
	const todayStart = () => {
		const date = new Date();
		date.setHours(0, 0, 0, 0);
		return date.getTime();
	};
	const daysAgo = (days: number) => {
		const date = new Date(todayStart());
		date.setDate(date.getDate() - days);
		return date.getTime();
	};

	test('reparte las filas en Hoy, Ayer y Antes, con un encabezado por grupo y en ese orden', async () => {
		history = [
			{ id: 5, text: 'de hoy A', created: todayStart() },
			{ id: 4, text: 'de hoy B', created: todayStart() },
			{ id: 3, text: 'de ayer', created: todayStart() - 1 },
			{ id: 2, text: 'de la semana pasada', created: daysAgo(7) },
			{ id: 1, text: 'sin fecha' },
		];
		const view = await mountView();

		const groups = view.findAll('[data-group]');
		expect(groups.map((g) => g.attributes('data-bucket'))).toEqual(['today', 'yesterday', 'before']);
		expect(groups.every((g) => g.find('h2').exists())).toBe(true);
		const rowTexts = (bucket: string) =>
			view.find(`[data-bucket="${bucket}"]`).findAll('[role="button"]').map((r) => r.text());
		expect(rowTexts('today')).toEqual(['de hoy A', 'de hoy B']);
		expect(rowTexts('yesterday')).toEqual(['de ayer']);
		expect(rowTexts('before')).toEqual(['de la semana pasada', 'sin fecha']);
		expect(rows(view)).toHaveLength(5);
		view.unmount();
	});

	test('no dibuja encabezados de los grupos vacíos', async () => {
		history = [{ id: 1, text: 'sólo hoy', created: todayStart() }];
		const view = await mountView();
		expect(view.findAll('[data-group]').map((g) => g.attributes('data-bucket'))).toEqual(['today']);
		expect(view.findAll('h2')).toHaveLength(1);
		view.unmount();
	});
});

describe('la vista previa por tipo', () => {
	test('cada fila recibe la entrada clasificada', async () => {
		history = [
			{ id: 4, text: 'const a = 1;\nconst b = 2;' },
			{ id: 3, text: 'https://a.b/c' },
			{ id: 2, text: '#ff8800' },
			{ id: 1, text: 'hola' },
		];
		const view = await mountView();
		const previews = view.findAll('[data-kind]');
		expect(previews.map((p) => p.attributes('data-kind'))).toEqual(['code', 'link', 'color', 'text']);
		expect(previews[1].attributes('data-host')).toBe('a.b');
		expect(previews[2].attributes('data-color')).toBe('#ff8800');
		view.unmount();
	});
});

describe('elegir una entrada', () => {
	test('la pone en el portapapeles y cierra, en ese orden', async () => {
		history = [{ id: 42, text: 'para pegar' }];
		const view = await mountView();

		await rows(view)[0].trigger('click');
		await settle();

		const ownCommands = commands().filter((cmd) => cmd !== 'clipboard_history');
		expect(ownCommands).toEqual(['clipboard_pick', 'hide_clipboard']);
		const pick = tauriCalls.find((call) => call.cmd === 'clipboard_pick');
		expect(pick?.args).toEqual({ id: 42 });
		view.unmount();
	});
});

describe('fijar y borrar una entrada (vasak-desktop#348)', () => {
	test('fijar invoca clipboard_set_pinned con el id y no elige ni cierra', async () => {
		history = [{ id: 7, text: 'para fijar' }];
		const view = await mountView();

		await view.find('[data-pin]').trigger('click');
		await settle();

		const call = tauriCalls.find((c) => c.cmd === 'clipboard_set_pinned');
		expect(call?.args).toEqual({ id: 7, pinned: true });
		expect(commands()).not.toContain('clipboard_pick');
		expect(commands()).not.toContain('hide_clipboard');
		view.unmount();
	});

	test('fijar mueve la fila a la sección de fijadas, arriba de los días', async () => {
		history = [
			{ id: 2, text: 'segunda', created: Date.now() },
			{ id: 1, text: 'primera', created: Date.now() },
		];
		const view = await mountView();

		await view.findAll('[data-pin]')[1].trigger('click');
		await settle();

		expect(view.findAll('[data-group]').map((g) => g.attributes('data-bucket'))).toEqual(['pinned', 'today']);
		const rowTexts = (bucket: string) =>
			view.find(`[data-bucket="${bucket}"]`).findAll('[role="button"]').map((r) => r.text());
		expect(rowTexts('pinned')).toEqual(['primera']);
		expect(rowTexts('today')).toEqual(['segunda']);
		view.unmount();
	});

	test('las fijadas se muestran bajo el encabezado de su sección, no en su día', async () => {
		history = [
			{ id: 3, text: 'de hoy', created: Date.now() },
			{ id: 2, text: 'fijada vieja', created: 1, pinned: true },
		];
		const view = await mountView();

		const groups = view.findAll('[data-group]');
		expect(groups.map((g) => g.attributes('data-bucket'))).toEqual(['pinned', 'today']);
		expect(groups[0].find('h2').exists()).toBe(true);
		expect(groups[0].findAll('[role="button"]').map((r) => r.text())).toEqual(['fijada vieja']);
		expect(groups[1].findAll('[role="button"]').map((r) => r.text())).toEqual(['de hoy']);
		view.unmount();
	});

	test('soltar una fijada invoca clipboard_set_pinned con pinned en falso', async () => {
		history = [{ id: 9, text: 'ya fijada', created: Date.now(), pinned: true }];
		const view = await mountView();

		expect(view.find('[data-pin]').attributes('aria-pressed')).toBe('true');
		await view.find('[data-pin]').trigger('click');
		await settle();

		const call = tauriCalls.find((c) => c.cmd === 'clipboard_set_pinned');
		expect(call?.args).toEqual({ id: 9, pinned: false });
		expect(view.findAll('[data-group]').map((g) => g.attributes('data-bucket'))).toEqual(['today']);
		view.unmount();
	});

	test('soltar una fijada que el backend poda la saca de la lista, sin fila fantasma', async () => {
		history = [
			{ id: 2, text: 'de hoy', created: Date.now() },
			{ id: 1, text: 'fijada vieja', created: 1, pinned: true },
		];
		// Al perder la exención, el tope del backend descarta justo esa entrada.
		prunedOnUnpin = new Set([1]);
		const view = await mountView();
		expect(rows(view)).toHaveLength(2);

		await view.find('[data-pin]').trigger('click');
		await settle();

		expect(tauriCalls.find((c) => c.cmd === 'clipboard_set_pinned')?.args).toEqual({ id: 1, pinned: false });
		expect(rows(view).map((r) => r.text())).toEqual(['de hoy']);
		expect(view.text()).not.toContain('fijada vieja');
		view.unmount();
	});

	test('dos clics seguidos en fijar mandan una sola orden y el botón queda deshabilitado mientras tanto', async () => {
		history = [{ id: 5, text: 'una', created: Date.now() }];
		let release: () => void = () => {};
		holdSetPinned = new Promise<void>((resolve) => {
			release = resolve;
		});
		const view = await mountView();
		const pin = view.find('[data-pin]');

		await pin.trigger('click');
		await settle();
		expect(pin.attributes('disabled')).toBeDefined();
		await pin.trigger('click');
		await settle();
		expect(tauriCalls.filter((c) => c.cmd === 'clipboard_set_pinned')).toHaveLength(1);

		release();
		await settle();
		expect(view.find('[data-pin]').attributes('disabled')).toBeUndefined();
		expect(tauriCalls.filter((c) => c.cmd === 'clipboard_set_pinned')).toHaveLength(1);
		expect(view.find('[data-bucket="pinned"]').exists()).toBe(true);
		view.unmount();
	});

	test('borrar la última fila deja a mano «limpiar» para vaciar también la tumba', async () => {
		history = [{ id: 1, text: 'la única' }];
		const view = await mountView();

		await view.find('[data-delete]').trigger('click');
		await settle();
		expect(rows(view)).toHaveLength(0);
		expect(view.find('[data-clear]').exists()).toBe(true);

		await view.find('[data-clear]').trigger('click');
		await settle();
		expect(commands()).toContain('clipboard_clear');
		// Ya sin tumba ni historial, no hay nada que limpiar.
		expect(view.find('[data-clear]').exists()).toBe(false);
		view.unmount();
	});

	test('borrar invoca clipboard_delete, saca la fila y no elige ni cierra', async () => {
		history = [
			{ id: 2, text: 'queda' },
			{ id: 1, text: 'se va' },
		];
		const view = await mountView();

		await view.findAll('[data-delete]')[1].trigger('click');
		await settle();

		const call = tauriCalls.find((c) => c.cmd === 'clipboard_delete');
		expect(call?.args).toEqual({ id: 1 });
		expect(commands()).not.toContain('clipboard_pick');
		expect(commands()).not.toContain('hide_clipboard');
		expect(rows(view).map((r) => r.text())).toEqual(['queda']);
		view.unmount();
	});

	test('si el backend falla al borrar, la fila queda y se registra el error', async () => {
		history = [{ id: 1, text: 'sigue' }];
		const internals = (globalThis as unknown as { __TAURI_INTERNALS__: Internals }).__TAURI_INTERNALS__;
		const previous = internals.invoke;
		internals.invoke = async (cmd, args) => {
			if (cmd === 'clipboard_delete') throw new Error('no existe la entrada 1');
			return previous(cmd, args);
		};
		try {
			const view = await mountView();
			await view.find('[data-delete]').trigger('click');
			await settle();
			expect(rows(view)).toHaveLength(1);
			expect(logged.length).toBeGreaterThan(0);
			view.unmount();
		} finally {
			internals.invoke = previous;
		}
	});

	test('si el backend falla al fijar, la fila no cambia de sección', async () => {
		history = [{ id: 1, text: 'sigue', created: Date.now() }];
		const internals = (globalThis as unknown as { __TAURI_INTERNALS__: Internals }).__TAURI_INTERNALS__;
		const previous = internals.invoke;
		internals.invoke = async (cmd, args) => {
			if (cmd === 'clipboard_set_pinned') throw new Error('no existe la entrada 1');
			return previous(cmd, args);
		};
		try {
			const view = await mountView();
			await view.find('[data-pin]').trigger('click');
			await settle();
			expect(view.findAll('[data-group]').map((g) => g.attributes('data-bucket'))).toEqual(['today']);
			expect(logged.length).toBeGreaterThan(0);
			view.unmount();
		} finally {
			internals.invoke = previous;
		}
	});
});

describe('limpiar el historial', () => {
	test('pide el borrado y vacía la vista', async () => {
		history = [{ id: 1, text: 'algo' }];
		const view = await mountView();

		await view.find('[data-clear]').trigger('click');
		await settle();

		expect(commands()).toContain('clipboard_clear');
		expect(rows(view)).toHaveLength(0);
		view.unmount();
	});
});

describe('el backend y los textos', () => {
	test('los comandos están registrados en lib.rs', () => {
		const lib = read('src-tauri/src/lib.rs');
		for (const command of [
			'toggle_clipboard',
			'hide_clipboard',
			'clipboard::clipboard_history',
			'clipboard::clipboard_pick',
			'clipboard::clipboard_clear',
			'clipboard::clipboard_set_pinned',
			'clipboard::clipboard_delete',
		]) {
			expect(lib, command).toContain(command);
		}
		// El vigía arranca al iniciar la sesión.
		expect(lib).toContain('clipboard::start();');
	});

	test('el atajo entra por el brazo de D-Bus', () => {
		const dbus = read('src-tauri/src/dbus_service.rs');
		expect(dbus).toContain('"ToggleClipboard" | "OpenClipboard"');
	});

	test('los textos existen en los dos idiomas', () => {
		for (const locale of ['es', 'en']) {
			const block = read(`src-tauri/locales/${locale}.yml`);
			const parsed = Bun.YAML.parse(block) as { views: { clipboard: Record<string, string> } };
			expect(parsed.views.clipboard.search, locale).toBeString();
			expect(parsed.views.clipboard.clear, locale).toBeString();
			expect(parsed.views.clipboard.empty, locale).toBeString();
			for (const key of ['pin', 'unpin', 'delete']) {
				expect(parsed.views.clipboard[key], `${locale}.${key}`).toBeString();
			}
			const groups = (parsed.views.clipboard as unknown as { groups: Record<string, string> }).groups;
			expect(groups.pinned, locale).toBeString();
		}
	});
});
