/**
 * Qué widgets existen y cuánto miden.
 *
 * El escritorio dibuja una cuadrícula de celdas de tamaño fijo —no una de N
 * columnas proporcional— por la misma razón que Android: un widget de 2×2 tiene
 * que verse igual en una pantalla de 1080p que en una 4K. Con celdas
 * proporcionales el reloj se vería gigante en un monitor grande y apretado en
 * uno chico.
 */
// Celda chica a propósito: con celdas de 120 cada paso de redimensionado saltaba
// 120px y el crecimiento de los widgets era brusco. Con 60 hay el doble de
// posiciones y el resize avanza de a la mitad, así que se acomoda más fino. Los
// tamaños de WIDGETS están en estas celdas, por eso son el doble que con 120.
export const CELL_SIZE = 60;
export const CELL_GAP = 6;

/** El margen que se deja libre en los bordes, para que nada quede pegado. */
export const GRID_PADDING = 24;

export type WidgetType =
	| 'clock'
	| 'music'
	| 'weather'
	| 'files'
	| 'calendar'
	| 'upcoming'
	| 'system'
	| 'tasks'
	| 'bookmarks';

export type WidgetPlacement = {
	/** Identidad de esta instancia: hace falta porque puede haber dos del mismo tipo. */
	id: string;
	type: WidgetType;
	/** Columna y fila, empezando en 1 como en CSS grid. */
	x: number;
	y: number;
	/** Cuántas celdas ocupa. */
	w: number;
	h: number;
	/** Algunos widgets se muestran de más de una forma; el clima, por ejemplo. */
	variant?: string;
};

export type WidgetDefinition = {
	type: WidgetType;
	/** Clave de traducción del nombre, para el panel de widgets. */
	labelKey: string;
	descriptionKey: string;
	icon: string;
	default: { w: number; h: number };
	min: { w: number; h: number };
	max: { w: number; h: number };
	/** Variantes disponibles, con la primera como la de siempre. */
	variants?: Array<{ id: string; labelKey: string; size: { w: number; h: number } }>;
	/** Cuántas instancias tiene sentido tener. El reloj, una; las notas, varias. */
	unique: boolean;
};

export const WIDGETS: Record<WidgetType, WidgetDefinition> = {
	clock: {
		type: 'clock',
		labelKey: 'widgets.clock.name',
		descriptionKey: 'widgets.clock.description',
		icon: 'clock-symbolic',
		// Ocho de ancho: con seis, la hora en grande no entraba y se cortaba.
		default: { w: 8, h: 4 },
		min: { w: 4, h: 2 },
		max: { w: 12, h: 6 },
		unique: true,
	},
	music: {
		type: 'music',
		labelKey: 'widgets.music.name',
		descriptionKey: 'widgets.music.description',
		icon: 'multimedia-player-symbolic',
		// Dos filas alcanzan: la portada al costado, y el título, el artista
		// y los tres botones apilados al lado (vasak-desktop#176). Antes el
		// mínimo era de cuatro filas y por eso no se podía achicar —y el ancho
		// mínimo de cuatro celdas dejaba los botones sin lugar—.
		default: { w: 8, h: 2 },
		min: { w: 6, h: 2 },
		max: { w: 16, h: 6 },
		unique: true,
	},
	weather: {
		type: 'weather',
		labelKey: 'widgets.weather.name',
		descriptionKey: 'widgets.weather.description',
		icon: 'weather-few-clouds-symbolic',
		default: { w: 6, h: 6 },
		min: { w: 4, h: 2 },
		max: { w: 10, h: 8 },
		// El extendido es el que ya existía; el del día es el resumen de hoy.
		variants: [
			{ id: 'extended', labelKey: 'widgets.weather.extended', size: { w: 6, h: 6 } },
			{ id: 'today', labelKey: 'widgets.weather.today', size: { w: 4, h: 2 } },
		],
		unique: true,
	},
	calendar: {
		type: 'calendar',
		labelKey: 'widgets.calendar.name',
		descriptionKey: 'widgets.calendar.description',
		icon: 'x-office-calendar-symbolic',
		// Seis de alto es el mes solo; con ocho suma los eventos de hoy.
		default: { w: 6, h: 6 },
		min: { w: 6, h: 6 },
		max: { w: 10, h: 10 },
		unique: true,
	},
	upcoming: {
		type: 'upcoming',
		labelKey: 'widgets.upcoming.name',
		descriptionKey: 'widgets.upcoming.description',
		icon: 'appointment-soon-symbolic',
		// Una lista vertical, como las tareas y los marcadores: por omisión
		// entran unos cuantos eventos con su día y su calendario, y se puede
		// estirar para ver toda la semana o achicar a una columna al costado.
		default: { w: 6, h: 8 },
		min: { w: 4, h: 4 },
		max: { w: 12, h: 16 },
		unique: true,
	},
	tasks: {
		type: 'tasks',
		labelKey: 'widgets.tasks.name',
		descriptionKey: 'widgets.tasks.description',
		icon: 'view-task-symbolic',
		default: { w: 6, h: 4 },
		min: { w: 4, h: 4 },
		max: { w: 10, h: 10 },
		unique: true,
	},
	system: {
		type: 'system',
		labelKey: 'widgets.system.name',
		descriptionKey: 'widgets.system.description',
		icon: 'utilities-system-monitor-symbolic',
		// Dos filas dejan CPU y memoria; con cuatro entran también red y temperatura.
		default: { w: 6, h: 4 },
		min: { w: 4, h: 2 },
		max: { w: 10, h: 6 },
		unique: true,
	},
	files: {
		type: 'files',
		labelKey: 'widgets.files.name',
		descriptionKey: 'widgets.files.description',
		icon: 'user-desktop-symbolic',
		default: { w: 10, h: 10 },
		min: { w: 4, h: 4 },
		max: { w: 24, h: 20 },
		unique: true,
	},
	bookmarks: {
		type: 'bookmarks',
		labelKey: 'widgets.bookmarks.name',
		descriptionKey: 'widgets.bookmarks.description',
		icon: 'user-bookmarks-symbolic',
		// Una lista vertical, como las tareas pero más alta: por omisión entran
		// unos cuantos marcadores con su carpeta, y se puede estirar para ver
		// todos o achicar a una columna angosta al costado.
		default: { w: 6, h: 8 },
		min: { w: 4, h: 4 },
		max: { w: 12, h: 16 },
		unique: true,
	},
};

