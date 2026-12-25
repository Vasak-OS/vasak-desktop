/**
 * La capability del chat de Lince es la única que dibuja texto del modelo
 * (entrada no confiable): tiene que seguir acotada, y la ventana `assistant`
 * no puede volver a la capability general.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (name: string) =>
	JSON.parse(readFileSync(join(import.meta.dir, '..', 'src-tauri', 'capabilities', name), 'utf8')) as {
		windows: string[];
		permissions: Array<string | { identifier: string }>;
	};

const ids = (permissions: Array<string | { identifier: string }>) =>
	permissions.map((p) => (typeof p === 'string' ? p : p.identifier));

describe('la capability del asistente', () => {
	const assistant = read('assistant.json');

	test('es sólo de la ventana `assistant`', () => {
		expect(assistant.windows).toEqual(['assistant']);
	});

	test('no puede lanzar procesos, tocar archivos ni abrir enlaces ni usar los gestores de red', () => {
		const list = ids(assistant.permissions);
		const prohibido = /^(shell:|fs:|opener:|http:|bluetooth|network|drag|user-data)/;
		expect(list.filter((id) => prohibido.test(id))).toEqual([]);
		expect(list.some((id) => id.includes('allow-spawn') || id.includes('scope'))).toBe(false);
	});

	test('la ventana `assistant` no está en la capability general', () => {
		const general = read('default.json');
		expect(general.windows).not.toContain('assistant');
		expect(general.windows.some((w) => w === 'assistant*' || w === '*')).toBe(false);
	});
});

describe('la capability del asistente y los eventos', () => {
	const list = ids(read('assistant.json').permissions);

	// `core:default` expande a `core:event:default` (listen, unlisten, emit,
	// emit-to): el emit entra por herencia, así que ausencia de `allow-emit` en la
	// lista no prueba nada. Lo que lo cierra son los `deny`, que en Tauri ganan
	// sobre los allow heredados. Sin ellos, el chat podría falsificar señales como
	// `connect-second-screen-changed`.
	test('la_capability_del_asistente_niega_emitir_eventos_aunque_core_default_lo_herede', () => {
		expect(list).toContain('core:default');
		expect(list).toContain('core:event:deny-emit');
		expect(list).toContain('core:event:deny-emit-to');
	});

	test('el asistente sí puede escuchar eventos', () => {
		expect(list).toContain('core:event:allow-listen');
		expect(list).toContain('core:event:allow-unlisten');
		expect(list).not.toContain('core:event:deny-listen');
	});
});
