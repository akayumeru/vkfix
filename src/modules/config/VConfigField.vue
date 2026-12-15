<template>
  <div
    class="v-config-field"
    :class="`v-config-field--${field.type}`"
    style="padding:16px 20px;border-radius:var(--n-border-radius,12px);background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06)"
    @click="handleContainerClick"
  >
    <div
      class="v-config-field__container"
      style="display:flex;align-items:center;justify-content:space-between;gap:20px"
      :style="(field.type === 'text' || field.type === 'select') ? {flexDirection: 'column', alignItems: 'stretch', gap: '12px'} : undefined"
    >
      <div
        class="v-config-field__info"
        style="flex:1;min-width:0;display:flex;flex-direction:column;gap:6px"
      >
        <div
          class="v-config-field__header-row"
          style="display:flex;align-items:center;gap:12px"
        >
          <span
            v-if="field.icon"
            class="v-config-field__icon"
            style="font-size:20px;display:flex;align-items:center;justify-content:center;width:24px;height:24px;flex-shrink:0"
          >
            {{ field.icon }}
          </span>
          <NText
            strong
            class="v-config-field__label"
            style="font-size:15px;line-height:1.3;color:var(--n-text-color)"
          >
            {{ field.label }}
          </NText>
        </div>

        <NText
          v-if="field.description"
          depth="3"
          class="v-config-field__description"
          style="padding-left:36px;font-size:13px;line-height:1.4;display:block"
        >
          {{ field.description }}
        </NText>
      </div>

      <div
        class="v-config-field__control"
        style="flex-shrink:0"
        :style="(field.type === 'text' || field.type === 'select') ? {width: '100%'} : undefined"
      >
        <NSwitch
          v-if="field.type === 'checkbox'"
          :id="field.key"
          :value="Boolean(localValue)"
          @update:value="updateValue"
        >
          <template #checked-icon>
            <NIcon><Icon16Done /></NIcon>
          </template>
        </NSwitch>

        <NInput
          v-else-if="field.type === 'text'"
          :id="field.key"
          :value="String(localValue)"
          :type="field.secret ? 'password' : 'text'"
          :show-password-on="field.secret ? 'click' : undefined"
          class="v-config-field__input"
          style="background:rgba(0,0,0,0.2)"
          :placeholder="String(getDefaultValue(field.key, field.type) || '')"
          @update:value="updateValue"
        />

        <NSelect
          v-else-if="field.type === 'select'"
          :id="field.key"
          :value="String(localValue)"
          :options="field.options || []"
          style="width:100%"
          @update:value="updateValue"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { NSwitch, NInput, NSelect, NIcon, NText } from 'naive-ui'
import { Icon16Done } from 'vue-vkontakte-icons'
import type { ConfigFieldInfo } from './configData'
import { getDefaultValue } from '../../GlobalConfig'

interface Props {
  field: ConfigFieldInfo
  value: boolean | string
}

const props = defineProps<Props>()

const emit = defineEmits<{
  update: [fieldKey: string, value: boolean | string]
}>()

/** Текстовое поле и select не должны показывать boolean из старого хранилища */
function normalize(value: boolean | string): boolean | string {
  if ((props.field.type === 'text' || props.field.type === 'select') && typeof value !== 'string') {
    return String(getDefaultValue(props.field.key, props.field.type) ?? '')
  }

  return value
}

const localValue = ref(normalize(props.value))

watch(
  () => props.value,
  (newValue) => {
    localValue.value = normalize(newValue)
  },
)

function updateValue(val: boolean | string) {
  const normalized = normalize(val)
  localValue.value = normalized
  emit('update', props.field.key, normalized)
}

function handleContainerClick(event: MouseEvent) {
  if (props.field.type !== 'checkbox') {
    return
  }

  const target = event.target as HTMLElement

  if (target.closest('.n-switch')) {
    return
  }

  updateValue(!localValue.value)
}
</script>

<style lang="scss" scoped>
.v-config-field {
  padding: 16px 20px;
  border-radius: var(--n-border-radius);
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.06);
  transition: all 0.25s ease;

  &:hover {
    background: rgba(255, 255, 255, 0.05);
    border-color: rgba(255, 255, 255, 0.1);
  }

  &__container {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 20px;
  }

  &__info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  &__header-row {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  &__icon {
    font-size: 20px;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    flex-shrink: 0;
  }

  &__label {
    font-size: 15px;
    line-height: 1.3;
    color: var(--n-text-color);
    word-break: break-word;
  }

  &__description {
    padding-left: 36px;
    font-size: 13px;
    line-height: 1.4;
    display: block;
  }

  &__control {
    flex-shrink: 0;
  }

  &__input {
    :deep(.n-input) {
      background: rgba(0, 0, 0, 0.2);
    }
  }

  &--text,
  &--select {
    .v-config-field__container {
      flex-direction: column;
      align-items: stretch;
      gap: 12px;
    }

    .v-config-field__control {
      width: 100%;
    }
  }

  &--checkbox {
    cursor: pointer;
  }
}
</style>
