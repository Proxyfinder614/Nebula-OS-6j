// usage: node patch-roblox-verify.js <server.js> <output>
// Adds (1) an "open in a normal browser tab" notice for Roblox human checks and (2) cookie-jar expiry handling.
// Every edit is anchor-checked: if the file does not match exactly, nothing is written.
const fs = require('fs'), vm = require('vm');
const SRC = process.argv[2] || 'server.js', OUT = process.argv[3] || 'server.patched.js';
let raw = fs.readFileSync(SRC, 'utf8');
if (raw.includes('pxVerify')) throw new Error('This server file already has the Roblox verification notice. Nothing to do.');

function swap(text, a, b, label, count = 1) {
  const n = text.split(a).length - 1;
  if (n !== count) throw new Error('anchor "' + label + '" found ' + n + ' times, expected ' + count);
  return text.split(a).join(b);
}

// ---------------- the two embedded strings (shell page, injected client): edit the real text, write it back ----------------
const lines = raw.split('\n');
const iIdx = lines.findIndex(l => l.startsWith('let INDEX = ')), iCli = lines.findIndex(l => l.startsWith('const CLIENT = '));
if (iIdx < 0 || iCli < 0) throw new Error('could not find INDEX / CLIENT lines');
const ev = (line, name) => { const c = {}; vm.createContext(c); vm.runInContext(line.replace(/^(let|const) /, 'var '), c); return c[name]; };
const ser = (kw, name, s) => kw + ' ' + name + ' = ' + JSON.stringify(s) + ';';
let INDEX = ev(lines[iIdx], 'INDEX'), CLIENT = ev(lines[iCli], 'CLIENT');
if (ev(ser('let', 'INDEX', INDEX), 'INDEX') !== INDEX || ev(ser('const', 'CLIENT', CLIENT), 'CLIENT') !== CLIENT) throw new Error('round trip failed');

// ---- 1. injected client: say so (to the Nebula page only) when this document is a human-verification frame ----
// It only reports. It changes nothing about the frame and does not touch the check in any way.
CLIENT = swap(CLIENT, "  addEventListener('load', report);\n})();\n",
`  addEventListener('load', report);

  // Human-verification frames (CAPTCHA widgets). Nebula does not alter or work around these. It only tells the Nebula page
  // that one is showing, so the page can offer to open the site in a normal browser tab, where the check can finish.
  try {
    if (window !== top && /(^|\\.)(arkoselabs|funcaptcha)\\.com$|(^|\\.)(px-cdn|perimeterx|px-cloud)\\.net$/i.test(L().hostname)) {
      const say = () => { try { top.postMessage({ pxverify: 1, host: L().hostname }, location.origin); } catch {} };
      say(); addEventListener('load', say);
    }
  } catch {}
})();
`, 'client end');

// ---- 2. Nebula page: style (same look as the game-launch sheet), logic ----
INDEX = swap(INDEX, '#gboot.on{display:grid}\n',
'#gboot.on{display:grid}\n' +
'#pxVerify{position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 18px);transform:translateX(-50%);z-index:45;display:none;width:min(440px,calc(100vw - 24px))}\n' +
'#pxVerify.on{display:block}\n' +
'#pxVerify .gb-card{width:auto;padding:16px 18px 14px;text-align:left;border-radius:20px}\n' +
'#pxVerify .gb-card h4{font-size:15px;margin:0 0 6px}\n' +
'#pxVerify .gb-card p{margin:0 0 12px}\n' +
'#pxVerify .gb-act{justify-content:flex-start}\n', 'verify css');

