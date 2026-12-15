<template>
  <NConfigProvider
    :theme="theme"
    :theme-overrides="themeOverrides"
  >
    <NModal
      v-model:show="isOpen"
      preset="card"
      class="v-config-popup"
      style="width: 90vw; max-width: 860px;"
      :bordered="false"
      size="huge"
      content-style="padding: 0;"
      header-style="padding: 20px 32px; border-bottom: 1px solid rgba(255, 255, 255, 0.06);"
      footer-style="padding: 20px 32px; border-top: 1px solid rgba(255, 255, 255, 0.06);"
      aria-modal="true"
    >
      <template #header>
        <NSpace align="center" :size="16">
          <NIcon size="28" color="var(--n-primary-color)">
            <Icon28SettingsOutline />
          </NIcon>
          <NText strong style="font-size: 22px; letter-spacing: -0.02em;">
            {{ title }}
          </NText>
        </NSpace>
      </template>

      <NLayout has-sider class="v-config-popup__layout" style="height:65vh;max-height:560px">
        <NLayoutSider
          bordered
          width="240"
          class="v-config-popup__sider"
        >
          <NScrollbar>
            <NMenu
              v-model:value="activeSection"
              :options="menuOptions"
              class="v-config-popup__menu"
              style="padding:12px 0"
            />
          </NScrollbar>
        </NLayoutSider>

        <NLayoutContent>
          <NScrollbar style="height: 100%;" content-style="padding: 24px 32px;">
            <transition name="fade-slide" mode="out-in">
              <div :key="activeSection">
                <NSpace v-if="currentSection" vertical :size="24">
                  <NText strong depth="1" style="font-size: 20px;">
                    {{ currentSection.title }}
                  </NText>

                  <template v-if="currentSection.groups?.length">
                    <div
                      v-for="(group, groupIndex) in currentGroups"
                      :key="group.id"
                      class="v-config-popup__group"
                      style="display:flex;flex-direction:column;gap:12px"
                      :style="groupIndex > 0 ? {borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '18px', marginTop: '2px'} : undefined"
                    >
                      <NText
                        strong
                        depth="2"
                        class="v-config-popup__group-title"
                        style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;opacity:0.65;font-weight:600"
                      >
                        {{ group.title }}
                      </NText>
                      <NSpace vertical :size="16">
                        <VConfigField
                          v-for="field in group.fields"
                          :key="field.key"
                          :field="field"
                          :value="getFieldValue(field.key)"
                          @update="handleUpdate"
                        />
                      </NSpace>
                    </div>
                  </template>
                  <NSpace v-else vertical :size="16">
                    <VConfigField
                      v-for="field in currentFields"
                      :key="field.key"
                      :field="field"
                      :value="getFieldValue(field.key)"
                      @update="handleUpdate"
                    />
                  </NSpace>
                </NSpace>
              </div>
            </transition>
          </NScrollbar>
        </NLayoutContent>
      </NLayout>

      <template #footer>
        <div
          class="v-config-popup__footer"
          style="display:flex;align-items:center;justify-content:space-between;width:100%;gap:16px"
        >
          <NButton
            secondary
            strong
            size="large"
            @click="resetDefaults"
          >
            <template #icon>
              <NIcon><Icon24Replay /></NIcon>
            </template>
            Сбросить
          </NButton>

          <NButton
            type="primary"
            strong
            size="large"
            class="v-config-popup__save-btn"
            @click="saveAndClose"
          >
            <template #icon>
              <NIcon><Icon24DoneOutline /></NIcon>
            </template>
            Сохранить и применить
          </NButton>
        </div>
      </template>
    </NModal>
  </NConfigProvider>
</template>

<script setup lang="ts">
import { ref, watch, computed, h } from 'vue'
import { useMagicKeys } from '@vueuse/core'
import {
  NConfigProvider,
  NModal,
  NLayout,
  NLayoutSider,
  NLayoutContent,
  NMenu,
  NButton,
  NIcon,
  NSpace,
  NText,
  NScrollbar,
  darkTheme,
  useOsTheme,
} from 'naive-ui'
import type { GlobalThemeOverrides } from 'naive-ui'
import {
  Icon28SettingsOutline,
  Icon24Replay,
  Icon24DoneOutline,
} from 'vue-vkontakte-icons'
import VConfigField from './VConfigField.vue'
import { changedConfigValues, configSections, configFieldsMeta, getConfigValue, getSectionFields, setConfigValue } from './configData'
import type { ConfigFieldInfo } from './configData'
import { GlobalConfig, getDefaultValue } from '../../GlobalConfig'

const osTheme = useOsTheme()

const theme = computed(() => {
  return osTheme.value === 'dark' ? darkTheme : null
})

