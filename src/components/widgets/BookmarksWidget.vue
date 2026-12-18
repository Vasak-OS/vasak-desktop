<script lang="ts" setup>
/**
 * Los marcadores del navegador en el escritorio (vasak-desktop#267).
 *
 * El backend (`list_bookmarks`) los junta de Firefox y de los navegadores
 * Chromium instalados —sólo los marcadores, nunca el historial— y acá se
 * muestran agrupados por carpeta. Al clic, el marcador se abre en el navegador
 * por omisión (`open_bookmark`, que revalida que sea http/https).
 *
 * Se leen al montar: el widget se refresca cada vez que se abre el escritorio,
 * que es cuando la lista puede haber cambiado, y no en vivo (vasak-desktop#267,
 * decisión de la v1).
 *
 * Todo se mide en unidades de contenedor (`cqmin`), así el widget se adapta al
 * hueco que le toque sin un solo breakpoint de ventana.
 */
import { invoke } from '@tauri-apps/api/core';
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import { ThemeIcon } from '@vasakgroup/vue-libvasak';
import { computed, onMounted, ref } from 'vue';
import { type Bookmark, displayHost, groupByFolder } from '@/tools/bookmarks-widget';
import { logError } from '@/utils/logger';

defineProps<{ variant?: string }>();

const { t } = useI18n();

const bookmarks = ref<Bookmark[]>([]);
/** `true` mientras no llegó la primera respuesta: así no parpadea el «vacío». */
const loading = ref(true);
/** La lectura falló del todo; distinto de «no hay ningún marcador». */
const failed = ref(false);

async function load(): Promise<void> {
	try {
		bookmarks.value = await invoke<Bookmark[]>('list_bookmarks');
		failed.value = false;
	} catch (error) {
		bookmarks.value = [];
		failed.value = true;
		logError('[widget-marcadores] no se pudieron leer los marcadores:', error);
	} finally {
		loading.value = false;
	}
}

async function open(bookmark: Bookmark): Promise<void> {
	try {
		await invoke('open_bookmark', { url: bookmark.url });
	} catch (error) {
		// Sin la URL en el log: es un dato del navegador y los registros quedan
		// en disco. Alcanza con saber que una apertura falló.
		logError('[widget-marcadores] no se pudo abrir un marcador:', error);
	}
}

onMounted(() => void load());

const groups = computed(() => groupByFolder(bookmarks.value));
</script>

<template>
	<div class="flex h-full w-full flex-col gap-[2cqmin] overflow-hidden p-[4cqmin]" data-bookmarks-widget>
		<span class="flex shrink-0 items-center gap-[2cqmin] text-[clamp(0.65rem,5cqmin,0.9rem)] font-semibold text-tx-muted">
			<ThemeIcon name="user-bookmarks-symbolic" :size="16" />
			{{ t('widgets.bookmarks.name') }}
		</span>

		<p
			v-if="failed"
			class="m-0 truncate text-[clamp(0.65rem,5cqmin,0.9rem)] text-tx-muted"
		>
			{{ t('widgets.bookmarks.unavailable') }}
		</p>
		<p
			v-else-if="loading"
			class="m-0 truncate text-[clamp(0.65rem,5cqmin,0.9rem)] text-tx-muted"
		>
			{{ t('widgets.bookmarks.loading') }}
		</p>
		<p
			v-else-if="bookmarks.length === 0"
			class="m-0 truncate text-[clamp(0.65rem,5cqmin,0.9rem)] text-tx-muted"
		>
			{{ t('widgets.bookmarks.empty') }}
		</p>

		<div v-else class="min-h-0 flex-1 overflow-auto">
			<section v-for="group in groups" :key="group.folder ?? '__loose__'" class="mb-[1.5cqmin]">
				<h3
					v-if="group.folder"
					class="m-0 mb-[1cqmin] truncate text-[clamp(0.6rem,4cqmin,0.8rem)] font-medium uppercase tracking-wide text-tx-muted"
				>
					{{ group.folder }}
				</h3>
				<ul class="m-0 list-none p-0">
					<li v-for="bookmark in group.bookmarks" :key="bookmark.url">
						<button
							type="button"
							class="flex w-full min-w-0 items-center gap-[2cqmin] rounded-corner-m p-[1.5cqmin] text-left transition-colors hover:bg-ui-hover active:bg-ui-pressed focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ui-focus"
							:title="bookmark.title"
							@click="open(bookmark)"
						>
							<ThemeIcon name="applications-internet-symbolic" :size="18" class="shrink-0" />
							<span class="flex min-w-0 flex-col">
								<span class="truncate text-[clamp(0.7rem,5cqmin,1rem)] text-tx-main">{{ bookmark.title }}</span>
								<span
									v-if="displayHost(bookmark.url)"
									class="truncate text-[clamp(0.55rem,3.8cqmin,0.78rem)] text-tx-muted"
								>
									{{ displayHost(bookmark.url) }}
								</span>
							</span>
						</button>
					</li>
				</ul>
			</section>
		</div>
	</div>
</template>
