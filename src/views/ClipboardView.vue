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

// Fijar/soltar no cierra la superposición: la persona sigue administrando. Se
// actualiza el estado local y el agrupado reubica la entrada entre su día y la
// sección de fijadas.
async function togglePin(entry: ClipboardEntry): Promise<void> {
	const pinned = !entry.pinned;
	try {
		await clipboardSetPinned(entry.id, pinned);
		const target = entries.value.find((candidate) => candidate.id === entry.id);
		if (target) target.pinned = pinned;
	} catch (error) {
		logError('[clipboard] no se pudo fijar o soltar la entrada', error);
	}
}

// Borrar tampoco cierra: se saca de la lista local y el backend la entierra para
// que no reaparezca si la fuente la reofrece.
async function remove(entry: ClipboardEntry): Promise<void> {
	try {
		await clipboardDelete(entry.id);
		entries.value = entries.value.filter((candidate) => candidate.id !== entry.id);
	} catch (error) {
		logError('[clipboard] no se pudo borrar la entrada', error);
	}
}

async function clearAll(): Promise<void> {
	try {
		await clipboardClear();
		entries.value = [];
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
        v-if="!isEmpty"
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
                class="shrink-0 rounded-corner-s p-1 hover:bg-ui-hover"
                :class="entry.pinned ? 'text-primary' : 'text-tx-muted'"
                :title="entry.pinned ? t('views.clipboard.unpin') : t('views.clipboard.pin')"
                :aria-label="entry.pinned ? t('views.clipboard.unpin') : t('views.clipboard.pin')"
                :aria-pressed="entry.pinned === true"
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
