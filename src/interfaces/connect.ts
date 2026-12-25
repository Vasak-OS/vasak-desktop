/**
 * The Android device service (`vasak-connect`).
 *
 * Mirrors the D-Bus contract published by that daemon. The service is the
 * source of truth; this only describes what arrives.
 */

/** How the daemon is reaching a phone. */
export type ConnectTransport = 'usb' | 'tcp';

/**
 * `unauthorized` is the one worth handling on its own: the cable is in but
 * nobody has tapped "Allow USB debugging" yet. It is neither an error nor a
 * working device, and treating it as either leaves the person staring at a
 * menu that never fills.
 */
export type ConnectDeviceState = 'ready' | 'unauthorized' | 'connecting' | 'offline';

export interface ConnectDevice {
	serial: string;
	model: string;
	transport: ConnectTransport;
	state: ConnectDeviceState;
	trusted: boolean;
	address: string;
}

export interface ConnectApp {
	package: string;
	label: string;
	/** Shipped with Android. Hidden from the list unless asked for. */
	system: boolean;
	/** Path to an icon, or empty — the daemon does not extract them yet. */
	icon: string;
}

export interface ConnectRunningApp {
	serial: string;
	package: string;
	label: string;
	pid: number;
}

/**
 * Which way a camera points.
 *
 * The only thing that tells a person which camera they are picking: an id of
 * `0` or `2` means nothing to anybody. `external` also covers a word the
 * daemon did not recognise, so the camera is still listed — just without a
 * promise about where it points.
 */
export type ConnectCameraFacing = 'back' | 'front' | 'external';

export interface ConnectCamera {
	/** scrcpy's camera id. Opaque, and only unique within one phone. */
	id: string;
	facing: ConnectCameraFacing;
	/** Capture sizes the sensor accepts, largest first, as `1280x720`. */
	sizes: string[];
	fps: number[];
}

/** What the webcam bridge is doing. */
export interface ConnectWebcamState {
	active: boolean;
	/**
	 * The device other applications open, e.g. `/dev/video42`.
	 *
	 * Empty means the v4l2loopback module is not loaded — reported outside
	 * `active` because it is the one failure a person can fix, and they have to
	 * see it before pressing anything.
	 */
	device: string;
	/** Which phone is feeding it. Empty unless `active`. */
	serial: string;
	/** Empty unless `active`. */
	camera_id: string;
	/** Empty unless `active`. */
	size: string;
}

/** A channel peer the service can see: discovered by mDNS, connected, or paired. */
export interface ConnectPeer {
	device_id: string;
	name: string;
	/** `phone`, `desktop`, … — the peer's own category. */
	kind: string;
	fingerprint: string;
	paired: boolean;
	connected: boolean;
}

/**
 * A pairing request waiting to be confirmed.
 *
 * `verification` is the short code both screens show; pair only when it matches
 * the one on the phone. It arrives on the `connect-pairing-requested` event, and
 * `pendingConnectPairing` returns it when the connect window opens.
 */
export interface ConnectPairingRequest {
	device_id: string;
	name: string;
	verification: string;
}

/**
 * Whether a paired phone may drive the keyboard and mouse of this machine.
 *
 * `unset` means nobody decided yet (the daemon also answers it for a peer it
 * does not know); `revoked` is a decision that sticks until it is enabled again.
 */
export type ConnectInputAccess = 'unset' | 'granted' | 'revoked';

/** What the second-screen bridge is doing. Mirrors `(bssuu)`. */
export interface ConnectSecondScreenState {
	active: boolean;
	/** The phone acting as the screen. Empty unless `active`. */
	device_id: string;
	/** The virtual output created for it. Empty unless `active`. */
	output: string;
	/** Zero unless `active`. */
	width: number;
	/** Zero unless `active`. */
	height: number;
}
