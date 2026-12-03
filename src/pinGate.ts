// A PIN page in front of the game. Note: this runs in the browser on a public static site, so the PIN is visible in the page's source;
// it keeps casual visitors out but is not real security.
import { REQUIRE_PIN, ACCESS_PIN } from './config';

const KEY = 'jv.pin.ok';

export function pinGate(): Promise<void> {
  if (!REQUIRE_PIN) return Promise.resolve();
  try { if (sessionStorage.getItem(KEY) === '1') return Promise.resolve(); } catch { /* private mode: ask every time */ }
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.id = 'jv-pin';
    el.style.cssText = 'position:fixed;inset:0;z-index:200000;display:flex;align-items:center;justify-content:center;background:radial-gradient(ellipse at 50% 30%,#12233f,#060b14);color:#e9f0ff;font-family:system-ui,sans-serif';
    el.innerHTML = `<div style="width:min(92vw,360px);text-align:center">
      <div style="font:700 13px/1 system-ui;letter-spacing:0.3em;color:#6ab0ff;margin-bottom:10px">JETVAULT</div>
      <div style="font:300 26px/1.2 system-ui;margin-bottom:6px">Flight Simulator</div>
      <div style="font:600 11px/1.4 system-ui;letter-spacing:0.14em;color:#ffb000;margin-bottom:26px">PRIVATE PREVIEW · HEAVY GRAPHICS REDESIGN ONGOING</div>
      <input id="jv-pin-in" type="password" inputmode="numeric" autocomplete="off" maxlength="12" placeholder="Enter PIN"
        style="width:100%;box-sizing:border-box;padding:14px 16px;border-radius:12px;border:1px solid #2a4066;background:#0c1626;color:#fff;font:600 20px/1 system-ui;letter-spacing:0.4em;text-align:center;outline:none">
      <button id="jv-pin-go" style="width:100%;margin-top:12px;padding:13px;border-radius:12px;border:0;background:#2e8bff;color:#fff;font:700 15px system-ui;cursor:pointer">ENTER</button>
      <div id="jv-pin-err" style="height:18px;margin-top:12px;font:500 13px system-ui;color:#ff6b6b"></div></div>`;
    document.body.appendChild(el);
    const input = el.querySelector('#jv-pin-in') as HTMLInputElement, err = el.querySelector('#jv-pin-err') as HTMLElement;
    const submit = () => {
      if (input.value.trim() === ACCESS_PIN) {
        try { sessionStorage.setItem(KEY, '1'); } catch { /* ignore */ }
        el.remove(); resolve();
      } else { err.textContent = 'Wrong PIN'; input.value = ''; input.focus(); }
    };
    (el.querySelector('#jv-pin-go') as HTMLButtonElement).addEventListener('click', submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    input.focus();
  });
}
