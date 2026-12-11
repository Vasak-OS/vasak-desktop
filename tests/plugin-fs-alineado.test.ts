import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * `tauri build` corta si el paquete npm de un plugin y su crate de Rust no
 * tienen la misma minor. Esta guarda compara la versión de
 * `@tauri-apps/plugin-fs` que resuelve `bun.lock` con la de `tauri-plugin-fs`
 * en `src-tauri/Cargo.lock`.
 */
const raiz = join(import.meta.dir, '..');

function minor(version: string): string {
	const [mayor, menor] = version.split('.');
	return `${mayor}.${menor}`;
}

function versionNpmResuelta(): string {
	const lock = readFileSync(join(raiz, 'bun.lock'), 'utf8');
	const coincidencia = lock.match(/"@tauri-apps\/plugin-fs@(\d+\.\d+\.\d+)"/);
	if (!coincidencia) throw new Error('bun.lock no resuelve @tauri-apps/plugin-fs');
	return coincidencia[1];
}

function versionCrate(): string {
	const lock = readFileSync(join(raiz, 'src-tauri', 'Cargo.lock'), 'utf8');
	const coincidencia = lock.match(/name = "tauri-plugin-fs"\nversion = "(\d+\.\d+\.\d+)"/);
	if (!coincidencia) throw new Error('Cargo.lock no resuelve tauri-plugin-fs');
	return coincidencia[1];
}

describe('plugin-fs: npm y crate de Rust', () => {
	test('la minor de @tauri-apps/plugin-fs coincide con la del crate tauri-plugin-fs', () => {
		expect(minor(versionNpmResuelta())).toBe(minor(versionCrate()));
	});
});
