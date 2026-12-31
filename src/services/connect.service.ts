import { invoke } from '@tauri-apps/api/core';
import type {
	ConnectApp,
	ConnectCamera,
	ConnectDevice,
	ConnectInputAccess,
	ConnectPairingRequest,
	ConnectPeer,
	ConnectRunningApp,
	ConnectSecondScreenState,
	ConnectWebcamState,
} from '@/interfaces/connect';
import { eventBus } from '@/tools/event.bus';

/**
 * The phones connected right now.
 *
 * Never rejects: an empty list covers both "no phone" and "the service is not
 * running", which look the same from the panel and neither deserves an error.
 */
export const listConnectDevices = (): Promise<ConnectDevice[]> =>
	invoke<ConnectDevice[]>('connect_list_devices');

/**
 * The apps installed on a phone.
 *
 * The first call for a device takes a few seconds — the phone walks its whole
 * package database — and the daemon caches it afterwards. Pass `refresh` to
 * make it look again; nothing tells us when an app is installed on the phone.
 */
export const listConnectApps = (serial: string, refresh = false): Promise<ConnectApp[]> =>
	invoke<ConnectApp[]>('connect_list_apps', { serial, refresh });

/**
 * Calls `handler` with a phone's serial each time the daemon finishes
 * extracting that phone's app icons in the background and emits `AppsUpdated`.
 * Returns `unsubscribe` and a `ready` promise that resolves once the native
 * listener is attached: a consumer that does an initial read and then relies on
 * the event should `await ready` before that read, so a signal emitted in the
 * gap between subscribing and attaching —the `listen()` is async— is not lost.
 *
 * The daemon now answers `connect_list_apps` at once with whatever icons are
 * already cached and extracts the rest off the critical path; when it is done it
 * emits this so the open menu can re-read the list — an instant cache hit — and
 * show the icons live instead of only on the next open.
 */
export const onConnectAppsUpdated = (
	handler: (serial: string) => void
): { unsubscribe: () => void; ready: Promise<void> } => ({
	unsubscribe: eventBus.subscribe<string>('connect-apps-updated', handler),
	ready: eventBus.whenReady('connect-apps-updated'),
});

/**
 * Whether an `AppsUpdated` signal for `updatedSerial` should refresh the menu:
 * only when that phone is the one the menu is currently showing. A signal for
 * another phone, or when none is selected — the menu is closed as far as apps
 * go — is a no-op, because the daemon has already cached the icons and the next
 * open of that phone will pick them up.
 */
export const appsUpdateMatchesOpenMenu = (selectedSerial: string, updatedSerial: string): boolean =>
	selectedSerial !== '' && selectedSerial === updatedSerial;

/** Opens an app in its own window. Resolves to the pid of its scrcpy process. */
export const launchConnectApp = (serial: string, pkg: string): Promise<number> =>
	invoke<number>('connect_launch_app', { serial, package: pkg });

export const stopConnectApp = (serial: string, pkg: string): Promise<boolean> =>
	invoke<boolean>('connect_stop_app', { serial, package: pkg });

export const listConnectRunning = (): Promise<ConnectRunningApp[]> =>
	invoke<ConnectRunningApp[]>('connect_list_running');

export const toggleConnectMenu = (): Promise<void> => invoke<void>('toggle_connect_menu');

/** The cameras a phone has. Cached by the daemon; `refresh` re-asks the phone. */
export const listConnectCameras = (serial: string, refresh = false): Promise<ConnectCamera[]> =>
	invoke<ConnectCamera[]>('connect_list_cameras', { serial, refresh });

/**
 * Starts writing a phone camera into the loopback device.
 *
 * Resolves to the device path other applications open. An empty `size` and a
 * zero `fps` let the phone choose.
 *
 * The control centre leaves `fps` to the phone but **passes a size**: left to
 * choose, the phone picks its sensor's maximum, which its own encoder cannot
 * configure. See `tamanioPorDefecto`. The full set of modes belongs in the
 * settings screen, where there is room for three selects.
 *
 * Rejects, unlike the listing calls: this runs because somebody pressed a
 * switch, and a switch that silently returns to off explains nothing.
 */
export const startConnectWebcam = (
	serial: string,
	cameraId: string,
	size = '',
	fps = 0
): Promise<string> => invoke<string>('connect_start_webcam', { serial, cameraId, size, fps });