const VERIFY_JS = `/* ---------- Roblox human check: offer a normal browser tab (Nebula never tries to get around the check) ---------- */
const VERIFY_SITE = /(^|\\.)roblox\\.com$/i;
let verifyMute = 0, verifyT = 0;
function verifyHide() { clearTimeout(verifyT); const el = document.getElementById('pxVerify'); if (el) el.classList.remove('on'); }
function verifyShow(url, kind) {
  let el = document.getElementById('pxVerify');
  if (!el) {
    el = document.createElement('div'); el.id = 'pxVerify'; el.setAttribute('role', 'status'); document.body.append(el);
    el.onclick = e => {
      const a = e.target.closest && e.target.closest('[data-v]'); if (!a) return;
      const u = el.dataset.url, act = a.dataset.v;
      if (act === 'out' && u) { openOutside(u); verifyHide(); }
      else if (act === 'copy' && u) {
        const ok = () => toast('Link copied. Paste it into Chrome.', 3500), no = () => toast('Couldn\\u2019t copy the link. Use the open-in-new-tab button in the toolbar instead.', 5000);
        try { navigator.clipboard.writeText(u).then(ok, no); } catch (x) { no(); }
      } else { verifyMute = Date.now() + 60000; verifyHide(); }
    };
  }
  const check = kind === 'check';
  const title = check ? 'Roblox wants a human check' : 'Signing in to Roblox';
  const text = check
    ? 'Roblox\\u2019s check can\\u2019t finish reliably inside Nebula, because it needs a normal browser tab. Open Roblox in a new tab to complete it. Nebula won\\u2019t be signed in over there.'
    : 'If Roblox asks for a human check, it can\\u2019t finish reliably inside Nebula. You can open Roblox in a new tab to sign in and complete it there.';
  el.dataset.url = url;
  el.innerHTML = '<div class="gb-card"><h4>' + esc(title) + '</h4><p>' + esc(text) + '</p><div class="gb-act">' +
    '<button class="pill sm" data-v="out">Open Roblox in a new tab</button><button class="pill sm ghost" data-v="copy">Copy link</button><button class="pill sm ghost" data-v="hide">Not now</button></div></div>';
  el.classList.add('on'); clearTimeout(verifyT);
  if (!check) verifyT = setTimeout(verifyHide, 20000);
}
// a verification frame (Arkose / HUMAN) is showing inside the Roblox tab
addEventListener('message', e => {
  const d = e.data; if (!d || !d.pxverify || Date.now() < verifyMute) return;
  let t = null, w = e.source;
  for (let i = 0; w && i < 8 && !t; i++) {
    const x = w; t = tabs.find(k => k.frame.contentWindow === x) || null;
    if (!t) { try { if (w === w.parent) break; w = w.parent; } catch (err) { break; } }
  }
  if (!t || t.id !== active || !t.url) return;
  let h = ''; try { h = new URL(t.url).hostname; } catch (err) {}
  if (VERIFY_SITE.test(h)) verifyShow(t.url, 'check');
});
// one gentle heads-up per session when the Roblox sign-in or sign-up page opens
addEventListener('message', e => {
  const d = e.data; if (!d || !d.px || !d.url) return;
  const t = tabs.find(k => k.frame.contentWindow === e.source); if (!t || t.id !== active) return;
  try {
    const u = new URL(String(d.url));
    if (!VERIFY_SITE.test(u.hostname) || !/^\\/(login|newlogin|createaccount|signup)(\\/|$)/i.test(u.pathname)) return;
    if (sessionStorage.getItem('nbVerifyHint') === '1') return;
    sessionStorage.setItem('nbVerifyHint', '1'); verifyShow(u.origin + u.pathname, 'hint');
  } catch (err) {}
});

`;
INDEX = swap(INDEX, '/* ---------- toolbar: open the current page in its own tab / go fullscreen ---------- */', VERIFY_JS + '/* ---------- toolbar: open the current page in its own tab / go fullscreen ---------- */', 'verify js');

lines[iIdx] = ser('let', 'INDEX', INDEX); lines[iCli] = ser('const', 'CLIENT', CLIENT);
raw = lines.join('\n');

// ---------------- 3. cookie jar: honour Expires / Max-Age, and make room instead of silently dropping new cookies ----------------
raw = swap(raw, "    let dead = false;\n    for (const p of parts.slice(1)) {\n      const [k, ...v] = p.split('='); const val = v.join('=');",
                "    let dead = false, exp = 0, maxAge = 0;\n    for (const p of parts.slice(1)) {\n      const [k, ...v] = p.split('='); const val = v.join('=');", 'jar vars');
raw = swap(raw, "      else if (key === 'max-age' && Number(val) <= 0) dead = true;\n      else if (key === 'expires' && Date.parse(val) < Date.now()) dead = true;\n    }",
                "      else if (key === 'max-age') { if (Number(val) <= 0) dead = true; else maxAge = Number(val) || 0; }\n      else if (key === 'expires') { const t = Date.parse(val); if (t < Date.now()) dead = true; else if (t > 0) exp = t; }\n    }\n    if (maxAge > 0) exp = Date.now() + maxAge * 1000;   // Max-Age wins over Expires\n    if (exp) c.exp = exp;", 'jar expiry');
raw = swap(raw, "    if (!dead && jar.length < 400) jar.push(c);\n",
                "    if (!dead) {\n      if (jar.length >= 400) { const now = Date.now(); for (let j = jar.length - 1; j >= 0; j--) if (jar[j].exp && jar[j].exp < now) jar.splice(j, 1); if (jar.length >= 400) jar.shift(); }   // drop expired ones first, then the oldest; before, a full jar silently refused every new cookie\n      jar.push(c);\n    }\n", 'jar cap');
raw = swap(raw, "const visibleCookies = (jar, u) => jar\n  .filter(c => !c.http && ", "const visibleCookies = (jar, u) => jar\n  .filter(c => (!c.exp || c.exp > Date.now()) && !c.http && ", 'visible cookies');
raw = swap(raw, "const cookieHeader = (jar, u) => jar\n  .filter(c => (u.hostname", "const cookieHeader = (jar, u) => jar\n  .filter(c => (!c.exp || c.exp > Date.now()) && (u.hostname", 'cookie header');

fs.writeFileSync(OUT, raw);
console.log('patched ->', OUT, (raw.length - fs.readFileSync(SRC, 'utf8').length), 'bytes added');
