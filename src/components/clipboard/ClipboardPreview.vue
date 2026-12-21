<script setup lang="ts">
/**
 * La vista previa de una entrada del portapapeles según su tipo
 * (vasak-desktop#345).
 *
 * El tipo ya viene decidido por el clasificador puro (`clipboard-kind.ts`); acá
 * sólo se elige la forma de mostrarlo:
 *
 * - **color**: un swatch del color pegado —su único color literal es dato de la
 *   persona, va por `:style` en tiempo de ejecución, no escrito en el fuente— y
 *   la cadena del color al lado.
 * - **enlace**: el host en grande y la URL entera, atenuada, debajo.
 * - **código**: un `CodeBlock` monoespaciado, acotado en alto por un contenedor
 *   (`max-h-32 overflow-hidden`) y no por la prop `maxHeight`: ésa le pone
 *   `tabindex` al `pre`, un tope de tabulación extra dentro de la fila-botón que
 *   no hace nada al activarse. Es «resaltado» en el sentido de la caja de código:
 *   no hay coloreado por lenguaje (haría falta un tokenizador, y eso excede este
 *   cambio).
 * - **texto**: el texto en una línea, como antes.
 *
 * El texto, el host y el enlace se truncan, así que cada uno lleva el texto
 * entero en `title` para verlo al pasar por encima (la fila ya no pasa `:title`).
 *
 * El indicador de la izquierda sale del tema del sistema (`ThemeIcon`), salvo el
 * swatch del color, que es el dato mismo.
 */
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import { CodeBlock, ThemeIcon } from '@vasakgroup/vue-libvasak';
import { computed } from 'vue';
import type { ClassifiedEntry } from '@/tools/clipboard-kind';

const props = defineProps<{ entry: ClassifiedEntry }>();

const { t } = useI18n();

/** El icono del tema para cada tipo; el color no lleva icono, lleva swatch. */
const ICONS: Record<Exclude<ClassifiedEntry['kind'], 'color'>, string> = {
	link: 'applications-internet',
	code: 'text-x-script',
	text: 'edit-paste',
};

const swatchStyle = computed(() => ({ backgroundColor: props.entry.color }));
const kindLabel = computed(() => t(`views.clipboard.kinds.${props.entry.kind}`));
</script>

<template>
  <div class="flex min-w-0 items-center gap-2">
    <span
      v-if="entry.kind === 'color'"
      class="size-6 shrink-0 rounded-corner-s border border-ui-line"
      :style="swatchStyle"
      :title="kindLabel"
      :aria-label="kindLabel"
    />
    <ThemeIcon
      v-else
      :name="ICONS[entry.kind]"
      type="symbol"
      :size="16"
      class="shrink-0"
      :alt="kindLabel"
    />

    <div
      v-if="entry.kind === 'code'"
      class="max-h-32 min-w-0 grow overflow-hidden"
      :title="entry.text"
    >
      <CodeBlock :text="entry.text" variant="code" wrap :label="kindLabel" />
    </div>
    <div v-else-if="entry.kind === 'link'" class="flex min-w-0 flex-col" :title="entry.text">
      <span class="truncate text-tx-main text-body-s">{{ entry.host }}</span>
      <span class="truncate text-tx-muted text-label-xs">{{ entry.text }}</span>
    </div>
    <span v-else class="truncate text-tx-main" :title="entry.text">{{ entry.text }}</span>
  </div>
</template>
