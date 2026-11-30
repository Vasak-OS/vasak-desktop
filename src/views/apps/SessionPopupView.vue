<script setup lang="ts">
/** biome-ignore-all lint/correctness/noUnusedVariables: <Use in template> */

import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import { ActionButton, RevealTransition, ThemeIcon } from '@vasakgroup/vue-libvasak';
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import {
	detectDisplayServer as sysDetectDisplayServer,
	logout as sysLogout,
	reboot as sysReboot,
	shutdown as sysShutdown,
	suspend as sysSuspend,
} from '@/services/system.service';
import { logError } from '@/utils/logger';

type SessionAction = 'shutdown' | 'reboot' | 'logout' | 'suspend';

const currentWindow = getCurrentWindow();
const route = useRoute();
const { t } = useI18n();
const action = ref<SessionAction>('shutdown');
const leaving = ref(false);
const confirming = ref(false);
const closing = ref(false);

const actionImg = computed(() => {
	switch (action.value) {
		case 'shutdown':
			return 'system-shutdown';
		case 'reboot':
			return 'system-reboot';
		case 'logout':
			return 'system-log-out';
		case 'suspend':
			return 'system-suspend';
	}
});

const titleText = computed(() => {
	switch (action.value) {
		case 'shutdown':
			return t('views.sessionPopup.shutdownTitle');
		case 'reboot':
			return t('views.sessionPopup.rebootTitle');
		case 'logout':
			return t('views.sessionPopup.logoutTitle');
		case 'suspend':
			return t('views.sessionPopup.suspendTitle');
	}
});

const confirmText = computed(() => {
	switch (action.value) {
		case 'shutdown':
			return t('views.sessionPopup.shutdownConfirm');
		case 'reboot':
			return t('views.sessionPopup.rebootConfirm');
		case 'logout':
			return t('views.sessionPopup.logoutConfirm');
		case 'suspend':
			return t('views.sessionPopup.suspendConfirm');
	}
});

const descriptionText = computed(() => {
	switch (action.value) {
		case 'shutdown':
			return t('views.sessionPopup.shutdownDescription');
		case 'reboot':
			return t('views.sessionPopup.rebootDescription');
		case 'logout':
			return t('views.sessionPopup.logoutDescription');
		case 'suspend':
			return t('views.sessionPopup.suspendDescription');
	}
});

// El cierre va tras la animación; se guarda el timer para cancelarlo al
// desmontar. Sin esto, en las pruebas el timer dispara `currentWindow.close()`
// después de que se quitó el stub de Tauri y el error cae sobre otra prueba.
let closeTimeout: ReturnType<typeof setTimeout> | null = null;

const closeAfterAnimation = () => {
	if (closing.value) return;
	closing.value = true;
	leaving.value = true;
	closeTimeout = setTimeout(async () => {
		try {
			await currentWindow.close();
		} catch {
			/* window already closed */
		}
	}, 200);
};

const executeAction = async () => {
	confirming.value = true;
	try {
		const displayServer = await sysDetectDisplayServer();
		switch (action.value) {
			case 'shutdown':
				await sysShutdown();
				break;
			case 'reboot':
				await sysReboot();
				break;
			case 'logout':
				await sysLogout({ displayServer });
				break;
			case 'suspend':
				await sysSuspend({ displayServer });
				break;
		}
	} catch (error) {
		logError(`Error executing ${action.value}:`, error);
		confirming.value = false;
	}
};

const onKeydown = (event: KeyboardEvent) => {
	if (event.key === 'Escape') {
		closeAfterAnimation();
	} else if (event.key === 'Enter' && !confirming.value) {
		void executeAction();
	}
};

let unlistenAction: UnlistenFn | undefined;

onMounted(() => {
	// The window is hidden rather than destroyed now, so the action can no
	// longer come only from the URL it was created with — it would keep showing
	// whatever was asked for the first time.
	listen<string>('session-action', (event) => {
		action.value = event.payload as SessionAction;
	})
		.then((fn) => {
			unlistenAction = fn;
		})
		.catch((error) => logError('No se pudo escuchar session-action:', error));

	const queryAction = route.query.action as string;
	if (['shutdown', 'reboot', 'logout', 'suspend'].includes(queryAction)) {
		action.value = queryAction as SessionAction;
	}
	document.addEventListener('keydown', onKeydown);
});

onUnmounted(() => {
	if (closeTimeout !== null) clearTimeout(closeTimeout);
	document.removeEventListener('keydown', onKeydown);
	unlistenAction?.();
});
</script>

<template>
  <RevealTransition v-bind="{ appear: true }" scale>
    <div
      v-show="!leaving"
      :class="['h-screen w-screen flex items-center justify-center bg-ui-shell window-border rounded-corner-window overflow-hidden']"
    >
      <div class="flex w-full max-w-[380px] min-w-0 flex-col">
        <div class="flex flex-col items-center gap-4 px-8 pt-8 pb-4">
          <!-- 80 px a propósito: el `IconTile` de la librería llega a 48, y
               achicarlo cambiaría el formato de la ventana. -->
          <div class="w-20 h-20 rounded-corner-full border border-ui-line bg-ui-selected-accent flex items-center justify-center">
            <ThemeIcon :name="actionImg ?? ''" :size="48" :alt="titleText" />
          </div>
          <h2 class="text-xl font-bold text-tx-main text-center">{{ titleText }}</h2>
          <p class="text-label-m text-tx-muted text-center leading-relaxed">{{ descriptionText }}</p>
        </div>

        <div class="flex gap-3 px-8 pb-8 pt-2">
          <ActionButton
            class="flex-1"
            :label="t('common.cancel')"
            variant="secondary"
            size="lg"
            full-width
            :disabled="confirming"
            @click="closeAfterAnimation"
          />
          <ActionButton
            class="flex-1"
            :label="confirmText"
            size="lg"
            full-width
            :loading="confirming"
            @click="executeAction"
          />
        </div>
      </div>
    </div>
  </RevealTransition>
</template>
