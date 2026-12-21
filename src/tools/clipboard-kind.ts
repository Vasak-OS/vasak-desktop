/**
 * Clasifica el texto de una entrada del portapapeles en un tipo de contenido y
 * deriva su carga asociada (el host de un enlace, el color para el swatch).
 *
 * Todo vive en funciones puras del texto: la vista las usa para elegir la vista
 * previa, y se prueban sin montar nada (vasak-desktop#345). La clasificación es
 * **conservadora y honesta**: ante la duda, `text`. Vale más una entrada tratada
 * como texto plano que una de prosa disfrazada de código o un `#oficina` tomado
 * por color.
 *
 * Los criterios se reprodujeron, no se copiaron de terceros: enlace = URL
 * http(s) entera; color = `#hex` (3/4/6/8) o una función `rgb()/hsl()` de sólo
 * números; código = varias líneas con señales de código. Las imágenes y su
 * miniatura quedan para un seguimiento (necesitan carga binaria del backend); su
 * tipo no se infiere del texto.
 */

import type { ClipboardEntry } from '@/tools/clipboard-filter';

/** El tipo de contenido de una entrada, por ahora derivado sólo del texto. */
export type ClipboardKind = 'link' | 'color' | 'code' | 'text';

/**
 * Una entrada ya clasificada, con su tipo y la carga que ese tipo necesita para
 * la vista previa. `host` sólo en los enlaces; `color` (la cadena lista para
 * CSS) sólo en los colores.
 */
export interface ClassifiedEntry extends ClipboardEntry {
	kind: ClipboardKind;
	/** El host del enlace (incluye el puerto si lo trae), para la tarjeta. */
	host?: string;
	/** El color tal como se pega, listo para usar como color CSS del swatch. */
	color?: string;
}

/** `#rgb`, `#rgba`, `#rrggbb` o `#rrggbbaa`: las cuatro formas hex de CSS. */
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** La cáscara `rgb(...)` / `hsl(...)` con el alfa `a`; el interior se valida aparte. */
const COLOR_FUNC_SHELL = /^(?:rgba?|hsla?)\(([^)]+)\)$/i;

/**
 * Un canal de color: un número (entero o decimal, con signo) y un `%` opcional.
 *
 * El decimal va como `\d+(?:\.\d+)?|\.\d+` y no como `\d+\.?\d*`: la segunda
 * forma deja al `\d+` y al `\d*` pelearse por los mismos dígitos cuando la prueba
 * falla al final, un retroceso super-lineal que no hace falta. Ésta no tiene esa
 * ambigüedad, y de paso descarta el punto colgado (`123.`), que CSS tampoco acepta.
 */
const COLOR_CHANNEL = /^[-+]?(?:\d+(?:\.\d+)?|\.\d+)%?$/;

/**
 * Si el texto es una función de color de CSS con **estructura** válida, no sólo
 * con caracteres plausibles. Validar sólo los caracteres dejaba pasar `rgb(1)` o
 * `rgb( )`: CSS los rechaza y el swatch saldría vacío en vez de tratarse como
 * texto. Acá se exigen tres canales numéricos —más un alfa opcional, por coma
 * (forma vieja) o por `/` (forma nueva), nunca mezclados— y cada canal un número.
 * Todo con `split` y pruebas ancladas: lineal y sin retroceso, aun sobre una
 * entrada crafteada de 1 MiB (la cáscara exige cerrar con `)`, que no está).
 */
function isColorFunction(trimmed: string): boolean {
	const shell = COLOR_FUNC_SHELL.exec(trimmed);
	if (shell === null) return false;
	const parts = (shell[1] as string).split('/');
	if (parts.length > 2) return false;
	const channelsPart = parts[0] as string;
	const alpha = parts.length === 2 ? (parts[1] as string).trim() : null;
	const commaSeparated = channelsPart.includes(',');
	// La forma vieja (coma) y el alfa por `/` no se mezclan: CSS lo rechaza.
	if (alpha !== null && commaSeparated) return false;
	const channels = commaSeparated
		? channelsPart.split(',').map((token) => token.trim())
		: channelsPart
				.trim()
				.split(/\s+/)
				.filter((token) => token !== '');
	// Tres canales. Un cuarto (el alfa) sólo en la forma vieja, separada por comas:
	// en la forma moderna (espacios) el alfa va por `/`, así que `rgb(1 2 3 4)` no
	// es color aunque CSS lo rechace sólo por eso.
	const validCount = commaSeparated
		? channels.length === 3 || channels.length === 4
		: channels.length === 3;
	if (!validCount) return false;
	if (alpha !== null && !COLOR_CHANNEL.test(alpha)) return false;
	return channels.every((token) => COLOR_CHANNEL.test(token));
}

