import { describe, expect, test } from 'bun:test';
import { type Bookmark, displayHost, groupByFolder } from './bookmarks-widget';

const mark = (title: string, folder?: string): Bookmark => ({
	title,
	url: `https://example.com/${title}`,
	folder,
});

describe('agrupar marcadores por carpeta', () => {
	test('sin marcadores no hay grupos', () => {
		expect(groupByFolder([])).toEqual([]);
	});

	test('los marcadores sueltos van en un grupo sin carpeta, siempre primero', () => {
		const groups = groupByFolder([mark('a', 'Trabajo'), mark('b'), mark('c', 'Ocio'), mark('d')]);

		expect(groups.map((g) => g.folder)).toEqual([null, 'Trabajo', 'Ocio']);
		expect(groups[0].bookmarks.map((b) => b.title)).toEqual(['b', 'd']);
	});

	test('las carpetas salen en el orden en que se las vio y adentro se conserva el orden', () => {
		const groups = groupByFolder([
			mark('1', 'Zeta'),
			mark('2', 'Alfa'),
			mark('3', 'Zeta'),
			mark('4', 'Alfa'),
		]);

		expect(groups.map((g) => g.folder)).toEqual(['Zeta', 'Alfa']);
		expect(groups[0].bookmarks.map((b) => b.title)).toEqual(['1', '3']);
		expect(groups[1].bookmarks.map((b) => b.title)).toEqual(['2', '4']);
	});

	test('si todos tienen carpeta no aparece un grupo suelto vacío', () => {
		const groups = groupByFolder([mark('a', 'Trabajo')]);

		expect(groups).toHaveLength(1);
		expect(groups[0].folder).toBe('Trabajo');
	});

	test('una carpeta con nombre vacío cuenta como sin carpeta', () => {
		const groups = groupByFolder([mark('a', '')]);

		expect(groups).toEqual([{ folder: null, bookmarks: [mark('a', '')] }]);
	});
});

describe('host a mostrar', () => {
	test('saca el www. del frente', () => {
		expect(displayHost('https://www.example.com/ruta?x=1')).toBe('example.com');
	});

	test('conserva los subdominios que no son www', () => {
		expect(displayHost('https://docs.example.com/')).toBe('docs.example.com');
	});

	test('una URL que no parsea da vacío en vez de romper', () => {
		expect(displayHost('esto no es una url')).toBe('');
		expect(displayHost('')).toBe('');
	});
});
