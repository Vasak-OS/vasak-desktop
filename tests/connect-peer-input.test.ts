/**
 * El interruptor de teclado y mouse por teléfono del menú de Connect: una fila
 * por par vinculado, que se prende o se apaga sin tocar a los demás.
 *
 * Se monta el componente de verdad con la librería publicada; el servicio y el
 * bus de eventos son dobles de `support/connect-peer-input-doubles.ts`.
 */
import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils';
import { loadComponent, useDom } from './support/mount-sfc';
import { gate, resetState, state } from './support/connect-peer-input-doubles';

const dom = useDom();
const DOUBLES = join(import.meta.dir, 'support', 'connect-peer-input-doubles.ts');

let PeerInput: any;
beforeAll(async () => {
	PeerInput = await loadComponent(dom.workdir(), 'src/components/connect/ConnectPeerInput.vue', DOUBLES, 'ConnectPeerInput');
}, 60_000);

beforeEach(resetState);

const peer = (device_id: string, name: string, paired = true) => ({
	device_id,
	name,
	kind: 'phone',
	fingerprint: 'ab:cd',
	paired,
	connected: true,
});

const open = async () => {
	const view = mount(PeerInput);
	await flushPromises();
	return view;
};

/** El interruptor de la fila de ese teléfono (se busca por el nombre que lleva la fila). */
const switchOf = (view: ReturnType<typeof mount>, name: string) => {
	const label = view.findAll('span').find((s) => s.text() === name);
	const button = label?.element.closest('.\\@container')?.querySelector('[role="switch"]');
	if (!button) throw new Error(`no hay un interruptor para «${name}»`);
	return new DOMWrapper(button);
};
const isOn = (el: ReturnType<ReturnType<typeof mount>['find']>) => el.attributes('aria-checked') === 'true';

/** El botón de reintento de la fila de ese teléfono (aparece cuando el acceso es desconocido). */
const retryOf = (view: ReturnType<typeof mount>, name: string) => {
	const label = view.findAll('span').find((s) => s.text() === name);
	const container = label?.element.closest('.\\@container');
	const button = container
		? Array.from(container.querySelectorAll('button')).find((b) => /inputRetry/.test(b.textContent ?? ''))
		: undefined;
	if (!button) throw new Error(`no hay un botón de reintento para «${name}»`);
	return new DOMWrapper(button);
};

describe('qué filas se dibujan', () => {
	test('sólo muestra los pares vinculados', async () => {
		state.peers = [peer('a', 'Pixel de Ana'), peer('b', 'Galaxy de Beto', false)];
		state.access = { a: 'granted', b: 'granted' };
		const view = await open();
		expect(view.text()).toContain('Pixel de Ana');
		expect(view.text()).not.toContain('Galaxy de Beto');
		expect(view.findAll('[role="switch"]')).toHaveLength(1);
		view.unmount();
	});

	test('sin pares vinculados la sección no se dibuja', async () => {
		state.peers = [peer('b', 'Galaxy de Beto', false)];
		const view = await open();
		expect(view.find('section').exists()).toBe(false);
		expect(view.findAll('[role="switch"]')).toHaveLength(0);
		view.unmount();
	});

	test('sin ningún par la sección no se dibuja', async () => {
		const view = await open();
		expect(view.find('section').exists()).toBe(false);
		view.unmount();
	});
});

describe('qué estado muestra cada interruptor', () => {
	test('`granted` prende; `revoked` y `unset` apagan; una respuesta rara apaga', async () => {
		state.peers = [peer('a', 'Ana'), peer('b', 'Beto'), peer('c', 'Carla'), peer('d', 'Dani')];
		state.access = { a: 'granted', b: 'revoked', c: 'unset', d: 'cualquier-cosa' };
		const view = await open();
		expect(isOn(switchOf(view, 'Ana'))).toBe(true);
		expect(isOn(switchOf(view, 'Beto'))).toBe(false);
		expect(isOn(switchOf(view, 'Carla'))).toBe(false);
		expect(isOn(switchOf(view, 'Dani'))).toBe(false);
		view.unmount();
	});
});