/** Si el texto, entero, es un color que CSS entiende (hex o función). */
export function isColor(trimmed: string): boolean {
	return HEX_COLOR.test(trimmed) || isColorFunction(trimmed);
}

/**
 * El host si el texto, entero, es una URL http(s) válida; si no, `null`.
 *
 * Se exige el esquema explícito `http(s)://` y un host no vacío: un `example.com`
 * suelto o un `archivo.txt` no son enlaces, y tomarlos por tales llenaría el
 * historial de falsos positivos. Un espacio en el medio también lo descarta.
 */
export function linkHost(trimmed: string): string | null {
	if (/\s/.test(trimmed) || !/^https?:\/\//i.test(trimmed)) return null;
	try {
		const url = new URL(trimmed);
		return url.host === '' ? null : url.host;
	} catch {
		return null;
	}
}

/**
 * Las palabras que, al abrir una línea, delatan código de algún lenguaje.
 *
 * Es un conjunto y no una alternación en una regex a propósito: la regex gigante
 * dispara el aviso de complejidad y, token contra conjunto, el criterio es el
 * mismo —la primera palabra de la línea tiene que ser exactamente una de éstas,
 * no un prefijo (`return` sí, `returned` no)—.
 */
const CODE_KEYWORDS = new Set([
	'function',
	'const',
	'let',
	'var',
	'def',
	'class',
	'import',
	'export',
	'return',
	'if',
	'for',
	'while',
	'switch',
	'public',
	'private',
	'protected',
	'fn',
	'async',
	'await',
	'package',
	'namespace',
	'using',
	'#include',
	'#define',
	'select',
	'insert',
	'update',
	'delete',
]);

/** La primera palabra de la línea (letras o `#`), para mirarla contra el conjunto. */
const FIRST_WORD = /^\s*([#a-z]+)/i;

/** Operadores de dos signos que casi no aparecen en prosa pero sí en código. */
const CODE_OPERATORS = ['=>', '::', '==', '!=', '<=', '>=', '&&', '||', '++', '--', '{', '}'];

/** Signos de código que dependen de su lugar: fin de línea, apertura de bloque, etiqueta. */
const CODE_SHAPE = /;\s*$|\)\s*\{|<\/?[a-z][\w-]*>/i;

/** Si la línea abre con una palabra clave de código. */
function startsWithKeyword(line: string): boolean {
	const first = FIRST_WORD.exec(line);
	return first !== null && CODE_KEYWORDS.has(first[1].toLowerCase());
}

/** Si la línea trae algún operador o signo propio de código. */
function hasCodeSymbol(line: string): boolean {
	return CODE_OPERATORS.some((operator) => line.includes(operator)) || CODE_SHAPE.test(line);
}

/** Una línea parece código si abre con sangría, con palabra clave o con signos. */
function lineLooksLikeCode(line: string): boolean {
	if (line.trim() === '') return false;
	return /^[ \t]/.test(line) || startsWithKeyword(line) || hasCodeSymbol(line);
}

/**
 * Heurística conservadora para código: **varias** líneas y que al menos la mitad
 * de las no vacías parezcan código, con un piso de dos. Una sola línea nunca es
 * código (un `;` o un `()` en una frase no alcanza), y un párrafo de prosa, sin
 * sangría ni signos, cae a texto. Es a propósito tosca: prefiere perder código
 * de una línea antes que disfrazar prosa de código.
 */
export function looksLikeCode(text: string): boolean {
	const lines = text.split('\n');
	const nonEmpty = lines.filter((line) => line.trim() !== '');
	if (nonEmpty.length < 2) return false;
	const codeLines = nonEmpty.filter(lineLooksLikeCode).length;
	return codeLines >= 2 && codeLines * 2 >= nonEmpty.length;
}

/**
 * El tipo del texto. El orden importa poco —un color no es una URL ni al revés—,
 * pero código va último para que una línea suelta que además parezca URL o color
 * gane por su tipo propio. Vacío o nada de lo anterior: `text`.
 */
export function classify(text: string): ClipboardKind {
	const trimmed = text.trim();
	if (trimmed === '') return 'text';
	if (isColor(trimmed)) return 'color';
	if (linkHost(trimmed) !== null) return 'link';
	if (looksLikeCode(text)) return 'code';
	return 'text';
}

/** La entrada con su tipo y la carga asociada que su vista previa necesita. */
export function describe(entry: ClipboardEntry): ClassifiedEntry {
	const trimmed = entry.text.trim();
	const kind = classify(entry.text);
	if (kind === 'color') return { ...entry, kind, color: trimmed };
	if (kind === 'link') return { ...entry, kind, host: linkHost(trimmed) ?? undefined };
	return { ...entry, kind };
}
