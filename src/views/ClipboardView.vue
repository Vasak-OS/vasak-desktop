<script setup lang="ts">
/** biome-ignore-all lint/correctness/noUnusedImports: usados en la plantilla */
/** biome-ignore-all lint/correctness/noUnusedVariables: usados en la plantilla */
/**
 * El historial del portapapeles, estilo ChromeOS (Buscar+V) — vasak-desktop#217.
 *
 * Es una superposición de capa, de la familia del centro de control: el backend
 * la construye escondida al iniciar y la muestra con el atajo. Perder el foco la
 * cierra del lado del backend (`dismiss_on_unfocus`), y también Escape cuando la
 * búsqueda está vacía. La página sólo le reclama Escape al backend mientras la
 * búsqueda tiene texto, para limpiarla antes de cerrar (la primera etapa; ver el
 * teclado, abajo): así, con la búsqueda vacía o la página aún sin montar tras
 * recargarse, Escape cierra sincrónico del lado de GTK sin ventana muerta. La
 * página sólo pide la lista al abrirse y la vuelve a pedir en cada apertura (la
 * ventana se esconde, nunca se destruye, así que Vue no se vuelve a montar).
 *
 * # Teclado (vasak-desktop#347)
 *
 * Keyboard-first, al estilo de Satchel: ↑/↓ mueven el resaltado (y dan la vuelta),
 * Enter elige la resaltada (Shift+Enter deja pasado el «sólo copiar» para el
 * auto-pegado de otro issue), Alt+1..9 copia rápido la N-ésima **visible** —las
 * fijadas cuentan primero, en el orden en que se ven—, Tab/Shift+Tab rotará los
 * filtros por tipo cuando existan, y Escape limpia la búsqueda y recién vacía
 * cierra. Qué hace cada tecla vive puro en `clipboard-keyboard.ts`; acá sólo se
 * escucha el teclado del documento y se ejecuta la acción.
 *
 * Al elegir una entrada se pone en el portapapeles y se cierra. El texto se
 * clasifica (enlace/color/código/texto) para la vista previa (`ClipboardPreview`,
 * vasak-desktop#345); la captura de imágenes queda para un seguimiento.
 *
 * La lista se agrupa por día —Hoy / Ayer / Antes (vasak-desktop#349)— con la
 * fecha que el backend le pone a cada entrada; el agrupado vive puro en
 * `clipboard-groups.ts` y acá sólo se dibuja cada grupo con su encabezado.
 */
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import { EmptyState, ListRow, SearchField, ThemeIcon } from '@vasakgroup/vue-libvasak';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import ClipboardPreview from '@/components/clipboard/ClipboardPreview.vue';
import {
	clipboardClear,
	clipboardDelete,
	clipboardEscapeClaim,
	clipboardHistory,
	clipboardPick,
	clipboardSetPinned,
	hideClipboard,
} from '@/services/clipboard.service';
import { type ClipboardEntry, filterEntries } from '@/tools/clipboard-filter';
import { groupClipboard } from '@/tools/clipboard-groups';
import { resolveClipboardKey } from '@/tools/clipboard-keyboard';
import { describe } from '@/tools/clipboard-kind';
import { useSharedEvent } from '@/tools/event.bus';
import { logError } from '@/utils/logger';

const { t } = useI18n();

const entries = ref<ClipboardEntry[]>([]);
const filter = ref('');

