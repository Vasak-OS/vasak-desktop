/**
 * La agenda del widget de calendario no se pisa con respuestas viejas.
 *
 * Si el timer de medianoche (o el aviso del sincronizador) lanza un segundo
 * pedido con uno anterior todavía en vuelo y el viejo contesta último, la
 * agenda no puede quedar con lo de ayer. Se monta el widget de verdad con el
 * servicio doblado, y la prueba decide en qué orden contesta cada pedido.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import type { CalendarOccurrence, CalendarReply } from '../src/services/calendar.service';
import { CALENDAR_CHANGED, sharedEvents, widget } from './support/calendar-widget-doubles';
import { loadComponent, useDom } from './support/mount-sfc';

const DOUBLES = join(import.meta.dir, 'support', 'calendar-widget-doubles.ts');
const dom = useDom();

const settle = async () => {
	for (let i = 0; i < 8; i++) {
		await nextTick();
		await Promise.resolve();
	}
};

const evento = (title: string): CalendarOccurrence => ({
	event_id: title,
	occurrence_id: title,
	calendar_id: 'c',
	title,
	start: new Date(2026, 9, 21, 12).toISOString(),
	end: new Date(2026, 9, 21, 13).toISOString(),
	all_day: false,
	floating: false,
	color: null,
	calendar: null,
});

const lista = (...titles: string[]): CalendarReply => ({
	state: 'ready',
	truncated: false,
	entries: titles.map(evento),
});

describe('la agenda del widget de calendario', () => {
	let Widget: any;
	let view: VueWrapper | null = null;
	beforeAll(async () => {
		Widget = await loadComponent(dom.workdir(), 'src/components/widgets/CalendarWidget.vue', DOUBLES, 'CalendarWidget');
	}, 60_000);
	beforeEach(() => {
		widget.reset();
		sharedEvents.clear();
	});
	afterEach(() => {
		view?.unmount();
		view = null;
	});

	test('si la respuesta vieja llega después de la nueva, queda la nueva', async () => {
		view = mount(Widget, { attachTo: document.body });
		await settle();
		// Al montar: 0 = mes, 1 = agenda (el pedido viejo, todavía en vuelo).
		expect(widget.calls).toHaveLength(2);

		// Segundo pedido por el camino real: 2 = mes, 3 = agenda.
		sharedEvents.get(CALENDAR_CHANGED)?.();
		await settle();
		expect(widget.calls).toHaveLength(4);

		const empty: CalendarReply = { state: 'ready', truncated: false, entries: [] };
		widget.calls[0].resolve(empty);
		widget.calls[2].resolve(empty);
		widget.calls[3].resolve(lista('reunión de hoy'));
		await settle();
		widget.calls[1].resolve(lista('reunión de ayer'));
		await settle();

		const text = view.find('[data-calendar-agenda]').text();
		expect(text).toContain('reunión de hoy');
		expect(text).not.toContain('reunión de ayer');
	});
});