/**
 * Qué disposición toca mostrar, a partir de lo guardado.
 *
 * El escritorio **no trae widgets por omisión** (vasak-desktop#259): para no
 * sobrecargar el sistema arranca libre, y cada widget —reloj, música, archivos,
 * calendario…— se suma a mano desde el panel de edición, que sigue intacto.
 * Por eso «nada guardado» y «una lista vacía» dan lo mismo: un escritorio sin
 * widgets. Lo guardado se respeta y se acomoda a la cuadrícula que hay.
 */
export function resolveLayout(saved: unknown, columns: number, rows: number): WidgetPlacement[] {
	if (!Array.isArray(saved)) return [];

	const known = saved.filter(
		(placement): placement is WidgetPlacement =>
			typeof placement?.type === 'string' && Object.hasOwn(WIDGETS, placement.type)
	);

	return fitAll(known, columns, rows);
}

/** Cuántas celdas entran en un área, descontando los márgenes. */
export function gridSize(width: number, height: number) {
	const usable = (total: number) => Math.max(1, total - GRID_PADDING * 2 + CELL_GAP);
	const cells = (total: number) => Math.max(1, Math.floor(usable(total) / (CELL_SIZE + CELL_GAP)));

	return { columns: cells(width), rows: cells(height) };
}

/** Mete una posición adentro de la cuadrícula, sin cambiarle el tamaño. */
export function clampToGrid(
	placement: WidgetPlacement,
	columns: number,
	rows: number
): WidgetPlacement {
	const w = Math.min(placement.w, columns);
	const h = Math.min(placement.h, rows);

	return {
		...placement,
		w,
		h,
		x: Math.min(Math.max(1, placement.x), Math.max(1, columns - w + 1)),
		y: Math.min(Math.max(1, placement.y), Math.max(1, rows - h + 1)),
	};
}

/**
 * Acomoda una disposición entera a la cuadrícula, sin dejar widgets pisados.
 *
 * Acomodar de a uno no alcanza, y el caso lo mostró la revisión del PR: en una
 * pantalla más chica, un widget de abajo que se sube para entrar puede terminar
 * encima de otro ya ubicado —el reloj, por ejemplo—. Y esa disposición pisada
 * se guardaba.
 *
 * Acá cada widget se acomoda y, si cae sobre otro ya ubicado, se lo manda al
 * primer hueco libre. El que no tiene dónde entrar se descarta: es una pantalla
 * donde no cabe, y dejarlo invisible debajo de otro es peor que no tenerlo.
 */
export function fitAll(
	placements: WidgetPlacement[],
	columns: number,
	rows: number
): WidgetPlacement[] {
	const placed: WidgetPlacement[] = [];

	for (const placement of placements) {
		const fitted = clampToGrid(placement, columns, rows);

		if (!placed.some((other) => overlaps(fitted, other))) {
			placed.push(fitted);
			continue;
		}

		const slot = firstFreeSlot(placed, { w: fitted.w, h: fitted.h }, columns, rows);

		if (slot) {
			placed.push({ ...fitted, ...slot });
		}
	}

	return placed;
}

/** Si dos widgets se pisan. */
export function overlaps(a: WidgetPlacement, b: WidgetPlacement): boolean {
	return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/**
 * El primer hueco donde entra un widget de este tamaño, recorriendo de arriba
 * hacia abajo y de izquierda a derecha.
 *
 * Devuelve `null` si no hay lugar: el panel de widgets lo usa para no ofrecer
 * agregar algo que no va a caber.
 */
export function firstFreeSlot(
	existing: WidgetPlacement[],
	size: { w: number; h: number },
	columns: number,
	rows: number
): { x: number; y: number } | null {
	for (let y = 1; y <= rows - size.h + 1; y++) {
		for (let x = 1; x <= columns - size.w + 1; x++) {
			const candidate = { id: '', type: 'clock' as WidgetType, x, y, ...size };
			if (!existing.some((other) => overlaps(candidate, other))) {
				return { x, y };
			}
		}
	}

	return null;
}
