/**
 * Los `@/…` del applet de red para montarlo en las pruebas. El servicio de red
 * y el bus de eventos son dobles que maneja la prueba: `network.listCalls`
 * cuenta cuántas veces se pidió la lista y `network.fire()` dispara el
 * `network-changed` como lo haría el plugin. La tarjeta es un doble mínimo que
 * cuenta sus montajes y desmontajes: es lo que representa al diálogo de
 * contraseña, que vive adentro de cada `NetworkWiFiCard` y se pierde si la
 * tarjeta se desmonta.
 */
import { defineComponent, h, onMounted, onUnmounted } from 'vue';

export const network = {
	networks: [] as Array<{ ssid: string }>,
	listCalls: 0,
	handlers: new Map<string, () => unknown>(),
	mounted: 0,
	unmounted: 0,
	reset() {
		this.networks = [];
		this.listCalls = 0;
		this.handlers.clear();
		this.mounted = 0;
		this.unmounted = 0;
	},
	async fire(event: string) {
		await this.handlers.get(event)?.();
	},
};

export default defineComponent({
	props: { ssid: { type: String, default: '' } },
	setup(props) {
		onMounted(() => {
			network.mounted++;
		});
		onUnmounted(() => {
			network.unmounted++;
		});
		return () => h('div', { 'data-network-card': props.ssid }, props.ssid);
	},
});

export const isWirelessAvailable = async () => true;
export const getWirelessEnabled = async () => true;
export const setWirelessEnabled = async () => {};
export const getCurrentNetworkState = async () => null;
export const getNetworkStats = async () => null;
export const getVpnStatus = async () => null;
export const dismissApplet = async () => {};
export const listWifiNetworks = async () => {
	network.listCalls++;
	return network.networks.map((n) => ({ ...n }));
};
export const useSharedEvent = (event: string, handler: () => unknown) => {
	network.handlers.set(event, handler);
};
export const logError = () => {};
