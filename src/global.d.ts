declare var GM_addStyle: (style: string) => void;
declare var GM_getValue: (key: string) => any;
declare var GM_setValue: (key: string, value: any) => void;
declare var unsafeWindow: Window & typeof globalThis;

/** Минимальные типы GM_xmlhttpRequest (Tampermonkey): callback-транспорт с handle для abort */
interface GmXmlHttpRequestResponse {
    status: number;
    statusText?: string;
    responseText: string;
    response?: unknown;
    finalUrl?: string;
}

interface GmXmlHttpRequestDetails {
    method?: string;
    url: string;
    data?: string;
    headers?: Record<string, string>;
    timeout?: number;
    onload?: (response: GmXmlHttpRequestResponse) => void;
    onerror?: (response: GmXmlHttpRequestResponse) => void;
    ontimeout?: (response: GmXmlHttpRequestResponse) => void;
    onabort?: (response: GmXmlHttpRequestResponse) => void;
}

interface GmXmlHttpRequestHandle {
    abort(): void;
}

declare var GM_xmlhttpRequest: (details: GmXmlHttpRequestDetails) => GmXmlHttpRequestHandle;

declare module '*.vue' {
  import { DefineComponent } from 'vue';
  const component: DefineComponent<{}, {}, any>;
  export default component;
}

