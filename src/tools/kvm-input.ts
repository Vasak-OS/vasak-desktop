/**
 * Las reglas del interruptor «controlar el teclado y el mouse» de cada teléfono
 * vinculado.
 *
 * El demonio guarda tres estados por par —`unset`, `granted`, `revoked`— y el
 * interruptor tiene dos. Esa traducción vive acá, aparte del componente, porque
 * es lo que decide si una persona cree que un teléfono puede manejarle la
 * máquina o no: se prueba sin dibujar nada.
 */

import type { ConnectInputAccess, ConnectPeer } from '@/interfaces/connect';

/**
 * Normaliza la respuesta cruda del demonio.
 *
 * Cualquier cosa que no sea exactamente `granted` o `revoked` es `unset`: un
 * valor desconocido nunca se lee como permiso concedido.
 */
export function parseInputAccess(raw: unknown): ConnectInputAccess {
	if (raw === 'granted' || raw === 'revoked') return raw;
	return 'unset';
}

/** El interruptor sólo está prendido con el acceso concedido; `unset` es apagado. */
export function inputSwitchOn(access: ConnectInputAccess): boolean {
	return access === 'granted';
}

/** Los pares que llevan interruptor: sólo los vinculados. */
export function pairedPeers(peers: readonly ConnectPeer[]): ConnectPeer[] {
	return peers.filter((peer) => peer.paired);
}
