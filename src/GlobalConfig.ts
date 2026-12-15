const DEFAULT_VALUES: Record<string, boolean | string> = {
  fixImagesZooming: false,
  pvExpand: false,
  pvExpandRightMonitorDefault: false,
  pvExpandLeftMonitorDefault: false,
  pvPhotoSwitchWheel: true,
  pvPhotoAlbumForSinglePost: true,
  pvPhotoAlbumAtPostEnd: false,
  pvPhotoMoreActCommunityKeeper: true,
  pvPhotoMoreActAlbum: true,
  localUpscaleEnabled: false,
  localUpscaleAddress: 'http://127.0.0.1:48123',
  localUpscaleMode: '',
  localUpscaleResolution: '',
  exportCommunityKeeperBtn: false,
  logging: false,
  'messenger.photo-stickers': false,
  'messenger.photo-stickers.albums': '-15,',
  'messenger.tab-autocomplete': false,
  'messenger.tab-autocomplete.text-variants': true,
  'messenger.tab-autocomplete.api-url': 'http://127.0.0.1:47831/v1',
  'messenger.tab-autocomplete.api-key': '',
  'messenger.tab-autocomplete.model': 'qwen4-35b-a3b-gsq-rco-iq3_s',
  'messenger.tab-autocomplete.variants': '3',
  'messenger.tab-autocomplete.history-messages': '200',
  'messenger.tab-autocomplete.max-context-chars': '64000',
  'messenger.tab-autocomplete.max-suggestion-tokens': '160',
  'messenger.tab-autocomplete.send-images': false,
  'messenger.tab-autocomplete.max-images': '2',
  'messenger.tab-autocomplete.image-suggestions': false,
  'messenger.tab-autocomplete.max-image-suggestions': '2',
  'messenger.tab-autocomplete.auto-panel': false,
  'messenger.tab-autocomplete.request-extra': '{"chat_template_kwargs":{"enable_thinking":false}}',
  switchTextLayout: false,
  groupInfoTeleport: false,
  clipsAutoUnmute: false,
}

/**
 * Дефолт настройки - единственный источник правды для Config.get, кнопки
 * «Сбросить» в попапе и плейсхолдеров полей.
 */
export function getDefaultValue(key: string, type: 'checkbox' | 'text' | 'select' = 'checkbox'): boolean | string {
  return DEFAULT_VALUES[key] ?? (type === 'checkbox' ? false : '')
}

export class GlobalConfig {
  private static cache: Record<string, any> | null = null

  private static loadConfig(): Record<string, any> {
    if (this.cache) {
      return this.cache
    }

    const gmValue = GM_getValue('vkfix')
    const rawConfig = typeof gmValue === 'string' ? gmValue : '{}'
    
    try {
      this.cache = JSON.parse(rawConfig)
    } catch {
      this.cache = {}
    }
    
    return this.cache!
  }

  private static saveConfig(): void {
    if (this.cache) {
      GM_setValue('vkfix', JSON.stringify(this.cache))
    }
  }

  static Config = {
    get(key: string): boolean | string {
      const config = GlobalConfig.loadConfig()
      
      if (key in config) {
        return config[key]
      }
      
      return getDefaultValue(key)
    },

    set(key: string, value: boolean | string): void {
      const config = GlobalConfig.loadConfig()
      config[key] = value
      GlobalConfig.saveConfig()
    },

    /** Сохранённое значение без подстановки дефолта: undefined - ключа нет */
    peek(key: string): boolean | string | undefined {
      const config = GlobalConfig.loadConfig()
      return key in config ? config[key] : undefined
    },

    save(): void {
      GlobalConfig.saveConfig()
      
      if (typeof unsafeWindow !== 'undefined') {
        unsafeWindow.location.reload()
      } else {
        window.location.reload()
      }
    },
  }
}
