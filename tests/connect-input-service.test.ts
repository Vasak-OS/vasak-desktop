/**
 * Los tres comandos del permiso de teclado y mouse por teléfono en
 * `connect.service.ts`: cada función llama al comando de Tauri correcto con el
 * `deviceId` (Tauri pasa a camelCase los parámetros de Rust).
 */
import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { connectPeerInputAccess, enableConnectInput, revokeConnectInput } from '../src/services/connect.service';
import { tauriCalls, useDom } from './support/mount-sfc';

useDom();

type Internals = { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
const internals = () => (globalThis as unknown as { __TAURI_INTERNALS__: Internals }).__TAURI_INTERNALS__;

let replies: Record<string, unknown> = {};

beforeAll(() => {
	const original = internals().invoke;
	internals().invoke = async (cmd, args) => {
		if (cmd.startsWith('plugin:')) return original(cmd, args);
		tauriCalls.push({ cmd, args });
		if (cmd in replies) return replies[cmd];
		return '';
	};
});

beforeEach(() => {
	tauriCalls.length = 0;
	replies = {};
});

const last = () => tauriCalls[tauriCalls.length - 1];

describe('el permiso de teclado y mouse por teléfono', () => {
	test('leer el acceso llama a connect_peer_input_access con el deviceId y devuelve la respuesta', async () => {
		replies.connect_peer_input_access = 'granted';
		expect(await connectPeerInputAccess('tel-1')).toBe('granted');
		expect(last()).toEqual({ cmd: 'connect_peer_input_access', args: { deviceId: 'tel-1' } });
	});

	test('conceder llama a connect_enable_input con el deviceId', async () => {
		replies.connect_enable_input = true;
		expect(await enableConnectInput('tel-2')).toBe(true);
		expect(last()).toEqual({ cmd: 'connect_enable_input', args: { deviceId: 'tel-2' } });
	});

	test('revocar llama a connect_revoke_input con el deviceId', async () => {
		replies.connect_revoke_input = true;
		expect(await revokeConnectInput('tel-3')).toBe(true);
		expect(last()).toEqual({ cmd: 'connect_revoke_input', args: { deviceId: 'tel-3' } });
	});

	test('un fallo del demonio se propaga, no se convierte en un valor', async () => {
		internals().invoke = async () => {
			throw new Error('sin demonio');
		};
		await expect(connectPeerInputAccess('tel-1')).rejects.toThrow('sin demonio');
	});
});
