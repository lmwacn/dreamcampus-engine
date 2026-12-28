// 弹窗挂在各校的联机层内。限定选择器，避免覆盖独立的校园留影、门牌和地图样式。
export const photosStyle = `
#campus-social #co-photos-panel {
  --paper-blue:#0067d8;
  position:fixed;inset:max(24px,env(safe-area-inset-top)) max(24px,env(safe-area-inset-right)) auto auto;
  width:min(396px,calc(100vw - 48px));max-width:100vw;max-height:calc(100dvh - 48px);
  margin:0;padding:22px 24px 24px;overflow:auto;overscroll-behavior:contain;
  color-scheme:light;color:#1d1e23;background:#fffffff7;box-shadow:0 15px 52px #132b4f2b;
  border:1px solid #ffffffc9;border-radius:26px;text-align:left;font:14px/1.5 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',system-ui,sans-serif;
}
#campus-social #co-photos-panel::backdrop {background:#0b1b301a;backdrop-filter:none}
#co-photos-panel :is(h2,p,figure,form){margin:0;padding:0}
#co-photos-panel :is(form,fieldset,.cp-tabs,.cp-list){min-width:0}
#co-photos-panel fieldset {padding:0;margin:0;border:0;display:flex;flex-direction:column;gap:13px}
#co-photos-panel h2 {line-height:1.38;font-family:inherit;font-size:22px;font-weight:650;letter-spacing:0;color:inherit}
#co-photos-panel .cp-header {display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
#co-photos-panel p,#co-photos-panel figcaption {font-size:13px;line-height:1.55;color:#5f6672;overflow-wrap:anywhere}
#co-photos-panel p {margin-top:4px}
#campus-social #co-photos-panel button {display:inline-flex;align-items:center;justify-content:center;cursor:pointer;margin:0;padding:0;font:inherit;color:inherit;background:transparent;border:0;border-radius:12px;min-height:40px;touch-action:manipulation}
#campus-social #co-photos-panel button:disabled {opacity:.52;cursor:default}
#campus-social #co-photos-panel button:active {transform:none}
#campus-social #co-photos-panel button.cp-x {width:38px;min-height:38px;border-radius:50%;background:#ecedf1;flex:none}
#cp-close svg {width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round}
#co-photos-panel .cp-tabs {display:flex;background:#e9ebf0;padding:3px;gap:3px;border-radius:14px;margin:16px 0}
#campus-social #co-photos-panel .cp-tabs button {flex:1;min-height:37px;border-radius:11px}
#campus-social #co-photos-panel .cp-tabs [aria-pressed=true] {background:#fff;box-shadow:0 1px 4px #1020441f;font-weight:600}
#co-photos-panel .cp-guide {display:flex;justify-content:space-between;gap:8px;margin-bottom:7px}
#co-photos-panel .cp-guide span {color:#5f6672;font-size:13px}
#campus-social #co-photos-panel #cp-point {
  display:block;position:relative;cursor:crosshair;width:min(100%,calc(clamp(134px,100dvh - 652px,240px) * var(--image-aspect)));margin:auto;min-height:0
}
#cp-point canvas {display:block;width:100%;height:auto;border-radius:14px}
#cp-point i {position:absolute;pointer-events:none;width:17px;height:17px;border-radius:50%;border:3px solid white;background:#0075ff;box-shadow:0 2px 6px #0007,0 0 0 7px #0075ff44;transform:translate(-50%,-50%)}
#campus-social #co-photos-panel label {margin:0;cursor:pointer;font-size:14px;font-weight:500}
#campus-social #co-photos-panel .cp-file {position:relative;background:#edf5ff;min-height:86px;overflow:hidden;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;border-radius:14px;border:1.5px dashed #8cb8eb;color:var(--paper-blue)}
#co-photos-panel .cp-file input {position:absolute;inset:0;opacity:0;width:100%;height:100%;cursor:pointer;z-index:1}
#co-photos-panel .cp-file b {display:flex;align-items:center;gap:7px;font-size:15px;font-weight:600}
#co-photos-panel .cp-file:has(img:not([hidden])) b {position:absolute;right:8px;bottom:8px;border-radius:20px;padding:4px 10px;background:white;font-size:13px}
#co-photos-panel .cp-file small {font-size:12px;color:#5f6672}
#co-photos-panel .cp-file img {width:100%;max-height:140px;object-fit:contain}
#campus-social #co-photos-panel .cp-year {display:flex;align-items:center;justify-content:space-between;gap:8px}
#co-photos-panel :is(select,textarea) {display:block;min-width:0;padding:8px 10px;border-radius:12px;color:inherit;font:inherit;font-size:16px;border:1px solid #dfe2e8;background:#f7f8fa;user-select:text;-webkit-user-select:text}
#co-photos-panel select {color:var(--paper-blue);padding:6px;cursor:pointer}
#co-photos-panel textarea {width:100%;min-height:60px;resize:vertical}
#campus-social #co-photos-panel .cp-share {display:flex;gap:8px;align-items:flex-start}
#co-photos-panel .cp-share input {width:18px;height:18px;flex:none;margin:2px 0 0;accent-color:var(--paper-blue)}
#co-photos-panel .cp-hint {margin:0;font-size:12px}
#campus-social #co-photos-panel button.cp-submit {min-height:46px;font-size:15px;background:var(--paper-blue);color:white;border-radius:24px;font-weight:600}
#campus-social #co-photos-panel button.cp-link {color:var(--paper-blue)}
#campus-social #co-photos-panel :is(button,textarea,input,select):focus-visible,#campus-social #co-photos-panel .cp-file:focus-within {outline:3px solid #0071ef;outline-offset:2px}
#co-photos-panel [role=alert] {color:#ac2b18}
#co-photos-panel [role=alert]:empty {display:none}
#co-photos-panel .cp-list {display:grid;gap:18px;padding-top:8px}
#co-photos-panel figure img {display:block;border-radius:14px;width:100%;max-height:52vh;object-fit:contain;background:#eff2f6}
#co-photos-panel figcaption {margin-top:8px;user-select:text;-webkit-user-select:text}
#co-photos-panel figcaption b {display:block;margin-top:3px;font-weight:500;font-size:14px;color:#252932}
#co-photos-panel .cp-done {text-align:center;padding:14px 0}
#co-photos-panel .cp-done strong {font-size:18px}
#co-photos-panel .cp-done button {margin-top:18px!important;width:100%}
@media(max-width:700px),(max-height:540px) {
  #campus-social #co-photos-panel {
    inset:auto 0 0;margin:0 auto;width:min(100%,500px);max-height:calc(100dvh - max(16px,env(safe-area-inset-top)));
    border-radius:24px 24px 0 0;padding:18px max(18px,env(safe-area-inset-right)) max(22px,env(safe-area-inset-bottom)) max(18px,env(safe-area-inset-left))
  }
}
@media(max-height:790px) {
  #campus-social #co-photos-panel {padding-block:16px max(16px,env(safe-area-inset-bottom))}
  #co-photos-panel .cp-tabs {margin:12px 0}
  #co-photos-panel fieldset {gap:10px}
  #campus-social #co-photos-panel .cp-file {min-height:72px}
  #co-photos-panel .cp-file img {max-height:96px}
}
`
