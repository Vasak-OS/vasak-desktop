import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { emit } from '@tauri-apps/api/event';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import type {
	ConnectPairingRequest,
	ConnectPeer,
	ConnectSecondScreenState,
} from '@/interfaces/connect';
import { eventBus } from '@/tools/event.bus';
import {
	appsUpdateMatchesOpenMenu,
	confirmConnectPairing,
	listConnectPeers,
	onConnectAppsUpdated,
	onSecondScreenChanged,
	pendingConnectPairing,
	requestConnectPairing,
	secondScreenState,
	startSecondScreen,
	stopSecondScreen,
} from './connect.service';

/**
 * El emparejamiento del teléfono desde el panel.
 *
 * Los nombres de los comandos y de los argumentos son el contrato con
 * `connect.rs`: Tauri empareja los argumentos por nombre (camelCase), y uno mal
 * escrito llega como argumento que falta, no como error de compilación.
 */

const calls: { cmd: string; args: unknown }[] = [];
let reply: unknown;
const scope = globalThis as Record<string, unknown>;
const previousWindow = scope.window;

beforeAll(() => {
	if (!previousWindow) scope.window = globalThis;
});

afterAll(() => {
	scope.window = previousWindow;
});

beforeEach(() => {
	calls.length = 0;
	reply = undefined;
	mockIPC((cmd, args) => {
		calls.push({ cmd, args });
		return reply;
	});
});

afterEach(() => {
	clearMocks();
});

describe('servicio de emparejamiento de connect', () => {
	test('listConnectPeers pide los pares y devuelve la lista del backend', async () => {
		const peers: ConnectPeer[] = [
			{
				device_id: 'abc',
				name: 'Pixel',
				kind: 'phone',
				fingerprint: 'ff:00',
				paired: false,
				connected: true,
			},
		];
		reply = peers;

		expect(await listConnectPeers()).toEqual(peers);
		expect(calls).toHaveLength(1);
		expect(calls[0].cmd).toBe('connect_list_peers');
	});

	test('requestConnectPairing manda deviceId en camelCase y devuelve el booleano', async () => {
		reply = true;

		expect(await requestConnectPairing('abc')).toBe(true);
		expect(calls).toEqual([{ cmd: 'connect_request_pairing', args: { deviceId: 'abc' } }]);
	});

	test('requestConnectPairing devuelve false si no se conocía la dirección del par', async () => {
		reply = false;

		expect(await requestConnectPairing('desconocido')).toBe(false);
	});

	test('confirmConnectPairing manda deviceId, verification y accept al aceptar', async () => {
		reply = true;

		expect(await confirmConnectPairing('abc', '123456', true)).toBe(true);
		expect(calls).toEqual([
			{
				cmd: 'connect_confirm_pairing',
				args: { deviceId: 'abc', verification: '123456', accept: true },
			},
		]);
	});

	test('confirmConnectPairing manda accept en false al rechazar', async () => {
		reply = true;

		await confirmConnectPairing('abc', '123456', false);
		expect(calls).toEqual([
			{
				cmd: 'connect_confirm_pairing',
				args: { deviceId: 'abc', verification: '123456', accept: false },
			},
		]);
	});

	test('pendingConnectPairing devuelve la solicitud en espera', async () => {
		const pending: ConnectPairingRequest = {
			device_id: 'abc',
			name: 'Pixel',
			verification: '123456',
		};
		reply = pending;

		expect(await pendingConnectPairing()).toEqual(pending);
		expect(calls).toEqual([{ cmd: 'connect_pending_pairing', args: {} }]);
	});

	test('pendingConnectPairing devuelve null si no hay solicitud pendiente', async () => {
		reply = null;

		expect(await pendingConnectPairing()).toBeNull();
	});
});

