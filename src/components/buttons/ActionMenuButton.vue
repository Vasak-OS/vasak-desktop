<script lang="ts" setup>
import { DropdownMenuItem, ThemeIcon } from '@vasakgroup/vue-libvasak';
import { dismissMenu } from '@/services/window.service';
import type { MenuAction } from '@/tools/menu-search';

/**
 * Un resultado de búsqueda que es una acción de sesión (vasak-desktop#302):
 * apagar, reiniciar, cerrar sesión, suspender o configuración.
 *
 * Es el mismo ítem de menú de la librería que `AppMenuButton`, con la misma
 * marca de lo elegido —el velo del acento, `ui-selected-accent`, decisión 4 de
 * vue-libvasak#74—, para que una acción y una aplicación se vean y se recorran
 * igual en la lista. El icono sale del tema del sistema. Al elegirla corre su
 * manejador y esconde el menú, como al abrir una aplicación.
 */
const props = defineProps<{ action: MenuAction; selected?: boolean }>();

const run = () => {
	props.action.run();
	void dismissMenu();
};
</script>

<template>
  <DropdownMenuItem
    :title="action.title"
    :class="selected ? 'bg-ui-selected-accent font-semibold' : ''"
    :aria-current="selected || undefined"
    @select="run">
    <ThemeIcon :name="action.icon" :size="40" :alt="action.title" />
  </DropdownMenuItem>
</template>
