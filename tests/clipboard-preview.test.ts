/**
 * La vista previa de una entrada del portapapeles según su tipo
 * (vasak-desktop#345). Se compila el `.vue` de verdad; la librería es la
 * publicada. Se mira lo que ve quien usa el sistema: el swatch, el host, la
 * URL entera, el bloque de código y el texto.
 */
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { describe as classifyEntry } from '../src/tools/clipboard-kind';
import { loadComponent, useDom } from './support/mount-sfc';

// ClipboardPreview sólo importa un tipo de `@/…`; cualquier módulo sirve.
const DOUBLES = join(import.meta.dir, 'support', 'clipboard-doubles.ts');
const dom = useDom();

let Preview: any;
beforeAll(async () => {
	Preview = await loadComponent(dom.workdir(), 'src/components/clipboard/ClipboardPreview.vue', DOUBLES, 'ClipboardPreview');
}, 60_000);

afterEach(() => {
	document.body.innerHTML = '';
});

async function show(text: string) {
	const view = mount(Preview, { props: { entry: classifyEntry({ id: 1, text }) }, attachTo: document.body });
	await nextTick();
	return view;
}

describe('la vista previa por tipo', () => {
	test('un color se muestra como swatch de ese color, sin repetir el texto', async () => {
		const view = await show('#ff8800');
		const swatch = view.find('.rounded-corner-s');
		expect(swatch.exists()).toBe(true);
		expect(swatch.attributes('style')).toContain('background-color');
		expect((swatch.element as HTMLElement).style.backgroundColor).not.toBe('');
		view.unmount();
	});

	test('un enlace muestra el host y la URL entera', async () => {
		const view = await show('https://example.com/ruta?x=1');
		expect(view.text()).toContain('example.com');
		expect(view.text()).toContain('https://example.com/ruta?x=1');
		view.unmount();
	});

	test('un enlace con puerto muestra el host con el puerto', async () => {
		const view = await show('http://localhost:3000');
		expect(view.text()).toContain('localhost:3000');
		view.unmount();
	});

	test('el texto truncado expone el texto entero en el title', async () => {
		const long = 'x'.repeat(300);
		const view = await show(long);
		expect(view.find(`[title="${long}"]`).exists()).toBe(true);
		view.unmount();
	});

	test('el host y la URL de un enlace exponen la URL entera en el title', async () => {
		const view = await show('https://example.com/ruta/larga?x=1');
		expect(view.find('[title="https://example.com/ruta/larga?x=1"]').exists()).toBe(true);
		view.unmount();
	});

	test('el código va en un bloque con su texto', async () => {
		const text = 'function f() {\n  return 1;\n}';
		const view = await show(text);
		expect(view.find('pre, code').exists()).toBe(true);
		expect(view.text()).toContain('return 1;');
		view.unmount();
	});

	test('el texto plano se muestra tal cual, sin swatch ni bloque de código', async () => {
		const view = await show('hola mundo');
		expect(view.text()).toContain('hola mundo');
		expect(view.find('.rounded-corner-s').exists()).toBe(false);
		expect(view.find('pre').exists()).toBe(false);
		view.unmount();
	});
});