describe('servicio de segunda pantalla de connect', () => {
	const active: ConnectSecondScreenState = {
		active: true,
		device_id: 'abc',
		output: 'HEADLESS-2',
		width: 1920,
		height: 1080,
	};

	test('el servicio expone las cuatro funciones de la segunda pantalla', async () => {
		const service = (await import('./connect.service')) as Record<string, unknown>;

		expect(typeof service.secondScreenState).toBe('function');
		expect(typeof service.stopSecondScreen).toBe('function');
		expect(typeof service.startSecondScreen).toBe('function');
		expect(typeof service.onSecondScreenChanged).toBe('function');
	});

	test('secondScreenState invoca connect_second_screen_state y devuelve el estado', async () => {
		reply = active;

		expect(await secondScreenState()).toEqual(active);
		expect(calls).toEqual([{ cmd: 'connect_second_screen_state', args: {} }]);
	});

	test('secondScreenState propaga el error del backend sin tragarlo', async () => {
		mockIPC(() => {
			throw 'el demonio no responde';
		});

		await expect(secondScreenState()).rejects.toBe('el demonio no responde');
	});

	test('stopSecondScreen invoca connect_stop_second_screen y devuelve el booleano', async () => {
		reply = true;
		expect(await stopSecondScreen()).toBe(true);
		expect(calls).toEqual([{ cmd: 'connect_stop_second_screen', args: {} }]);

		reply = false;
		expect(await stopSecondScreen()).toBe(false);
	});

	test('startSecondScreen manda deviceId y refreshMhz en camelCase', async () => {
		reply = null;

		await startSecondScreen('abc', 1920, 1080, 60000, 320);
		expect(calls).toEqual([
			{
				cmd: 'connect_start_second_screen',
				args: { deviceId: 'abc', width: 1920, height: 1080, refreshMhz: 60000, density: 320 },
			},
		]);
	});

	test('startSecondScreen rechaza con la explicación del demonio', async () => {
		mockIPC(() => {
			throw 'no hay salida virtual';
		});

		await expect(startSecondScreen('abc', 1, 1, 1, 1)).rejects.toBe('no hay salida virtual');
	});

	describe('onSecondScreenChanged', () => {
		beforeEach(() => {
			clearMocks();
			mockIPC(() => undefined, { shouldMockEvents: true });
		});

		test('llama al handler con el estado y deja de llamarlo al desuscribir', async () => {
			const received: ConnectSecondScreenState[] = [];
			const unsubscribe = onSecondScreenChanged((state) => received.push(state));
			await eventBus.whenReady('connect-second-screen-changed');

			await emit('connect-second-screen-changed', active);
			expect(received).toEqual([active]);

			unsubscribe();
			await emit('connect-second-screen-changed', { ...active, active: false });
			expect(received).toEqual([active]);
		});

		test('ignora los eventos de otro nombre', async () => {
			const received: ConnectSecondScreenState[] = [];
			const unsubscribe = onSecondScreenChanged((state) => received.push(state));
			await eventBus.whenReady('connect-second-screen-changed');

			await emit('connect-webcam-changed', active);
			expect(received).toEqual([]);
			unsubscribe();
		});
	});
});

describe('refresco en vivo de las apps del teléfono', () => {
	beforeEach(() => {
		clearMocks();
		mockIPC(() => undefined, { shouldMockEvents: true });
	});

	test('el servicio expone el suscriptor y el predicado como funciones', async () => {
		const service = await import('./connect.service');
		expect(typeof service.onConnectAppsUpdated).toBe('function');
		expect(typeof service.appsUpdateMatchesOpenMenu).toBe('function');
	});

	test('el evento connect-apps-updated llama al handler con el serial y deja de hacerlo al desuscribir', async () => {
		const received: string[] = [];
		const { unsubscribe, ready } = onConnectAppsUpdated((serial) => received.push(serial));
		await ready;

		await emit('connect-apps-updated', 'SERIAL123');
		expect(received).toEqual(['SERIAL123']);

		unsubscribe();
		await emit('connect-apps-updated', 'SERIAL456');
		expect(received).toEqual(['SERIAL123']);
	});

	test('onConnectAppsUpdated ignora los eventos de otro nombre', async () => {
		const received: string[] = [];
		const { unsubscribe, ready } = onConnectAppsUpdated((serial) => received.push(serial));
		await ready;

		await emit('connect-webcam-changed', 'SERIAL123');
		expect(received).toEqual([]);
		unsubscribe();
	});

	test('onConnectAppsUpdated devuelve unsubscribe y un ready que resuelve al enganchar el listener', async () => {
		const subscription = onConnectAppsUpdated(() => {});
		expect(typeof subscription.unsubscribe).toBe('function');
		expect(subscription.ready).toBeInstanceOf(Promise);
		await expect(subscription.ready).resolves.toBeUndefined();
		subscription.unsubscribe();
	});

	test('con el menú abierto para ese serial la señal refresca', () => {
		expect(appsUpdateMatchesOpenMenu('abc', 'abc')).toBe(true);
	});

	test('con el menú cerrado la señal no hace nada', () => {
		expect(appsUpdateMatchesOpenMenu('', 'abc')).toBe(false);
		expect(appsUpdateMatchesOpenMenu('', '')).toBe(false);
	});

	test('la señal de otro teléfono no hace nada', () => {
		expect(appsUpdateMatchesOpenMenu('abc', 'xyz')).toBe(false);
	});
});
