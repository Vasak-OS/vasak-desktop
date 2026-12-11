/**
 * Los `@/…` de `NetworkWiFiCard` para montarla en las pruebas. El servicio de
 * red es un doble que maneja la prueba: `wifi.saved` son los perfiles
 * guardados y `wifi.activateFails` hace que activar el perfil lance.
 */
export const wifi = {
	saved: [] as Array<{ ssid: string; uuid?: string; security_type: string }>,
	activateFails: false,
	activateCalls: 0,
	reset() {
		this.saved = [];
		this.activateFails = false;
		this.activateCalls = 0;
	},
};

export const getSavedWifiNetworks = async () => wifi.saved.map((n) => ({ ...n }));
export const activateSavedWifi = async () => {
	wifi.activateCalls++;
	if (wifi.activateFails) throw new Error('no se pudo activar');
};
export const connectToWifi = async () => {};
export const deleteWifiConnection = async () => {};
