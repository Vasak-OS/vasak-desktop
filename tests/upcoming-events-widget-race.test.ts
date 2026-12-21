/**
 * La lista del widget de próximos eventos no se pisa con respuestas viejas.
 *
 * Si el aviso del sincronizador lanza un segundo pedido con uno anterior
 * todavía en vuelo y el viejo contesta último, la lista no puede quedar con lo
 * viejo. Se monta el widget de verdad con el servicio doblado.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import type { CalendarOccurrence, CalendarReply } from '../src/services/calendar.service';
import { loadComponent, useDom } from './support/mount-sfc';
import { CALENDAR_CHANGED, sharedEvents, widget } from './support/upcoming-events-doubles';

const DOUBLES = join(import.meta.dir, 'support', 'upcoming-events-doubles.ts');
const dom = useDom();

const settle = async () => {
	for (let i = 0; i < 8; i++) {
		await nextTick();
		await Promise.resolve();
	}
};

const evento = (title: string, hour = 12): CalendarOccurrence => ({
	event_id: title,
	occurrence_id: title,
	calendar_id: 'c',
	title,
	start: new Date(2026, 11, 23, hour).toISOString(),
	end: new Date(2026, 11, 23, hour + 1).toISOString(),
	all_day: false,
	floating: false,
	color: null,
	calendar: 'Trabajo',
});

const lista = (...titles: string[]): CalendarReply => ({
	state: 'ready',
	truncated: false,
	entries: titles.map((t, i) => evento(t, 9 + i)),
});

describe('la lista del widget de próximos eventos', () => {
	let Widget: any;
	let view: VueWrapper | null = null;
	beforeAll(async () => {
		Widget = await loadComponent(
			dom.workdir(),
			'src/components/widgets/UpcomingEventsWidget.vue',
			DOUBLES,
			'UpcomingEventsWidget'
		);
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
		expect(widget.calls).toHaveLength(1);

		sharedEvents.get(CALENDAR_CHANGED)?.();
		await settle();
		expect(widget.calls).toHaveLength(2);

		widget.calls[1].resolve(lista('reunión nueva'));
		await settle();
		widget.calls[0].resolve(lista('reunión vieja'));
		await settle();

		const text = view.find('[data-upcoming-list]').text();
		expect(text).toContain('reunión nueva');
		expect(text).not.toContain('reunión vieja');
	});

	test('pide la ventana que arranca ahora y llega a una semana', async () => {
		view = mount(Widget, { attachTo: document.body });
		await settle();

		const { from, to } = widget.calls[0];
		const dias = (new Date(to).getTime() - new Date(from).getTime()) / 86_400_000;
		expect(Math.round(dias)).toBe(7);
	});

	test('los eventos salen en orden con su calendario de origen', async () => {
		view = mount(Widget, { attachTo: document.body });
		await settle();
		widget.calls[0].resolve({
			state: 'ready',
			truncated: false,
			entries: [evento('segundo', 15), evento('primero', 9)],
		});
		await settle();

		const text = view.find('[data-upcoming-list]').text();
		expect(text.indexOf('primero')).toBeLessThan(text.indexOf('segundo'));
		expect(text).toContain('Trabajo');
	});

	test('sin eventos por venir dice que no hay', async () => {
		view = mount(Widget, { attachTo: document.body });
		await settle();
		widget.calls[0].resolve(lista());
		await settle();

		expect(view.find('[data-upcoming-empty]').exists()).toBe(true);
		expect(view.find('[data-upcoming-unavailable]').exists()).toBe(false);
	});

	test('sin permiso lo dice y no inventa una lista vacía', async () => {
		view = mount(Widget, { attachTo: document.body });
		await settle();
		widget.calls[0].resolve({ state: 'denied' });
		await settle();

		expect(view.find('[data-upcoming-unavailable]').exists()).toBe(true);
		expect(view.find('[data-upcoming-empty]').exists()).toBe(false);
	});

	test('mientras no llega la respuesta no muestra ningún cartel', async () => {
		view = mount(Widget, { attachTo: document.body });
		await settle();

		expect(view.find('[data-upcoming-unavailable]').exists()).toBe(false);
		expect(view.find('[data-upcoming-empty]').exists()).toBe(false);
	});
});
