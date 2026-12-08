import { describe, expect, test } from 'bun:test';
import { clockTimeFontSize } from '../src/tools/clock-widget';

/** El coeficiente de `cqw` que devuelve `min(42cqh, Ncqw)`. */
const cqw = (chars: number) => Number(/,\s*([\d.]+)cqw\)/.exec(clockTimeFontSize(chars))?.[1]);

describe('el tamaño de letra de la hora del reloj', () => {
	test('una hora larga («09:14 a. m.») se achica a lo ancho respecto de una corta', () => {
		expect(cqw(11)).toBeLessThan(cqw(5));
	});

	test('el tope de ancho no es fijo: depende de cuántos caracteres tiene la hora', () => {
		expect(cqw(5)).not.toBe(cqw(11));
		expect(cqw(8)).toBeLessThan(cqw(5));
		expect(cqw(11)).toBeLessThan(cqw(8));
	});

	test('el tope por alto sigue siendo 42cqh', () => {
		expect(clockTimeFontSize(5)).toStartWith('min(42cqh, ');
	});

	test('una cantidad inválida de caracteres se trata como cinco', () => {
		for (const bad of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(clockTimeFontSize(bad)).toBe(clockTimeFontSize(5));
		}
	});
});
