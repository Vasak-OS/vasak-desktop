/**
 * La búsqueda del menú de inicio con varios proveedores (vasak-desktop#302).
 *
 * La FASE 1 hizo difusa la búsqueda de aplicaciones. Acá se abre a más de una
 * fuente: el resultado deja de ser «una aplicación» y pasa a ser una unión por
 * tipo, y cada tipo trae su rama de dibujo y de acción. El primer proveedor nuevo
 * son las **acciones de sesión** (apagar, reiniciar, cerrar sesión, suspender,
 * configuración): escribir «apagar» ofrece la acción, igual que en un lanzador de
 * ChromeOS o macOS, sin costo de backend —los manejadores ya existen—.
 *
 * Todo se puntea con la misma vara (`bestScore`) y se mezcla en una sola lista
 * ordenada, para que la navegación por teclado y lo que se dibuja sean lo mismo:
 * dos listas que no coinciden es justo el bug que la FilterArea arrastraba. Es
 * lógica pura, sin Vue, para poder probarla sola.
 */

import { bestScore } from '@/tools/fuzzy-match';
import type { MenuApp } from '@/tools/menu-favorites';

/** Una acción del menú que se puede buscar y ejecutar. */
export interface MenuAction {
	/** Identidad estable para la clave de la lista (el icono alcanza: son únicos). */
	id: string;
	title: string;
	icon: string;
	/** Lo que hace al elegirla; el manejador ya existente de la acción de sesión. */
	run: () => void;
}

/** Un resultado de la búsqueda, discriminado por tipo. */
export type MenuResult = { kind: 'app'; app: MenuApp } | { kind: 'action'; action: MenuAction };

/** Un resultado con su puntaje, su nivel y su orden de entrada, antes de ordenar. */
interface ScoredResult {
	result: MenuResult;
	score: number;
	byPrimary: boolean;
	order: number;
}

/**
 * Los resultados que coinciden con `query`, de la mejor a la peor coincidencia,
 * mezclando aplicaciones y acciones.
 *
 * Las aplicaciones puntean por nombre y descripción; las acciones, sólo por su
 * título. El nombre/título manda **por niveles** (como en `rankApps`): una
 * aplicación que sólo coincide por su descripción queda debajo de las que
 * coinciden por nombre o título, por más que su descripción puntúe alto. Una
 * consulta vacía no devuelve nada. En un empate de nivel y puntaje gana el orden
 * de entrada —primero las aplicaciones, después las acciones—, así que el
 * resultado es estable.
 */
export function searchMenu(
	query: string,
	apps: readonly MenuApp[],
	actions: readonly MenuAction[]
): MenuResult[] {
	const q = query.trim();
	if (q.length === 0) return [];

	const scored: ScoredResult[] = [];
	let order = 0;

	for (const app of apps) {
		const match = bestScore(q, app.name ?? '', app.description ?? '');
		if (match) {
			scored.push({
				result: { kind: 'app', app },
				score: match.score,
				byPrimary: match.byPrimary,
				order: order++,
			});
		}
	}

	for (const action of actions) {
		const match = bestScore(q, action.title ?? '');
		if (match) {
			scored.push({
				result: { kind: 'action', action },
				score: match.score,
				byPrimary: match.byPrimary,
				order: order++,
			});
		}
	}

	scored.sort(
		(a, b) => Number(b.byPrimary) - Number(a.byPrimary) || b.score - a.score || a.order - b.order
	);
	return scored.map((s) => s.result);
}
