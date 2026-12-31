<script setup lang="ts">
/** biome-ignore-all lint/correctness/noUnusedImports: <Use in template> */
/** biome-ignore-all lint/correctness/noUnusedVariables: <Use in template> */

import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import {
	ActionButton,
	AlertMessage,
	EmptyState,
	LoadingState,
	RevealTransition,
	SearchField,
	SegmentedControl,
	SettingRow,
	SwitchToggle,
	ThemeIcon,
} from '@vasakgroup/vue-libvasak';
import { computed, onBeforeUnmount, onMounted, type Ref, ref } from 'vue';
import ConnectAppButton from '@/components/buttons/ConnectAppButton.vue';
import ConnectPairingPrompt from '@/components/connect/ConnectPairingPrompt.vue';
import ConnectPeerInput from '@/components/connect/ConnectPeerInput.vue';
import type {
	ConnectApp,
	ConnectDevice,
	ConnectPairingRequest,
	ConnectRunningApp,
} from '@/interfaces/connect';
import {
	appsUpdateMatchesOpenMenu,
	confirmConnectPairing,
	launchConnectApp,
	listConnectApps,
	listConnectDevices,
	listConnectRunning,
	onConnectAppsUpdated,
	pendingConnectPairing,
	stopConnectApp,
} from '@/services/connect.service';
import { logError } from '@/utils/logger';

const { t } = useI18n();

const menuWindow = getCurrentWindow();
const devices: Ref<ConnectDevice[]> = ref([]);
const selected: Ref<string> = ref('');
const apps: Ref<ConnectApp[]> = ref([]);
const running: Ref<ConnectRunningApp[]> = ref([]);
const filter = ref('');
const showSystem = ref(false);
const loading = ref(false);
const errorMessage = ref('');
const leaving = ref(false);
const pairing: Ref<ConnectPairingRequest | null> = ref(null);
// Mientras una decisión está en vuelo: evita el doble envío y, si la llamada
// falla, deja el error a la vista sin bajar el prompt.
const submitting = ref(false);
const pairingError = ref('');

const device = computed(() => devices.value.find((d) => d.serial === selected.value));

/** Los teléfonos enchufados, como opciones del selector cuando hay más de uno. */
const deviceOptions = computed(() =>
	devices.value.map((d) => ({ value: d.serial, label: d.model }))
);

/**
 * System apps are hidden by default. A phone reports around 130 applications
 * and a third of them are things like "Bluetooth settings" — mixed into the
 * same list they turn a menu into a search problem.
 */
const visibleApps = computed(() => {
	const query = filter.value.trim().toLowerCase();
	return apps.value
		.filter((app) => showSystem.value || !app.system)
		.filter((app) => !query || app.label.toLowerCase().includes(query))
		.sort((a, b) => a.label.localeCompare(b.label));
});

const isRunning = (pkg: string) =>
	running.value.some((r) => r.serial === selected.value && r.package === pkg);

const loadApps = async (refresh = false) => {
	if (!selected.value) return;
	loading.value = true;
	errorMessage.value = '';
	try {
		apps.value = await listConnectApps(selected.value, refresh);
	} catch (error) {
		// The most common reason by far is a phone that has not accepted the
		// debugging prompt, and the service says so in words worth showing.
		errorMessage.value = String(error);
		apps.value = [];
	} finally {
		loading.value = false;
	}
};

/**
 * Refresco en vivo de los íconos cuando el demonio avisa `AppsUpdated`. A
 * diferencia de `loadApps`, no toca `loading`: así la lista no se desmonta ni
 * pierde el scroll —que es justo el punto del refresco en vivo— y la relectura
 * reemplaza sólo los `<img>` (la clave por `package` conserva cada `<li>`).
 * Además descarta la respuesta si ya no corresponde: si mientras se leía la
 * persona cambió de teléfono (una respuesta tardía para A no puede pisar las
 * apps de B, control por `serial`), o si arrancó un refresco más nuevo del mismo
 * teléfono (`appsRefreshSeq`): si dos `AppsUpdated` del mismo teléfono resuelven
 * fuera de orden, sólo escribe el último que arrancó, nunca uno viejo sobre uno
 * nuevo. Un fallo no borra la lista visible ni muestra un error; los íconos no
 * se actualizan esta vez y nada más.
 */
