import { defineComponent, h } from 'vue';

/**
 * Lo que importa `ClipboardView.vue` desde `@/…` (vasak-desktop#217).
 *
 * Los servicios son **los de verdad**: llaman `invoke`, y el `invoke` de mentira
 * de `mount-sfc.ts` anota qué comando llega al backend. Así la prueba ve el
 * nombre del comando, no una función doblada que podría no llamar a nada. El
 * filtro es puro, también el de verdad. Sólo se doblan el bus de eventos —para
 * poder disparar `window-shown` a mano— y el logger.
 */
export {
	clipboardClear,
	clipboardDelete,
	clipboardEscapeClaim,
	clipboardHistory,
	clipboardPick,
	clipboardSetPinned,
	hideClipboard,
} from '../../src/services/clipboard.service';
export { type ClipboardEntry, filterEntries } from '../../src/tools/clipboard-filter';
// El clasificador también es puro y el de verdad: la vista pide `describe`.
export { describe } from '../../src/tools/clipboard-kind';
// El agrupado también es puro y el de verdad: la vista pide `groupClipboard`
// (fijados arriba + días; vasak-desktop#348).
export { groupClipboard } from '../../src/tools/clipboard-groups';
// El teclado también es puro y el de verdad: la vista pide `resolveClipboardKey`
// (navegación, copia rápida y Escape en dos etapas; vasak-desktop#347).
export { resolveClipboardKey } from '../../src/tools/clipboard-keyboard';

/** Los manejadores que registró la vista; la prueba los dispara. */
export const shownHandlers: Array<() => void> = [];
export function useSharedEvent(_event: string, handler: () => void): void {
	shownHandlers.push(handler);
}

export const logged: unknown[][] = [];
export function logError(...args: unknown[]): void {
	logged.push(args);
}

/**
 * `ClipboardPreview`, sin dibujo: una caja que dice el tipo y lo que se vería.
 * La vista previa de verdad tiene su propia prueba; acá sólo importa que la
 * vista le pase a cada fila la entrada ya clasificada.
 */
export default defineComponent({
	name: 'ClipboardPreviewDouble',
	props: { entry: { type: Object, required: true } },
	setup(props) {
		const entry = () => props.entry as { kind: string; text: string; host?: string; color?: string };
		return () => h('div', { 'data-kind': entry().kind, 'data-host': entry().host, 'data-color': entry().color }, entry().text);
	},
});
