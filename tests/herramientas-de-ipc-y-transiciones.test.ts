/**
 * Lo que `ipc.batch`, `view.transition`, `theme.utils`, `androidIcon` y el
 * guardia del router prometen, y que el PR de limpieza de Sonar tocó (los
 * `void` sobre promesas que nadie espera). Si alguno de esos `void` ocultara un
 * rechazo o cambiara el orden, estas pruebas lo ven.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

const G = globalThis as unknown as Record<string, any>;
let batchHandler: (requests: { id: number; command: string }[]) => unknown = () => [];
let batchCalls = 0;

beforeAll(() => {
	G.__TAURI_INTERNALS__ = {
		metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
		transformCallback: () => 0,
		convertFileSrc: (p: string) => p,
		invoke: async (cmd: string, args: { requests: { id: number; command: string }[] }) => {
			if (cmd !== 'batch_invoke') return '';
			batchCalls += 1;
			return batchHandler(args.requests);
		},
	};
});

afterAll(() => {
	delete G.__TAURI_INTERNALS__;
});

describe('ipc.batch', () => {
	test('varias invocaciones del mismo turno salen en un solo lote y cada una recibe lo suyo', async () => {
		const { ipcBatch } = await import('@/tools/ipc.batch');
		batchCalls = 0;
		batchHandler = (reqs) => reqs.map((r) => ({ id: r.id, success: true, data: `ok:${r.command}` }));
		const [a, b] = await Promise.all([ipcBatch.invoke('uno'), ipcBatch.invoke('dos')]);
		expect([a, b]).toEqual(['ok:uno', 'ok:dos']);
		expect(batchCalls).toBe(1);
	});

	test('un comando que falla no arrastra a los demás y uno sin respuesta se rechaza', async () => {
		const { ipcBatch } = await import('@/tools/ipc.batch');
		batchHandler = () => [
			{ id: 0, success: true, data: 1 },
			{ id: 1, success: false, error: 'roto' },
		];
		const results = await Promise.allSettled([
			ipcBatch.invoke('a'),
			ipcBatch.invoke('b'),
			ipcBatch.invoke('c'),
		]);
		expect(results[0]).toEqual({ status: 'fulfilled', value: 1 });
		expect((results[1] as PromiseRejectedResult).reason.message).toBe('roto');
		expect((results[2] as PromiseRejectedResult).reason.message).toContain('No response');
	});

	test('más de 20 pedidos se parten en lotes y todos se resuelven', async () => {
		const { ipcBatch } = await import('@/tools/ipc.batch');
		batchCalls = 0;
		batchHandler = (reqs) => reqs.map((r) => ({ id: r.id, success: true, data: r.command }));
		const out = await Promise.all(Array.from({ length: 25 }, (_, i) => ipcBatch.invoke(`c${i}`)));
		expect(out[24]).toBe('c24');
		expect(batchCalls).toBe(2);
	});

	test('el prefetch de una ruta guarda los datos y se leen una sola vez', async () => {
		const { ipcBatch } = await import('@/tools/ipc.batch');
		batchHandler = (reqs) => reqs.map((r) => ({ id: r.id, success: true, data: { de: r.command } }));
		await ipcBatch.prefetch('/applets/menu');
		expect(ipcBatch.getPrefetchedData('get_menu_items')).toEqual({ de: 'get_menu_items' });
		expect(ipcBatch.getPrefetchedData('get_menu_items')).toBeUndefined();
	});

	test('el prefetch ignora rutas sin mapa y los fallos del lote', async () => {
		const { ipcBatch } = await import('@/tools/ipc.batch');
		batchCalls = 0;
		await ipcBatch.prefetch('/no-existe');
		expect(batchCalls).toBe(0);
		batchHandler = () => {
			throw new Error('transporte caído');
		};
		await expect(ipcBatch.prefetch('/applets/menu')).resolves.toBeUndefined();
		expect(ipcBatch.getPrefetchedData('get_menu_items')).toBeUndefined();
	});
});

describe('el guardia del router', () => {
	test('cada navegación pide el prefetch de la ruta de destino', async () => {
		const { router } = await import('@/routes');
		const { ipcBatch } = await import('@/tools/ipc.batch');
		const seen: string[] = [];
		const original = ipcBatch.prefetch.bind(ipcBatch);
		ipcBatch.prefetch = async (path: string) => {
			seen.push(path);
		};
		try {
			await router.push('/ruta-que-no-existe');
		} finally {
			ipcBatch.prefetch = original;
		}
		expect(seen).toEqual(['/ruta-que-no-existe']);
	});
});

describe('view.transition', () => {
	test('sin soporte del navegador corre el cambio y suelta lo diferido', async () => {
		const { viewTransitionGuard } = await import('@/tools/view.transition');
		const doc = document as any;
		const saved = doc.startViewTransition;
		doc.startViewTransition = undefined;
		let ran = false;
		await viewTransitionGuard.startTransition(() => {
			ran = true;
		});
		doc.startViewTransition = saved;
		expect(ran).toBe(true);
		expect(viewTransitionGuard.isTransitioning()).toBe(false);
	});

	test('a los 500 ms una transición colgada se salta y lo diferido se ejecuta', async () => {
		const { viewTransitionGuard } = await import('@/tools/view.transition');
		const doc = document as any;
		const saved = doc.startViewTransition;
		const realSetTimeout = globalThis.setTimeout;
		let skipped = false;
		let release!: () => void;
		doc.startViewTransition = () => ({
			finished: new Promise<void>((resolve) => {
				release = resolve;
			}),
			ready: Promise.resolve(),
			updateCallbackDone: Promise.resolve(),
			skipTransition: () => {
				skipped = true;
			},
		});
		// El plazo de 500 ms corre ya: sin dormir en la prueba.
		(globalThis as any).setTimeout = (fn: () => void, ms?: number) =>
			realSetTimeout(fn, ms === 500 ? 0 : ms);
		const deferred: string[] = [];
		try {
			const running = viewTransitionGuard.startTransition(() => {});
			expect(viewTransitionGuard.isTransitioning()).toBe(true);
			viewTransitionGuard.deferUpdate(() => {
				deferred.push('actualizado');
			});
			expect(deferred).toEqual([]);
			await new Promise((r) => realSetTimeout(r, 20));
			expect(skipped).toBe(true);
			expect(viewTransitionGuard.isTransitioning()).toBe(false);
			expect(deferred).toEqual(['actualizado']);
			release();
			await running;
		} finally {
			(globalThis as any).setTimeout = realSetTimeout;
			doc.startViewTransition = saved;
		}
	});
});

describe('theme.utils', () => {
	test('termina las transiciones de color y deja las demás', async () => {
		const { cancelRunningThemeTransitions } = await import('@/tools/theme.utils');
		const el = document.createElement('div');
		el.className = 'theme-transition';
		document.body.appendChild(el);
		const finished: string[] = [];
		class FakeTransition {
			constructor(
				public transitionProperty: string,
				private readonly id: string
			) {}
			finish() {
				finished.push(this.id);
			}
		}
		const savedCT = G.CSSTransition;
		G.CSSTransition = FakeTransition;
		(el as any).getAnimations = () => [
			new FakeTransition('background-color', 'color'),
			new FakeTransition('opacity', 'opacidad'),
			{ transitionProperty: 'color', finish: () => finished.push('no-es-transicion') },
		];
		try {
			cancelRunningThemeTransitions();
		} finally {
			G.CSSTransition = savedCT;
			el.remove();
		}
		expect(finished).toEqual(['color']);
	});
});

describe('androidIcon', () => {
	test('la inicial sale de la etiqueta, y del paquete si la etiqueta no tiene letras', async () => {
		const { initialFor } = await import('@/tools/androidIcon');
		expect(initialFor('ñandú', 'com.x.y')).toBe('Ñ');
		expect(initialFor('★★', 'com.x.y')).toBe('C');
		expect(initialFor('', '')).toBe('?');
	});
});
