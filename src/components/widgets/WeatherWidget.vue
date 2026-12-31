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
	upcomingHours,
	wallDate,
	weatherIcon,
	weatherRings,
} from '@/tools/date-board';
import { weatherDaylight, weatherScene } from '@/tools/weather-scene';
import {
	canStep,
	dayOptions,
	hourlyChart,
	stepDate,
	weatherLayout,
	weatherTiles,
} from '@/tools/weather-widget';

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

// ── El gráfico de las próximas horas (vasak-desktop#338) ─────────────────────────

/**
 * Las próximas horas, las mismas que el arco del tablero de fecha: la actual y
 * las que siguen, siempre desde «ahora» (no del día elegido con las flechas),
 * como el reloj del tablero. `upcomingHours` ya resuelve la ventana y la zona del
 * lugar; acá sólo se las convierte en puntos (`hourlyChart`).
 */
const arc = computed(() =>
	upcomingHours(forecast.value, weatherNow.value, (code) => describe(code))
);
const chart = computed(() => hourlyChart(arc.value));

/**
 * La hora de cada punto, en el reloj de 24 horas de la zona del lugar. Los
 * instantes del arco están anclados al desfase del lugar (`utc_offset_seconds`);
 * formatearlos con ese mismo desfase da la hora de pared del lugar sin correrla
 * con la zona de la máquina (vasak-desktop#357). Sin desfase —un pronóstico
 * viejo— se usa la de la máquina.
 */
const arcTimeZone = computed<string | undefined>(() => {
	const seconds = arc.value.utcOffsetSeconds;
	if (!Number.isFinite(seconds)) return undefined;
	const sign = seconds < 0 ? '-' : '+';
	const total = Math.abs(Math.round(seconds / 60));
	const hh = String(Math.floor(total / 60)).padStart(2, '0');
	const mm = String(total % 60).padStart(2, '0');
	return `${sign}${hh}:${mm}`;
});
const hourFormat = computed(
	() =>
		new Intl.DateTimeFormat(undefined, {
			hour: '2-digit',
			hour12: false,
			timeZone: arcTimeZone.value,
		})
);
function hourText(time: Date | string): string {
	const date = time instanceof Date ? time : new Date(time);
	return Number.isNaN(date.getTime()) ? '' : hourFormat.value.format(date);
}

/**
 * El gráfico por hora, dibujado con HTML y CSS (sin SVG en línea: en el
 * escritorio los SVG salen del tema del sistema o de la librería, no de un
 * componente —ver la guardia de diseño—). `hourlyChart` entrega las coordenadas
 * de 0 a 1; acá sólo se las pasa a porcentajes y se formatean los textos, glue de
 * dibujo (fuera de la cobertura de Sonar).
 *
 * Cada hora se ancla en su `x` (centrada con `translateX(-50%)` en el `<style>`):
 * la temperatura arriba, su barra de lluvia abajo y la etiqueta de la hora al
 * pie. La curva de temperatura es el borde superior de un área recortada con
 * `clip-path` —el mismo dato de los puntos—, que da la forma del «arco» sin un
 * trazo SVG. La `y` se mete un poco hacia adentro de la banda (de 6 % a 94 %)
 * para que el máximo y el mínimo no queden pegados al borde.
 */
const bandPercent = (y: number) => 6 + y * 88;
// La `x` se mete un margen a cada lado (0..1 → 8 %..92 %) para que la etiqueta de
// la primera y la última hora, centradas en su punto, no se corten contra el
// borde de la celda.
const H_INSET = 8;
const xPercent = (x: number) => H_INSET + x * (100 - 2 * H_INSET);
const tempArea = computed(() => {
	const points = chart.value.points;
	if (points.length === 0) return 'none';
	const vertices = points
		.map((point) => `${xPercent(point.x).toFixed(2)}% ${bandPercent(point.y).toFixed(2)}%`)
		.join(', ');
	return `polygon(${H_INSET}% 100%, ${vertices}, ${100 - H_INSET}% 100%)`;
});
const chartNodes = computed(() =>
	chart.value.points.map((point) => {
		const share = point.rain === null ? 0 : Math.max(0, Math.min(100, point.rain)) / 100;
		return {
			key: point.index,
			isNow: point.isNow,
			temp: tempText(point.temperature),
			hour: hourText(point.time),
			rain: point.rain,
			left: `${xPercent(point.x).toFixed(2)}%`,
			dotTop: `${bandPercent(point.y).toFixed(2)}%`,
			barHeight: `${(share * 100).toFixed(2)}%`,
		};
	})
);

/**
 * El texto para quien no ve el gráfico (lector de pantalla). Las bandas del
 * gráfico son decorativas (`aria-hidden`) y este texto, en un elemento
 * `sr-only`, es su equivalente: sin él, la hora, la temperatura y la lluvia de
 * cada punto se perderían. Se arma la lista hora por hora —«22 h, 21°, lluvia
 * 80 %»— con las mismas cifras ya formateadas; la lluvia se nombra sólo cuando
 * hay dato.
 */
