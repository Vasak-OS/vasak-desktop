/**
 * La cuadrícula de widgets crece de a poco: celda de 60 en vez de 120.
 *
 * Con celdas de 120 cada paso de redimensionado saltaba 132px. Con celdas más
 * chicas hay más posiciones y el resize avanza más fino, pero cada widget tiene
 * que seguir viéndose del mismo tamaño físico que antes.
 */
import { describe, expect, test } from 'bun:test';
import { CELL_GAP, CELL_SIZE, gridSize, WIDGETS, type WidgetType } from '../src/tools/widgets/catalog';

// Tamaños por omisión con la celda vieja (120 + 12 de separación), en celdas.
const OLD_CELL = 120;
const OLD_GAP = 12;
const OLD_DEFAULTS: Record<WidgetType, { w: number; h: number }> = {
	clock: { w: 4, h: 2 },
	music: { w: 4, h: 1 },
	weather: { w: 3, h: 3 },
	calendar: { w: 3, h: 3 },
	tasks: { w: 3, h: 2 },
	system: { w: 3, h: 2 },
	files: { w: 5, h: 5 },
};

const span = (cells: number, size: number, gap: number) => cells * size + (cells - 1) * gap;

describe('cuadrícula de widgets más fina', () => {
	test('el paso de redimensionado es más fino que con la celda de 120', () => {
		expect(CELL_SIZE + CELL_GAP).toBeLessThanOrEqual(66);
	});

	test('en la misma pantalla entran más columnas y filas que con la celda de 120', () => {
		const oldCells = (total: number) =>
			Math.floor(Math.max(1, total - 48 + OLD_GAP) / (OLD_CELL + OLD_GAP));
		const { columns, rows } = gridSize(1920, 1080);

		expect(columns).toBeGreaterThan(oldCells(1920));
		expect(rows).toBeGreaterThan(oldCells(1080));
	});

	test('cada widget conserva su tamaño físico por omisión (tolerancia de una celda)', () => {
		for (const type of Object.keys(OLD_DEFAULTS) as WidgetType[]) {
			const old = OLD_DEFAULTS[type];
			const now = WIDGETS[type].default;

			for (const [a, b] of [
				[old.w, now.w],
				[old.h, now.h],
			]) {
				const before = span(a, OLD_CELL, OLD_GAP);
				const after = span(b, CELL_SIZE, CELL_GAP);
				expect(Math.abs(after - before)).toBeLessThanOrEqual(CELL_SIZE);
			}
		}
	});

	test('en cada widget el mínimo no pasa del tamaño por omisión ni éste del máximo', () => {
		for (const [type, def] of Object.entries(WIDGETS)) {
			expect(def.min.w, `${type} min.w`).toBeLessThanOrEqual(def.default.w);
			expect(def.min.h, `${type} min.h`).toBeLessThanOrEqual(def.default.h);
			expect(def.default.w, `${type} max.w`).toBeLessThanOrEqual(def.max.w);
			expect(def.default.h, `${type} max.h`).toBeLessThanOrEqual(def.max.h);
		}
	});
});
