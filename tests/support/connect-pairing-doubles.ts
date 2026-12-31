/**
 * Lo que importa `ConnectMenuView.vue` desde `@/…`, con el pedido de
 * vinculación a mano de la prueba (vasak-desktop, UI de pareo de Connect).
 */
import { defineComponent, h } from 'vue';

export const ConnectAppButton = defineComponent({ name: 'ConnectAppButton', render: () => h('i') });

/** El interruptor de teclado y mouse por teléfono: otra prueba lo cubre, acá sólo no debe estorbar. */
export const ConnectPeerInput = defineComponent({ name: 'ConnectPeerInput', render: () => h('i') });

/** El aviso de verdad lo pone la prueba (compilado con `loadComponent`) antes de montar la vista. */
export const realPrompt = { component: null as unknown };

/** Pasa props y eventos al aviso de verdad: la vista ve un `ConnectPairingPrompt` normal. */
export const ConnectPairingPrompt = defineComponent({
	name: 'ConnectPairingPrompt',
	props: { name: String, verification: String },
	emits: ['confirm', 'reject'],
	setup: (props, { emit }) => () =>
		h(realPrompt.component as never, {
			...props,
			onConfirm: () => emit('confirm'),
			onReject: () => emit('reject'),
		}),
});

/** Lo que contesta `pendingConnectPairing` y lo que se le pidió a `confirmConnectPairing`. */
export const pairingState = {
	pending: null as { device_id: string; name: string; verification: string } | null,
	confirmed: [] as Array<{ deviceId: string; verification: string; accept: boolean }>,
	/** Cuántas veces la vista le preguntó al servicio por el pedido pendiente. */
	pendingCalls: 0,
	/** Si es una promesa, `pendingConnectPairing` espera a que se resuelva (el arranque queda a medias). */
	pendingGate: null as Promise<void> | null,
	/** Si está, `confirmConnectPairing` rechaza con este error (el demonio no contestó). */
	confirmError: null as Error | null,
	/** Si es una promesa, `confirmConnectPairing` espera a que se resuelva (la decisión queda en vuelo). */
	confirmGate: null as Promise<void> | null,
	/** Cuántas veces se llamó a `confirmConnectPairing`, falle o no. */
	confirmCalls: 0,
};

export const listConnectDevices = async () => [];
export const listConnectApps = async () => [];
export const listConnectRunning = async () => [];
export const launchConnectApp = async () => 0;
export const stopConnectApp = async () => true;
export const onConnectAppsUpdated = () => ({ unsubscribe: () => {}, ready: Promise.resolve() });
export const appsUpdateMatchesOpenMenu = (selected: string, updated: string) =>
	selected !== '' && selected === updated;
export const pendingConnectPairing = async () => {
	pairingState.pendingCalls++;
	if (pairingState.pendingGate) await pairingState.pendingGate;
	return pairingState.pending;
};
export const confirmConnectPairing = async (deviceId: string, verification: string, accept: boolean) => {
	pairingState.confirmCalls++;
	if (pairingState.confirmGate) await pairingState.confirmGate;
	if (pairingState.confirmError) throw pairingState.confirmError;
	pairingState.confirmed.push({ deviceId, verification, accept });
	return true;
};

export const logError = () => {};
