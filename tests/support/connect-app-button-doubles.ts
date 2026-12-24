/**
 * Los `@/…` de `ConnectAppButton.vue` para montarlo en las pruebas. Todo es de
 * verdad —el mapa de iconos y `processImageUrl`—: lo único que se dobla es
 * `convertFileSrc`, desde `__TAURI_INTERNALS__` en la prueba.
 */
export { initialFor, themeIconFor } from '../../src/tools/androidIcon';
export { processImageUrl } from '../../src/utils/image';
