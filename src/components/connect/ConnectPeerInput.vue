<script setup lang="ts">
/** biome-ignore-all lint/correctness/noUnusedImports: <Use in template> */
/** biome-ignore-all lint/correctness/noUnusedVariables: <Use in template> */
/**
 * Por cada teléfono vinculado por la red, el interruptor que le permite (o no)
 * controlar el teclado y el mouse de esta máquina.
 *
 * El permiso es por par: apagarlo para un teléfono no toca a los demás. Se
 * relee ante `connect-peers-changed` —la señal del demonio— y no por sondeo.
 *
 * Un fallo al leer el estado no se convierte en «apagado» ni en «prendido»: se
 * conserva el último conocido y se muestra el error, porque un interruptor
 * dibujado con un estado inventado dice algo que nadie comprobó.
 */
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import { ActionButton, SettingRow, SwitchToggle } from '@vasakgroup/vue-libvasak';
import { onMounted, type Ref, ref } from 'vue';
import type { ConnectInputAccess, ConnectPeer } from '@/interfaces/connect';
import {
	connectPeerInputAccess,
	enableConnectInput,
	listConnectPeers,
	revokeConnectInput,
} from '@/services/connect.service';
import { useSharedEvent } from '@/tools/event.bus';
import { inputSwitchOn, pairedPeers, parseInputAccess } from '@/tools/kvm-input';
import { logError } from '@/utils/logger';

const { t } = useI18n();

const peers: Ref<ConnectPeer[]> = ref([]);
const access: Ref<Record<string, ConnectInputAccess>> = ref({});
const busy: Ref<Record<string, boolean>> = ref({});
// Dos errores distintos, porque tienen vidas distintas: el de la lectura lo
// reemplaza cada refresh; el de una acción (prender/apagar) lo borra sólo la
// próxima acción sobre ese teléfono o su desaparición, para que un refresh que
// llega justo después no se lo lleve antes de que se vea.
const readErrors: Ref<Record<string, string>> = ref({});
const actionErrors: Ref<Record<string, string>> = ref({});

// Dos guardas independientes: una para el refresh completo y un token por
// teléfono para sus lecturas puntuales. Así una relectura de un toggle sólo la
// invalida otra operación sobre el mismo teléfono, y un toggle no deja vieja la
// lista por invalidar un refresh en vuelo.
let refreshGeneration = 0;
const idTokens = new Map<string, number>();
const bumpToken = (id: string) => {
	const next = (idTokens.get(id) ?? 0) + 1;
	idTokens.set(id, next);
	return next;
};

type Read = { access: ConnectInputAccess } | { error: string };

/** Lee el estado de un par y devuelve el resultado; no toca el estado del componente. */
const readAccess = async (id: string): Promise<Read> => {
	try {
		return { access: parseInputAccess(await connectPeerInputAccess(id)) };
	} catch (reason) {
		return { error: String(reason) };
	}
};

type PeerPatch = {
	access?: ConnectInputAccess;
	readError?: string;
	busy?: true;
	actionError?: string;
};

// Reconcilia la lectura de un teléfono con su estado actual. Si un toggle lo
// tocó mientras se leía (token stale), la lectura es anterior a su efecto y
// manda el estado que ya tiene. Si no, esta lectura es la más nueva y se
// invalida cualquier relectura de toggle todavía en vuelo (bumpToken). Un campo
// en `undefined` significa «no fijarlo»: se limpia al reemplazar el objeto entero.
const reconcilePeer = (id: string, token: number, read: Read): PeerPatch => {
	const known = access.value[id];
	const fresh = (idTokens.get(id) ?? 0) === token;
	if (fresh) bumpToken(id);
	let readError: string | undefined;
	if (!fresh) readError = readErrors.value[id] ?? '';
	else if ('error' in read) readError = read.error;
	return {
		access: fresh && 'access' in read ? read.access : known,
		readError,
		busy: busy.value[id] ? true : undefined,
		actionError: actionErrors.value[id] || undefined,
	};
};

