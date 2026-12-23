import { describe, expect, test } from 'bun:test';
import {
	type ClipboardKeyEvent,
	type ClipboardKeyState,
	resolveClipboardKey,
} from './clipboard-keyboard';

const key = (init: Partial<ClipboardKeyEvent> & { key: string }): ClipboardKeyEvent => ({
	code: '',
	altKey: false,
	shiftKey: false,
	ctrlKey: false,
	metaKey: false,
	defaultPrevented: false,
	isComposing: false,
	...init,
});
const state = (over: Partial<ClipboardKeyState> = {}): ClipboardKeyState => ({
	length: 5,
	index: 0,
	hasQuery: false,
	filterCount: 0,
	...over,
});
const none = { kind: 'none' };

describe('el teclado del historial del portapapeles', () => {
	describe('flechas', () => {
		test('ArrowDown avanza una fila', () => {
			expect(resolveClipboardKey(key({ key: 'ArrowDown' }), state({ index: 1 }))).toEqual({
				kind: 'move',
				index: 2,
			});
		});
		test('ArrowDown en la última da la vuelta a la primera', () => {
			expect(resolveClipboardKey(key({ key: 'ArrowDown' }), state({ index: 4 }))).toEqual({
				kind: 'move',
				index: 0,
			});
		});
		test('ArrowUp retrocede una fila', () => {
			expect(resolveClipboardKey(key({ key: 'ArrowUp' }), state({ index: 3 }))).toEqual({
				kind: 'move',
				index: 2,
			});
		});
		test('ArrowUp en la primera da la vuelta a la última', () => {
			expect(resolveClipboardKey(key({ key: 'ArrowUp' }), state({ index: 0 }))).toEqual({
				kind: 'move',
				index: 4,
			});
		});
		test('con una sola entrada las flechas se quedan en ella', () => {
			expect(resolveClipboardKey(key({ key: 'ArrowDown' }), state({ length: 1 }))).toEqual({
				kind: 'move',
				index: 0,
			});
			expect(resolveClipboardKey(key({ key: 'ArrowUp' }), state({ length: 1 }))).toEqual({
				kind: 'move',
				index: 0,
			});
		});
		test('Izquierda y Derecha no se tocan: son del cursor del campo', () => {
			expect(resolveClipboardKey(key({ key: 'ArrowLeft' }), state())).toEqual(none);
			expect(resolveClipboardKey(key({ key: 'ArrowRight' }), state())).toEqual(none);
		});
	});

	describe('Enter', () => {
		test('elige la resaltada y pide pegar', () => {
			expect(resolveClipboardKey(key({ key: 'Enter' }), state({ index: 2 }))).toEqual({
				kind: 'pick',
				index: 2,
				paste: true,
			});
		});
		test('Shift+Enter elige la resaltada pero sólo copia', () => {
			expect(
				resolveClipboardKey(key({ key: 'Enter', shiftKey: true }), state({ index: 3 }))
			).toEqual({ kind: 'pick', index: 3, paste: false });
		});
	});

	describe('lista vacía', () => {
		const empty = state({ length: 0 });
		test('flechas y Enter no hacen nada', () => {
			for (const k of ['ArrowDown', 'ArrowUp', 'Enter']) {
				expect(resolveClipboardKey(key({ key: k }), empty)).toEqual(none);
			}
		});
		test('Escape sigue cerrando', () => {
			expect(resolveClipboardKey(key({ key: 'Escape' }), empty)).toEqual({ kind: 'close' });
		});
		test('Alt+1 no hace nada', () => {
			expect(resolveClipboardKey(key({ key: '1', code: 'Digit1', altKey: true }), empty)).toEqual(
				none
			);
		});
	});

	describe('Escape en dos etapas', () => {
		test('con texto en la búsqueda la limpia', () => {
			expect(resolveClipboardKey(key({ key: 'Escape' }), state({ hasQuery: true }))).toEqual({
				kind: 'clear-search',
			});
		});
		test('con la búsqueda vacía cierra', () => {
			expect(resolveClipboardKey(key({ key: 'Escape' }), state({ hasQuery: false }))).toEqual({
				kind: 'close',
			});
		});
	});

	describe('Alt+1..9', () => {
		test('Alt+Digit1 copia la primera visible y pide pegar', () => {
			expect(resolveClipboardKey(key({ key: '1', code: 'Digit1', altKey: true }), state())).toEqual(
				{ kind: 'pick', index: 0, paste: true }
			);
		});
		test('Alt+Digit9 copia la novena si hay nueve o más', () => {
			expect(
				resolveClipboardKey(key({ key: '9', code: 'Digit9', altKey: true }), state({ length: 9 }))
			).toEqual({ kind: 'pick', index: 8, paste: true });
		});
		test('se lee de la tecla física, no del carácter que Alt produzca', () => {
			expect(resolveClipboardKey(key({ key: '¡', code: 'Digit1', altKey: true }), state())).toEqual(
				{ kind: 'pick', index: 0, paste: true }
			);
		});
		test('fuera de rango no hace nada', () => {
			expect(
				resolveClipboardKey(key({ key: '4', code: 'Digit4', altKey: true }), state({ length: 3 }))
			).toEqual(none);
			// El borde: N-ésima justo una más que las visibles.
			expect(
				resolveClipboardKey(key({ key: '3', code: 'Digit3', altKey: true }), state({ length: 2 }))
			).toEqual(none);
			expect(
				resolveClipboardKey(key({ key: '3', code: 'Digit3', altKey: true }), state({ length: 3 }))
			).toEqual({ kind: 'pick', index: 2, paste: true });
		});
		test('Alt+0 no es copia rápida', () => {
			expect(resolveClipboardKey(key({ key: '0', code: 'Digit0', altKey: true }), state())).toEqual(
				none
			);
		});
		test('Alt con otra tecla no hace nada, ni siquiera Enter o flechas', () => {
			expect(resolveClipboardKey(key({ key: 'a', code: 'KeyA', altKey: true }), state())).toEqual(
				none
			);
			expect(
				resolveClipboardKey(key({ key: 'ArrowDown', code: 'ArrowDown', altKey: true }), state())
			).toEqual(none);
			expect(
				resolveClipboardKey(key({ key: 'Enter', code: 'Enter', altKey: true }), state())
			).toEqual(none);
		});
		test('el número sin Alt no hace nada (se escribe en la búsqueda)', () => {
			expect(resolveClipboardKey(key({ key: '1', code: 'Digit1' }), state())).toEqual(none);
		});
		test('con Ctrl o Meta además de Alt no hace nada', () => {
			expect(
				resolveClipboardKey(key({ key: '1', code: 'Digit1', altKey: true, ctrlKey: true }), state())
			).toEqual(none);
			expect(
				resolveClipboardKey(key({ key: '1', code: 'Digit1', altKey: true, metaKey: true }), state())
			).toEqual(none);
		});
	});

	describe('Tab y los filtros por tipo', () => {
		test('sin filtros Tab no se toca y conserva su foco', () => {
			expect(resolveClipboardKey(key({ key: 'Tab' }), state({ filterCount: 0 }))).toEqual(none);
			expect(
				resolveClipboardKey(key({ key: 'Tab', shiftKey: true }), state({ filterCount: 0 }))
			).toEqual(none);
		});
		test('con un solo filtro tampoco hay qué rotar', () => {
			expect(resolveClipboardKey(key({ key: 'Tab' }), state({ filterCount: 1 }))).toEqual(none);
		});
		test('con dos o más Tab rota hacia adelante', () => {
			expect(resolveClipboardKey(key({ key: 'Tab' }), state({ filterCount: 2 }))).toEqual({
				kind: 'cycle-filter',
				direction: 1,
			});
		});
		test('Shift+Tab rota hacia atrás', () => {
			expect(
				resolveClipboardKey(key({ key: 'Tab', shiftKey: true }), state({ filterCount: 3 }))
			).toEqual({ kind: 'cycle-filter', direction: -1 });
		});
		test('Tab con Alt, Ctrl o Meta no rota', () => {
			for (const mod of ['altKey', 'ctrlKey', 'metaKey'] as const) {
				expect(
					resolveClipboardKey(key({ key: 'Tab', [mod]: true }), state({ filterCount: 3 }))
				).toEqual(none);
			}
		});
	});

	describe('composición de un IME', () => {
		test('Enter que confirma un candidato no elige', () => {
			expect(resolveClipboardKey(key({ key: 'Enter', isComposing: true }), state())).toEqual(none);
		});
		test('nada se atiende mientras se compone: flechas, Escape ni Alt+1', () => {
			for (const init of [
				{ key: 'ArrowDown' },
				{ key: 'ArrowUp' },
				{ key: 'Escape' },
				{ key: '1', code: 'Digit1', altKey: true },
			]) {
				expect(
					resolveClipboardKey(key({ ...init, isComposing: true }), state({ hasQuery: true }))
				).toEqual(none);
			}
		});
		test('fuera de la composición Enter sigue eligiendo', () => {
			expect(resolveClipboardKey(key({ key: 'Enter', isComposing: false }), state())).toEqual({
				kind: 'pick',
				index: 0,
				paste: true,
			});
		});
	});

	describe('lo ya atendido y lo ajeno', () => {
		test('un evento con defaultPrevented no se vuelve a atender', () => {
			for (const k of ['Escape', 'Enter', 'ArrowDown', 'Tab']) {
				expect(
					resolveClipboardKey(key({ key: k, defaultPrevented: true }), state({ filterCount: 3 }))
				).toEqual(none);
			}
			expect(
				resolveClipboardKey(
					key({ key: '1', code: 'Digit1', altKey: true, defaultPrevented: true }),
					state()
				)
			).toEqual(none);
		});
		test('una letra cualquiera no hace nada', () => {
			expect(resolveClipboardKey(key({ key: 'a', code: 'KeyA' }), state())).toEqual(none);
		});
	});
});
