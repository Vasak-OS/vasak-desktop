<script lang="ts" setup>
/** biome-ignore-all lint/correctness/noUnusedImports: <Use in template> */
/** biome-ignore-all lint/correctness/noUnusedVariables: <Use in template> */

import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import { TrayIconButton } from '@vasakgroup/vue-libvasak';
import { ref } from 'vue';
import { useSharedEvent } from '@/tools/event.bus';

const { t } = useI18n();

const capsLockOn = ref(false);

useSharedEvent<{ active: boolean }>('caps-lock-changed', (payload) => {
	capsLockOn.value = payload.active;
});
</script>

<template>
  <TrayIconButton
    v-if="capsLockOn"
    name="capslock-enabled-symbolic"
    :tooltip="t('components.TrayIconCapsLock.capsLock')"
    :alt="t('components.TrayIconCapsLock.capsLock')"
    :interactive="false"
  />
</template>