/** Stops the stream. `false` means there was nothing streaming. */
export const stopConnectWebcam = (): Promise<boolean> => invoke<boolean>('connect_stop_webcam');

/**
 * What the bridge is doing, and whether it could run at all.
 *
 * Rejects rather than answering with an empty state: an empty `device` already
 * means "the v4l2loopback module is not loaded", and returning that for a call
 * that merely failed would send somebody to reboot over a bus timeout.
 */
export const connectWebcamState = (): Promise<ConnectWebcamState> =>
	invoke<ConnectWebcamState>('connect_webcam_state');

/**
 * The channel peers the service sees now.
 *
 * Never rejects: an empty list covers both "no peer" and "the service is not
 * running", the same as the device list.
 */
export const listConnectPeers = (): Promise<ConnectPeer[]> =>
	invoke<ConnectPeer[]>('connect_list_peers');

/**
 * Asks to pair with a discovered peer. Both screens then show the same code.
 * `false` means the peer's address was not known to try it.
 */
export const requestConnectPairing = (deviceId: string): Promise<boolean> =>
	invoke<boolean>('connect_request_pairing', { deviceId });

/**
 * Confirms or rejects the pending pairing request. `verification` is the code of
 * the request being answered: the backend retires only that one, so a newer
 * request that arrived from the same device during the call is kept.
 *
 * Rejects on failure, unlike the listing calls: a trust decision that silently
 * does nothing is the worst outcome.
 */
export const confirmConnectPairing = (
	deviceId: string,
	verification: string,
	accept: boolean
): Promise<boolean> =>
	invoke<boolean>('connect_confirm_pairing', { deviceId, verification, accept });

/**
 * The pairing request waiting to be confirmed, or `null`.
 *
 * The connect window asks for it on open: the window is created after the
 * signal that carries the verification code, so the live event alone would miss
 * a request made while the window was closed.
 */
export const pendingConnectPairing = (): Promise<ConnectPairingRequest | null> =>
	invoke<ConnectPairingRequest | null>('connect_pending_pairing');

/**
 * Whether this paired phone may control the keyboard and mouse.
 *
 * Rejects on failure: drawing a switch from a read that failed would state an
 * access nobody checked. The raw string is normalised by `parseInputAccess`.
 */
export const connectPeerInputAccess = (deviceId: string): Promise<ConnectInputAccess> =>
	invoke<ConnectInputAccess>('connect_peer_input_access', { deviceId });

/** Lets this paired phone control the keyboard and mouse. Rejects on failure. */
export const enableConnectInput = (deviceId: string): Promise<boolean> =>
	invoke<boolean>('connect_enable_input', { deviceId });

/** Takes that access away; it stays revoked until enabled again. Rejects on failure. */
export const revokeConnectInput = (deviceId: string): Promise<boolean> =>
	invoke<boolean>('connect_revoke_input', { deviceId });

/**
 * What the second-screen bridge is doing.
 *
 * Rejects rather than answering with an empty state: "no second screen" for a
 * call that merely failed would hide the button that cuts one that is live.
 */
export const secondScreenState = (): Promise<ConnectSecondScreenState> =>
	invoke<ConnectSecondScreenState>('connect_second_screen_state');

/** Cuts the second screen and tells the phone. `false` means there was none. */
export const stopSecondScreen = (): Promise<boolean> =>
	invoke<boolean>('connect_stop_second_screen');

/**
 * Starts a second screen on a paired phone. The phone is the usual initiator;
 * this lets the PC start one too. Rejects with the daemon's explanation.
 */
export const startSecondScreen = (
	deviceId: string,
	width: number,
	height: number,
	refreshMhz: number,
	density: number
): Promise<void> =>
	invoke<void>('connect_start_second_screen', {
		deviceId,
		width,
		height,
		refreshMhz,
		density,
	});

/**
 * Calls `handler` with the full state each time the daemon emits
 * `SecondScreenChanged` (started, cut, or died). Returns the unsubscribe function.
 */
export const onSecondScreenChanged = (
	handler: (state: ConnectSecondScreenState) => void
): (() => void) =>
	eventBus.subscribe<ConnectSecondScreenState>('connect-second-screen-changed', handler);
