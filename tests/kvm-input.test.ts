/**
 * Las reglas del interruptor «controlar el teclado y el mouse» por teléfono
 * (`src/tools/kvm-input.ts`): del estado de tres valores del demonio al
 * interruptor de dos, y qué pares llevan interruptor.
 */
import { describe, expect, test } from 'bun:test';
import type { ConnectPeer } from '../src/interfaces/connect';
import { inputSwitchOn, pairedPeers, parseInputAccess } from '../src/tools/kvm-input';

const peer = (device_id: string, paired: boolean): ConnectPeer => ({
	device_id,
	name: `Teléfono ${device_id}`,
	kind: 'phone',
	fingerprint: 'ab:cd',
	paired,
	connected: true,
});

describe('parseInputAccess', () => {
	test('respeta `granted` y `revoked` tal cual', () => {
		expect(parseInputAccess('granted')).toBe('granted');
		expect(parseInputAccess('revoked')).toBe('revoked');
	});

	test('`unset` sigue siendo `unset`', () => {
		expect(parseInputAccess('unset')).toBe('unset');
	});

	test('cualquier otra cosa se lee como `unset`, nunca como permiso concedido', () => {
		for (const basura of ['', 'GRANTED', ' granted', 'granted ', 'true', 'allow', null, undefined, 1, true, {}, ['granted']]) {
			expect(parseInputAccess(basura)).toBe('unset');
		}
	});
});

describe('inputSwitchOn', () => {
	test('sólo `granted` deja el interruptor prendido', () => {
		expect(inputSwitchOn('granted')).toBe(true);
		expect(inputSwitchOn('revoked')).toBe(false);
		expect(inputSwitchOn('unset')).toBe(false);
	});
});

describe('pairedPeers', () => {
	test('deja sólo los pares vinculados, en su orden', () => {
		const lista = [peer('a', true), peer('b', false), peer('c', true)];
		expect(pairedPeers(lista).map((p) => p.device_id)).toEqual(['a', 'c']);
	});

	test('sin pares vinculados devuelve una lista vacía', () => {
		expect(pairedPeers([peer('a', false)])).toEqual([]);
		expect(pairedPeers([])).toEqual([]);
	});

	test('no modifica la lista de entrada', () => {
		const lista = [peer('a', true), peer('b', false)];
		pairedPeers(lista);
		expect(lista).toHaveLength(2);
	});
});
