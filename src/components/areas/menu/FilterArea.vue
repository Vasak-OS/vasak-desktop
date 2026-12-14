<script lang="ts" setup>
/** biome-ignore-all lint/correctness/noUnusedImports: imports used in template */
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import ActionMenuButton from '@/components/buttons/ActionMenuButton.vue';
import AppMenuButton from '@/components/buttons/AppMenuButton.vue';
import type { MenuResult } from '@/tools/menu-search';

// Receives the already-filtered list rather than filtering again.
//
// It used to take the full list plus the raw query and filter it itself, while
// MenuView computed its own filtered list for keyboard navigation. The two
// disagreed: this one compared a lowercased name against the *un*-lowercased
// query, so any capital letter matched nothing — typing "F" for Firefox gave an
// empty menu — and the arrow-key highlight indexed into a different list than
// the one on screen.
//
// Los resultados son una unión por tipo (vasak-desktop#302): aplicaciones y
// acciones de sesión. Cada tipo tiene su botón; el seleccionado por las flechas
// se marca igual en los dos.
defineProps<{
	results: MenuResult[];
	selectedIndex?: number;
}>();

const { t } = useI18n();

/** La clave de la lista: el nombre de la aplicación o el id de la acción. */
const keyOf = (result: MenuResult): string =>
	result.kind === 'app' ? result.app.name : result.action.id;
</script>

<template>
  <!-- Sin `transition-group`: cada resultado entraba escalando en 500 ms y se
       iba corriéndose. Once UI anima una sola cosa, el panel; la lista cambia
       con lo que se escribe y tiene que seguirle el ritmo. -->
  <div role="menu" :aria-label="t('views.menu.results')" class="flex flex-wrap gap-1 p-0.5">
    <template v-for="(result, index) in results" :key="keyOf(result)">
      <AppMenuButton
        v-if="result.kind === 'app'"
        :app="result.app"
        :selected="index === (selectedIndex ?? 0)"
      />
      <ActionMenuButton
        v-else
        :action="result.action"
        :selected="index === (selectedIndex ?? 0)"
      />
    </template>
  </div>
</template>
