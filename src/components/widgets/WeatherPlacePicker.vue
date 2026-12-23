<script lang="ts" setup>
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import {
	ActionButton,
	AlertMessage,
	EmptyState,
	ListRow,
	LoadingState,
	SearchField,
} from '@vasakgroup/vue-libvasak';
import { computed } from 'vue';
import type { CityResult } from '@/tools/city-search';
import { useWeatherPlace } from '@/tools/composables/useWeatherPlace';

/**
 * Elegir la ciudad del clima desde el widget (vasak-desktop#337).
 *
 * Un panel que cubre el widget: un buscador, la lista de ciudades que devuelve el
 * geocodificador de Open-Meteo y la opción de volver a la ubicación automática.
 * La lógica —buscar, elegir, persistir— está en `useWeatherPlace`; acá sólo se
 * muestra. Elegir una ciudad la guarda en `vasak.conf` y el clima se actualiza
 * solo por `config-changed`; después se cierra.
 */

const { t } = useI18n();
const emit = defineEmits<{ close: [] }>();

const {
	chosen,
	query,
	results,
	searching,
	searchFailed,
	saveFailed,
	search,
	choose,
	useAutomatic,
} = useWeatherPlace();

/** La búsqueda dio una lista vacía (no falló ni sigue buscando). */
const emptyResults = computed(
	() =>
		query.value.trim() !== '' &&
		!searching.value &&
		!searchFailed.value &&
		results.value.length === 0
);

async function pick(result: CityResult): Promise<void> {
	// Sólo se cierra si se guardó: si falló, el panel queda con la búsqueda a la
	// vista y el aviso de error para reintentar.
	if (await choose(result)) emit('close');
}

async function backToAutomatic(): Promise<void> {
	if (await useAutomatic()) emit('close');
}
</script>

<template>
  <!-- Un panel con nombre (no un `dialog`: no atrapa el foco ni es modal, es una
       capa de búsqueda dentro del widget). -->
  <section
    class="absolute inset-0 z-10 flex min-h-0 flex-col gap-[2cqmin] rounded-corner-l border border-ui-line bg-ui-surface p-[3cqmin]"
    :aria-label="t('components.WeatherPlacePicker.title')"
  >
    <!-- Encabezado: título y cerrar. -->
    <div class="flex min-w-0 items-center gap-1">
      <h2 class="m-0 min-w-0 flex-1 truncate text-label-s font-semibold text-tx-main">
        {{ t('components.WeatherPlacePicker.title') }}
      </h2>
      <ActionButton
        label=""
        icon="window-close"
        :icon-alt="t('components.WeatherPlacePicker.close')"
        :title="t('components.WeatherPlacePicker.close')"
        variant="ghost"
        size="sm"
        @click="emit('close')"
      />
    </div>

    <!-- El buscador: emite `search` con Enter o tras la pausa del debounce. -->
    <SearchField
      v-model="query"
      :placeholder="t('components.WeatherPlacePicker.placeholder')"
      :label="t('components.WeatherPlacePicker.placeholder')"
      :busy="searching"
      :debounce="350"
      clearable
      autofocus
      @search="search"
    />

    <!-- Si el guardado falló, el panel no se cierra: avisa y deja reintentar. -->
    <AlertMessage
      v-if="saveFailed"
      tone="error"
      variant="box"
      :title="t('components.WeatherPlacePicker.saveFailed')"
    />

    <!-- La ubicación actual y, si hay ciudad elegida, volver a la automática. -->
    <ListRow
      :title="chosen ? chosen.name : t('components.WeatherPlacePicker.automatic')"
      :description="chosen ? t('components.WeatherPlacePicker.chosen') : t('components.WeatherPlacePicker.automaticNote')"
      icon="mark-location"
      :role="chosen ? 'button' : 'none'"
      truncate
      @click="chosen ? backToAutomatic() : undefined"
    >
      <template v-if="chosen" #trailing>
        <span class="text-label-xs text-tx-muted">{{ t('components.WeatherPlacePicker.useAutomatic') }}</span>
      </template>
    </ListRow>

    <!-- Los estados de la búsqueda y la lista de resultados. -->
    <div class="min-h-0 flex-1 overflow-y-auto">
      <LoadingState v-if="searching" :label="t('components.WeatherPlacePicker.searching')" />
      <EmptyState
        v-else-if="searchFailed"
        :title="t('components.WeatherPlacePicker.failed')"
        icon="network-error"
      />
      <EmptyState
        v-else-if="emptyResults"
        :title="t('components.WeatherPlacePicker.noResults')"
        icon="mark-location"
        muted
      />
      <div v-else class="flex flex-col gap-[1cqmin]">
        <ListRow
          v-for="result in results"
          :key="result.id"
          :title="result.name"
          :description="[result.admin1, result.country].filter(Boolean).join(', ')"
          icon="mark-location"
          role="button"
          truncate
          @click="pick(result)"
        />
      </div>
    </div>
  </section>
</template>
