
export function saveTemplateAsFile(filename: string, dataObjToWrite: Record<any, any>) {
    const window: Window = unsafeWindow
    const blob = new Blob([JSON.stringify(dataObjToWrite)], {type: "text/json"});
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);

    link.download = filename;
    link.href = url;
    link.dataset.downloadurl = ["text/json", link.download, link.href].join(":");

    const evt = new MouseEvent("click", {
        view: window,
        bubbles: true,
        cancelable: true,
    });

    link.dispatchEvent(evt);
    link.remove()
    // скачивание стартует асинхронно: освобождаем URL на следующем тике,
    // иначе браузер может не успеть прочитать блоб
    setTimeout(() => URL.revokeObjectURL(url), 0)
}