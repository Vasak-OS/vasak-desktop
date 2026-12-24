<script setup lang="ts">
/**
 * The incoming-pairing prompt shown in the connect window.
 *
 * A channel peer asked to pair; `verification` is the short code both screens
 * show. The person pairs only when it matches the phone's — a security check,
 * so the code is the loudest thing here and the two answers are a plain
 * Confirm/Reject, never a single dismiss.
 */
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import { ActionButton, ThemeIcon } from '@vasakgroup/vue-libvasak';

defineProps<{ name: string; verification: string }>();
const emit = defineEmits<{ confirm: []; reject: [] }>();

const { t } = useI18n();
</script>

<template>
  <section class="flex flex-col gap-3 rounded-corner-m border border-ui-line bg-ui-surface p-4 text-tx-main">
    <header class="flex min-w-0 items-center gap-3">
      <ThemeIcon name="smartphone" :size="28" />
      <div class="min-w-0 flex-1">
        <p class="font-semibold">{{ t('views.connect.pairingTitle') }}</p>
        <p class="truncate text-label-xs text-tx-muted">{{ name }}</p>
      </div>
    </header>

    <p class="text-center font-mono text-2xl font-semibold tracking-[0.3em] text-tx-main">
      {{ verification }}
    </p>

    <p class="text-label-xs text-tx-muted">{{ t('views.connect.pairingBody') }}</p>

    <div class="flex gap-2">
      <ActionButton
        class="flex-1"
        :label="t('views.connect.pairingReject')"
        variant="secondary"
        @click="emit('reject')"
      />
      <ActionButton
        class="flex-1"
        :label="t('views.connect.pairingConfirm')"
        variant="primary"
        @click="emit('confirm')"
      />
    </div>
  </section>
</template>
