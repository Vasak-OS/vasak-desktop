/**
 * El aviso de vinculación del menú de Connect: el teléfono pide parearse y la
 * persona compara el código de verificación en las dos pantallas.
 *
 * Se monta el componente de verdad con la librería publicada; lo que se mira es
 * qué ve la persona (nombre y código) y qué responde cada botón.
 */
import { beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { loadComponent, useDom } from './support/mount-sfc';

const dom = useDom();
const DOUBLES = join(import.meta.dir, 'support', 'connect-pairing-doubles.ts');

let Prompt: any;
beforeAll(async () => {
	Prompt = await loadComponent(dom.workdir(), 'src/components/connect/ConnectPairingPrompt.vue', DOUBLES, 'ConnectPairingPrompt');
}, 60_000);

const props = { name: 'Pixel de Ana', verification: '482 915' };

/** El botón cuyo texto (o su `aria-label`) contiene la clave de traducción. */
const button = (view: ReturnType<typeof mount>, key: string) => {
	const found = view.findAll('button').find((b) => `${b.text()} ${b.attributes('aria-label') ?? ''}`.includes(key));
	if (!found) throw new Error(`no hay un botón «${key}»`);
	return found;
};

describe('el aviso de vinculación', () => {
	test('muestra el nombre del teléfono y el código de verificación', () => {
		const view = mount(Prompt, { props });
		expect(view.text()).toContain('Pixel de Ana');
		expect(view.text()).toContain('482 915');
		view.unmount();
	});

	test('Vincular emite `confirm` y no `reject`', async () => {
		const view = mount(Prompt, { props });
		await button(view, 'pairingConfirm').trigger('click');
		await nextTick();
		expect(view.emitted('confirm')).toHaveLength(1);
		expect(view.emitted('reject')).toBeUndefined();
		view.unmount();
	});

	test('Rechazar emite `reject` y no `confirm`', async () => {
		const view = mount(Prompt, { props });
		await button(view, 'pairingReject').trigger('click');
		await nextTick();
		expect(view.emitted('reject')).toHaveLength(1);
		expect(view.emitted('confirm')).toBeUndefined();
		view.unmount();
	});
});
