/**
 * El emparejamiento difuso de la búsqueda del menú (vasak-desktop#302).
 *
 * Antes la búsqueda era un `includes` sobre el nombre y la descripción: o la
 * subcadena estaba, o la aplicación no aparecía, y nunca había orden. Escribir
 * «gimp» no encontraba «GNU Image Manipulation Program», y escribir «fox»
 * mezclaba Firefox con cualquier otra cosa que lo contuviera, sin que la mejor
 * coincidencia quedara arriba.
 *
 * Acá vive el emparejamiento por subsecuencia con puntaje: una consulta coincide
 * si sus letras aparecen en orden (no hace falta que sean contiguas), y el
 * puntaje premia las coincidencias al principio de palabra, las contiguas y las
 * tempranas, de modo que la que mejor coincide rankea más alto. Es lógica pura,
 * sin Vue, para poder probarla sola: los `.vue` están fuera de la cobertura, así
 * que el matcher no puede vivir en la vista.
 */

/** Lo mínimo que el ranking necesita de una aplicación del menú. */
export interface Rankable {
	name: string;
	description: string;
}

/** Separadores que marcan el comienzo de una palabra dentro del texto. */
const SEPARATOR = /[\s\-_./\\]/;

/** Una coincidencia contigua suma por cada letra que sigue a la anterior. */
const SEQUENTIAL_BONUS = 15;
/** Coincidir al empezar una palabra (tras un separador o en camelCase) suma. */
const BOUNDARY_BONUS = 30;
/** Coincidir en la primera letra del texto suma además de a la de palabra. */
const START_BONUS = 10;
/** Cada letra sin coincidir antes de la primera resta, hasta un tope. */
const LEADING_PENALTY = 5;
const MAX_LEADING_PENALTY = 15;
/** Cada letra del texto que no participa de la coincidencia resta un poco. */
const UNMATCHED_PENALTY = 1;

/** Si `char` empieza una palabra, mirando la letra anterior. */
function startsWord(previous: string | undefined, char: string): boolean {
	if (previous === undefined) return true;
	if (SEPARATOR.test(previous)) return true;
	// camelCase: una minúscula o dígito seguida de una mayúscula abre palabra.
	return /[a-z0-9]/.test(previous) && /[A-Z]/.test(char);
}

/**
 * El puntaje de emparejar `query` contra `target`, o `null` si `query` no es una
 * subsecuencia de `target`. Mayor es mejor; sólo el orden relativo importa.
 *
 * Avanza en dos punteros, tomando la primera aparición de cada letra de la
 * consulta: si existe una subsecuencia, así se encuentra una. No busca el
 * alineamiento de mayor puntaje posible —no hace falta para ordenar una lista
 * corta— pero sí acumula los premios de palabra, contigüidad y posición sobre el
 * alineamiento que recorre.
 */
export function fuzzyScore(query: string, target: string): number | null {
	if (query.length === 0) return null;
	if (query.length > target.length) return null;

	let score = 0;
	let queryIndex = 0;
	let previousMatch = -1;

	for (let i = 0; i < target.length && queryIndex < query.length; i++) {
		// Minúscula por carácter, no sobre la cadena entera: `toLowerCase()` puede
		// cambiarle el largo a la cadena (p. ej. «İ» → «i̇», de un code unit a dos),
		// y entonces los índices dejan de alinearse con el original y la coincidencia
		// se trunca. Por carácter, el índice sigue siendo el del texto original, así
		// que `startsWord` —que mira el camelCase y necesita las mayúsculas— sigue
		// bien.
		if (target[i].toLowerCase() !== query[queryIndex].toLowerCase()) continue;

		if (queryIndex === 0) {
			// Lo que quedó sin coincidir antes de la primera letra resta, con tope.
			score -= Math.min(i * LEADING_PENALTY, MAX_LEADING_PENALTY);
			if (i === 0) score += START_BONUS;
		}

		if (startsWord(target[i - 1], target[i])) score += BOUNDARY_BONUS;
		if (previousMatch === i - 1 && queryIndex > 0) score += SEQUENTIAL_BONUS;

		previousMatch = i;
		queryIndex++;
	}

	if (queryIndex < query.length) return null;

	// Lo que el texto tiene de más, sin coincidir, resta un poco: entre dos que
	// coinciden igual de bien, gana el nombre más corto y ajustado.
	score -= (target.length - query.length) * UNMATCHED_PENALTY;
	return score;
}

/** El resultado de `bestScore`: el puntaje y si coincidió el campo principal. */
export interface Match {
	score: number;
	/** `true` si coincidió el principal (el nombre); `false` si sólo el secundario. */
	byPrimary: boolean;
}

/**
 * El puntaje de emparejar `query` contra un texto principal y, si lo hay, uno
 * secundario, con el **nivel** de la coincidencia (`byPrimary`), o `null` si no
 * coincide con ninguno.
 *
 * El principal (el nombre) manda sobre el secundario (la descripción) por niveles,
 * no por un descuento: quien llama ordena primero por `byPrimary` y después por
 * puntaje. Un descuento fijo no alcanzaba —una descripción muy fuerte podía
 * superar a un nombre flojo—. Lo usan tanto el ranking de aplicaciones como la
 * búsqueda que mezcla proveedores (`menu-search.ts`), con la misma vara.
 */
export function bestScore(query: string, primary: string, secondary?: string): Match | null {
	const q = query.trim();
	if (q.length === 0) return null;

	const primaryScore = fuzzyScore(q, primary ?? '');
	if (primaryScore !== null) return { score: primaryScore, byPrimary: true };

	const secondaryScore = secondary === undefined ? null : fuzzyScore(q, secondary);
	if (secondaryScore !== null) return { score: secondaryScore, byPrimary: false };

	return null;
}

/** Una aplicación con su puntaje, su nivel y su orden de entrada, antes de ordenar. */
interface Scored<T> {
	item: T;
	score: number;
	byPrimary: boolean;
	order: number;
}

/**
 * Las aplicaciones que coinciden con `query`, de la mejor a la peor.
 *
 * El nombre manda sobre la descripción **por niveles**, no por un descuento:
 * primero van todas las que coinciden por nombre, ordenadas por puntaje, y después
 * las que sólo coinciden por descripción. Una consulta vacía no devuelve nada; el
 * orden original rompe los empates, así que el resultado es estable.
 */
export function rankApps<T extends Rankable>(query: string, items: readonly T[]): T[] {
	const q = query.trim();
	if (q.length === 0) return [];

	const scored: Scored<T>[] = [];
	items.forEach((item, order) => {
		const match = bestScore(q, item.name ?? '', item.description ?? '');
		if (match) scored.push({ item, score: match.score, byPrimary: match.byPrimary, order });
	});

	// Nivel primero (nombre antes que sólo-descripción), después puntaje, después
	// el orden de entrada para que sea estable.
	scored.sort(
		(a, b) => Number(b.byPrimary) - Number(a.byPrimary) || b.score - a.score || a.order - b.order
	);
	return scored.map((s) => s.item);
}