const isEmpty = computed(() => entries.value.length === 0);
// Si la búsqueda tiene texto. Decide las dos etapas de Escape y, con ella, cuándo
// la página reclama Escape al backend (ver el reclamo más abajo).
const hasQuery = computed(() => filter.value.trim() !== '');
// Las entradas con una operación de fijar/soltar en curso: se ignora un segundo
// clic y el botón se deshabilita mientras tanto, para que dos clics seguidos no
// manden el mismo valor y el segundo se pierda sin que se note.
const pinning = ref(new Set<number>());
// Si se borró algo esta sesión: la tumba del backend puede seguir con texto
// aunque la lista quede vacía, y «limpiar» también la vacía. Mientras haya
// tumba, el botón de limpiar sigue a mano aun con el historial vacío, así se
// puede resetear sin tener que copiar algo antes. La superposición se esconde,
// no se destruye, así que el estado vive mientras dure la sesión.
const hasHidden = ref(false);
// El instante con que se agrupa. `Date.now()` no es reactivo, así que se guarda
// en un ref y se vuelve a muestrear en cada apertura (`window-shown`): la
// superposición se esconde y se vuelve a mostrar, no se destruye, y en cada
// apertura los grupos se reevalúan con la hora de ese momento. (Quedarse abierta
// cruzando la medianoche local sin reabrirse es el único caso que no cubre; para
// un selector efímero que se cierra al perder el foco no vale un temporizador.)
const now = ref(Date.now());
// La entrada resaltada por el teclado, base 0, dentro de las visibles (en el
// orden en que se ven: fijadas primero). Enter elige ésta; empieza en la primera.
const selectedIndex = ref(0);
// El contenedor con scroll de la lista, para traer la resaltada a la vista.
const listEl = ref<HTMLElement | null>(null);
// La lista filtrada, agrupada por día (Hoy/Ayer/Antes) y ya clasificada por tipo
// para la vista previa. El agrupado es puro y toma «ahora» como parámetro para
// probar los bordes de la medianoche sin el reloj. Cada fila lleva su índice
// visible global (base 0, corrido a través de los grupos) para numerar la copia
// rápida (Alt+1..9) y saber cuál está resaltada.
const groups = computed(() => {
	let index = 0;
	return groupClipboard(filterEntries(entries.value, filter.value), now.value).map((group) => ({
		bucket: group.bucket,
		rows: group.entries.map((entry) => ({ entry: describe(entry), index: index++ })),
	}));
});
// Las filas aplanadas en el orden en que se ven: con esto Alt+N y Enter resuelven
// el índice a una entrada concreta, y se sabe cuántas visibles hay.
const flat = computed(() => groups.value.flatMap((group) => group.rows));

async function refresh(): Promise<void> {
	try {
		entries.value = await clipboardHistory();
	} catch (error) {
		logError('[clipboard] no se pudo leer el historial', error);
	}
}

// `_paste` hoy no hace diferencia: elegir siempre copia y cierra. Es el gancho del
// auto-pegado (otro issue): Enter pediría pegar (`true`) y Shift+Enter sólo copiar
// (`false`). Se deja en la firma para que ese cambio no tenga que volver a tocar el
// teclado; va con guion bajo porque todavía no se usa.
async function pick(id: number, _paste = true): Promise<void> {
	try {
		await clipboardPick(id);
	} catch (error) {
		logError('[clipboard] no se pudo elegir la entrada', error);
	}
	filter.value = '';
	await hideClipboard();
}

// Elige la entrada que está en la posición visible `index` (lo que resuelven
// Alt+N y Enter). Si no hay fila ahí —carrera con un borrado—, no hace nada.
function pickAt(index: number, paste: boolean): void {
	const row = flat.value[index];
	if (row) void pick(row.entry.id, paste);
}

// Trae la fila resaltada a la vista tras moverse, sin saltos bruscos.
function scrollSelectedIntoView(): void {
	void nextTick().then(() => {
		const el = listEl.value?.querySelector(`[data-index="${selectedIndex.value}"]`);
		if (el instanceof HTMLElement) el.scrollIntoView({ block: 'nearest' });
	});
}

// Si el foco está en un botón que ya se activa solo con Enter —fijar/borrar de la
// fila, o el de limpiar—, ese botón maneja su Enter: no lo pisamos con «elegir la
// resaltada». (Una fila enfocada no hace falta mirarla acá: `ListRow` atiende su
// Enter y le pone `defaultPrevented`, así que el resolutor ya lo descarta.) Las
// flechas y Alt+N sí siguen siendo globales (esos botones no actúan con ellas). El
// camino normal es con el foco en la búsqueda, donde Enter elige la resaltada.
function activatesOnEnter(target: EventTarget | null): boolean {
	return target instanceof HTMLElement && (target.tagName === 'BUTTON' || target.tagName === 'A');
}