describe('al tocar el interruptor', () => {
	test('prender llama a EnableInput con el device_id de ese teléfono y deja el interruptor prendido', async () => {
		state.peers = [peer('a', 'Ana'), peer('b', 'Beto')];
		state.access = { a: 'revoked', b: 'revoked' };
		const view = await open();
		await switchOf(view, 'Beto').trigger('click');
		await flushPromises();
		expect(state.enabled).toEqual(['b']);
		expect(state.revoked).toEqual([]);
		expect(isOn(switchOf(view, 'Beto'))).toBe(true);
		expect(isOn(switchOf(view, 'Ana'))).toBe(false);
		view.unmount();
	});

	test('apagar llama a RevokeInput con el device_id de ese teléfono y deja el interruptor apagado', async () => {
		state.peers = [peer('a', 'Ana'), peer('b', 'Beto')];
		state.access = { a: 'granted', b: 'granted' };
		const view = await open();
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();
		expect(state.revoked).toEqual(['a']);
		expect(state.enabled).toEqual([]);
		expect(isOn(switchOf(view, 'Ana'))).toBe(false);
		expect(isOn(switchOf(view, 'Beto'))).toBe(true);
		view.unmount();
	});

	test('apagar el segundo teléfono revoca el de él y no toca al primero', async () => {
		state.peers = [peer('a', 'Ana'), peer('b', 'Beto')];
		state.access = { a: 'granted', b: 'granted' };
		const view = await open();
		await switchOf(view, 'Beto').trigger('click');
		await flushPromises();
		expect(state.revoked).toEqual(['b']);
		expect(isOn(switchOf(view, 'Ana'))).toBe(true);
		view.unmount();
	});

	test('relee el acceso al terminar: muestra lo que dice el demonio, no lo que se pidió', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'revoked' };
		const view = await open();
		const lecturasAntes = state.reads.length;
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();
		expect(state.reads.length).toBe(lecturasAntes + 1);
		view.unmount();
	});

	test('si el demonio no cambió el acceso, el interruptor muestra el estado real y no el pedido', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'revoked' };
		const view = await open();
		state.ignoreToggle = true;
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();
		expect(state.enabled).toEqual(['a']);
		expect(isOn(switchOf(view, 'Ana'))).toBe(false);
		view.unmount();
	});

	test('si el cambio falla muestra el error y relee el estado real', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'revoked' };
		const view = await open();
		state.toggleError = new Error('el demonio no contestó');
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();
		expect(view.text()).toContain('el demonio no contestó');
		expect(isOn(switchOf(view, 'Ana'))).toBe(false);
		view.unmount();
	});
});

describe('cuando cambian los pares', () => {
	test('se engancha a `connect-peers-changed`', async () => {
		const view = await open();
		expect(state.handlers['connect-peers-changed']?.length).toBe(1);
		view.unmount();
	});

	test('ese evento relee la lista y el estado: aparece el par nuevo y cambia el interruptor', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'revoked' };
		const view = await open();
		expect(view.findAll('[role="switch"]')).toHaveLength(1);

		state.peers = [peer('a', 'Ana'), peer('b', 'Beto')];
		state.access = { a: 'granted', b: 'granted' };
		await state.handlers['connect-peers-changed'][0]();
		await flushPromises();

		expect(view.findAll('[role="switch"]')).toHaveLength(2);
		expect(isOn(switchOf(view, 'Ana'))).toBe(true);
		expect(isOn(switchOf(view, 'Beto'))).toBe(true);
		view.unmount();
	});

	test('si el último par se desvincula, la sección desaparece', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'granted' };
		const view = await open();
		state.peers = [peer('a', 'Ana', false)];
		await state.handlers['connect-peers-changed'][0]();
		await flushPromises();
		expect(view.find('section').exists()).toBe(false);
		view.unmount();
	});
});

