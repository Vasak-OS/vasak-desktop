import type { MenuDisposition, TrayMenu, TrayToggle } from '@/interfaces/tray';

/**
 * El menú de un icono de la bandeja, listo para dibujar como menú contextual.
 *
 * El programa lo manda como árbol por `com.canonical.dbusmenu`. Acá se aplana en
 * filas de tres clases: una entrada que se puede tocar, un separador, y el
 * título de un submenú con sus entradas debajo, sangradas. Un submenú no se
 * despliega aparte: en un menú de bandeja son cortos, y abrir una segunda
 * superficie para dos opciones es más lento que leerlas.
 *
 * Lo que el programa marca `visible: false` no se dibuja. El backend mide el
 * alto con el mismo criterio (`tray_menu_size` en `commands/tray.rs`): si una
 * de las dos cambia, la otra también, o el menú queda cortado o con aire.
 */
export type TrayMenuRow =
	| { kind: 'item'; item: TrayMenu; depth: number }
	| { kind: 'separator'; key: string }
	| { kind: 'caption'; item: TrayMenu; depth: number };

/**
 * `parentEnabled` baja la habilitación de los ancestros: un submenú
 * deshabilitado deshabilita todo lo que tiene adentro, aunque cada hijo diga
 * `enabled: true` —el protocolo usa `enabled` como el control de activación—.
 */
export function trayMenuRows(
	items: readonly TrayMenu[] | null | undefined,
	depth = 0,
	parentEnabled = true
): TrayMenuRow[] {
	const rows: TrayMenuRow[] = [];
	for (const raw of items ?? []) {
		if (!raw.visible) continue;
		const item = parentEnabled ? raw : { ...raw, enabled: false };
		if (item.type === 'separator') {
			rows.push({ kind: 'separator', key: `sep-${depth}-${item.id}-${rows.length}` });
		} else if (item.type === 'submenu' || item.children?.length) {
			// Un submenú es un título aunque venga vacío: no es una acción. Mismo
			// criterio que `is_submenu` en `commands/tray.rs`.
			rows.push(
				{ kind: 'caption', item, depth },
				...trayMenuRows(item.children, depth + 1, item.enabled)
			);
		} else {
			rows.push({ kind: 'item', item, depth });
		}
	}
	return rows;
}

/** Si el menú tiene algo que tocar. */
export function hasActions(rows: readonly TrayMenuRow[]): boolean {
	return rows.some((row) => row.kind === 'item');
}

/**
 * A qué entrada lleva una tecla, como en cualquier menú: flechas arriba y
 * abajo con vuelta en los extremos, Inicio y Fin. Las deshabilitadas se saltan.
 *
 * `enabled` es una por entrada tocable, en orden; `from` la que tiene el foco,
 * o -1 si ninguna. Devuelve `null` si la tecla no mueve o no hay adónde.
 */
export function menuFocusTarget(
	enabled: readonly boolean[],
	from: number,
	key: string
): number | null {
	const candidates = enabled.flatMap((on, index) => (on ? [index] : []));
	if (candidates.length === 0) return null;

	switch (key) {
		case 'Home':
			return candidates[0];
		case 'End':
			return candidates.at(-1) ?? null;
		case 'ArrowDown':
			return candidates.find((index) => index > from) ?? candidates[0];
		case 'ArrowUp':
			return [...candidates].reverse().find((index) => index < from) ?? candidates.at(-1) ?? null;
		default:
			return null;
	}
}

/** Cómo se llaman las teclas modificadoras de dbusmenu en una tecla. */
const MODIFIER_LABELS: Record<string, string> = {
	Control: 'Ctrl',
	Alt: 'Alt',
	Shift: 'Shift',
	Super: 'Super',
};

/**
 * Las teclas de cada combinación del atajo, como se escriben en un menú:
 * `[["Control", "q"]]` es `[["Ctrl", "Q"]]`. Es lo que dibuja `Kbd` de la
 * librería, una tecla por recuadro. Las combinaciones vacías se descartan.
 */
