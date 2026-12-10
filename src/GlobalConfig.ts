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
  exportCommunityKeeperBtn: false,
  logging: false,
  'messenger.photo-stickers': false,
  'messenger.photo-stickers.albums': '-15,',
  switchTextLayout: false,
  groupInfoTeleport: false,
  clipsAutoUnmute: false,
}

/**
 * Дефолт настройки - единственный источник правды для Config.get, кнопки
 * «Сбросить» в попапе и плейсхолдеров полей.
 */
export function getDefaultValue(key: string, type: 'checkbox' | 'text' = 'checkbox'): boolean | string {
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