describe('cuando falla la lectura', () => {
	test('conserva el último estado conocido y muestra el error, sin romper', async () => {
		state.peers = [peer('a', 'Ana'), peer('b', 'Beto')];
		state.access = { a: 'granted', b: 'granted' };
		const view = await open();
		expect(isOn(switchOf(view, 'Ana'))).toBe(true);

		state.access = { a: new Error('lectura caída'), b: 'revoked' };
		await state.handlers['connect-peers-changed'][0]();
		await flushPromises();

		// Ana conserva `granted` (no se inventa «apagado») y muestra el error; Beto sí se actualizó.
		expect(isOn(switchOf(view, 'Ana'))).toBe(true);
		expect(isOn(switchOf(view, 'Beto'))).toBe(false);
		expect(view.text()).toContain('lectura caída');
		view.unmount();
	});

	test('si falla en la primera lectura no hay interruptor accionable: se ofrece reintentar y se ve el error', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: new Error('sin demonio') };
		const view = await open();
		// Acceso desconocido: no se dibuja un interruptor en OFF que afirmaría un
		// «no concedido» que nadie leyó; en su lugar, un botón para releer.
		expect(view.findAll('[role="switch"]')).toHaveLength(0);
		expect(retryOf(view, 'Ana')).toBeDefined();
		expect(view.text()).toContain('sin demonio');
		view.unmount();
	});

	test('reintentar relee ese teléfono y, si ahora lee bien, aparece el interruptor con el estado leído', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: new Error('sin demonio') };
		const view = await open();
		expect(view.findAll('[role="switch"]')).toHaveLength(0);
		// El demonio ya contesta: al reintentar aparece el interruptor con `granted`.
		state.access = { a: 'granted' };
		await retryOf(view, 'Ana').trigger('click');
		await flushPromises();
		expect(view.findAll('[role="switch"]')).toHaveLength(1);
		expect(isOn(switchOf(view, 'Ana'))).toBe(true);
		expect(view.text()).not.toContain('sin demonio');
		view.unmount();
	});
});

const fire = async () => {
	await state.handlers['connect-peers-changed'][0]();
	await flushPromises();
};

describe('sin estado optimista', () => {
	test('el interruptor muestra lo que devuelve la relectura, no lo pedido', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'revoked' };
		const view = await open();
		// El demonio aplica la orden pero otra sesión la pisa: la relectura dice `revoked`.
		state.ignoreToggle = true;
		state.access.a = 'revoked';
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();
		expect(state.enabled).toEqual(['a']);
		expect(isOn(switchOf(view, 'Ana'))).toBe(false);
		view.unmount();
	});

	test('si enable devuelve `false` muestra `inputNotApplied` y no inventa un estado', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'revoked' };
		const view = await open();
		state.toggleResult = false;
		state.ignoreToggle = true;
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();
		expect(view.text()).toContain('inputNotApplied');
		expect(isOn(switchOf(view, 'Ana'))).toBe(false);
		view.unmount();
	});

	test('si revoke devuelve `false` muestra `inputNotApplied` y el switch sigue prendido', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'granted' };
		const view = await open();
		state.toggleResult = false;
		state.ignoreToggle = true;
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();
		expect(state.revoked).toEqual(['a']);
		expect(view.text()).toContain('inputNotApplied');
		expect(isOn(switchOf(view, 'Ana'))).toBe(true);
		view.unmount();
	});

	test('si la relectura falla tras un toggle exitoso, conserva el último estado bueno y muestra el error', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'revoked' };
		const view = await open();
		// El demonio aplica la orden, pero la relectura que sigue se cae.
		state.ignoreToggle = true;
		state.access.a = new Error('relectura caída');
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();
		expect(state.enabled).toEqual(['a']);
		expect(view.text()).toContain('relectura caída');
		// Último conocido bueno = `revoked`; nunca el `granted` que se pidió.
		expect(isOn(switchOf(view, 'Ana'))).toBe(false);
		view.unmount();
	});

	test('tras un toggle que no se aplicó, el error se limpia al togglear de nuevo con éxito', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'revoked' };
		const view = await open();
		state.toggleResult = false;
		state.ignoreToggle = true;
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();
		expect(view.text()).toContain('inputNotApplied');
		state.toggleResult = true;
		state.ignoreToggle = false;
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();
		expect(view.text()).not.toContain('inputNotApplied');
		expect(isOn(switchOf(view, 'Ana'))).toBe(true);
		view.unmount();
	});
});