// Las filas de la librería son focalizables (Tab entra en ellas) y atienden Enter
// por su cuenta, eligiendo la fila **enfocada**. Para que eso no discrepe del
// resaltado, el resaltado sigue al foco: al enfocar una fila (o un botón suyo) se
// resalta ésa. Con el foco en la búsqueda, el foco no se mueve y manda el teclado.
function syncSelectionToFocus(event: FocusEvent): void {
	const row = (event.target as HTMLElement | null)?.closest('[data-index]');
	if (row instanceof HTMLElement) {
		const index = Number(row.dataset.index);
		if (Number.isInteger(index)) selectedIndex.value = index;
	}
}

// Al mover el resaltado con las flechas, si el foco ya estaba en la lista (no en
// la búsqueda) se lo lleva a la fila nueva, así Enter —que la fila enfocada
// atiende— elige la misma que está resaltada. Enfocar ya la trae a la vista.
function moveFocusWithSelection(): void {
	const active = document.activeElement;
	if (!(active instanceof HTMLElement) || listEl.value?.contains(active) !== true) return;
	void nextTick().then(() => {
		const row = listEl.value?.querySelector(`[data-index="${selectedIndex.value}"]`);
		if (row instanceof HTMLElement) row.focus();
	});
}

// El teclado sobre la lista. Qué hace cada tecla lo decide `resolveClipboardKey`
// (puro, probado aparte); acá sólo se ejecuta y se frena el evento cuando algo
// pasó, para que ni el cursor del campo ni el foco se muevan de más.
function onKeydown(event: KeyboardEvent): void {
	const action = resolveClipboardKey(event, {
		length: flat.value.length,
		index: selectedIndex.value,
		hasQuery: hasQuery.value,
		// Todavía no hay filtros por tipo: el gancho de Tab queda listo (#347).
		filterCount: 0,
	});
	// Enter con el foco en un botón lo maneja el botón, no «elegir» (evita la
	// doble acción: fijar/borrar/limpiar y además copiar-y-cerrar).
	if (action.kind === 'pick' && event.key === 'Enter' && activatesOnEnter(event.target)) {
		return;
	}
	switch (action.kind) {
		case 'none':
			return;
		case 'move':
			event.preventDefault();
			selectedIndex.value = action.index;
			moveFocusWithSelection();
			scrollSelectedIntoView();
			return;
		case 'pick':
			event.preventDefault();
			pickAt(action.index, action.paste);
			return;
		case 'cycle-filter':
			// Gancho: cuando existan filtros por tipo, acá se rota el activo según
			// `action.direction`. Hoy no hay, así que el resolutor devuelve `none`
			// para Tab y esta rama no se alcanza.
			event.preventDefault();
			return;
		case 'clear-search':
			event.preventDefault();
			filter.value = '';
			return;
		case 'close':
			event.preventDefault();
			void hideClipboard();
			return;
	}
}

// Fijar/soltar no cierra la superposición: la persona sigue administrando.
//
// Se serializa por entrada: mientras haya una operación en curso para esa fila
// se ignora otro clic (y el botón queda deshabilitado), porque el valor pedido
// se calcula antes de esperar al backend y dos clics seguidos mandarían el mismo.
//
// Soltar puede podar: al quitar la exención, el backend descarta las no fijadas
// que sobren del tope (`store::set_pinned`), y la que se soltó puede ser una de
// ellas. Por eso al soltar se re-lee el historial del backend en vez de confiar
// en el estado local, así no queda una fila fantasma seleccionable que, al
// elegirla, falle y cierre. Fijar nunca poda, así que ahí alcanza el cambio local.
async function togglePin(entry: ClipboardEntry): Promise<void> {
	if (pinning.value.has(entry.id)) return;
	const pinned = !entry.pinned;
	pinning.value.add(entry.id);
	try {
		await clipboardSetPinned(entry.id, pinned);
		if (pinned) {
			const target = entries.value.find((candidate) => candidate.id === entry.id);
			if (target) target.pinned = pinned;
		} else {
			await refresh();
		}
	} catch (error) {
		logError('[clipboard] no se pudo fijar o soltar la entrada', error);
	} finally {
		pinning.value.delete(entry.id);
	}
}

