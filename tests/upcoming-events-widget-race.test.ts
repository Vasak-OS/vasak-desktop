/**
 * La lista del widget de próximos eventos no se pisa con respuestas viejas.
 *
 * Si el aviso del sincronizador lanza un segundo pedido con uno anterior
 * todavía en vuelo y el viejo contesta último, la lista no puede quedar con lo
 * viejo. Se monta el widget de verdad con el servicio doblado.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from 'bun:test';
import { join } from 'node:path';
import { mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import type { CalendarOccurrence, CalendarReply } from '../src/services/calendar.service';
import { loadComponent, useDom } from './support/mount-sfc';
import { CALENDAR_CHANGED, gate, sharedEvents, widget } from './support/upcoming-events-doubles';

const DOUBLES = join(import.meta.dir, 'support', 'upcoming-events-doubles.ts');
const dom = useDom();

const settle = async () => {
	for (let i = 0; i < 8; i++) {
		await nextTick();
		await Promise.resolve();
	}
};

const HOUR = 3_600_000;
/** Fechas relativas al reloj real: el widget descarta lo que ya terminó. */
const evento = (title: string, hours = 3, duration = 1): CalendarOccurrence => ({
	event_id: title,
	occurrence_id: title,
	calendar_id: 'c',
	title,
	start: new Date(Date.now() + hours * HOUR).toISOString(),
	end: new Date(Date.now() + (hours + duration) * HOUR).toISOString(),
	all_day: false,
	floating: false,
	color: null,
	calendar: 'Trabajo',
});

const lista = (...titles: string[]): CalendarReply => ({
	state: 'ready',
	truncated: false,
	entries: titles.map((t, i) => evento(t, 3 + i)),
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
		gate.reset();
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
			entries: [evento('segundo', 10), evento('primero', 3)],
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

	test('un evento que ya terminó no aparece, uno en curso sí', async () => {
		view = mount(Widget, { attachTo: document.body });
		await settle();
		widget.calls[0].resolve({
			state: 'ready',
			truncated: false,
			entries: [evento('terminado', -5), evento('en curso', -1, 3), evento('futuro', 2)],
		});
		await settle();

		const text = view.find('[data-upcoming-list]').text();
		expect(text).not.toContain('terminado');
		expect(text).toContain('en curso');
		expect(text).toContain('futuro');
	});

	test('el timer repone el borde superior de la ventana con la hora nueva', async () => {
		jest.useFakeTimers();
		try {
			view = mount(Widget, { attachTo: document.body });
			await settle();
			expect(widget.calls).toHaveLength(1);
			const from0 = widget.calls[0].from;
			widget.calls[0].resolve(lista('reunión'));
			await settle();

			jest.advanceTimersByTime(60_000);
			await settle();

			expect(widget.calls.length).toBeGreaterThan(1);
			const { from, to } = widget.calls[widget.calls.length - 1];
			const corrido = new Date(from).getTime() - new Date(from0).getTime();
			expect(Math.abs(corrido - 60_000)).toBeLessThan(5_000);
			// Siete días de calendario locales, no 168 h: con un cambio de hora (DST)
			// de por medio el intervalo real es de 167 o 169 h.
			const esperado = new Date(from);
			esperado.setDate(esperado.getDate() + 7);
			expect(new Date(to).getTime()).toBe(esperado.getTime());
		} finally {
			jest.useRealTimers();
		}
	});

	test('el timer no arranca antes de que el listener esté listo', async () => {
		jest.useFakeTimers();
		try {
			gate.hold = true;
			view = mount(Widget, { attachTo: document.body });
			await settle();

			jest.advanceTimersByTime(60_000);
			await settle();
			expect(widget.calls).toHaveLength(0);

			gate.release();
			await settle();
			expect(widget.calls).toHaveLength(1);
		} finally {
			jest.useRealTimers();
		}
	});

	test('el timer no pide de nuevo mientras hay un pedido en vuelo', async () => {
		jest.useFakeTimers();
		try {
			view = mount(Widget, { attachTo: document.body });
			await settle();
			expect(widget.calls).toHaveLength(1);

			// El pedido inicial sigue sin contestar: el tick no arranca otro encima.
			jest.advanceTimersByTime(60_000);
			await settle();
			expect(widget.calls).toHaveLength(1);

			// Contestado, el siguiente tick sí repone la ventana.
			widget.calls[0].resolve(lista('reunión'));
			await settle();
			jest.advanceTimersByTime(60_000);
			await settle();
			expect(widget.calls).toHaveLength(2);
		} finally {
			jest.useRealTimers();
		}
	});

	test('el primer pedido espera a que el listener esté enganchado', async () => {
		gate.hold = true;
		view = mount(Widget, { attachTo: document.body });
		await settle();
		expect(widget.calls).toHaveLength(0);

		gate.release();
		await settle();
		expect(widget.calls).toHaveLength(1);
	});

	test('si se desmonta antes de que el listener esté listo, no pide nada', async () => {
		gate.hold = true;
		view = mount(Widget, { attachTo: document.body });
		await settle();

		view.unmount();
		view = null;
		gate.release();
		await settle();

		expect(widget.calls).toHaveLength(0);
	});
});
