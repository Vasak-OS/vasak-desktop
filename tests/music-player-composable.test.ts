/**
 * El composable `useMusicPlayer` de verdad, con sus `@/…` reales.
 *
 * `music-cover.test.ts` lo prueba a través de una copia con dobles; acá se
 * importa el archivo mismo para fijar los comandos que salen hacia el
 * reproductor, el estado optimista y el mapeo de eventos. Lo único doblado es
 * Tauri (`__TAURI_INTERNALS__`), que registra cada `invoke`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, nextTick } from 'vue';

type Call = { cmd: string; args: Record<string, unknown> };
let calls: Call[] = [];
let failing = new Set<string>();
const listeners = new Map<string, (event: unknown) => void>();
const callbacks = new Map<number, (event: unknown) => void>();
let nextId = 1;
let nowPlaying: Record<string, unknown> = {};

const G = globalThis as unknown as Record<string, unknown>;

beforeAll(() => {
	G.__TAURI_INTERNALS__ = {
		metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
		transformCallback: (cb: (event: unknown) => void) => {
			const id = nextId++;
			callbacks.set(id, cb);
			return id;
		},
		convertFileSrc: (path: string) => path,
		invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
			if (cmd === 'plugin:event|listen') {
				listeners.set(String(args.event), callbacks.get(args.handler as number) as never);
				return 1;
			}
			if (cmd.startsWith('music_')) calls.push({ cmd, args });
			if (failing.has(cmd)) throw new Error(`falla ${cmd}`);
			if (cmd === 'music_now_playing') return nowPlaying;
			if (cmd === 'music_players') return [{ bus: 'org.mpris.MediaPlayer2.vlc', identity: 'VLC' }];
			if (cmd === 'music_artwork') return new Uint8Array([1, 2, 3]).buffer;
			return '';
		},
	};
	G.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
});

afterAll(() => {
	delete G.__TAURI_INTERNALS__;
	delete G.__TAURI_EVENT_PLUGIN_INTERNALS__;
});

beforeEach(() => {
	calls = [];
	failing = new Set();
	nowPlaying = {};
});

async function mountPlayer() {
	const { useMusicPlayer } = await import('@/tools/composables/useMusicPlayer');
	let api!: ReturnType<typeof useMusicPlayer>;
	const wrapper = mount(
		defineComponent({
			setup() {
				api = useMusicPlayer();
				return () => h('div');
			},
		})
	);
	await flushPromises();
	return { api, wrapper };
}

const BUS = 'org.mpris.MediaPlayer2.vlc';
const sent = (cmd: string) => calls.filter((c) => c.cmd === cmd);

describe('los comandos del reproductor', () => {
	test('sin un reproductor con nombre de bus válido no se manda nada', async () => {
		const { api, wrapper } = await mountPlayer();
		await api.sendCommand('music_play_pause');
		api.musicInfo.value.player = 'cualquier-cosa';
		await api.sendCommand('music_play_pause');
		api.musicInfo.value.player = ':1';
		await api.sendCommand('music_play_pause');
		expect(sent('music_play_pause')).toHaveLength(0);
		wrapper.unmount();
	});

	test('un nombre único de D-Bus de 4 o más caracteres sí es válido', async () => {
		const { api, wrapper } = await mountPlayer();
		api.musicInfo.value.player = ':1.42';
		await api.sendCommand('music_stop');
		expect(sent('music_stop')).toEqual([{ cmd: 'music_stop', args: { player: ':1.42' } }]);
		wrapper.unmount();
	});

	test('play/pausa y stop llegan con el reproductor; prev/next/raise respetan sus capacidades', async () => {
		const { api, wrapper } = await mountPlayer();
		api.musicInfo.value.player = BUS;
		api.onPlayPause();
		api.onStop();
		api.onPrev();
		api.onNext();
		api.onRaise();
		await flushPromises();
		expect(calls.map((c) => c.cmd)).toEqual(['music_play_pause', 'music_stop']);

		Object.assign(api.musicInfo.value, { canGoPrevious: true, canGoNext: true, canRaise: true });
		api.onPrev();
		api.onNext();
		api.onRaise();
		await flushPromises();
		expect(calls.slice(2).map((c) => c.cmd)).toEqual([
			'music_previous_track',
			'music_next_track',
			'music_raise',
		]);
		expect(calls.every((c) => c.args.player === BUS)).toBe(true);
		wrapper.unmount();
	});

	test('un comando que falla no revienta al que llama', async () => {
		const { api, wrapper } = await mountPlayer();
		api.musicInfo.value.player = BUS;
		failing.add('music_play_pause');
		await expect(api.sendCommand('music_play_pause')).resolves.toBeUndefined();
		wrapper.unmount();
	});
});

describe('el estado se adelanta sin esperar al reproductor', () => {
	test('seek: sólo si se puede y hay duración; adelanta la posición y manda microsegundos', async () => {
		const { api, wrapper } = await mountPlayer();
		Object.assign(api.musicInfo.value, { player: BUS, length: 200_000_000 });
		api.onSeek(0.5);
		expect(sent('music_set_position')).toHaveLength(0);

		api.musicInfo.value.canSeek = true;
		api.onSeek(0.5);
		await flushPromises();
		expect(api.musicInfo.value.position).toBe(100_000_000);
		expect(sent('music_set_position')[0].args).toEqual({ player: BUS, position: 100_000_000 });
		expect(api.progress.value).toBeCloseTo(0.5, 1);

		api.musicInfo.value.length = 0;
		api.onSeek(0.9);
		expect(sent('music_set_position')).toHaveLength(1);
		wrapper.unmount();
	});

	test('volumen: nulo no se toca; con valor se adelanta y se manda', async () => {
		const { api, wrapper } = await mountPlayer();
		api.musicInfo.value.player = BUS;
		api.onVolume(0.3);
		expect(sent('music_set_volume')).toHaveLength(0);

		api.musicInfo.value.volume = 1;
		api.onVolume(0.3);
		await flushPromises();
		expect(api.musicInfo.value.volume).toBe(0.3);
		expect(sent('music_set_volume')[0].args).toEqual({ player: BUS, volume: 0.3 });
		wrapper.unmount();
	});

	test('shuffle: se invierte lo que había', async () => {
		const { api, wrapper } = await mountPlayer();
		api.musicInfo.value.player = BUS;
		api.onShuffle();
		expect(sent('music_set_shuffle')).toHaveLength(0);

		api.musicInfo.value.shuffle = false;
		api.onShuffle();
		await flushPromises();
		expect(api.musicInfo.value.shuffle).toBe(true);
		expect(sent('music_set_shuffle')[0].args).toEqual({ player: BUS, shuffle: true });
		wrapper.unmount();
	});

	test('loop: recorre None, Playlist, Track', async () => {
		const { api, wrapper } = await mountPlayer();
		api.musicInfo.value.player = BUS;
		api.onLoop();
		expect(sent('music_set_loop')).toHaveLength(0);

		api.musicInfo.value.loopStatus = 'None';
		api.onLoop();
		api.onLoop();
		api.onLoop();
		await flushPromises();
		expect(sent('music_set_loop').map((c) => c.args.status)).toEqual(['Playlist', 'Track', 'None']);
		wrapper.unmount();
	});
});

describe('el estado que llega de afuera', () => {
	test('isPlaying ignora mayúsculas del estado', async () => {
		const { api, wrapper } = await mountPlayer();
		expect(api.isPlaying.value).toBe(false);
		api.musicInfo.value.status = 'PLAYING';
		expect(api.isPlaying.value).toBe(true);
		api.musicInfo.value.status = 'Paused';
		expect(api.isPlaying.value).toBe(false);
		wrapper.unmount();
	});

	test('el estado inicial se pide al arrancar y se mezcla sobre el vacío', async () => {
		nowPlaying = { title: 'Pista', player: BUS };
		const { api, wrapper } = await mountPlayer();
		await api.initMusicInfo();
		expect(api.musicInfo.value.title).toBe('Pista');
		expect(api.musicInfo.value.canSeek).toBe(false);
		wrapper.unmount();
	});

	test('si el estado inicial falla, queda el vacío', async () => {
		failing.add('music_now_playing');
		const { api, wrapper } = await mountPlayer();
		await api.initMusicInfo();
		expect(api.musicInfo.value.title).toBe('');
		wrapper.unmount();
	});

	test('el evento music-playing-update actualiza sólo lo que trae', async () => {
		const { api, wrapper } = await mountPlayer();
		api.musicInfo.value.artist = 'Quien sea';
		listeners.get('music-playing-update')?.({ payload: { title: 'Nueva' } });
		await nextTick();
		expect(api.musicInfo.value.title).toBe('Nueva');
		expect(api.musicInfo.value.artist).toBe('Quien sea');
		wrapper.unmount();
	});

	test('la lista de reproductores se carga y elegir uno la recarga', async () => {
		const { api, wrapper } = await mountPlayer();
		await api.loadPlayers();
		expect(api.players.value).toHaveLength(1);
		calls = [];
		await api.selectPlayer(BUS);
		expect(calls.map((c) => c.cmd)).toEqual(['music_select_player', 'music_players']);
		expect(calls[0].args).toEqual({ player: BUS });
		wrapper.unmount();
	});

	test('si listar o elegir falla, no revienta y la lista queda como estaba', async () => {
		const { api, wrapper } = await mountPlayer();
		failing.add('music_players');
		await api.loadPlayers();
		expect(api.players.value).toEqual([]);
		failing.clear();
		failing.add('music_select_player');
		await expect(api.selectPlayer(BUS)).resolves.toBeUndefined();
		expect(sent('music_players')).toHaveLength(1);
		wrapper.unmount();
	});

	test('la carátula local que no se puede leer cae al respaldo', async () => {
		const { api, wrapper } = await mountPlayer();
		failing.add('music_artwork');
		api.musicInfo.value.artUrl = 'file:///tmp/x.png';
		await nextTick();
		await flushPromises();
		expect(api.hasCover.value).toBe(false);
		expect(sent('music_artwork')).toHaveLength(1);
		wrapper.unmount();
	});

	test('initIcons no pisa una carátula ya puesta', async () => {
		const { api, wrapper } = await mountPlayer();
		api.musicInfo.value.artUrl = 'https://example.com/c.png';
		await nextTick();
		await api.initIcons();
		expect(api.imgSrc.value).toBe('https://example.com/c.png');
		wrapper.unmount();
	});
});