let appsRefreshSeq = 0;

const refreshAppsIcons = async (serial: string) => {
	const seq = ++appsRefreshSeq;
	try {
		const fresh = await listConnectApps(serial, false);
		if (seq === appsRefreshSeq && selected.value === serial) {
			apps.value = fresh;
			// Si la lectura anterior había fallado —el teléfono todavía no aceptaba
			// el permiso de depuración, el caso más común—, un refresco exitoso
			// limpia ese error: sin esto el template seguiría mostrando el
			// `AlertMessage` en vez de la lista ya recuperada. Un fallo del refresco
			// queda en silencio (el `catch`), sin pisar la lista ni mostrar error.
			errorMessage.value = '';
		}
	} catch (error) {
		logError('No se pudieron refrescar los íconos de las apps del teléfono:', error);
	}
};

const loadDevices = async () => {
	const previous = device.value?.state;
	devices.value = await listConnectDevices();

	if (!devices.value.some((d) => d.serial === selected.value)) {
		selected.value = devices.value[0]?.serial ?? '';
		apps.value = [];
		if (selected.value) await loadApps();
		return;
	}

	// The phone was waiting for the debugging prompt and has just been allowed.
	// Without this the list stays empty behind a notice that is no longer true:
	// nothing else would ask again, because the window is already open.
	if (previous !== 'ready' && device.value?.state === 'ready' && apps.value.length === 0) {
		await loadApps();
	}
};

const open = async (app: ConnectApp) => {
	try {
		await launchConnectApp(selected.value, app.package);
		running.value = await listConnectRunning();
	} catch (error) {
		logError('No se pudo abrir la aplicación del teléfono:', error);
		errorMessage.value = String(error);
	}
};

const close = async (app: ConnectApp) => {
	await stopConnectApp(selected.value, app.package);
	running.value = await listConnectRunning();
};

/**
 * Answers the pending pairing request. The prompt stays up until the daemon
 * acknowledges the decision: `submitting` blocks a second click meanwhile, and a
 * failed call leaves the code on screen with an error so it can be retried
 * instead of vanishing — the backend keeps its own copy on failure too.
 */
const resolvePairing = async (accept: boolean) => {
	const request = pairing.value;
	if (!request || submitting.value) return;
	submitting.value = true;
	pairingError.value = '';
	try {
		await confirmConnectPairing(request.device_id, request.verification, accept);
		// Sólo se baja el prompt si sigue siendo el mismo pedido: si durante la
		// llamada llegó uno nuevo, se deja a la vista en vez de pisarlo.
		if (pairing.value === request) pairing.value = null;
	} catch (error) {
		logError('No se pudo responder al pedido de vinculación:', error);
		pairingError.value = t('views.connect.pairingError');
	} finally {
		submitting.value = false;
	}
};

// Se guarda el timer del cierre para cancelarlo al desmontar: sin esto dispara
// `menuWindow.hide()` después de que las pruebas quitaron el stub de Tauri.
let closeTimeout: ReturnType<typeof setTimeout> | null = null;

const cancelClose = () => {
	if (closeTimeout !== null) {
		clearTimeout(closeTimeout);
		closeTimeout = null;
	}
	leaving.value = false;
};

// Instala un pedido de vinculación a la vista y cancela cualquier cierre en
// curso: el código tiene que quedar visible para comparar con el teléfono,
// aunque la ventana justo estuviera por esconderse.
const showPairing = (request: ConnectPairingRequest) => {
	cancelClose();
	pairing.value = request;
};

