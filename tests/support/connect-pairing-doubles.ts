/**
 * Lo que importa `ConnectMenuView.vue` desde `@/…`, con el pedido de
 * vinculación a mano de la prueba (vasak-desktop, UI de pareo de Connect).
 */
import { defineComponent, h } from 'vue';

export const ConnectAppButton = defineComponent({ name: 'ConnectAppButton', render: () => h('i') });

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
	confirmed: [] as Array<{ deviceId: string; accept: boolean }>,
};

export const listConnectDevices = async () => [];
export const listConnectApps = async () => [];
export const listConnectRunning = async () => [];
export const launchConnectApp = async () => 0;
export const stopConnectApp = async () => true;
export const pendingConnectPairing = async () => pairingState.pending;
export const confirmConnectPairing = async (deviceId: string, accept: boolean) => {
	pairingState.confirmed.push({ deviceId, accept });
	return true;
};

export const logError = () => {};
