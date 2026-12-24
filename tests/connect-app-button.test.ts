/**
 * El icono de cada aplicación del teléfono en el menú (`ConnectAppButton`).
 *
 * Tres fuentes y el orden importa: la ruta que manda el servicio, el icono del
 * tema y la inicial. La ruta llega absoluta, de la caché del servicio, y tiene
 * que pasar por el protocolo de assets de Tauri: con la ruta cruda el `<img>`
 * no carga.
 */
import { beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mount } from '@vue/test-utils';
import { loadComponent, useDom } from './support/mount-sfc';

const DOUBLES = join(import.meta.dir, 'support', 'connect-app-button-doubles.ts');
const dom = useDom();

const CACHED = '/home/u/.cache/vasak-connect/icons/X/com.app.png';
const asset = (path: string) => `asset://localhost/${encodeURIComponent(path)}`;

let Button: unknown;

beforeAll(async () => {
	(globalThis as unknown as { __TAURI_INTERNALS__: Record<string, unknown> }).__TAURI_INTERNALS__.convertFileSrc =
		asset;
	Button = await loadComponent(
		dom.workdir(),
		'src/components/buttons/ConnectAppButton.vue',
		DOUBLES,
		'ConnectAppButton'
	);
});

function render(app: { package: string; label: string; icon: string }) {
	return mount(Button as never, {
		props: { app: { system: false, ...app }, running: false },
	});
}

describe('el icono de las aplicaciones del teléfono', () => {
	test('con una ruta absoluta usa la imagen servida por el protocolo de assets, no la ruta cruda', () => {
		const wrapper = render({ package: 'com.app', label: 'App', icon: CACHED });
		const img = wrapper.find('img');

		expect(img.exists()).toBe(true);
		expect(img.attributes('src')).toBe(asset(CACHED));
		expect(img.attributes('src')).not.toBe(CACHED);
	});

	test('sin ruta pero con icono de tema mapeado no hay imagen y se dibuja el del tema', () => {
		const wrapper = render({ package: 'com.whatsapp', label: 'WhatsApp', icon: '' });

		expect(wrapper.find('img').exists()).toBe(false);
		expect(wrapper.find('[aria-hidden="true"]').exists()).toBe(false);
		// `ThemeIcon` reserva su cuadrado de 32 px y carga el glifo aparte.
		expect(wrapper.find('span[style*="width: 32px"]').exists()).toBe(true);
	});

	test('sin ruta y sin mapeo de tema queda la inicial', () => {
		const wrapper = render({ package: 'com.nadie.sabe', label: 'Zeta', icon: '' });

		expect(wrapper.find('img').exists()).toBe(false);
		expect(wrapper.find('[aria-hidden="true"]').text()).toBe('Z');
	});
});
