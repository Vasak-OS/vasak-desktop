<script setup lang="ts">
/** biome-ignore-all lint/correctness/noUnusedImports: usados en la plantilla */
/** biome-ignore-all lint/correctness/noUnusedVariables: usados en la plantilla */
/**
 * El historial del portapapeles, estilo ChromeOS (Buscar+V) — vasak-desktop#217.
 *
 * Es una superposición de capa, de la familia del centro de control: el backend
 * la construye escondida al iniciar y la muestra con el atajo. Escape y perder el
 * foco la cierran del lado del backend (`dismiss_on_unfocus`), así que la página
 * sólo pide la lista al abrirse y la vuelve a pedir en cada apertura (la ventana
 * se esconde, nunca se destruye, así que Vue no se vuelve a montar).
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
import { computed, ref } from 'vue';
import ClipboardPreview from '@/components/clipboard/ClipboardPreview.vue';
import {
	clipboardClear,
	clipboardDelete,
	clipboardHistory,
	clipboardPick,
	clipboardSetPinned,
	hideClipboard,
} from '@/services/clipboard.service';
import { type ClipboardEntry, filterEntries } from '@/tools/clipboard-filter';
import { groupClipboard } from '@/tools/clipboard-groups';
import { describe } from '@/tools/clipboard-kind';
import { useSharedEvent } from '@/tools/event.bus';
import { logError } from '@/utils/logger';

const { t } = useI18n();

const entries = ref<ClipboardEntry[]>([]);
const filter = ref('');

const isEmpty = computed(() => entries.value.length === 0);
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
// La lista filtrada, agrupada por día (Hoy/Ayer/Antes) y ya clasificada por tipo
// para la vista previa. El agrupado es puro y toma «ahora» como parámetro para
// probar los bordes de la medianoche sin el reloj.
const groups = computed(() =>
	groupClipboard(filterEntries(entries.value, filter.value), now.value).map((group) => ({
		bucket: group.bucket,
		entries: group.entries.map(describe),
	}))
);

async function refresh(): Promise<void> {
	try {
		entries.value = await clipboardHistory();
	} catch (error) {
		logError('[clipboard] no se pudo leer el historial', error);
	}
}

async function pick(id: number): Promise<void> {
	try {
		await clipboardPick(id);
	} catch (error) {
		logError('[clipboard] no se pudo elegir la entrada', error);
	}
	filter.value = '';
	await hideClipboard();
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

// Primer montaje (se abre por primera vez) y cada apertura posterior.
// fire-and-forget a propósito: un top-level await obligaría a envolver la vista
// en <Suspense> y bloquearía el primer dibujo.
void refresh(); // NOSONAR
useSharedEvent('window-shown', () => {
	filter.value = '';
	now.value = Date.now();
	void refresh();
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
    <div v-else class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2" data-list>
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
          v-for="entry in group.entries"
          :key="entry.id"
          role="button"
          @click="pick(entry.id)"
        >
          <ClipboardPreview :entry="entry" />
          <template #trailing>
            <div class="flex shrink-0 items-center gap-1">
              <button
                type="button"
                class="shrink-0 rounded-corner-s p-1 hover:bg-ui-hover disabled:opacity-50"
                :class="entry.pinned ? 'text-primary' : 'text-tx-muted'"
                :title="entry.pinned ? t('views.clipboard.unpin') : t('views.clipboard.pin')"
                :aria-label="entry.pinned ? t('views.clipboard.unpin') : t('views.clipboard.pin')"
                :aria-pressed="entry.pinned === true"
                :disabled="pinning.has(entry.id)"
                data-pin
                @click.stop="togglePin(entry)"
              >
                <ThemeIcon name="view-pin-symbolic" type="symbol" :size="16" alt="" />
              </button>
              <button
                type="button"
                class="shrink-0 rounded-corner-s p-1 text-tx-muted hover:bg-ui-hover"
                :title="t('views.clipboard.delete')"
                :aria-label="t('views.clipboard.delete')"
                data-delete
                @click.stop="remove(entry)"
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
