<script lang="ts" setup>
/** biome-ignore-all lint/correctness/noUnusedImports: <Use in template> */
/** biome-ignore-all lint/correctness/noUnusedVariables: <Use in template> */

import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import { TrayIconButton } from '@vasakgroup/vue-libvasak';
import { ref } from 'vue';
import { useSharedEvent } from '@/tools/event.bus';

const { t } = useI18n();

const micMuted = ref(false);

useSharedEvent<{ active: boolean }>('mic-mute-changed', (payload) => {
	micMuted.value = payload.active;
});
</script>

<template>
  <TrayIconButton
    v-if="micMuted"
    name="microphone-sensitivity-muted"
    :tooltip="t('components.TrayIconMicrophone.muted')"
    :alt="t('components.TrayIconMicrophone.muted')"
    :interactive="false"
  />
</template>
