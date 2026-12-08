/**
 * Las cuentas del reloj del escritorio, sin Vue.
 *
 * La hora se dibuja con el tamaño de letra más grande que entre en la celda, y
 * ese tamaño depende de **cuántos caracteres** tiene la hora: no es lo mismo
 * «09:14» (5) que «09:14 a. m.» (11), y el formato lo decide el idioma, no el
 * widget. Antes el tope de ancho era fijo (`19cqw`), calculado para las cinco
 * cifras del formato de 24 horas; en un idioma con «a. m.»/«p. m.» la hora no
 * entraba y se cortaba por los costados en las celdas angostas.
 */

/** Cuánto ancho de celda ocupa, como mucho, un carácter de la hora. */
const CELL_WIDTH_BUDGET = 150;
/** El tope por alto, el mismo de siempre: la letra no pasa de 42cqh. */
const HEIGHT_CAP = 42;

/**
 * El `font-size` de la hora: el menor entre el tope por alto y el que la hace
 * entrar a lo ancho según su cantidad de caracteres. Gana el más chico, así que
 * una hora larga se achica para entrar y una corta crece hasta donde deja el alto.
 */
export function clockTimeFontSize(chars: number): string {
	const n = Number.isFinite(chars) && chars > 0 ? chars : 5;
	const byWidth = Math.round((CELL_WIDTH_BUDGET / n) * 10) / 10;
	return `min(${HEIGHT_CAP}cqh, ${byWidth}cqw)`;
}
