/**
 * La etiqueta de una hora del arco como la ve quien usa el sistema.
 *
 * `HourlyForecast` (vue-libvasak ≥ 2.26) formatea cada hora en la zona del lugar
 * con `Intl.DateTimeFormat` y un identificador de desfase «±HH:MM»; la librería no
 * exporta ese helper, así que las pruebas reproducen la misma cuenta para afirmar
 * la etiqueta sin montar el `.vue`.
 */
export function hourLabel(time: Date, utcOffsetSeconds: number): string {
	const minutes = Math.round(Math.abs(utcOffsetSeconds) / 60);
	const sign = utcOffsetSeconds < 0 ? '-' : '+';
	const timeZone = `${sign}${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
	return new Intl.DateTimeFormat('en-GB', {
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
		timeZone,
	}).format(time);
}
