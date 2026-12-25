/**
 * Lo que importa `ConnectPeerInput.vue` desde `@/…`: el servicio de Connect y
 * el bus de eventos, a mano de la prueba (vasak-desktop, interruptor de teclado
 * y mouse por teléfono). Las reglas de `kvm-input` son las de verdad.
 */
export { inputSwitchOn, pairedPeers, parseInputAccess } from '../../src/tools/kvm-input';

export interface DoublePeer {
	device_id: string;
	name: string;
	kind: string;
	fingerprint: string;
	paired: boolean;
	connected: boolean;
}

export const state = {
	peers: [] as DoublePeer[],
	/** Lo que contesta el demonio por `device_id`; una instancia de `Error` hace rechazar la lectura. */
	access: {} as Record<string, unknown>,
	/** Si está, enable/revoke rechazan con este error. */
	toggleError: null as Error | null,
	/** Si es verdadero, el demonio acepta la orden pero no cambia el acceso (otra sesión lo pisó). */
	ignoreToggle: false,
	/** Lo que contestan enable/revoke: `false` = el demonio no aplicó la orden. */
	toggleResult: true,
	/** Si está, `listConnectPeers` rechaza con este error. */
	listError: null as Error | null,
	/**
	 * Compuertas: cada llamada a `listConnectPeers` / `connectPeerInputAccess`
	 * toma la siguiente (si hay) y espera a que se abra; la respuesta es la
	 * foto de cuando se llamó, no la de cuando se abre. Sirve para resolver
	 * lecturas solapadas fuera de orden.
	 */
	listGates: [] as Array<Promise<void>>,
	readGates: [] as Array<Promise<void>>,
	enabled: [] as string[],
	revoked: [] as string[],
	reads: [] as string[],
	/** Los manejadores enganchados con `useSharedEvent`, por evento. */
	handlers: {} as Record<string, Array<() => unknown>>,
};

export const resetState = () => {
	state.peers = [];
	state.access = {};
	state.toggleError = null;
	state.ignoreToggle = false;
	state.toggleResult = true;
	state.listError = null;
	state.listGates = [];
	state.readGates = [];
	state.enabled = [];
	state.revoked = [];
	state.reads = [];
	state.handlers = {};
};

/** Una compuerta: `open()` la abre. */
export const gate = () => {
	let open!: () => void;
	const promise = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { promise, open };
};

export const listConnectPeers = async () => {
	const snapshot = state.peers;
	const hold = state.listGates.shift();
	if (hold) await hold;
	if (state.listError) throw state.listError;
	return snapshot;
};

export const connectPeerInputAccess = async (deviceId: string) => {
	state.reads.push(deviceId);
	const reply = state.access[deviceId];
	const hold = state.readGates.shift();
	if (hold) await hold;
	if (reply instanceof Error) throw reply;
	return reply;
};

export const enableConnectInput = async (deviceId: string) => {
	if (state.toggleError) throw state.toggleError;
	state.enabled.push(deviceId);
	if (!state.ignoreToggle) state.access[deviceId] = 'granted';
	return state.toggleResult;
};

export const revokeConnectInput = async (deviceId: string) => {
	if (state.toggleError) throw state.toggleError;
	state.revoked.push(deviceId);
	if (!state.ignoreToggle) state.access[deviceId] = 'revoked';
	return state.toggleResult;
};

export const useSharedEvent = (event: string, handler: () => unknown) => {
	(state.handlers[event] ??= []).push(handler);
	// El real devuelve `{ ready }`, que resuelve cuando el listener quedó
	// enganchado; en el doble el enganche es sincrónico, así que ya está listo.
	return { ready: Promise.resolve() };
};

export const logError = () => {};
