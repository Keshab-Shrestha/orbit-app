// The locked box of an app (ADR-076). An app is one HTML page that runs in an iframe with `sandbox="allow-scripts"` and nothing else:
// the page has no origin of its own (no cookies, no storage, no access to Orbit), cannot open windows, forms or downloads, and cannot navigate.
// A Content Security Policy at the top of the page closes the network too. The page reaches Orbit only through `window.orbit`,
// which posts a message to the window. The window (appBridge.ts) answers for the app that owns the iframe, never for an id the page names.

/** No network, no frames, no base, no forms. Inline script and style and `data:` media only. The page may tighten this, never loosen it. */
export const APP_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "media-src data:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** The iframe `sandbox` value. No `allow-same-origin`: the page must not share the window origin. */
export const APP_SANDBOX = "allow-scripts";

/** `window.orbit` inside the page. Every call is a message to the window and a promise for the answer. */
const PRELUDE = `(function(){
var n=0,p={};
window.addEventListener("message",function(e){var d=e.data;if(!d||d.orbitReply!==1)return;var h=p[d.id];if(!h)return;delete p[d.id];if(d.ok)h.r(d.value);else h.j(new Error(String(d.error)));});
function call(op,args){return new Promise(function(r,j){var id=++n;p[id]={r:r,j:j};parent.postMessage({orbitApp:1,id:id,op:op,args:args||{}},"*");});}
var storage=Object.freeze({
get:function(key){return call("storage.get",{key:key});},
set:function(key,value){return call("storage.set",{key:key,value:value});},
remove:function(key){return call("storage.remove",{key:key});},
list:function(){return call("storage.list",{});}
});
Object.defineProperty(window,"orbit",{value:Object.freeze({storage:storage,ask:function(prompt){return call("ask",{prompt:prompt});}}),writable:false,configurable:false});
})();`;

const DOCTYPE = /^\s*<!doctype[^>]*>/i;

/** The page to put in `srcDoc`: the CSP and `window.orbit` first, then the page of the app. The doctype stays first so the page is not in quirks mode. */
export function buildSrcdoc(html: string): string {
  const head = `<meta http-equiv="Content-Security-Policy" content="${APP_CSP}"><script>${PRELUDE}</script>`;
  const doctype = DOCTYPE.exec(html)?.[0];
  return doctype === undefined ? head + html : doctype + head + html.slice(doctype.length);
}