const refresh = async () => {
	const mine = ++refreshGeneration;
	try {
		const current = pairedPeers(await listConnectPeers());
		const reads = await Promise.all(
			current.map(async (peer) => {
				const token = idTokens.get(peer.device_id) ?? 0;
				return { id: peer.device_id, token, read: await readAccess(peer.device_id) };
			})
		);
		if (mine !== refreshGeneration) return;
		// Se reemplazan los objetos enteros: lo de un teléfono que ya no está no
		// queda colgado ni reaparece si vuelve.
		const nextAccess: Record<string, ConnectInputAccess> = {};
		const nextReadErrors: Record<string, string> = {};
		const nextBusy: Record<string, boolean> = {};
		const nextActionErrors: Record<string, string> = {};
		for (const { id, token, read } of reads) {
			const patch = reconcilePeer(id, token, read);
			if (patch.access !== undefined) nextAccess[id] = patch.access;
			if (patch.readError !== undefined) nextReadErrors[id] = patch.readError;
			if (patch.busy) nextBusy[id] = true;
			if (patch.actionError !== undefined) nextActionErrors[id] = patch.actionError;
		}
		peers.value = current;
		access.value = nextAccess;
		readErrors.value = nextReadErrors;
		busy.value = nextBusy;
		actionErrors.value = nextActionErrors;
	} catch (reason) {
		logError('No se pudieron leer los teléfonos vinculados:', reason);
	}
};

// Relee el estado de un teléfono y lo escribe, salvo que otra operación sobre el
// mismo teléfono lo haya invalidado (token stale) o el teléfono ya no esté. La
// usan la relectura final del toggle y el reintento manual.
const rereadInto = async (id: string) => {
	const token = bumpToken(id);
	const read = await readAccess(id);
	// Sólo se escribe si el teléfono sigue en la lista y nadie más lo tocó.
	if (token === idTokens.get(id) && peers.value.some((p) => p.device_id === id)) {
		if ('access' in read) {
			access.value[id] = read.access;
			readErrors.value[id] = '';
		} else {
			readErrors.value[id] = read.error;
		}
	}
};

/**
 * El estado del interruptor lo dice siempre el demonio: no hay estado
 * optimista. Si prender o apagar falla o no se aplicó, se ve el error; si la
 * relectura falla, queda el último estado conocido bueno y el error.
 */
const toggle = async (peer: ConnectPeer, turnOn: boolean) => {
	const id = peer.device_id;
	if (busy.value[id]) return;
	busy.value[id] = true;
	actionErrors.value[id] = '';
	bumpToken(id);
	try {
		const applied = turnOn ? await enableConnectInput(id) : await revokeConnectInput(id);
		if (!applied) actionErrors.value[id] = t('views.connect.inputNotApplied');
	} catch (reason) {
		actionErrors.value[id] = String(reason);
	}
	await rereadInto(id);
	if (id in busy.value) busy.value[id] = false;
};

// Relee el estado de un solo teléfono a pedido. La lectura normal sólo pasa al
// montar y ante `connect-peers-changed`, así que un estado que no se pudo leer
// necesita una forma de reintentar sin esperar a que la lista cambie.
const retry = async (peer: ConnectPeer) => {
	const id = peer.device_id;
	if (busy.value[id]) return;
	busy.value[id] = true;
	await rereadInto(id);
	if (id in busy.value) busy.value[id] = false;
};

// El listener nativo se engancha de forma asíncrona. Se espera a que esté listo
// antes del primer refresh: así un teléfono que se parea entre la foto inicial y
// el enganche no pierde su `connect-peers-changed` y su control no queda oculto.
const { ready } = useSharedEvent('connect-peers-changed', refresh);
onMounted(async () => {
	await ready;
	await refresh();
});
</script>

<template>
  <section v-if="peers.length > 0" class="flex min-w-0 flex-col gap-1">
    <p class="truncate text-label-xs text-tx-muted">{{ t('views.connect.inputTitle') }}</p>
    <p class="text-body-xs text-tx-muted">{{ t('views.connect.inputHint') }}</p>
    <div v-for="peer in peers" :key="peer.device_id" class="flex min-w-0 flex-col gap-1">
      <SettingRow :label="peer.name">
        <!-- Estado desconocido: no se pudo leer y no hay uno previo. No se dibuja
             un interruptor en OFF, que afirmaría un «no concedido» que nadie
             comprobó; se ofrece releer. -->
        <ActionButton
          v-if="access[peer.device_id] === undefined && readErrors[peer.device_id]"
          :label="t('views.connect.inputRetry')"
          variant="ghost"
          size="sm"
          :disabled="busy[peer.device_id]"
          @click="retry(peer)"
        />
        <SwitchToggle
          v-else
          :label="t('views.connect.inputSwitch').replace('{0}', peer.name)"
          :model-value="inputSwitchOn(access[peer.device_id] ?? 'unset')"
          :disabled="busy[peer.device_id] || access[peer.device_id] === undefined"
          @update:model-value="(value) => toggle(peer, value)"
        />
      </SettingRow>
      <p
        v-if="actionErrors[peer.device_id] || readErrors[peer.device_id]"
        class="px-3 text-body-xs text-status-error"
      >
        {{ actionErrors[peer.device_id] || readErrors[peer.device_id] }}
      </p>
    </div>
  </section>
</template>
