import {GlobalConfig} from '../GlobalConfig';
import {fixImagesZoomingCss} from './fixImagesZooming';


export function injectStyles() {
    let style = '';
    style = `
    .im-mess 
    .vkfix-action{
        display: inline-block;
        vertical-align: top;
        width: 24px;
        height: 24px;
        visibility: hidden;
        outline: 0;
        user-select: none;
    }
    .im-mess:hover .vkfix-action{
        visibility: visible;
    }`;
    const fixImagesZoomingEnabled = GlobalConfig.Config.get('fixImagesZooming');
    if (fixImagesZoomingEnabled) {
        style += fixImagesZoomingCss;
    }



    GM_addStyle(style)
}