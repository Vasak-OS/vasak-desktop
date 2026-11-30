<template>
  <!-- Una notificación ocupa lo que dice y nada más: sin degradados propios,
       sin sombra, sin levantarse al pasar el mouse y sin colores fuera de los
       del sistema. Lo único que distingue a una sin leer es la barra al
       costado, en el color de acento. El nombre de la aplicación no se repite
       acá: ya está en el encabezado del grupo. -->
  <div
    class="theme-transition group/nc flex items-start gap-2 px-2 py-1.5 border-l-2 border-transparent transition-colors duration-200 hover:bg-ui-hover"
    :class="{
      'opacity-60': notification.seen,
      'border-l-primary': !notification.seen,
      'cursor-pointer': hasDefaultAction,
    }" :data-urgency="notification.urgency?.toLowerCase()"
    :title="hasDefaultAction ? t('components.NotificationCard.openHint') : undefined"
    :role="hasDefaultAction ? 'button' : undefined"
    :tabindex="hasDefaultAction ? 0 : undefined"
    @click="handleDefaultAction"
    @keydown.enter.self.prevent="handleDefaultAction"
    @keydown.space.self.prevent="handleDefaultAction">
    <!-- `role="button"` y no un `<button>`: adentro están el de descartar y los
         de las acciones de la notificación, y un botón dentro de otro no es
         HTML válido. Sólo cuando hay acción por omisión, que es lo mismo que
         decide el cursor y el tooltip: si no la hay, el clic tampoco hace nada
         y anunciarlo como botón promete algo que no pasa. -->
    <ThemeIcon :name="notification.app_icon" :size="16" :alt="notification.app_name" class="mt-0.5 object-contain" />
    <div class="flex-1 min-w-0">
      <div class="flex items-start justify-between gap-2">
        <h3 class="text-label-m font-medium text-tx-main truncate">{{ notification.summary }}</h3>
        <div class="flex items-center gap-1 shrink-0">
          <span class="text-label-xs text-tx-muted">{{ formatTime(notification.timestamp) }}</span>
          <ActionButton
            label=""
            icon="window-close-symbolic"
            :icon-alt="t('common.close')"
            :title="t('common.close')"
            variant="ghost"
            size="sm"
            stop-propagation
            custom-class="opacity-0 group-hover/nc:opacity-100 focus-visible:opacity-100"
            @click="$emit('seen', notification.id)"
          />
        </div>
      </div>
      <p v-if="notification.body" class="text-label-xs text-tx-muted line-clamp-2">
        {{ notification.body }}
      </p>

      <!-- Actions -->
      <div v-if="parsedActions.length > 0" class="flex flex-wrap gap-1 mt-1" @click.stop @keyup.stop>
        <ActionButton
          v-for="action in parsedActions"
          :key="action.key"
          :label="action.label"
          variant="secondary"
          size="sm"
          @click="() => handleAction(action.key)"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/** biome-ignore-all lint/correctness/noUnusedImports: <Use in template> */
/** biome-ignore-all lint/correctness/noUnusedVariables: <Use in template> */
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import { ActionButton, ThemeIcon } from '@vasakgroup/vue-libvasak';
import { computed } from 'vue';
import { invokeNotificationAction } from '@/services/notification.service';
import { logError } from '@/utils/logger';

const { t } = useI18n();

const props = defineProps<{
	notification: {
		id: number;
		app_name: string;
		app_icon: string;
		summary: string;
		body: string;
		timestamp: number;
		seen: boolean;
		urgency?: string;
		actions?: string[];
		hints?: { [key: string]: string };
	};
}>();

defineEmits<{
	seen: [id: number];
}>();

/**
 * La acción que se ejecuta al hacer clic en la notificación misma.
 *
 * Es la que usan las aplicaciones para «abrí esto»: el navegador para ir a la
 * página, el gestor de archivos para mostrar la descarga. No se dibuja como
 * botón —el botón es la notificación entera— y por eso quedaba inalcanzable:
 * la tarjeta no tenía clic y la lista de botones la salteaba.
 */
const DEFAULT_ACTION = 'default';

const hasDefaultAction = computed(() =>
	(props.notification.actions || []).some(
		(value, index) => index % 2 === 0 && value === DEFAULT_ACTION
	)
);

async function handleDefaultAction() {
	if (!hasDefaultAction.value) return;
	await handleAction(DEFAULT_ACTION);
}

// Parse standard DBus actions [key, label, key, label...]
const parsedActions = computed(() => {
	const acts = props.notification.actions || [];
	const result = [];
	for (let i = 0; i < acts.length; i += 2) {
		const key = acts[i];
		const label = acts[i + 1] || key;
		if (key !== 'default') {
			result.push({ key, label });
		}
	}
	return result;
});

function formatTime(timestamp: number): string {
	const date = new Date(timestamp * 1000);
	return date.toLocaleTimeString();
}

async function handleAction(action_key: string) {
	try {
		// `actionKey`, no `action_key`: Tauri convierte el nombre del argumento a
		// camelCase, así que con la clave en snake_case el comando no lo recibe y
		// falla antes de llegar al demonio — ni el clic ni los botones accionaban.
		await invokeNotificationAction({
			id: props.notification.id,
			actionKey: action_key,
		});
	} catch (error) {
		logError('Error ejecutando acción de notificación:', error);
	}
}
</script>

