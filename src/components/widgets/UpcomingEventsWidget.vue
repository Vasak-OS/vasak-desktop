<script lang="ts" setup>
/**
 * Los próximos eventos del escritorio (vasak-desktop#112): lo que viene en la
 * agenda, de ahora en adelante, en orden, con su día, su hora y el calendario
 * de donde sale cada evento. El widget de calendario muestra el mes y lo de
 * hoy; éste, lo que sigue.
 *
 * Los eventos salen del almacén local de vasak-accounts, por
 * `calendar.service.ts`, como el calendario y el tablero de fecha: se piden al
 * montar, al cruzar la medianoche (la ventana corre con el día) y cuando el
 * sincronizador trae algo. El mismo reloj que mira la medianoche descarta cada
 * minuto lo que ya terminó, para que un evento no quede listado después de
 * pasar. Sin servicio, sin permiso o con un error se dice y no se inventa una
 * lista vacía; si no hay nada por venir, también se dice.
 */
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import { computed, onMounted, onUnmounted, ref } from 'vue';
import {
	CALENDAR_CHANGED,
	type CalendarOccurrence,
	type CalendarReply,
	calendarOccurrences,
} from '@/services/calendar.service';
import { localeTag } from '@/tools/calendar-sheet';
import { occurrenceKey } from '@/tools/date-board';
import { useSharedEvent } from '@/tools/event.bus';
import {
	calendarLabel,
	daysUntil,
	eventDay,
	eventTime,
	upcomingFromReply,
	upcomingRange,
	upcomingUnavailable,
} from '@/tools/upcoming-events';
import { logError } from '@/utils/logger';

const { t, locale } = useI18n();
const language = computed(() => localeTag(locale.value));

const reply = ref<CalendarReply | null>(null);
/** El reloj del widget: avanza con el timer para mover la ventana con la hora. */
const now = ref(new Date());
const events = computed(() => upcomingFromReply(reply.value, now.value));
const unavailable = computed(() => upcomingUnavailable(reply.value));

/** El último pedido: una respuesta que llega tarde no pisa a la nueva. */
let request = 0;
/** Si hay un pedido en vuelo: el refresh del timer no arranca otro encima. */
let loading = false;

async function load(): Promise<void> {
	const { from, to } = upcomingRange(new Date());
	const mine = ++request;
	loading = true;
	try {
		const result = await calendarOccurrences(from, to);
		if (mine === request) reply.value = result;
	} catch (error) {
		if (mine !== request) return;
		reply.value = { state: 'failed', detail: String(error) };
		logError('[widget-proximos-eventos] no se pudieron leer los próximos eventos:', error);
	} finally {
		// Sólo el pedido más nuevo suelta el cerrojo: uno viejo que llega tarde
		// no lo abre mientras el nuevo sigue en vuelo.
		if (mine === request) loading = false;
	}
}

/**
 * El escritorio deja el widget montado por días, así que la ventana de siete
 * días tiene que correr con la hora sola. Un reloj de un minuto la mantiene
 * viva con un solo tick: adelanta `now`, para que la lista suelte en el acto lo
 * que ya terminó, y vuelve a pedir el rango con esa hora nueva, para que entren
 * los eventos que cruzan el borde de los siete días. Sin esto el borde superior
 * se quedaba quieto hasta un aviso del sincronizador o la medianoche, y lo ya
 * pasado seguía en la lista.
 *
 * No vuelve a pedir si ya hay un pedido en vuelo: el almacén puede tardar (su
 * tiempo límite es de 150 s), y arrancar otro cada minuto encima descartaría el
 * que está por contestar y dejaría la lista en blanco. Adelantar `now` no
 * cuesta nada y suelta lo terminado igual.
 */
const WINDOW_REFRESH_MS = 60_000;
let refreshTimer: ReturnType<typeof setInterval> | undefined;

function refresh(): void {
	now.value = new Date();
	if (!loading) void load();
}

function dayLabel(entry: CalendarOccurrence): string {
	const diff = daysUntil(entry, now.value);
	if (diff <= 0) return t('widgets.upcoming.today');
	if (diff === 1) return t('widgets.upcoming.tomorrow');
	return eventDay(entry, language.value);
}

function timeLabel(entry: CalendarOccurrence): string {
	return entry.all_day ? t('widgets.upcoming.allDay') : eventTime(entry, language.value);
}

/**
 * El listener nativo de `CALENDAR_CHANGED` se engancha de forma asíncrona. Si
 * este widget es el primer suscriptor y el sincronizador avisa en el hueco
 * entre suscribirse y enganchar, ese aviso se perdería y la lista quedaría con
 * lo viejo hasta el próximo cambio o la medianoche. `useSharedEvent` resuelve
 * `ready` cuando el listener quedó enganchado: se espera antes del primer
 * pedido y de arrancar el timer, así ni la carga inicial ni el refresh piden
 * nada antes de tiempo. Si el widget se desmontó mientras tanto, no se pide
 * nada ni se arma el timer.
 */
const { ready } = useSharedEvent(CALENDAR_CHANGED, () => void load());
let live = true;

onMounted(() => {
	void ready.then(() => {
		if (!live) return;
		void load();
		refreshTimer = setInterval(refresh, WINDOW_REFRESH_MS);
	});
});
onUnmounted(() => {
	live = false;
	if (refreshTimer !== undefined) clearInterval(refreshTimer);
});
</script>

<template>
  <!-- Una lista vertical que llena el alto y se desplaza si sobran eventos,
       como las tareas y los marcadores. Las medidas van en unidades de la caja
       del marco. -->
  <div class="flex h-full w-full flex-col gap-[2cqmin] overflow-hidden p-[4cqmin]" data-upcoming-widget>
    <span class="shrink-0 truncate text-[clamp(0.65rem,5cqmin,0.9rem)] font-semibold text-tx-muted">{{ t('widgets.upcoming.heading') }}</span>
    <p v-if="unavailable" class="m-0 truncate text-[clamp(0.65rem,5cqmin,0.9rem)] text-tx-muted" data-upcoming-unavailable>
      {{ t('widgets.upcoming.unavailable') }}
    </p>
    <p v-else-if="reply && events.length === 0" class="m-0 truncate text-[clamp(0.65rem,5cqmin,0.9rem)] text-tx-muted" data-upcoming-empty>
      {{ t('widgets.upcoming.empty') }}
    </p>
    <ul v-else class="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0" data-upcoming-list>
      <li v-for="entry in events" :key="`${occurrenceKey(entry)}#${entry.start}`" class="flex min-w-0 flex-col py-[0.6cqmin]">
        <div class="flex min-w-0 items-baseline text-[clamp(0.7rem,5cqmin,1rem)] text-tx-main" style="column-gap: 0.45rem">
          <span class="shrink-0 tabular-nums text-tx-muted">{{ dayLabel(entry) }}</span>
          <span class="shrink-0 tabular-nums text-tx-muted">{{ timeLabel(entry) }}</span>
          <span class="truncate">{{ entry.title }}</span>
        </div>
        <span v-if="calendarLabel(entry)" class="truncate text-[clamp(0.6rem,3.8cqmin,0.8rem)] text-tx-muted">{{ calendarLabel(entry) }}</span>
      </li>
    </ul>
  </div>
</template>