const closeAfterAnimation = () => {
	// Nunca esconder la ventana con un pedido de vinculación a la vista: la
	// persona puede estar mirando el teléfono para comparar el código.
	if (pairing.value) return;
	if (leaving.value) return;
	leaving.value = true;
	closeTimeout = setTimeout(() => {
		closeTimeout = null;
		// Un pedido pudo entrar mientras corría el timer: se revisa de nuevo
		// antes de esconder, porque el timer ya agendado sigue vivo aunque
		// después se cancele desde otro lado.
		if (pairing.value) {
			leaving.value = false;
			return;
		}
		menuWindow.hide().catch(() => {
			/* already gone */
		});
	}, 200);
};

const onKeydown = (event: KeyboardEvent) => {
	if (event.key === 'Escape') closeAfterAnimation();
};

const unlisteners: UnlistenFn[] = [];

onMounted(async () => {
	// El listener del pedido de vinculación se registra antes que nada: un
	// pedido que entra durante el arranque se perdería si primero se leyera el
	// buffer y recién después se suscribiera, con awaits en el medio.
	const pairingUnlisten = await listen<ConnectPairingRequest>(
		'connect-pairing-requested',
		(event) => {
			showPairing(event.payload);
		}
	);
	unlisteners.push(pairingUnlisten);

	// Los íconos de las apps se extraen en segundo plano; el demonio avisa con
	// `AppsUpdated(serial)` al terminar. Se suscribe y se espera a que el listener
	// nativo quede enganchado ANTES de la lectura inicial de apps: así un
	// `AppsUpdated` emitido en el hueco entre suscribir y enganchar —el `listen()`
	// es asíncrono— no se pierde, porque la lectura ve su efecto y lo posterior
	// llega por el evento. Si el menú muestra ese teléfono, `refreshAppsIcons`
	// vuelve a leer la lista —un acierto de caché, al instante— en vivo. Otro
	// teléfono, o ninguno seleccionado, no hace nada.
	const appsUpdated = onConnectAppsUpdated((serial) => {
		if (appsUpdateMatchesOpenMenu(selected.value, serial)) void refreshAppsIcons(serial);
	});
	unlisteners.push(appsUpdated.unsubscribe);
	await appsUpdated.ready;

	await loadDevices();
	running.value = await listConnectRunning();

	// El código de verificación llega sólo por señal, y esta ventana se crea
	// después de que esa señal se emitió: al abrir se pregunta si quedó uno. No
	// se pisa un pedido que ya haya llegado por evento mientras tanto.
	try {
		const pending = await pendingConnectPairing();
		if (pending && !pairing.value) showPairing(pending);
	} catch (error) {
		logError('No se pudo leer el pedido de vinculación pendiente:', error);
	}

	// The daemon knows the instant udev does; polling here would be both slower
	// and a permanent cost in the process that is always running.
	const subscriptions = [
		['connect-device-added', loadDevices],
		['connect-device-changed', loadDevices],
		['connect-device-removed', loadDevices],
		[
			'connect-app-closed',
			async () => {
				running.value = await listConnectRunning();
			},
		],
	] as const;
	// Cada registro guarda su handle de limpieza apenas resuelve, en vez de
	// esperar a que todos resuelvan: si uno rechaza, los que ya resolvieron
	// igual quedan registrados para que onBeforeUnmount los libere.
	await Promise.all(
		subscriptions.map(([event, handler]) =>
			listen(event, handler).then((un) => unlisteners.push(un))
		)
	);

	document.addEventListener('keydown', onKeydown);
	menuWindow
		.onFocusChanged(({ payload: focused }) => {
			if (focused) {
				// Reopened after being hidden: the phone may have been unplugged
				// or authorised while nobody was looking at this window. Recuperar
				// el foco también cancela un cierre en curso.
				cancelClose();
				void loadDevices();
				return;
			}
			closeAfterAnimation();
		})
		.then((fn) => unlisteners.push(fn))
		.catch((error) => logError('No se pudo escuchar el foco de la ventana:', error));
});

