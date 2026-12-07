/**
 * El applet de red (ventana `applet_network`) comparte la capability general:
 * si ahí falta un permiso, la ACL de Tauri rechaza la invocación y el applet
 * lista redes pero no puede conectar, activar ni olvidar una red WiFi.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const general = JSON.parse(
	readFileSync(join(import.meta.dir, '..', 'src-tauri', 'capabilities', 'default.json'), 'utf8'),
) as { windows: string[]; permissions: Array<string | { identifier: string }> };

const ids = general.permissions.map((p) => (typeof p === 'string' ? p : p.identifier));

describe('la capability general y el applet de red', () => {
	test('cubre la ventana `applet_network`', () => {
		expect(general.windows).toContain('applet_network');
	});

	test('concede los permisos para conectar, activar y olvidar redes WiFi', () => {
		const necesarios = [
			'network-manager:allow-connect-to-wifi',
			'network-manager:allow-activate-saved-wifi',
			'network-manager:allow-get-saved-wifi-networks',
			'network-manager:allow-delete-wifi-connection',
		];
		expect(necesarios.filter((id) => !ids.includes(id))).toEqual([]);
	});
});
