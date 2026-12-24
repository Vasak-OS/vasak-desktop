<script lang="ts" setup>
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import {
	ActionButton,
	type IsoDate,
	ProgressRing,
	parseIsoDate,
	SegmentedControl,
	ThemeIcon,
} from '@vasakgroup/vue-libvasak';
import { computed, onMounted, onUnmounted, ref } from 'vue';
import WeatherPlacePicker from '@/components/widgets/WeatherPlacePicker.vue';
import { useWeather } from '@/tools/composables/useWeather';
import {
	dayWeather,
	type ForecastData,
	placeNow,
	wallDate,
	weatherIcon,
	weatherRings,
} from '@/tools/date-board';
import { weatherDaylight, weatherScene } from '@/tools/weather-scene';
import { canStep, dayOptions, stepDate, weatherLayout, weatherTiles } from '@/tools/weather-widget';

/**
 * El widget de clima del escritorio, con la estética del clima del tablero de
 * fecha (vasak-desktop#167).
 *
 * Muestra el clima de un día como el applet de fecha (`DateBoardAppletView`): el
 * icono y la temperatura grande, la condición, la máxima y la mínima, y los
 * cuatro anillos —viento, humedad, lluvia y sensación— de `ProgressRing`. Para
 * ver otros días, las flechas ‹ › y una fila de tarjetas pasantes abajo, como en
 * el tablero. Reusa las mismas cuentas que el tablero (`date-board.ts`:
 * `dayWeather`, `ringFill`, `weatherIcon`) sobre el clima de `useWeather`, el
 * mismo de todo el escritorio: no hay un segundo pedido.
 *
 * Las dos variantes se ven igual; la diferencia es el tamaño por omisión y que
 * `today` arranca —y se queda— en hoy. Lo que entra lo decide el tamaño medido
 * de la celda (el WebView no avisa de `resize`, así que va un `ResizeObserver`):
 * los anillos aparecen con alto, y las tarjetas pasantes con más alto todavía.
 */

const { t } = useI18n();

const props = defineProps<{
	/** `extended` es el pronóstico de la semana; `today`, el día de hoy. */
	variant?: string;
}>();

const soloHoy = computed(() => props.variant === 'today');

/** Si el panel para elegir la ciudad está abierto sobre el widget. */
const pickerOpen = ref(false);

// Los datos no son de este componente: los pide una sola ventana y los comparte
// el cache de Rust. Ver useWeather.
const { weather, failed } = useWeather();
const forecast = computed(() => weather.value as ForecastData | null);

// La hora, para que «hoy» y el clima de ahora no se queden viejos.
const now = ref(new Date());
let clock: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
	clock = setInterval(() => {
		now.value = new Date();
	}, 60_000);
});
onUnmounted(() => {
	if (clock) clearInterval(clock);
});

// «Ahora» y «hoy» van en la zona horaria del lugar del pronóstico, no en la del
// reloj de la máquina: con una ciudad lejana, el clima de «hoy» y su hora se
// resaltan contra la hora del lugar elegido (vasak-desktop#357).
const weatherNow = computed(() => placeNow(forecast.value, now.value));
const today = computed<IsoDate>(() => wallDate(weatherNow.value));
/** El día elegido; `null` es hoy. En la variante de hoy no se mueve. */
const selected = ref<IsoDate | null>(null);

/** Los días del pronóstico, para las flechas y las tarjetas pasantes. */
const days = computed<IsoDate[]>(() => (forecast.value?.daily?.time ?? []) as IsoDate[]);

/**
 * El día del clima; `null` es hoy. Si el día elegido en una ciudad anterior no
 * está en el pronóstico de la actual —las ventanas de siete días se corren cuando
 * las dos ciudades no comparten la fecha local—, se cae a hoy: si no, el widget se
 * quedaba en «cargando» sin controles hasta elegir otra ciudad.
 */
const weatherDay = computed<IsoDate>(() =>
	selected.value !== null && days.value.includes(selected.value) ? selected.value : today.value
);
const day = computed(() => dayWeather(forecast.value, weatherDay.value, weatherNow.value));

