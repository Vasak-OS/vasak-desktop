<script lang="ts" setup>
/**
 * Los próximos eventos del escritorio (vasak-desktop#112): lo que viene en la
 * agenda, de ahora en adelante, en orden, con su día, su hora y el calendario
 * de donde sale. El widget de calendario muestra el mes y lo de hoy; éste, lo
 * que sigue.
 *
 * Los eventos salen del almacén local de vasak-accounts, por
 * `calendar.service.ts`, como el calendario y el tablero de fecha: se piden al
 * montar, al cruzar la medianoche (la ventana corre con el día) y cuando el
 * sincronizador trae algo. Sin servicio, sin permiso o con un error se dice y
 * no se inventa una lista vacía; si no hay nada por venir, también se dice.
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
import { dayChanged, todayIso } from '@/tools/calendar-widget';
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
const today = ref(todayIso());
const events = computed(() => upcomingFromReply(reply.value));
const unavailable = computed(() => upcomingUnavailable(reply.value));

/** El último pedido: una respuesta que llega tarde no pisa a la nueva. */
let request = 0;

async function load(): Promise<void> {
	const { from, to } = upcomingRange(new Date());
	const mine = ++request;
	try {
		const result = await calendarOccurrences(from, to);
		if (mine === request) reply.value = result;
	} catch (error) {
		if (mine !== request) return;
		reply.value = { state: 'failed', detail: String(error) };
		logError('[widget-proximos-eventos] no se pudieron leer los próximos eventos:', error);
	}
}

/**
 * Como el calendario, el escritorio deja el widget montado por días. Sin esto,
 * al cruzar la medianoche la ventana se queda anclada en el ayer hasta que el
 * sincronizador mande algo. Un minuto alcanza: es una comparación de dos fechas.
 */
const DAY_CHECK_MS = 60_000;
let dayTimer: ReturnType<typeof setInterval> | undefined;

function onDayRollover(): void {
	if (!dayChanged(today.value)) return;
	today.value = todayIso();
	void load();
}

function dayLabel(entry: CalendarOccurrence): string {
	const diff = daysUntil(entry, new Date());
	if (diff <= 0) return t('widgets.upcoming.today');
	if (diff === 1) return t('widgets.upcoming.tomorrow');
	return eventDay(entry, language.value);
}

function timeLabel(entry: CalendarOccurrence): string {
	return entry.all_day ? t('widgets.upcoming.allDay') : eventTime(entry, language.value);
}

onMounted(() => {
	void load();
	dayTimer = setInterval(onDayRollover, DAY_CHECK_MS);
});
onUnmounted(() => {
	if (dayTimer !== undefined) clearInterval(dayTimer);
});
useSharedEvent(CALENDAR_CHANGED, () => void load());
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
      <li v-for="entry in events" :key="entry.occurrence_id" class="flex min-w-0 flex-col py-[0.6cqmin]">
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
