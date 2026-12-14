import { describe, expect, test } from 'bun:test';
import { bestScore } from '@/tools/fuzzy-match';
import type { MenuApp } from '@/tools/menu-favorites';
import { type MenuAction, type MenuResult, searchMenu } from '@/tools/menu-search';

const app = (name: string, description = '', path = `/${name}`): MenuApp => ({
	name,
	description,
	icon: 'app',
	path,
});

const action = (title: string, icon = title): MenuAction => ({
	id: icon,
	title,
	icon,
	run: () => {},
});

const label = (r: MenuResult) =>
	r.kind === 'app' ? `app:${r.app.name}` : `action:${r.action.title}`;

describe('la búsqueda del menú con varios proveedores', () => {
	test('una acción coincide por su título', () => {
		const apagar = action('Apagar');
		const results = searchMenu('apag', [], [apagar]);
		expect(results).toEqual([{ kind: 'action', action: apagar }]);
	});

	test('mezcla aplicaciones y acciones ordenadas por la mejor coincidencia', () => {
		const exacta = action('Firefox', 'exacta');
		const floja = app('Navegador', 'Firefox', '/floja');
		// La coincidencia por título de la acción (nivel principal) le gana a la de
		// descripción de la app, aunque la app venga primero en la entrada y puntúe igual.
		const porTitulo = bestScore('firefox', exacta.title);
		const porDescripcion = bestScore('firefox', floja.name, floja.description);
		expect(porTitulo?.byPrimary).toBe(true);
		expect(porDescripcion?.byPrimary).toBe(false);
		const results = searchMenu('firefox', [floja], [exacta]);
		expect(results.map(label)).toEqual(['action:Firefox', 'app:Navegador']);
	});

	test('una aplicación que sólo coincide por descripción queda debajo de una que coincide por nombre flojo', () => {
		// 'art' es la descripción entera de Gallery (puntaje altísimo) pero sólo una
		// coincidencia suelta dentro del nombre de SmartGit: manda el nivel, no el puntaje.
		const gallery = app('Gallery', 'Art', '/gallery');
		const smartGit = app('SmartGit', 'x', '/smartgit');
		const results = searchMenu('art', [gallery, smartGit], []);
		expect(results.map(label)).toEqual(['app:SmartGit', 'app:Gallery']);
		expect(results[0]).toEqual({ kind: 'app', app: smartGit });
		expect(results[1]).toEqual({ kind: 'app', app: gallery });
	});

	test('una acción por título flojo también le gana a una aplicación sólo por descripción', () => {
		const gallery = app('Gallery', 'Art', '/gallery');
		const smart = action('SmartGit');
		const results = searchMenu('art', [gallery], [smart]);
		expect(results.map(label)).toEqual(['action:SmartGit', 'app:Gallery']);
	});

	test('la mejor coincidencia va primero aunque sea una aplicación', () => {
		const results = searchMenu(
			'gim',
			[app('Gimp')],
			[action('Gestor de imágenes y más', 'gestor')]
		);
		expect(results[0]?.kind).toBe('app');
		expect(results).toHaveLength(2);
	});

	test('en un empate de puntaje la aplicación va antes que la acción', () => {
		const results = searchMenu('apagar', [app('Apagar')], [action('Apagar')]);
		expect(results.map(label)).toEqual(['app:Apagar', 'action:Apagar']);
	});

	test('cada resultado trae su tipo y su objeto', () => {
		const a = app('Terminal');
		const act = action('Terminal remota', 'remote');
		const results = searchMenu('terminal', [a], [act]);
		for (const r of results) {
			if (r.kind === 'app') {
				expect(r.app).toBe(a);
				expect('action' in r).toBe(false);
			} else {
				expect(r.action).toBe(act);
				expect('app' in r).toBe(false);
			}
		}
		expect(results.map((r) => r.kind).sort()).toEqual(['action', 'app']);
	});

	test('una consulta vacía o de espacios no devuelve nada', () => {
		const apps = [app('Gimp')];
		const actions = [action('Apagar')];
		expect(searchMenu('', apps, actions)).toEqual([]);
		expect(searchMenu('   ', apps, actions)).toEqual([]);
	});

	test('lo que no coincide queda afuera, sea aplicación o acción', () => {
		const results = searchMenu('zzzz', [app('Gimp', 'Edición de imágenes')], [action('Apagar')]);
		expect(results).toEqual([]);
	});

	test('una aplicación puntea por nombre y por descripción', () => {
		const results = searchMenu('navegador', [app('Firefox', 'Navegador web')], []);
		expect(results.map(label)).toEqual(['app:Firefox']);
		expect(searchMenu('firef', [app('Firefox', 'Navegador web')], []).map(label)).toEqual([
			'app:Firefox',
		]);
	});

	test('una acción puntea sólo por su título, no por su icono ni su id', () => {
		const act = { id: 'system-shutdown', title: 'Apagar', icon: 'system-shutdown', run: () => {} };
		expect(searchMenu('shutdown', [], [act])).toEqual([]);
		expect(searchMenu('apagar', [], [act])).toHaveLength(1);
	});

	test('`bestScore`: coincidir por el nombre es de un nivel distinto a coincidir sólo por la descripción', () => {
		const comoNombre = bestScore('gimp', 'gimp');
		const comoDescripcion = bestScore('gimp', 'otra cosa', 'gimp');
		expect(comoNombre).not.toBeNull();
		expect(comoDescripcion).not.toBeNull();
		expect(comoNombre?.byPrimary).toBe(true);
		expect(comoDescripcion?.byPrimary).toBe(false);
	});

	test('`bestScore`: sin texto secundario no rompe y sin coincidencia da null', () => {
		expect(bestScore('apag', 'Apagar')).not.toBeNull();
		expect(bestScore('zzz', 'Apagar')).toBeNull();
		expect(bestScore('  ', 'Apagar')).toBeNull();
	});
});
