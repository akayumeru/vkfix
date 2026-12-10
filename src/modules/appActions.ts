import {Logger} from "../classes/Logger";
import {GlobalConfig} from "../GlobalConfig";
import {querySelectorWithTimeout} from "../common/helpers/querySelectorWithTimeout";
import {APIInteractor} from "../classes/ApiInteractor";
import {saveTemplateAsFile} from "../common/helpers/saveTemplateAsFile";


const exportCommunityKeeperBtn = 'exportCommunityKeeperBtn'

export async function appActions() {
    const isExportBtn = GlobalConfig.Config.get('exportCommunityKeeperBtn') as boolean;
    const isAppPage = window.location.pathname.startsWith('/app51658481')
    if (!isExportBtn || !isAppPage || document.getElementById(exportCommunityKeeperBtn)) {
        return;
    }

    const grCodeBtn = await querySelectorWithTimeout({
        selectors: "#qr_code_btn"
    });
    if (!grCodeBtn) {
        Logger.warn('not found #qr_code_btn')
        return;
    }

    const btn = document.createElement('button')
    btn.textContent = 'Создать бэкап из всех сообществ'
    btn.style.setProperty('color', 'var(--vkui--color_text_link)')
    btn.style.setProperty('background-color', 'transparent')
    btn.style.setProperty('border', 'none')
    btn.style.setProperty('cursor', 'pointer')
    btn.style.setProperty('margin-right', '10px')

    btn.addEventListener('click', async () => {
        const ids: number[] = []
        // groups.get отдаёт страницами; total страхует от патологического ответа,
        // который не убывает с offset и не заканчивается пустой страницей
        let total = Infinity
        while (ids.length < total) {
            const list = await APIInteractor.callApi({
                'method': 'groups.get',
                data: {
                    count: '1000',
                    offset: `${ids.length}`
                }
            })
            if (!list.response) {
                Logger.error('appActions: groups.get вернул ошибку', list)
                return
            }

            const items: number[] = list.response.items
            if (items.length === 0) {
                break
            }

            total = list.response.count ?? Infinity
            ids.push(...items)
        }

        const name = unsafeWindow.prompt('Введите название папки', 'Сообщества')
        const groupIdsDictByFolderName = {
            [name]: ids
        }
        const backup = {
            groupIdsDictByFolderName,
        }
        saveTemplateAsFile('backup.json', backup)
    })

    btn.id = exportCommunityKeeperBtn;
    btn.style.marginLeft = '6px';
    grCodeBtn.parentElement.prepend(btn);
}