onBeforeUnmount(() => {
	if (closeTimeout !== null) clearTimeout(closeTimeout);
	document.removeEventListener('keydown', onKeydown);
	for (const un of unlisteners) un();
});
</script>

<template>
  <RevealTransition v-bind="{ appear: true }" scale>
    <div
      v-show="!leaving"
      :class="['flex h-screen min-w-0 flex-col gap-3 rounded-corner-m window-border bg-ui-shell p-4 text-tx-main']"
    >
      <ConnectPairingPrompt
        v-if="pairing"
        :name="pairing.name"
        :verification="pairing.verification"
        @confirm="resolvePairing(true)"
        @reject="resolvePairing(false)"
      />
      <AlertMessage v-if="pairing && pairingError" tone="error">
        {{ pairingError }}
      </AlertMessage>

      <header class="flex min-w-0 items-center gap-3">
        <ThemeIcon name="smartphone" :size="32" />
        <div class="min-w-0 flex-1">
          <!-- A native <select> is drawn by GTK, not by the stylesheet, so its
               popup ignores the session's colours entirely. With one phone —
               the normal case — there is nothing to choose anyway. -->
          <SegmentedControl
            v-if="devices.length > 1"
            :model-value="selected"
            :options="deviceOptions"
            :label="t('views.connect.chooseDevice')"
            variant="chips"
            @change="(serial) => { selected = serial; loadApps(); }"
          />
          <p v-else class="truncate font-semibold">
            {{ device?.model || t('views.connect.noDevice') }}
          </p>
          <p v-if="device" class="truncate text-label-xs text-tx-muted">
            {{ device.transport === 'usb' ? 'USB' : device.address }}
          </p>
        </div>
        <ActionButton
          v-if="device?.state === 'ready'"
          label=""
          icon="view-refresh"
          :icon-alt="t('views.connect.refresh')"
          :title="t('views.connect.refresh')"
          variant="ghost"
          @click="loadApps(true)"
        />
      </header>

      <!-- Los teléfonos vinculados por la red y su permiso de teclado y mouse. -->
      <ConnectPeerInput />

      <!-- A phone that has not been authorised is the single most common
           first-run state, so it gets an explanation rather than an empty list. -->
      <AlertMessage v-if="device && device.state === 'unauthorized'" tone="warning">
        {{ t('views.connect.unauthorized') }}
      </AlertMessage>

      <EmptyState
        v-else-if="!device"
        class="flex-1"
        :title="t('views.connect.plugIn')"
        icon="smartphone"
      />

      <template v-else>
        <SearchField v-model="filter" :label="t('views.connect.search')" class="w-full" />

        <LoadingState v-if="loading" class="flex-1" :label="t('views.connect.loading')" />

        <AlertMessage v-else-if="errorMessage" tone="error">
          {{ errorMessage }}
        </AlertMessage>

        <ul v-else class="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
          <li v-for="app in visibleApps" :key="app.package">
            <ConnectAppButton :app="app" :running="isRunning(app.package)" @open="open(app)">
              <template v-if="isRunning(app.package)" #actions>
                <ActionButton
                  :label="t('views.connect.close')"
                  variant="secondary"
                  size="sm"
                  stop-propagation
                  @click="close(app)"
                />
              </template>
            </ConnectAppButton>
          </li>
          <li v-if="visibleApps.length === 0">
            <EmptyState :title="t('views.connect.noApps')" icon="" size="sm" />
          </li>
        </ul>

        <SettingRow :label="t('views.connect.showSystem')">
          <SwitchToggle :label="t('views.connect.showSystem')" :model-value="showSystem" @update:model-value="showSystem = $event" />
        </SettingRow>
      </template>
    </div>
  </RevealTransition>
</template>
