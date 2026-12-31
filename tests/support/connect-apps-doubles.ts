/**
 * Lo que importa `ConnectMenuView.vue` desde `@/…`, con las apps del teléfono
 * y el aviso `AppsUpdated` a mano de la prueba (refresco en vivo de los íconos).
 */
import { defineComponent, h } from 'vue';

/** Muestra la etiqueta y el ícono: así la prueba ve en el DOM lo que cambia al refrescar. */
export const ConnectAppButton = defineComponent({
	name: 'ConnectAppButton',
	props: { app: { type: Object, required: true }, running: Boolean },
	render() {
		const app = this.app as { label: string; icon: string };
		return h('span', { class: 'app-doble' }, [app.label, h('img', { src: app.icon })]);
	},
});
export const ConnectPeerInput = defineComponent({ name: 'ConnectPeerInput', render: () => h('i') });
export const ConnectPairingPrompt = defineComponent({ name: 'ConnectPairingPrompt', render: () => h('i') });

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
const deferred = <T>(): Deferred<T> => {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
};

export type App = { package: string; label: string; system: boolean; icon: string };

export const appsState = {
	devices: [] as Array<{ serial: string; model: string; transport: string; state: string; trusted: boolean; address: string }>,
	/** Lo que contesta `listConnectApps` por serial. */
	appsBySerial: {} as Record<string, App[]>,
	/** Si hay una cola acá, cada `listConnectApps` toma la siguiente compuerta y espera a que se resuelva. */
	appsGates: [] as Array<Deferred<void>>,
	/** Cada lectura de apps: serial y `refresh`. */
	appsCalls: [] as Array<{ serial: string; refresh: boolean }>,
	/** Si hay un error para el serial, la próxima lectura de sus apps lo lanza y lo consume. */
	appsErrors: {} as Record<string, Error>,
	devicesCalls: 0,
	/** El handler que la vista registró para `AppsUpdated`. */
	appsUpdatedHandler: null as ((serial: string) => void) | null,
	unsubscribed: 0,
	/** Si está, `ready` espera a que se resuelva (el listener nativo todavía no engancha). */
	readyGate: null as Deferred<void> | null,
};

export const resetAppsState = () => {
	appsState.devices = [];
	appsState.appsBySerial = {};
	appsState.appsGates = [];
	appsState.appsCalls = [];
	appsState.appsErrors = {};
	appsState.devicesCalls = 0;
	appsState.appsUpdatedHandler = null;
	appsState.unsubscribed = 0;
	appsState.readyGate = null;
};

export const newGate = () => {
	const gate = deferred<void>();
	appsState.appsGates.push(gate);
	return gate;
};
export const newReadyGate = () => {
	appsState.readyGate = deferred<void>();
	return appsState.readyGate;
};

export const listConnectDevices = async () => {
	appsState.devicesCalls++;
	return appsState.devices;
};
export const listConnectApps = async (serial: string, refresh = false) => {
	appsState.appsCalls.push({ serial, refresh });
	// La respuesta se toma al pedir (lo que el demonio sabía entonces), no al resolverse la compuerta.
	const answer = appsState.appsBySerial[serial] ?? [];
	const gate = appsState.appsGates.shift();
	if (gate) await gate.promise;
	const failure = appsState.appsErrors[serial];
	if (failure) {
		delete appsState.appsErrors[serial];
		throw failure;
	}
	return answer;
};
export const listConnectRunning = async () => [];
export const launchConnectApp = async () => 0;
export const stopConnectApp = async () => true;
export const onConnectAppsUpdated = (handler: (serial: string) => void) => {
	appsState.appsUpdatedHandler = handler;
	return {
		unsubscribe: () => {
			appsState.unsubscribed++;
		},
		ready: appsState.readyGate ? appsState.readyGate.promise : Promise.resolve(),
	};
};
export const appsUpdateMatchesOpenMenu = (selected: string, updated: string) =>
	selected !== '' && selected === updated;
export const pendingConnectPairing = async () => null;
export const confirmConnectPairing = async () => true;

export const logError = () => {};
