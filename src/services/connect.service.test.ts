import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import type { ConnectPairingRequest, ConnectPeer } from '@/interfaces/connect';
import {
	confirmConnectPairing,
	listConnectPeers,
	pendingConnectPairing,
	requestConnectPairing,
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