const themeOverrides = computed<GlobalThemeOverrides>(() => {
  const isDark = osTheme.value === 'dark'
  
  return {
    common: {
      primaryColor: '#42d392',
      primaryColorHover: '#5ee4a8',
      primaryColorPressed: '#35a072',
      primaryColorSuppl: 'rgba(66, 211, 146, 0.15)',
      borderRadius: '14px',
    },
    Modal: {
      color: isDark ? '#18181c' : '#fff',
      borderRadius: '20px',
      boxShadow: '0 25px 60px -12px rgba(0, 0, 0, 0.8)',
      headerPadding: '20px 28px',
      footerPadding: '20px 28px',
      textColor: isDark ? '#fff' : '#000',
    },
    Card: {
      borderColor: 'rgba(255, 255, 255, 0.08)',
      footerBackground: 'transparent',
      headerBackground: 'transparent',
    },
    Menu: {
      itemBorderRadius: '12px',
      itemHeight: '48px',
      itemColorActive: 'rgba(66, 211, 146, 0.12)',
      itemTextColorActive: '#74eeb3',
      itemTextColorHover: isDark ? '#fff' : '#000',
      itemIconColorActive: '#74eeb3',
      itemMargin: '4px 12px',
    },
    Button: {
      borderRadiusMedium: '14px',
      borderRadiusLarge: '14px',
      fontWeightStrong: '700',
    },
    Layout: {
      siderColor: 'rgba(255, 255, 255, 0.015)',
      color: 'transparent',
    },
  }
})

const sections = configSections
const title = 'Настройки VK Fix'

const activeSection = ref<string>('general')
const { Escape } = useMagicKeys()
const isOpen = ref(false)
const fieldValues = ref<Record<string, boolean | string>>({})
/** Значения на момент открытия: сохраняем только изменённое */
const initialValues = ref<Record<string, boolean | string>>({})

const menuOptions = computed(() => {
  return sections.map((section) => {
    return {
      label: section.title,
      key: section.id,
      icon: () => {
        return h(NIcon, null, {
          default: () => {
            return h(section.icon || Icon28SettingsOutline)
          },
        })
      },
    }
  })
})

const currentSection = computed(() => {
  return sections.find((s) => {
    return s.id === activeSection.value
  })
})

const currentFields = computed<ConfigFieldInfo[]>(() => getSectionFields(activeSection.value))

const currentGroups = computed(() => {
  return currentSection.value?.groups?.map((group) => ({
    id: group.id,
    title: group.title,
    fields: group.fieldKeys
      .map((key) => configFieldsMeta[key])
      .filter((field): field is ConfigFieldInfo => Boolean(field)),
  })) ?? []
})

watch(
  () => isOpen.value,
  (visible) => {
    if (visible) {
      for (const section of sections) {
        for (const key of section.fieldKeys) {
          fieldValues.value[key] = getConfigValue(key)
        }
      }
      // Снимок для сохранения только изменённого: Esc без сохранения ничего не оставит
      initialValues.value = {...fieldValues.value}
    }
  },
  { immediate: true },
)

watch(Escape, (pressed) => {
  if (pressed && isOpen.value) {
    close()
  }
})

defineExpose({
  open,
  close,
})

function open() {
  isOpen.value = true
}

function close() {
  isOpen.value = false
}

function getFieldValue(key: string): boolean | string {
  return fieldValues.value[key] ?? getConfigValue(key)
}

function handleUpdate(fieldKey: string, value: boolean | string) {
  fieldValues.value[fieldKey] = value
}

function resetDefaults() {
  for (const section of sections) {
    for (const key of section.fieldKeys) {
      const meta = configFieldsMeta[key]

      if (meta) {
        fieldValues.value[key] = getDefaultValue(key, meta.type)
      }
    }
  }
}

function saveAndClose() {
  for (const [key, value] of changedConfigValues(initialValues.value, fieldValues.value)) {
    setConfigValue(key, value)
  }

  // сохранение и перезагрузка страницы - в одном месте, без дублирования
  GlobalConfig.Config.save()
}
</script>

<style lang="scss">
.v-config-popup {
  &__layout {
    height: 65vh;
    max-height: 560px;
  }

  &__menu {
    padding: 12px 0;

    :deep(.n-menu-item-content) {
      &::before {
        display: none !important;
      }
    }
  }

  &__group {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  &__group-title {
    font-size: 15px;
  }

  &__footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    gap: 16px;
  }

  &__save-btn {
    background: linear-gradient(135deg, #42d392 0%, #328f65 100%);
    border: none;
    box-shadow: 0 4px 14px rgba(43, 148, 101, 0.2);
    transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);

    &:hover {
      transform: translateY(-1px);
      box-shadow: 0 6px 20px rgba(43, 148, 101, 0.4);
    }
  }
}

.fade-slide-enter-active,
.fade-slide-leave-active {
  transition: all 0.2s ease;
}

.fade-slide-enter-from {
  opacity: 0;
  transform: translateX(12px);
}

.fade-slide-leave-to {
  opacity: 0;
  transform: translateX(-12px);
}
</style>