export function shortcutChords(shortcut: readonly string[][] | undefined): string[][] {
	return (shortcut ?? [])
		.filter((chord) => chord.length > 0)
		.map((chord) =>
			chord.map((key, index) => {
				if (index < chord.length - 1) return MODIFIER_LABELS[key] ?? key;
				return key.length === 1 ? key.toUpperCase() : key;
			})
		);
}

/**
 * El atajo de una entrada en texto: `[["Control", "q"]]` es «Ctrl+Q» y
 * `[["Control", "Q"], ["Alt", "X"]]` es «Ctrl+Q, Alt+X». Es lo que oye un
 * lector de pantalla; sin atajo, nada: no se reserva lugar.
 */
export function shortcutLabel(shortcut: readonly string[][] | undefined): string | undefined {
	const chords = shortcutChords(shortcut).map((chord) => chord.join('+'));
	return chords.length > 0 ? chords.join(', ') : undefined;
}

/**
 * El `role` y el `aria-checked` de una entrada. Una casilla indeterminada es
 * `mixed`; una opción de radio no admite `mixed` en ARIA, así que se anuncia
 * sin marcar y la diferencia la dice el dibujo.
 */
export function entryRole(item: TrayMenu): {
	role: 'menuitem' | 'menuitemcheckbox' | 'menuitemradio';
	checked?: 'true' | 'false' | 'mixed';
} {
	const toggle = item.toggle;
	if (!toggle) return { role: 'menuitem' };
	if (toggle.kind === 'radio') {
		return { role: 'menuitemradio', checked: toggle.state === 'on' ? 'true' : 'false' };
	}
	let checked: 'true' | 'false' | 'mixed' = 'mixed';
	if (toggle.state === 'on') checked = 'true';
	else if (toggle.state === 'off') checked = 'false';
	return { role: 'menuitemcheckbox', checked };
}

/**
 * Cómo se marca la entrada en `DropdownMenuItem` de la librería.
 *
 * La librería sabe de casillas y radios prendidos o apagados (`checked`), pero
 * no del indeterminado, que dbusmenu sí manda. Ése va como entrada **sin**
 * marca propia (`checked: null`) y con su dibujo en la columna del icono
 * (`mixedIcon`); el `role` y el `aria-checked="mixed"` de `entryRole` se le
 * pasan como atributos, que la raíz del ítem recibe por encima de los suyos.
 */
export function entryCheck(item: TrayMenu): {
	checked: boolean | null;
	toggle: 'checkbox' | 'radio';
	mixedIcon?: string;
} {
	const toggle = item.toggle;
	if (!toggle) return { checked: null, toggle: 'checkbox' };
	const kind = toggle.kind === 'radio' ? 'radio' : 'checkbox';
	if (toggle.state === 'indeterminate') {
		return { checked: null, toggle: kind, mixedIcon: toggleIconName(toggle) };
	}
	return { checked: toggle.state === 'on', toggle: kind };
}

/** El indicador de la casilla o la opción de radio, del tema del sistema. */
export function toggleIconName(toggle: TrayToggle | undefined): string | undefined {
	if (!toggle) return undefined;
	const base = toggle.kind === 'radio' ? 'radio' : 'checkbox';
	switch (toggle.state) {
		case 'on':
			return `${base}-checked-symbolic`;
		case 'indeterminate':
			return `${base}-mixed-symbolic`;
		default:
			return `${base}-symbolic`;
	}
}

/** El tono y el icono de `disposition`. `normal` no llega. */
export const DISPOSITION_STYLE: Record<
	MenuDisposition,
	{ tone: 'info' | 'warning' | 'error'; icon: string }
> = {
	informative: { tone: 'info', icon: 'dialog-information-symbolic' },
	warning: { tone: 'warning', icon: 'dialog-warning-symbolic' },
	alert: { tone: 'error', icon: 'dialog-error-symbolic' },
};