const chartDescription = computed(() => {
	const rainLabel = t('components.WeatherWidget.rain');
	const parts = chartNodes.value.map((node) => {
		const rain = node.rain === null ? '' : `, ${rainLabel} ${Math.round(node.rain)}%`;
		return `${node.hour} ${node.temp}${rain}`;
	});
	return `${t('components.WeatherWidget.hourly')}: ${parts.join('; ')}`;
});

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

      <!-- El gráfico de las próximas horas (vasak-desktop#338): la temperatura
           arriba —su curva es el borde de un área, no un trazo SVG, que en el
           escritorio sale del tema o de la librería (guardia de diseño)— y las
           barras de probabilidad de lluvia abajo, para las mismas horas del arco
           del tablero de fecha. Aparece con algo de alto y se oculta en una celda
           baja. Los colores salen del esquema de VasakOS (el acento para la
           temperatura, el segundo acento para la lluvia); ninguno es literal
           (decisión 8). -->
      <div
        v-if="day && layout.showHourly && chart.points.length"
        class="hourly-chart flex min-w-0 shrink-0 flex-col gap-[0.5cqmin]"
        style="height: clamp(56px, 22cqmin, 88px)"
      >
        <!-- El equivalente de texto; las bandas visuales de abajo son
             decorativas (aria-hidden) y no se leen dos veces. -->
        <span class="sr-only">{{ chartDescription }}</span>
        <!-- La temperatura de cada hora, sobre la curva (el área recortada). -->
        <div aria-hidden="true" class="relative min-h-0 flex-[3]">
          <div
            class="hourly-chart__area absolute inset-0"
            :style="{ clipPath: tempArea, '-webkit-clip-path': tempArea }"
          ></div>
          <span
            v-for="node in chartNodes"
            :key="`dot-${node.key}`"
            class="hourly-chart__dot"
            :class="{ 'hourly-chart__dot--now': node.isNow }"
            :style="{ left: node.left, top: node.dotTop }"
          ></span>
          <span
            v-for="node in chartNodes"
            :key="`temp-${node.key}`"
            class="hourly-chart__temp"
            :class="{ 'hourly-chart__temp--now': node.isNow }"
            :style="{ left: node.left }"
          >
            {{ node.temp }}
          </span>
        </div>
        <!-- Las barras de probabilidad de lluvia, desde la base hacia arriba. La
             banda entera se omite cuando ninguna hora trae probabilidad, y una
             hora sin dato no dibuja barra: así un cero conocido (una barra mínima)
             no se confunde con «sin dato» (ninguna barra). -->
        <div v-if="chart.hasRain" aria-hidden="true" class="relative min-h-0 flex-[2]">
          <span
            v-for="node in chartNodes"
            v-show="node.rain !== null"
            :key="`rain-${node.key}`"
            class="hourly-chart__bar"
            :class="{ 'hourly-chart__bar--now': node.isNow }"
            :style="{ left: node.left, height: node.barHeight }"
          ></span>
        </div>
        <!-- La hora de cada punto, al pie. -->
        <div aria-hidden="true" class="relative h-[14px] shrink-0">
          <span
            v-for="node in chartNodes"
            :key="`hour-${node.key}`"
            class="hourly-chart__hour"
            :class="{ 'hourly-chart__hour--now': node.isNow }"
            :style="{ left: node.left }"
          >
            {{ node.hour }}
          </span>
        </div>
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

/* El gráfico de las próximas horas (vasak-desktop#338), en HTML y CSS.
 *
 * El escritorio no dibuja SVG en línea —salen del tema del sistema o de la
 * librería, ver la guardia de diseño—, así que la curva de la temperatura es el
 * borde superior de un área recortada con `clip-path` y las barras de lluvia son
 * cajas. Los colores salen del esquema de VasakOS, nunca literales (decisión 8):
 * la temperatura usa el acento (`--use-primary`); la lluvia, el segundo acento
 * (`--use-secondary`), el mismo que el velo de lluvia del fondo; los textos, los
 * grises de texto del esquema. La hora de ahora se resalta con el acento.
 *
 * Cada hora se ancla en su `x` con `left` y se centra con `translateX(-50%)`; la
 * temperatura y la hora cuelgan de ese mismo centro, y la barra crece desde la
 * base. */

.hourly-chart__area {
	background: color-mix(in srgb, var(--use-primary) 26%, transparent);
	border-top: 1px solid var(--use-primary);
}

.hourly-chart__dot {
	position: absolute;
	width: 3.5cqmin;
	height: 3.5cqmin;
	max-width: 7px;
	max-height: 7px;
	transform: translate(-50%, -50%);
	border-radius: var(--radius-corner-full);
	background: var(--use-ui-surface);
	border: 1px solid var(--use-primary);
}

.hourly-chart__dot--now {
	background: var(--use-primary);
}

.hourly-chart__temp {
	position: absolute;
	top: 0;
	transform: translateX(-50%);
	font-size: clamp(0.55rem, 5cqmin, 0.8rem);
	font-weight: 600;
	font-variant-numeric: tabular-nums;
	color: var(--use-text-muted);
}

.hourly-chart__temp--now {
	color: var(--use-text-main);
}

.hourly-chart__bar {
	position: absolute;
	bottom: 0;
	width: 4.5cqmin;
	max-width: 10px;
	min-height: 1px;
	transform: translateX(-50%);
	border-radius: var(--radius-corner-xs);
	background: color-mix(in srgb, var(--use-secondary) 32%, transparent);
}

.hourly-chart__bar--now {
	background: color-mix(in srgb, var(--use-secondary) 58%, transparent);
}

.hourly-chart__hour {
	position: absolute;
	top: 0;
	transform: translateX(-50%);
	font-size: clamp(0.5rem, 4.6cqmin, 0.72rem);
	font-variant-numeric: tabular-nums;
	color: var(--use-text-muted);
}

.hourly-chart__hour--now {
	color: var(--use-text-main);
	font-weight: 600;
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
