import { describe, expect, test } from 'bun:test';
import { fuzzyScore, rankApps } from '@/tools/fuzzy-match';

const app = (name: string, description = '') => ({ name, description });
const names = (items: { name: string }[]) => items.map((i) => i.name);

describe('`fuzzyScore`', () => {
	test('un prefijo contiguo puntúa más que una subsecuencia dispersa', () => {
		const prefijo = fuzzyScore('fire', 'Firefox');
		const dispersa = fuzzyScore('fox', 'Firefox');
		expect(prefijo).not.toBeNull();
		expect(dispersa).not.toBeNull();
		expect(prefijo as number).toBeGreaterThan(dispersa as number);
	});

	test('el nombre exacto con «İ» coincide aunque su minúscula cambie el largo', () => {
		expect(fuzzyScore('İstanbul', 'İstanbul')).not.toBeNull();
		expect(fuzzyScore('stanbul', 'İstanbul')).not.toBeNull();
		expect(fuzzyScore('İSTANBUL', 'İstanbul')).not.toBeNull();
	});

	test('devuelve null si las letras no aparecen en orden', () => {
		expect(fuzzyScore('xof', 'Firefox')).toBeNull();
		expect(fuzzyScore('zzz', 'Firefox')).toBeNull();
	});

	test('devuelve null si la consulta es más larga que el texto', () => {
		expect(fuzzyScore('firefoxx', 'Firefox')).toBeNull();
	});

	test('devuelve null con la consulta vacía', () => {
		expect(fuzzyScore('', 'Firefox')).toBeNull();
	});

	test('no distingue mayúsculas de minúsculas', () => {
		expect(fuzzyScore('FIREFOX', 'firefox')).toBe(fuzzyScore('firefox', 'FIREFOX'));
		expect(fuzzyScore('FiReFoX', 'Firefox')).not.toBeNull();
	});

	test('coincidir al principio de una palabra puntúa más que en medio', () => {
		const inicio = fuzzyScore('ma', 'Xx Max');
		const medio = fuzzyScore('ma', 'Xxmax');
		expect(inicio as number).toBeGreaterThan(medio as number);
	});

	test('las letras contiguas puntúan más que las separadas', () => {
		const contiguas = fuzzyScore('ab', 'xab');
		const separadas = fuzzyScore('ab', 'xaxb');
		expect(contiguas as number).toBeGreaterThan(separadas as number);
	});

	test('el límite de palabra por camelCase cuenta como comienzo de palabra', () => {
		const camel = fuzzyScore('fm', 'FileManager');
		const plano = fuzzyScore('fm', 'filexmanager');
		expect(camel as number).toBeGreaterThan(plano as number);
	});
});

describe('`rankApps`', () => {
	test('encuentra «gimp» como acrónimo de «GNU Image Manipulation Program»', () => {
		const items = [app('GNU Image Manipulation Program'), app('Firefox')];
		expect(names(rankApps('gimp', items))).toEqual(['GNU Image Manipulation Program']);
	});

	test('un prefijo encuentra la aplicación («fir» → Firefox)', () => {
		const items = [app('Calculadora'), app('Firefox'), app('Terminal')];
		expect(names(rankApps('fir', items))).toEqual(['Firefox']);
	});

	test('filtra las aplicaciones cuyas letras no están en orden', () => {
		const items = [app('Firefox'), app('Terminal')];
		expect(rankApps('xof', items)).toEqual([]);
	});

	test('la mejor coincidencia rankea antes aunque venga después en la entrada', () => {
		// «ox» está en medio de «Firefox» pero abre palabra en «Red Ox».
		const items = [app('Firefox'), app('Red Ox')];
		expect(names(rankApps('ox', items))).toEqual(['Red Ox', 'Firefox']);
	});

	test('el prefijo rankea antes que la subsecuencia dispersa', () => {
		const items = [app('Terminal of Fire'), app('Firefox')];
		expect(names(rankApps('fire', items))[0]).toBe('Firefox');
	});

	test('el nombre le gana a la descripción', () => {
		const items = [app('Editor', 'abre fire y otras cosas'), app('Firefox', 'Navegador')];
		expect(names(rankApps('fire', items))).toEqual(['Firefox', 'Editor']);
	});

	test('una coincidencia sólo en la descripción igual aparece', () => {
		const items = [app('Navegador', 'Cliente de internet'), app('Terminal')];
		expect(names(rankApps('internet', items))).toEqual(['Navegador']);
	});

	test('con el mismo puntaje se mantiene el orden de entrada', () => {
		const items = [app('Alfa', 'x'), app('Alfa', 'y'), app('Alfa', 'z')];
		expect(rankApps('alf', items).map((i) => i.description)).toEqual(['x', 'y', 'z']);
		const invertidos = [...items].reverse();
		expect(rankApps('alf', invertidos).map((i) => i.description)).toEqual(['z', 'y', 'x']);
	});

	test('una consulta vacía o de espacios no devuelve nada', () => {
		const items = [app('Firefox')];
		expect(rankApps('', items)).toEqual([]);
		expect(rankApps('   ', items)).toEqual([]);
	});

	test('no distingue mayúsculas de minúsculas', () => {
		const items = [app('Firefox')];
		expect(names(rankApps('FIREFOX', items))).toEqual(['Firefox']);
		expect(names(rankApps('fIr', items))).toEqual(['Firefox']);
	});

	test('un nombre que coincide va antes que una descripción muy fuerte', () => {
		const items = [app('Gallery', 'Art'), app('SmartGit', 'Git client')];
		expect(names(rankApps('art', items))).toEqual(['SmartGit', 'Gallery']);
	});

	test('conserva el tipo y los campos extra de cada elemento', () => {
		const items = [{ name: 'Firefox', description: '', path: '/usr/bin/firefox' }];
		expect(rankApps('fir', items)[0]?.path).toBe('/usr/bin/firefox');
	});
});