describe('el error de lectura se limpia', () => {
	test('una lectura buena posterior borra el error y actualiza el estado', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'granted' };
		const view = await open();
		state.access = { a: new Error('lectura caída') };
		await fire();
		expect(view.text()).toContain('lectura caída');
		state.access = { a: 'revoked' };
		await fire();
		expect(view.text()).not.toContain('lectura caída');
		expect(isOn(switchOf(view, 'Ana'))).toBe(false);
		view.unmount();
	});
});

describe('lecturas solapadas', () => {
	test('un refresh viejo que llega tarde no pisa al más nuevo', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'revoked' };
		const view = await open();

		// Refresh 1: la lectura sale con la foto vieja (`revoked`) y queda retenida.
		const viejo = gate();
		state.readGates = [viejo.promise];
		const primero = state.handlers['connect-peers-changed'][0]();
		await flushPromises();
		// Refresh 2: el demonio ya dice `granted`; termina primero.
		state.access = { a: 'granted' };
		await fire();
		expect(isOn(switchOf(view, 'Ana'))).toBe(true);

		viejo.open();
		await primero;
		await flushPromises();
		expect(isOn(switchOf(view, 'Ana'))).toBe(true);
		view.unmount();
	});

	test('una relectura vieja tras un toggle no pisa a un refresh posterior', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'revoked' };
		const view = await open();

		// El toggle relee y esa lectura (vieja: `revoked`) queda retenida.
		const vieja = gate();
		state.readGates = [vieja.promise];
		state.ignoreToggle = true;
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();

		// Mientras, llega un refresh con el estado nuevo.
		state.access = { a: 'granted' };
		await fire();
		expect(isOn(switchOf(view, 'Ana'))).toBe(true);

		vieja.open();
		await flushPromises();
		expect(isOn(switchOf(view, 'Ana'))).toBe(true);
		view.unmount();
	});
});

describe('un refresh que llega justo después de un toggle', () => {
	test('no se lleva el error del toggle: `inputNotApplied` sigue visible tras el refresh', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'revoked' };
		const view = await open();
		state.toggleResult = false;
		state.ignoreToggle = true;
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();
		expect(view.text()).toContain('inputNotApplied');

		// Llega `connect-peers-changed` con el teléfono todavía presente.
		await fire();
		expect(view.text()).toContain('inputNotApplied');
		view.unmount();
	});

	test('tampoco se lleva el error de una orden que rechazó: el mensaje del fallo sobrevive al refresh', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'revoked' };
		const view = await open();
		state.toggleError = new Error('el demonio no contesta');
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();
		expect(view.text()).toContain('el demonio no contesta');

		state.toggleError = null;
		await fire();
		expect(view.text()).toContain('el demonio no contesta');
		view.unmount();
	});

	test('el error del toggle se va cuando el teléfono desaparece', async () => {
		state.peers = [peer('a', 'Ana'), peer('b', 'Beto')];
		state.access = { a: 'revoked', b: 'revoked' };
		const view = await open();
		state.toggleResult = false;
		state.ignoreToggle = true;
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();
		state.peers = [peer('b', 'Beto')];
		await fire();
		expect(view.text()).not.toContain('inputNotApplied');
		view.unmount();
	});

	test('un toggle en vuelo no invalida un refresh completo: la lista nueva se aplica igual', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'revoked' };
		const view = await open();

		// Refresh en vuelo: ya tomó la foto con un teléfono nuevo y espera la lista.
		state.peers = [peer('a', 'Ana'), peer('b', 'Beto')];
		state.access = { a: 'revoked', b: 'revoked' };
		const lista = gate();
		state.listGates = [lista.promise];
		const refresco = state.handlers['connect-peers-changed'][0]();
		await flushPromises();

		// Mientras, se toca el interruptor de Ana y el toggle termina.
		await switchOf(view, 'Ana').trigger('click');
		await flushPromises();

		lista.open();
		await refresco;
		await flushPromises();
		expect(view.text()).toContain('Beto');
		expect(view.findAll('[role="switch"]')).toHaveLength(2);
		view.unmount();
	});
});