function pick(date: IsoDate): void {
	if (soloHoy.value) return;
	selected.value = date;
}
function stepDay(amount: number): void {
	if (soloHoy.value) return;
	const next = stepDate(days.value, weatherDay.value, amount);
	if (next) selected.value = next;
}
const canPrev = computed(() => !soloHoy.value && canStep(days.value, weatherDay.value, -1));
const canNext = computed(() => !soloHoy.value && canStep(days.value, weatherDay.value, 1));

const whole = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const tempText = (value: number | null) => (value === null ? '–' : `${whole.format(value)}°`);
const weekdayName = (date: IsoDate) =>
	parseIsoDate(date)?.toLocaleDateString(undefined, { weekday: 'long' }) ?? date;
const shortWeekday = (date: IsoDate) =>
	parseIsoDate(date)?.toLocaleDateString(undefined, { weekday: 'short' }) ?? date;

/** Los días como opciones del control segmentado: el nombre corto y la máxima. */
const options = computed(() =>
	dayOptions(days.value, forecast.value?.daily?.temperature_2m_max ?? [], shortWeekday, tempText)
);

const describe = (code: number | null | undefined) => {
	if (code === null || code === undefined) return '';
	const key = `views.dateBoard.conditions.${code}`;
	const text = t(key);
	return text === key ? '' : text;
};

/** Los cuatro anillos del día, los mismos que el tablero de fecha. */
const rings = computed(() =>
	weatherRings(day.value, {
		wind: t('components.WeatherWidget.wind'),
		humidity: t('components.WeatherWidget.humidity'),
		rain: t('components.WeatherWidget.rain'),
		feelsLike: t('components.WeatherWidget.feelsLike'),
	})
);

/**
 * La hora de un amanecer o atardecer, en el reloj del idioma (12 o 24 horas).
 *
 * Open-Meteo las da como `AAAA-MM-DDThh:mm` sin zona, en la del lugar (como las
 * horas del arco). Se arma la fecha con esas cifras en la zona de la máquina para
 * que `Intl` muestre esa misma hora de pared, sin correrla —el mismo recurso que
 * `localHour` de `date-board`—. Si no se puede leer, cadena vacía: el mosaico se
 * omite.
 */
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
function timeLabel(iso: string): string {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
	if (!match) return '';
	return timeFormat.format(
		new Date(
			Number(match[1]),
			Number(match[2]) - 1,
			Number(match[3]),
			Number(match[4]),
			Number(match[5])
		)
	);
}

/** Los mosaicos de métricas extra del día (vasak-desktop#339). */
const tiles = computed(() =>
	weatherTiles(
		day.value,
		{
			uv: t('components.WeatherWidget.uv'),
			aqi: t('components.WeatherWidget.aqi'),
			pm25: t('components.WeatherWidget.pm25'),
			precipitation: t('components.WeatherWidget.precipitation'),
			gusts: t('components.WeatherWidget.gusts'),
			pressure: t('components.WeatherWidget.pressure'),
			visibility: t('components.WeatherWidget.visibility'),
			sunrise: t('components.WeatherWidget.sunrise'),
			sunset: t('components.WeatherWidget.sunset'),
			km: t('components.WeatherWidget.km'),
		},
		timeLabel
	)
);

/**
 * Si el día que se muestra va en su cara diurna, para el fondo y el icono a la vez
 * (vasak-desktop#341). Para hoy lo decide el sol del lugar —el amanecer y el
 * atardecer de #339 leídos en la zona del lugar (#357)—; para otro día, la cara que
 * ya trae (`day.isDay`). El mismo valor pinta el fondo y elige el icono, así nunca
 * se contradicen: un fondo de noche con un sol, por ejemplo, si el `is_day` guardado
 * quedó viejo al cruzar el atardecer.
 */
const sceneDaylight = computed(() =>
	day.value === null
		? true
		: weatherDaylight({
				isToday: day.value.date === today.value,
				fallback: day.value.isDay,
				now: weatherNow.value,
				sunrises: forecast.value?.daily?.sunrise,
				sunsets: forecast.value?.daily?.sunset,
			})
);

/**
 * La escena del fondo dinámico (vasak-desktop#341): la condición del día y su cara
 * de día o de noche. El gradiente de cada escena vive en el `<style>` de abajo,
 * derivado del esquema de VasakOS.
 */
