// 各校通过 --campus-tools-* 调整与本校界面的相对位置。
export const style = `
#campus-social {
  --ink:#191b20; --blue:#0069db; --secondary:#606976;
  --edge-x:var(--campus-tools-left,calc(env(safe-area-inset-left,0px) + 16px));
  --edge-y:var(--campus-tools-top,calc(env(safe-area-inset-top,0px) + 16px));
  font:14px/1.5 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',system-ui,sans-serif;
  color:var(--ink);user-select:none;-webkit-user-select:none
}
#campus-social,#campus-social * {box-sizing:border-box}
#campus-social[hidden],#campus-social [hidden] {display:none!important}
#campus-social :where(.co-tools,#co-chat,#co-login) svg {display:block;width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;flex:none}
#campus-social :where(.co-tools,#co-chat,#co-login) button {display:inline-flex;align-items:center;justify-content:center;appearance:none;margin:0;border:0;color:inherit;padding:0;background:none;cursor:pointer;font:inherit;touch-action:manipulation}
#campus-social :where(.co-tools,#co-chat,#co-login) button:disabled {cursor:default;opacity:.55}
#campus-social :is(button,a):focus-visible {outline:3px solid var(--blue);outline-offset:2px}
#campus-social .co-tools {
  display:flex;align-items:center;position:fixed;z-index:2;
  inset:var(--campus-tools-inset,var(--edge-y) auto auto var(--edge-x));transform:var(--campus-tools-transform,none);
  background:#fffffff0;color:var(--ink);border:1px solid #ffffffa6;border-radius:32px;padding:4px;gap:1px;
  box-shadow:0 3px 18px #0c193324;-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px)
}
#campus-social .co-tools button {width:40px;height:40px;border-radius:24px;gap:6px;flex:none}
#campus-social .co-tools button[aria-pressed=true] {color:white;background:var(--blue)}
#campus-social .co-tools :is(#co-view,#co-talk,#co-photos) {width:auto;padding:0 10px;font-size:13px;font-weight:550;white-space:nowrap}
#campus-social .co-tools #co-status {width:auto;padding:0 11px;white-space:nowrap;font-size:13px;font-variant-numeric:tabular-nums;font-weight:520}
#co-status:before,.co-total:before {content:'';width:7px;height:7px;background:var(--blue);border-radius:50%;display:inline-block}
#co-status[data-away]:before {background:#8b929c}
#co-status:not([hidden])+i {width:1px;background:#d9dde2;height:17px;margin-right:3px}
#campus-social .co-update {
  position:fixed;left:var(--campus-tools-notice-left,var(--edge-x));top:calc(var(--edge-y) + 56px);z-index:2;
  max-width:var(--campus-tools-notice-width,min(290px,70vw));display:grid;gap:5px;justify-items:start;pointer-events:none
}
.co-update div {background:#fffffff5;border-radius:14px;box-shadow:0 3px 12px #06152b20;padding:7px 12px;font-size:13px;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.co-update b {color:#344150;font-weight:600;margin-right:9px}
.co-update [data-scope=school] b {color:var(--blue)}
#campus-social :is(#co-login,#co-chat) {
  position:fixed;inset:0;margin:auto;padding:28px;border:none;border-radius:26px;
  width:min(390px,92vw);max-height:92vh;max-height:92dvh;overflow:auto;
  color-scheme:light;color:var(--ink);background:#fff;text-align:left;
  box-shadow:0 14px 52px #0c1c3826,0 2px 7px #1b30430d;font-size:14px;overscroll-behavior:contain
}
#campus-social :is(#co-login,#co-chat)::backdrop {background:#111b2a52;overflow:hidden;overscroll-behavior:contain;backdrop-filter:blur(6px)}
#campus-social :is(#co-login,#co-chat) h1 {font:680 25px/1.35 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',system-ui,sans-serif;letter-spacing:-.02em;color:inherit;text-shadow:none;margin:8px 0 23px;max-width:none;overflow-wrap:anywhere}
#campus-social :is(#co-login,#co-chat) form {margin:0;padding:0}
#campus-social .co-title {display:flex;align-items:center;justify-content:space-between;color:var(--secondary);font-size:13px;gap:10px}
#campus-social .co-title strong {font-weight:550;color:var(--blue)}
.co-total {font-variant-numeric:tabular-nums}
.co-total:before {margin-right:7px;vertical-align:2px}
.co-total:empty:before {display:none}
#co-login label {display:block;font-size:14px;font-weight:550;margin-bottom:7px}
#campus-social :where(#co-login,#co-chat) input[type=text] {appearance:none;border:1px solid #d8dde3;color:var(--ink);border-radius:13px;background:#f7f8fa;width:100%;min-width:0;padding:0 13px;height:46px;font:inherit;font-size:16px;user-select:text;-webkit-user-select:text}
#campus-social :where(#co-login,#co-chat) input[type=text]:focus {outline:2px solid #0070ec30;border-color:var(--blue);outline-offset:1px}
#campus-social :where(#co-login,#co-chat) input::placeholder {font-size:14px;color:#66707e}
#campus-social .co-primary {background:var(--blue);color:white;height:46px;padding:0 18px;border-radius:24px;gap:12px;font-weight:560;font-size:15px}
#co-enter {margin-top:16px!important;width:100%}
#campus-social .co-links {display:flex;align-items:center;justify-content:space-between;margin-top:20px;font-size:14px;color:var(--blue)}
#campus-social .co-links a {color:inherit;text-decoration:none;display:flex;align-items:center;gap:5px}
#campus-social .co-links svg {height:15px;width:15px}
#campus-social .co-error {font-size:13px;color:#ad311f;margin-top:10px}
#campus-social .co-error:empty {display:none}
#campus-social .co-return {display:flex;gap:7px;align-items:center;margin:12px 0 0;font-weight:400;cursor:pointer}
#co-resume {margin:0;accent-color:var(--blue);width:17px;height:17px}
#campus-social #co-chat {padding:22px 24px 24px;background:#fffffff8;backdrop-filter:blur(18px)}
#campus-social #co-chat::backdrop {background:#0c192011;backdrop-filter:none}
#campus-social #co-chat h1 {font-size:23px;margin:0}
#campus-social #co-chat small {color:var(--secondary);font-size:13px;display:block;text-align:center;margin-top:9px}
#campus-social .co-heading {display:flex;align-items:center;gap:9px;margin-bottom:17px}
#campus-social #co-close {margin-left:auto;width:36px;height:36px;background:#eff1f4;border-radius:50%;color:#555f6b}
#campus-social .co-scopes {display:flex;gap:3px;padding:3px;background:#e9ebf0;border-radius:12px}
#campus-social .co-scopes button {flex:1;min-height:37px;font-size:14px;font-weight:510;border-radius:10px}
#campus-social .co-scopes button[aria-pressed=true] {background:white;box-shadow:0 1px 4px #0001;font-weight:630}
#campus-social #co-chat form {display:flex;align-items:center;gap:6px;padding:5px 5px 5px 15px;border:1px solid #d9dde5;border-radius:26px;background:white}
#campus-social #co-chat form:focus-within {border-color:var(--blue);box-shadow:0 0 0 2px #0070ec22}
#campus-social #co-text[type=text] {background:transparent;padding:0;outline:0;border:0;height:37px}
#campus-social #co-chat .co-primary {flex:none;padding:0;width:37px;height:37px}
#campus-social #co-chat .co-privacy {font-size:12px;margin-top:12px}
#co-feed {height:clamp(145px,30dvh,305px);overflow-y:auto;overscroll-behavior:contain;user-select:text;-webkit-user-select:text;display:flex;flex-direction:column;gap:10px;padding:15px 0;scrollbar-width:thin}
#co-feed:empty:after {display:block;content:'等待新消息';color:var(--secondary);font-size:14px;margin:auto}
#co-feed div {overflow-wrap:anywhere;max-width:88%;align-self:flex-start}
#co-feed b {display:block;font-size:12px;font-weight:530;color:var(--secondary);margin-bottom:4px}
#co-feed b:before {content:'';display:inline-block;background:var(--player);height:8px;width:8px;border-radius:50%;vertical-align:1px;margin-right:5px}
#co-feed span {display:inline-block;background:#edf0f4;padding:9px 13px;border-radius:5px 17px 17px 17px;font-size:15px}
.co-labels {position:fixed;inset:0;overflow:hidden;pointer-events:none}
.co-tag {position:absolute;top:0;left:0;width:max-content;display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none}
.co-nick {background:#191c23db;color:white;border:1px solid #ffffff54;line-height:1.5;padding:3px 10px;border-radius:19px;font-size:13px;font-weight:550;white-space:nowrap;box-shadow:0 2px 6px #071d2a30}
.co-nick:before {content:'';display:inline-block;background:var(--player);height:8px;width:8px;border:1px solid #fff7;border-radius:50%;vertical-align:0;margin-right:6px}
.co-bubble {position:relative;max-width:min(228px,60vw);background:white;color:var(--ink);padding:8px 12px;font-size:14px;line-height:1.45;border-radius:14px;box-shadow:0 2px 12px #071d2a38;overflow-wrap:anywhere}
.co-bubble:after {content:'';position:absolute;bottom:-4px;left:calc(50% - 5px);width:10px;height:10px;background:inherit;transform:rotate(45deg)}
.co-bubble span {display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.co-bubble:empty {display:none}
@media(hover:hover) {
  #campus-social .co-tools button:enabled:not([aria-pressed=true]):hover {background-color:#dfebfa}
  #campus-social .co-primary:enabled:hover {background:#0059be}
  #campus-social .co-links :is(a,button):hover {text-decoration:underline}
}
@media(min-width:851px) and (min-height:590px) {
  #campus-social #co-chat {margin-right:var(--edge-x)}
}
@media(max-width:850px),(pointer:coarse) {
  #campus-social .co-tools button span {display:none}
  #campus-social .co-tools :is(#co-view,#co-talk,#co-photos) {width:40px;padding:0}
  #campus-social .co-tools #co-status {padding:0 9px}
}
@media(max-width:670px) {
  #campus-social #co-chat {margin:auto auto 0;border-radius:24px 24px 0 0;width:min(100%,490px);max-width:100%;padding:19px 20px calc(22px + env(safe-area-inset-bottom,0px))}
}
@media(max-height:550px) {
  #campus-social .co-tools {padding:1px}
  #campus-social .co-tools button:not(#co-status){width:36px;height:36px;padding:0}
  #campus-social .co-tools #co-status {height:36px;padding:0 9px}
  #campus-social .co-tools button span {display:none}
  #campus-social #co-login {padding:19px 24px}
  #campus-social #co-login h1 {margin-bottom:12px}
  #campus-social .co-links {margin-top:12px}
  #campus-social #co-chat {padding:10px 18px;max-height:98dvh}
  #campus-social #co-chat h1 {font-size:19px}
  #campus-social .co-heading {margin-bottom:5px}
  #campus-social #co-chat small {font-size:12px;margin-top:4px}
  #co-feed {height:clamp(46px,100dvh - 224px,125px);padding:4px 0}
}
@media(max-height:340px) and (min-width:440px) {
  #campus-social #co-chat .co-heading {position:absolute;inset:13px 18px auto;pointer-events:none}
  #campus-social #co-close {pointer-events:auto}
  #campus-social #co-chat .co-scopes {margin:0 48px}
  #co-feed {height:clamp(65px,100dvh - 170px,152px)}
}
@media(max-width:365px){
  #campus-social #co-login {padding:20px}
  #campus-social #co-login h1 {font-size:21px}
  #campus-social .co-tools button:not(#co-status){width:36px;padding:0}
  #campus-social .co-tools #co-status {padding:0 6px}
}
`
