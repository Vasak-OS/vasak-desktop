/**
 * El applet de red no se refresca sobre quien está escribiendo la contraseña.
 *
 * El diálogo de contraseña vive adentro de cada `NetworkWiFiCard`, y las
 * tarjetas están detrás de un `v-if="loading"`: si un refresco de fondo
 * enciende `loading`, la lista se cambia por la rueda, las tarjetas se
 * desmontan y la ventana se cierra. El plugin emite `network-changed` repetido
 * mientras uno se conecta, así que la ventana se cerraba a cada evento y no se
 * podía conectar al Wi-Fi.
 */
import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { loadComponent, useDom } from './support/mount-sfc';
import { network } from './support/network-control-area-doubles';

const DOUBLES = join(import.meta.dir, 'support', 'network-control-area-doubles.ts');
const dom = useDom();

const settle = async () => {
	for (let i = 0; i < 8; i++) {
		await nextTick();
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
};

describe('el applet de red al refrescarse', () => {
	let Area: any;
	beforeAll(async () => {
		Area = await loadComponent(
			dom.workdir(),
			'src/components/areas/network/NetworkControlArea.vue',
			DOUBLES,
			'NetworkControlArea'
		);
	}, 60_000);

	beforeEach(() => {
		network.reset();
		network.networks = [{ ssid: 'casa' }, { ssid: 'oficina' }];
	});

	test('la primera carga muestra las redes', async () => {
		const view = mount(Area, { attachTo: document.body });
		await settle();
		expect(view.findAll('[data-network-card]').map((c) => c.attributes('data-network-card'))).toEqual([
			'casa',
			'oficina',
		]);
		view.unmount();
	});

	test('un network-changed no desmonta las tarjetas ni su diálogo de contraseña', async () => {
		const view = mount(Area, { attachTo: document.body });
		await settle();
		const mountedBefore = network.mounted;
		const listsBefore = network.listCalls;
		expect(mountedBefore).toBe(2);

		// Las redes cambian de orden y llega el evento, varias veces seguidas.
		network.networks = [{ ssid: 'oficina' }, { ssid: 'casa' }];
		for (let i = 0; i < 3; i++) {
			await network.fire('network-changed');
			await settle();
		}

		expect(network.listCalls).toBeGreaterThan(listsBefore);
		expect(network.unmounted).toBe(0);
		expect(network.mounted).toBe(mountedBefore);
		expect(view.findAll('[data-network-card]').length).toBe(2);
		view.unmount();
	});

	test('un refresco de fondo no muestra la rueda de carga', async () => {
		const view = mount(Area, { attachTo: document.body });
		await settle();

		let sawSpinner = false;
		const pending = network.fire('network-changed');
		for (let i = 0; i < 6; i++) {
			await nextTick();
			if (view.findAll('[data-network-card]').length === 0) sawSpinner = true;
		}
		await pending;
		await settle();

		expect(sawSpinner).toBe(false);
		view.unmount();
	});
});