const scene = computed(() =>
	day.value === null ? '' : weatherScene(day.value.code, sceneDaylight.value)
);

/** Hay con qué dibujar cuando el día del pronóstico está. */
const listo = computed(() => day.value !== null);

// ── El tamaño medido ───────────────────────────────────────────────────────────

const box = ref<HTMLElement | null>(null);
const boxWidth = ref(0);
const boxHeight = ref(0);
let observer: ResizeObserver | null = null;
onMounted(() => {
	if (!box.value) return;
	observer = new ResizeObserver(() => {
		boxWidth.value = box.value?.clientWidth ?? 0;
		boxHeight.value = box.value?.clientHeight ?? 0;
	});
	observer.observe(box.value);
	boxWidth.value = box.value.clientWidth;
	boxHeight.value = box.value.clientHeight;
});
onUnmounted(() => observer?.disconnect());

/** Qué entra según el tamaño medido de la celda. */
const layout = computed(() =>
	weatherLayout(boxWidth.value, boxHeight.value, soloHoy.value, days.value.length)
);
</script>

<template>
  <div ref="box" class="relative h-full min-h-0 w-full p-[3cqmin]">
    <!-- Sin datos todavía, o sin red: el widget dice qué pasa en vez de quedar
         en blanco. Igual se puede elegir la ciudad: la detección automática pudo
         ser lo que falló. -->
    <div
      v-if="!listo"
      class="relative flex h-full items-center justify-center p-2 text-center text-tx-main/60"
    >
      {{ failed ? t('components.WeatherWidget.failed') : t('components.WeatherWidget.loading') }}
      <ActionButton
        class="absolute right-1 top-1"
        label=""
        icon="mark-location"
        :icon-alt="t('components.WeatherWidget.choosePlace')"
        :title="t('components.WeatherWidget.choosePlace')"
        variant="ghost"
        size="sm"
        @click="pickerOpen = true"
      />
    </div>

    <!-- El clima del día, en una tarjeta como la del tablero de fecha. El fondo
         reacciona a la condición y a día/noche (vasak-desktop#341): el velo de
         cada escena se apoya sobre la misma superficie, derivado del esquema. -->
    <div
      v-else
      class="weather-card flex h-full min-h-0 flex-col gap-[3cqmin] rounded-corner-l border border-ui-line bg-ui-surface/70 p-[3cqmin]"
      :class="`weather-card--${scene}`"
    >
      <!-- Qué día: con flechas para pasar a otro, salvo en la variante de hoy, y
           el botón para elegir la ciudad del clima. -->
      <div class="flex min-w-0 items-center gap-1">
        <ActionButton
          label=""
          icon="mark-location"
          :icon-alt="t('components.WeatherWidget.choosePlace')"
          :title="t('components.WeatherWidget.choosePlace')"
          variant="ghost"
          size="sm"
          @click="pickerOpen = true"
        />
        <ActionButton
          v-if="!soloHoy"
          label=""
          icon="go-previous"
          :icon-alt="t('components.WeatherWidget.previousDay')"
          :title="t('components.WeatherWidget.previousDay')"
          variant="ghost"
          size="sm"
          :disabled="!canPrev"
          @click="stepDay(-1)"
        />
        <h2
          class="m-0 min-w-0 flex-1 truncate text-center text-label-s font-semibold uppercase tracking-wide text-tx-main first-letter:uppercase"
          aria-live="polite"
        >
          {{ weekdayName(weatherDay) }}
        </h2>
        <ActionButton
          v-if="!soloHoy"
          label=""
          icon="go-next"
          :icon-alt="t('components.WeatherWidget.nextDay')"
          :title="t('components.WeatherWidget.nextDay')"
          variant="ghost"
          size="sm"
          :disabled="!canNext"
          @click="stepDay(1)"
        />
      </div>

      <!-- El resumen del día: icono, temperatura grande, condición y máx./mín.
           En una celda baja va en fila; con alto, apilado y centrado. -->
      <div
        v-if="day"
        class="flex min-w-0 items-center gap-[3cqmin]"
        :class="layout.compactRow ? 'flex-1' : 'flex-col justify-center text-center'"
      >
        <ThemeIcon
          :name="weatherIcon(day.code, sceneDaylight)"
          class="shrink-0"
          :style="layout.compactRow ? 'width: 26cqmin; height: 26cqmin' : 'width: 22cqmin; height: 22cqmin'"
        />
        <div class="flex min-w-0 flex-col" :class="layout.compactRow ? 'items-start' : 'items-center'">
          <div class="font-bold leading-none tabular-nums text-tx-main" style="font-size: clamp(1.1rem, 18cqmin, 2.4rem)">
            {{ tempText(day.temperature) }}
          </div>
          <div v-if="describe(day.code)" class="truncate text-label-xs text-tx-main first-letter:uppercase">
            {{ describe(day.code) }}
          </div>
          <div class="flex items-center gap-[2cqmin] text-label-xs text-tx-muted tabular-nums">
            <span class="font-semibold text-tx-main">{{ tempText(day.max) }}</span>
            <span>{{ tempText(day.min) }}</span>
          </div>
        </div>
      </div>

      <!-- Los cuatro anillos, cuando hay alto para ellos. -->
      <div
        v-if="day && layout.showRings"
        class="grid min-w-0 gap-[2cqmin]"
        :style="`grid-template-columns: repeat(${layout.ringColumns}, minmax(0, 1fr))`"
      >
        <ProgressRing
          v-for="ring in rings"
          :key="ring.key"
          :value="ring.value"
          :label="ring.label"
          :display="ring.display"
          :unit="ring.unit"
          size="sm"
        />
      </div>

      <!-- Los mosaicos de métricas extra (vasak-desktop#339): amanecer y
           atardecer, UV, calidad del aire, lluvia en mm, ráfagas, presión y
           visibilidad. Una fila que se desplaza de costado; muestra sólo los que
           tienen dato. -->
      <div
        v-if="day && layout.showTiles && tiles.length"
        class="flex min-w-0 gap-[2cqmin] overflow-x-auto pb-[1cqmin]"
      >
        <div
          v-for="tile in tiles"
          :key="tile.key"
          class="flex shrink-0 flex-col items-center justify-center gap-[0.5cqmin] rounded-corner-m border border-ui-line bg-ui-surface/60 px-[2.5cqmin] py-[1.5cqmin] text-center"
          style="min-width: 17cqmin"
        >
          <span class="max-w-[22cqmin] truncate text-label-xs text-tx-muted first-letter:uppercase">
            {{ tile.label }}
          </span>
          <span
            class="font-semibold leading-none tabular-nums text-tx-main"
            style="font-size: clamp(0.78rem, 9cqmin, 1.05rem)"
          >
            {{ tile.display }}
          </span>
          <span v-if="tile.unit" class="text-label-xs text-tx-muted">{{ tile.unit }}</span>
        </div>
      </div>

      <!-- Las tarjetas pasantes: los otros días, para elegir uno. El control
           segmentado de la librería (variante de pastillas), que se desplaza sin
           cortar ninguna. -->
      <div v-if="layout.showStrip" class="min-w-0 overflow-x-auto pb-[1cqmin]">
        <SegmentedControl
          variant="chips"
          :options="options"
          :model-value="weatherDay"
          :label="t('components.WeatherWidget.nextDay')"
          @change="pick"
        />
      </div>
    </div>

    <!-- El panel para elegir la ciudad, encima del widget. -->
    <WeatherPlacePicker v-if="pickerOpen" @close="pickerOpen = false" />
  </div>
</template>

<style scoped>
/* El fondo dinámico del clima (vasak-desktop#341).
 *
 * Cada condición, de día y de noche, es un velo que se apoya sobre la superficie
 * de la tarjeta (`bg-ui-surface/70`, que queda detrás). Los velos NO llevan
 * colores literales ni una paleta ajena: se derivan de las variables del esquema
 * de VasakOS —las `--use-*` que escribe `tauri-plugin-config-manager`— con
 * `color-mix`, el mismo recurso que el piso ondulado del tablero de fecha. Así el
 * fondo acompaña el acento que eligió la persona y el modo claro u oscuro, y nunca
 * se despega del esquema (decisión 8).
 *
 * El criterio de cada escena, con los roles del esquema:
 * - despejado: el cálido del sistema (`status-warning`) con un resplandor arriba
 *   de día; de noche, el segundo acento (`secondary`), tenue y hondo.
 * - nubosidad y niebla: el gris del texto (`text-muted`/`text-main`), plano y de
 *   bajo contraste —la niebla, el más plano de todos—.
 * - lluvia: el segundo acento acumulado abajo, como el agua que cae, sobre un velo
 *   neutro.
 * - nieve: la superficie más clara del esquema (`ui-background`) desde arriba, para
 *   un aire límpido.
 * - tormenta: el gris más cargado con un destello cálido alto, el relámpago.
 *
 * Los velos se mantienen suaves (≤ ~22 %) para que el texto de la tarjeta siga
 * leyéndose sobre cualquier esquema. */

.weather-card {
	background-repeat: no-repeat;
}

.weather-card--clear-day {
	background-image: radial-gradient(
			120% 80% at 82% -12%,
			color-mix(in srgb, var(--use-status-warning) 22%, transparent),
			transparent 60%
		),
		linear-gradient(
			to bottom,
			color-mix(in srgb, var(--use-status-warning) 8%, transparent),
			transparent 55%
		);
}

.weather-card--clear-night {
	background-image: radial-gradient(
			120% 80% at 82% -12%,
			color-mix(in srgb, var(--use-secondary) 20%, transparent),
			transparent 60%
		),
		linear-gradient(
			to bottom,
			color-mix(in srgb, var(--use-secondary) 11%, transparent),
			transparent 60%
		);
}

.weather-card--clouds-day {
	background-image: linear-gradient(
		to bottom,
		color-mix(in srgb, var(--use-text-muted) 12%, transparent),
		color-mix(in srgb, var(--use-text-muted) 5%, transparent)
	);
}

.weather-card--clouds-night {
	background-image: linear-gradient(
		to bottom,
		color-mix(in srgb, var(--use-text-main) 14%, transparent),
		color-mix(in srgb, var(--use-text-muted) 6%, transparent)
	);
}

.weather-card--fog-day {
	background-image: linear-gradient(
		to bottom,
		color-mix(in srgb, var(--use-text-muted) 10%, transparent),
		color-mix(in srgb, var(--use-text-muted) 10%, transparent)
	);
}

.weather-card--fog-night {
	background-image: linear-gradient(
		to bottom,
		color-mix(in srgb, var(--use-text-main) 12%, transparent),
		color-mix(in srgb, var(--use-text-main) 12%, transparent)
	);
}

.weather-card--rain-day {
	background-image: linear-gradient(
		to bottom,
		color-mix(in srgb, var(--use-text-muted) 7%, transparent),
		color-mix(in srgb, var(--use-secondary) 16%, transparent)
	);
}

.weather-card--rain-night {
	background-image: linear-gradient(
		to bottom,
		color-mix(in srgb, var(--use-text-main) 10%, transparent),
		color-mix(in srgb, var(--use-secondary) 18%, transparent)
	);
}

.weather-card--snow-day {
	background-image: linear-gradient(
		to bottom,
		color-mix(in srgb, var(--use-ui-background) 42%, transparent),
		color-mix(in srgb, var(--use-ui-background) 12%, transparent)
	);
}

.weather-card--snow-night {
	background-image: linear-gradient(
		to bottom,
		color-mix(in srgb, var(--use-ui-background) 30%, transparent),
		color-mix(in srgb, var(--use-text-main) 8%, transparent)
	);
}

.weather-card--storm-day {
	background-image: radial-gradient(
			90% 60% at 28% -6%,
			color-mix(in srgb, var(--use-status-warning) 14%, transparent),
			transparent 55%
		),
		linear-gradient(
			to bottom,
			color-mix(in srgb, var(--use-text-main) 16%, transparent),
			color-mix(in srgb, var(--use-text-main) 9%, transparent)
		);
}

.weather-card--storm-night {
	background-image: radial-gradient(
			90% 60% at 28% -6%,
			color-mix(in srgb, var(--use-status-warning) 12%, transparent),
			transparent 50%
		),
		linear-gradient(
			to bottom,
			color-mix(in srgb, var(--use-text-main) 20%, transparent),
			color-mix(in srgb, var(--use-text-main) 12%, transparent)
		);
}
</style>