// Borrar tampoco cierra: se saca de la lista local (borrar no poda otra entrada)
// y el backend la entierra para que no reaparezca si la fuente la reofrece.
async function remove(entry: ClipboardEntry): Promise<void> {
	try {
		await clipboardDelete(entry.id);
		entries.value = entries.value.filter((candidate) => candidate.id !== entry.id);
		hasHidden.value = true;
	} catch (error) {
		logError('[clipboard] no se pudo borrar la entrada', error);
	}
}

async function clearAll(): Promise<void> {
	try {
		await clipboardClear();
		entries.value = [];
		hasHidden.value = false;
	} catch (error) {
		logError('[clipboard] no se pudo limpiar el historial', error);
	}
}

// Reclama o suelta Escape en el backend según la búsqueda tenga texto. La
// superficie de capa sólo le pasa Escape al webview mientras está reclamado; con
// la búsqueda vacía lo suelta y Escape cierra del lado de GTK (ver el servicio).
// Se dispara sólo en los cruces vacío↔con-texto, no en cada tecla.
watch(hasQuery, (has) => {
	void clipboardEscapeClaim(has).catch((error) =>
		logError('[clipboard] no se pudo (re)clamar Escape', error)
	);
});

// Al cambiar la búsqueda la lista se rehace: se vuelve a resaltar la primera y se
// la trae a la vista (la lista pudo quedar scrolleada de antes). Si el foco
// estaba en una fila —p. ej. Escape limpió la búsqueda con una fila enfocada—,
// se lo lleva a la nueva resaltada, así Enter no elige la vieja fila enfocada
// mientras se resalta otra (`moveFocusWithSelection` respeta el foco en la
// búsqueda).
watch(filter, () => {
	selectedIndex.value = 0;
	moveFocusWithSelection();
	scrollSelectedIntoView();
});

// Si la lista se achica —borrar, soltar un fijado, filtrar— el resaltado no puede
// quedar fuera de rango: se lo lleva a la última visible (o a 0 si no hay ninguna).
watch(
	() => flat.value.length,
	(length) => {
		if (selectedIndex.value > length - 1) selectedIndex.value = Math.max(0, length - 1);
	}
);

// El teclado se escucha en todo el documento para que funcione con el foco en el
// campo de búsqueda (como el menú). La vista se monta una vez —la superficie se
// esconde, no se destruye—, así que alcanza con montar y desmontar.
onMounted(() => {
	document.addEventListener('keydown', onKeydown);
	// Arranca sin reclamar Escape (la búsqueda nace vacía): GTK cierra. Esto
	// también resetea cualquier reclamo viejo de una apertura anterior tras
	// recargar la página, para que Escape no quede atrapado por el webview recién
	// montado antes de que el watch se ponga al día.
	void clipboardEscapeClaim(false).catch((error) =>
		logError('[clipboard] no se pudo soltar Escape al montar', error)
	);
});
onBeforeUnmount(() => {
	document.removeEventListener('keydown', onKeydown);
	// Suelta Escape al desmontar, para no dejar el reclamo colgado.
	void clipboardEscapeClaim(false).catch((error) =>
		logError('[clipboard] no se pudo soltar Escape al desmontar', error)
	);
});

