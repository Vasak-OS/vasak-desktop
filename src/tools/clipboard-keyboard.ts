/**
 * Qué hace cada tecla sobre el historial del portapapeles (vasak-desktop#347),
 * al estilo keyboard-first de Satchel: moverse, elegir, copia rápida numerada,
 * rotar filtros y el Escape en dos etapas.
 *
 * Vive aparte de la vista, puro, para probarlo sin montar nada: recibe el evento
 * (sólo los campos que mira) y el estado de la lista, y devuelve una acción. La
 * vista la ejecuta y decide si frenar el evento. Las flechas, Enter y Alt+N ya
 * llegan al webview; Escape lo deja pasar la superficie de capa a propósito
 * (`shell_layer::page_handles_escape`) para que estas dos etapas se decidan acá.
 *
 * Sólo se miran Arriba/Abajo —no Izquierda/Derecha—: el foco está en el campo de
 * búsqueda y esas dos mueven el cursor del texto, no la selección.
 */

/** La acción que una tecla pide sobre la lista. */
export type ClipboardKeyAction =
	| { kind: 'none' }
	| { kind: 'move'; index: number }
	| { kind: 'pick'; index: number; paste: boolean }
	| { kind: 'cycle-filter'; direction: 1 | -1 }
	| { kind: 'clear-search' }
	| { kind: 'close' };

/** El estado de la lista que la resolución necesita para decidir. */
export interface ClipboardKeyState {
	/** Cuántas entradas visibles hay (fijadas + días) en el orden en que se ven. */
	length: number;
	/** El índice resaltado hoy, base 0, dentro de las visibles. */
	index: number;
	/** Si el campo de búsqueda tiene texto: decide las dos etapas de Escape. */
	hasQuery: boolean;
	/**
	 * Cuántos filtros por tipo hay para rotar con Tab. Hoy no existen (0 o 1), así
	 * que Tab conserva su recorrido de foco normal; el gancho queda listo para
	 * cuando se sumen (hacen falta al menos dos para que rotar signifique algo).
	 */
	filterCount: number;
}

/** Los únicos campos del evento que se miran, para poder fabricarlo en las pruebas. */
export type ClipboardKeyEvent = Pick<
	KeyboardEvent,
	| 'key'
	| 'code'
	| 'altKey'
	| 'shiftKey'
	| 'ctrlKey'
	| 'metaKey'
	| 'defaultPrevented'
	| 'isComposing'
>;

/** La tecla física de la fila de números, 1 a 9: la base de la copia rápida. */
const QUICK_PICK = /^Digit([1-9])$/;

/**
 * Tab / Shift+Tab rota los filtros por tipo, cuando hay al menos dos para rotar.
 * Devuelve `null` si la tecla no es Tab (o lleva otro modificador), para que el
 * resolutor siga mirando; `none` si es Tab pero no hay filtros, y entonces Tab
 * conserva su recorrido de foco normal.
 */
function resolveFilterCycle(
	event: ClipboardKeyEvent,
	state: ClipboardKeyState
): ClipboardKeyAction | null {
	if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return null;
	if (state.filterCount <= 1) return { kind: 'none' };
	return { kind: 'cycle-filter', direction: event.shiftKey ? -1 : 1 };
}

/**
 * Alt+1..9: copia rápida de la N-ésima entrada visible (las fijadas incluidas,
 * que van primero). Se lee de `code` —la tecla física— y no de `key` para no
 * depender del carácter que Alt produzca en cada distribución de teclado.
 * Devuelve `null` si no es Alt (o lleva Ctrl/Meta); `none` si es Alt pero no cae
 * en un dígito 1-9 o pide una entrada fuera de rango.
 */
function resolveQuickPick(
	event: ClipboardKeyEvent,
	state: ClipboardKeyState
): ClipboardKeyAction | null {
	if (!event.altKey || event.ctrlKey || event.metaKey) return null;
	const match = QUICK_PICK.exec(event.code);
	if (match === null) return { kind: 'none' };
	const target = Number(match[1]) - 1;
	return target < state.length ? { kind: 'pick', index: target, paste: true } : { kind: 'none' };
}

/**
 * Flechas y Enter sobre una lista con al menos una entrada: mover el resaltado
 * (dando la vuelta) o elegir la resaltada. Shift+Enter pide «sólo copiar» (el
 * gancho del auto-pegado, otro issue): hoy ambos copian y cierran, pero el flag
 * ya distingue para que ese cambio no tenga que volver a tocar el teclado.
 */
function resolveListNav(event: ClipboardKeyEvent, state: ClipboardKeyState): ClipboardKeyAction {
	if (event.key === 'ArrowDown') return { kind: 'move', index: (state.index + 1) % state.length };
	if (event.key === 'ArrowUp') {
		return { kind: 'move', index: (state.index - 1 + state.length) % state.length };
	}
	if (event.key === 'Enter') return { kind: 'pick', index: state.index, paste: !event.shiftKey };
	return { kind: 'none' };
}

export function resolveClipboardKey(
	event: ClipboardKeyEvent,
	state: ClipboardKeyState
): ClipboardKeyAction {
	// Lo que ya atendió otro (un control con el foco) no se vuelve a atender.
	if (event.defaultPrevented) return { kind: 'none' };

	// Mientras se compone con un IME (p. ej. elegir un candidato con Enter en el
	// campo de búsqueda), el teclado es del método de entrada: no se toca, para no
	// copiar y cerrar en medio de una composición.
	if (event.isComposing) return { kind: 'none' };

	// Escape en dos etapas: primero limpia la búsqueda y, si ya está vacía, cierra.
	// No depende de que haya entradas: con la lista vacía igual cierra.
	if (event.key === 'Escape') {
		return state.hasQuery ? { kind: 'clear-search' } : { kind: 'close' };
	}

	const filterCycle = resolveFilterCycle(event, state);
	if (filterCycle !== null) return filterCycle;

	const quickPick = resolveQuickPick(event, state);
	if (quickPick !== null) return quickPick;

	// De acá en más (flechas y Enter) hace falta al menos una entrada.
	if (state.length === 0) return { kind: 'none' };
	return resolveListNav(event, state);
}
