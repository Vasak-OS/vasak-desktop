/**
 * El detalle de la segunda pantalla lleva cuatro datos: dispositivo, salida,
 * ancho y alto. Si un idioma conserva menos marcadores, la tarjeta muestra
 * el ancho donde va la salida.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const message = (locale: string) => {
	const text = readFileSync(join(import.meta.dir, '..', 'src-tauri', 'locales', `${locale}.yml`), 'utf8');
	const match = text.match(/^\s*secondScreenActive:\s*"(.*)"\s*$/m);
	if (!match) throw new Error(`falta secondScreenActive en ${locale}`);
	return match[1];
};

describe('el detalle de la segunda pantalla activa', () => {
	for (const locale of ['es', 'en']) {
		test(`el idioma ${locale} usa los cuatro marcadores {0} a {3}`, () => {
			const markers = [...message(locale).matchAll(/\{(\d+)\}/g)].map((m) => m[1]).sort();
			expect(markers).toEqual(['0', '1', '2', '3']);
		});
	}
});
