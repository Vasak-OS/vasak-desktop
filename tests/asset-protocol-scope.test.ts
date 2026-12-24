import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * El panel muestra los íconos de las apps Android que extrae vasak-connect.
 * El daemon los escribe en `~/.cache/vasak-connect/icons/<serial>/<paquete>.png`
 * y el webview los pide por el asset protocol de Tauri, que rechaza toda ruta
 * fuera de `assetProtocol.scope` (y `$HOME/**` no alcanza los dot-dirs). Sin
 * una entrada para ese cache, cada ícono se ve como una imagen rota.
 */
const config = JSON.parse(
	readFileSync(join(import.meta.dir, '..', 'src-tauri', 'tauri.conf.json'), 'utf8'),
);
const scope: string[] = config.app.security.assetProtocol.scope;

describe('alcance del asset protocol', () => {
	test('permite servir los íconos que vasak-connect deja en el cache del usuario', () => {
		expect(scope).toContain('$HOME/.cache/vasak-connect/icons/**');
	});

	test('permite también el cache de vasak-connect vía $CACHE', () => {
		expect(scope).toContain('$CACHE/vasak-connect/icons/**');
	});

	test('no abre el resto del cache de vasak-connect, sólo los íconos', () => {
		expect(scope).not.toContain('$HOME/.cache/vasak-connect/**');
		expect(scope).not.toContain('$CACHE/vasak-connect/**');
	});

	test('conserva el cache de vasak que ya se servía', () => {
		expect(scope).toContain('$HOME/.cache/vasak/**');
		expect(scope).toContain('$CACHE/vasak/**');
	});
});