// Primer montaje (se abre por primera vez) y cada apertura posterior.
// fire-and-forget a propósito: un top-level await obligaría a envolver la vista
// en <Suspense> y bloquearía el primer dibujo.
void refresh(); // NOSONAR
useSharedEvent('window-shown', () => {
	filter.value = '';
	selectedIndex.value = 0;
	now.value = Date.now();
	// Al reabrirse, la lista conserva el scroll de antes (la superficie se esconde,
	// no se destruye). Se trae la resaltada (la primera) a la vista recién cuando
	// `refresh` trajo la lista, porque `scrollSelectedIntoView` corre en el próximo
	// tick y sin la lista nueva no encontraría la fila.
	void refresh().then(scrollSelectedIntoView);
});
</script>

<template>
  <main class="bg-ui-shell h-screen w-screen rounded-corner-m window-border flex flex-col gap-2 p-2 overflow-hidden">
    <div class="flex shrink-0 items-center gap-2">
      <SearchField
        v-model="filter"
        :label="t('views.clipboard.search')"
        :disabled="isEmpty"
        autofocus
        class="min-w-0 grow" />
      <button
        v-if="!isEmpty || hasHidden"
        type="button"
        class="shrink-0 rounded-corner-l border border-ui-line p-2"
        :title="t('views.clipboard.clear')"
        :aria-label="t('views.clipboard.clear')"
        data-clear
        @click="clearAll"
      >
        <ThemeIcon name="edit-delete" type="symbol" :size="16" alt="" />
      </button>
    </div>

    <div v-if="isEmpty" class="flex flex-1 min-h-0 items-center justify-center">
      <EmptyState :title="t('views.clipboard.empty')" icon="edit-paste" />
    </div>
    <div
      v-else
      ref="listEl"
      class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2"
      data-list
      @focusin="syncSelectionToFocus"
    >
      <section
        v-for="group in groups"
        :key="group.bucket"
        class="flex flex-col gap-1"
        data-group
        :data-bucket="group.bucket"
      >
        <h2 class="px-1 text-label-xs text-tx-muted">
          {{ t(`views.clipboard.groups.${group.bucket}`) }}
        </h2>
        <ListRow
          v-for="row in group.rows"
          :key="row.entry.id"
          role="button"
          :selected="row.index === selectedIndex"
          :data-index="row.index"
          @click="pick(row.entry.id)"
        >
          <div class="flex min-w-0 grow items-center gap-2">
            <!-- El número de la copia rápida (Alt+1..9): sólo las nueve primeras
                 visibles; el ancho fijo deja alineadas a las de más abajo. Es una
                 pista visual del atajo, `aria-hidden` para no ensuciar el nombre
                 accesible de la fila (que es el texto de la entrada). -->
            <span
              class="w-4 shrink-0 text-right text-label-xs text-tx-muted tabular-nums"
              aria-hidden="true"
            >
              {{ row.index < 9 ? row.index + 1 : '' }}
            </span>
            <ClipboardPreview :entry="row.entry" class="min-w-0 grow" />
          </div>
          <template #trailing>
            <div class="flex shrink-0 items-center gap-1">
              <button
                type="button"
                class="shrink-0 rounded-corner-s p-1 hover:bg-ui-hover disabled:opacity-50"
                :class="row.entry.pinned ? 'text-primary' : 'text-tx-muted'"
                :title="row.entry.pinned ? t('views.clipboard.unpin') : t('views.clipboard.pin')"
                :aria-label="row.entry.pinned ? t('views.clipboard.unpin') : t('views.clipboard.pin')"
                :aria-pressed="row.entry.pinned === true"
                :disabled="pinning.has(row.entry.id)"
                data-pin
                @click.stop="togglePin(row.entry)"
              >
                <ThemeIcon name="view-pin-symbolic" type="symbol" :size="16" alt="" />
              </button>
              <button
                type="button"
                class="shrink-0 rounded-corner-s p-1 text-tx-muted hover:bg-ui-hover"
                :title="t('views.clipboard.delete')"
                :aria-label="t('views.clipboard.delete')"
                data-delete
                @click.stop="remove(row.entry)"
              >
                <ThemeIcon name="window-close-symbolic" type="symbol" :size="16" alt="" />
              </button>
            </div>
          </template>
        </ListRow>
      </section>
    </div>
  </main>
</template>