describe('refresh no deja promesas rechazadas', () => {
	test('si `listConnectPeers` tira, el refresh no rechaza y se conserva lo que había', async () => {
		state.peers = [peer('a', 'Ana')];
		state.access = { a: 'granted' };
		const view = await open();
		state.listError = new Error('sin lista');
		await expect(state.handlers['connect-peers-changed'][0]()).resolves.toBeUndefined();
		await flushPromises();
		expect(isOn(switchOf(view, 'Ana'))).toBe(true);
		view.unmount();
	});

	test('si `listConnectPeers` tira al montar, no hay rechazo sin atrapar y la sección no se dibuja', async () => {
		state.listError = new Error('sin lista');
		const rechazos: unknown[] = [];
		const onRejection = (reason: unknown) => rechazos.push(reason);
		process.on('unhandledRejection', onRejection);
		const view = await open();
		await flushPromises();
		process.off('unhandledRejection', onRejection);
		expect(rechazos).toEqual([]);
		expect(view.find('section').exists()).toBe(false);
		view.unmount();
	});
});

describe('poda de teléfonos que se fueron', () => {
	test('un teléfono que desaparece no deja su error, y no reaparece al volver', async () => {
		state.peers = [peer('a', 'Ana'), peer('b', 'Beto')];
		state.access = { a: 'granted', b: new Error('lectura de Beto caída') };
		const view = await open();
		expect(view.text()).toContain('lectura de Beto caída');

		state.peers = [peer('a', 'Ana')];
		await fire();
		expect(view.text()).not.toContain('Beto');
		expect(view.text()).not.toContain('lectura de Beto caída');

		// Beto vuelve y esta vez lee bien: no resucita el error viejo.
		state.peers = [peer('a', 'Ana'), peer('b', 'Beto')];
		state.access = { a: 'granted', b: 'granted' };
		await fire();
		expect(view.text()).toContain('Beto');
		expect(view.text()).not.toContain('lectura de Beto caída');
		expect(isOn(switchOf(view, 'Beto'))).toBe(true);
		view.unmount();
	});

	test('un teléfono que desaparece no conserva su acceso: si vuelve y falla la lectura queda en desconocido, no en `granted`', async () => {
		state.peers = [peer('a', 'Ana'), peer('b', 'Beto')];
		state.access = { a: 'granted', b: 'granted' };
		const view = await open();
		state.peers = [peer('a', 'Ana')];
		await fire();
		state.peers = [peer('a', 'Ana'), peer('b', 'Beto')];
		state.access = { a: 'granted', b: new Error('caída') };
		await fire();
		// Beto no resucita su `granted`: su acceso es desconocido, así que su fila
		// no dibuja un interruptor sino el botón de reintento. Ana sigue con el suyo.
		expect(view.findAll('[role="switch"]')).toHaveLength(1);
		expect(retryOf(view, 'Beto')).toBeDefined();
		view.unmount();
	});
});
