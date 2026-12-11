/**
 * `NetworkWiFiCard` sobrevive a los refrescos de fondo (el `v-for` de
 * `NetworkControlArea` está keyeado por `ssid`), así que su estado y sus props
 * cambian sobre la misma instancia. Estas pruebas simulan esa reutilización con
 * `setProps`.
 */
import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { loadComponent, useDom } from './support/mount-sfc';
import { wifi } from './support/network-wifi-card-doubles';

const DOUBLES = join(import.meta.dir, 'support', 'network-wifi-card-doubles.ts');
const dom = useDom();

const settle = async () => {
	for (let i = 0; i < 8; i++) {
		await nextTick();
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
};

const baseProps = {
	ssid: 'casa',
	name: 'casa',
	icon: 'network-wireless',
	security_type: 'wpa2-psk',
	signal_strength: 80,
	ip_address: '',
	mac_address: '',
	connection_type: 'wifi',
	is_connected: false,
};

describe('la tarjeta de Wi-Fi reutilizada entre refrescos', () => {
	let Card: any;
	beforeAll(async () => {
		Card = await loadComponent(dom.workdir(), 'src/components/cards/NetworkWiFiCard.vue', DOUBLES, 'NetworkWiFiCard');
	}, 60_000);

	beforeEach(() => {
		wifi.reset();
		document.body.innerHTML = '';
	});

	const bars = (view: ReturnType<typeof mount>) =>
		view.findAll('.rounded-corner-full.bg-primary').map((b) => b.classes().includes('opacity-100'));

	test('las barras de señal siguen al prop signal_strength', async () => {
		const view = mount(Card, { props: { ...baseProps, signal_strength: 10 }, attachTo: document.body });
		await settle();
		expect(bars(view)).toEqual([true, false, false, false]);

		await view.setProps({ signal_strength: 90 });
		await settle();
		expect(bars(view)).toEqual([true, true, true, true]);
		view.unmount();
	});

	test('si se desconecta y el perfil guardado falla, el campo de contraseña se ve', async () => {
		wifi.saved = [{ ssid: 'casa', uuid: 'u-1', security_type: 'wpa2-psk' }];
		wifi.activateFails = true;
		const view = mount(Card, { props: { ...baseProps, is_connected: true }, attachTo: document.body });
		await settle();

		// Conectada: abre el modo gestión, sin campo de contraseña.
		await view.find('.flex-wrap').trigger('click');
		await settle();
		expect(document.body.querySelector('input[type="password"]')).toBeNull();

		// Se desconecta con la misma tarjeta viva, y se cierra el diálogo.
		await view.setProps({ is_connected: false });
		await settle();
		document.body.querySelector<HTMLElement>('[role="dialog"] button')?.click();
		await settle();

		// Click de nuevo: activar el perfil falla y cae al diálogo de contraseña.
		await view.find('.flex-wrap').trigger('click');
		await settle();
		expect(wifi.activateCalls).toBe(1);
		expect(document.body.querySelector('input[type="password"]')).not.toBeNull();
		view.unmount();
	});
});
