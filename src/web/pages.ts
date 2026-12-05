import { LOGO, PREVIEW } from "./assets.js";
import type { WebView } from "./app.js";

export const esc = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
const light = `color-scheme:light;--page:#ebe9e4;--surface:#fbfaf7;--raised:#fff;--soft:#f3f1ec;--ink:#1a1917;--muted:#5d5a54;--line:#e4e1da;--line-strong:#cdc9c0;--accent:#2a5b8e;--primary:#1a1917;--on-primary:#fbfaf7;--logo:none`;
const dark = `color-scheme:dark;--page:#0b0b0a;--surface:#151513;--raised:#1c1c1a;--soft:#201f1c;--ink:#f2ede3;--muted:#aaa59a;--line:#2a2926;--line-strong:#403e39;--accent:#8db8e6;--primary:#f2ebdd;--on-primary:#151513;--logo:invert(1)`;
const style = `:root{${light}}@media(prefers-color-scheme:dark){:root:not([data-theme=light]){${dark}}}:root[data-theme=dark]{${dark}}
*{box-sizing:border-box}body{margin:0;min-height:100svh;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--page);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}h1,h2,p{margin:0}a{color:var(--accent);text-underline-offset:.18em}:focus-visible{outline:2px solid var(--accent);outline-offset:3px}[hidden]{display:none!important}
.frame{width:100%;max-width:1020px;height:clamp(520px,calc(100svh - 32px),780px);display:grid;grid-template-columns:minmax(0,45fr) minmax(0,55fr);grid-template-rows:auto 1fr;grid-template-areas:"art bar" "art main";padding:8px;background:var(--surface);border:1px solid var(--line);border-radius:26px;overflow:hidden;box-shadow:0 24px 60px -24px #1a19172e}.art{grid-area:art;position:relative;overflow:hidden;border-radius:19px;background:#1d2257;color:#fbf6ec}.art img{width:100%;height:100%;object-fit:cover;opacity:.75}.caption{position:absolute;bottom:0;padding:30px;background:linear-gradient(transparent,#11172be6)}.caption h2{font-size:28px;line-height:1.1;letter-spacing:-.025em}.caption p{margin-top:8px;font:26px/1.15 ui-serif,Georgia,serif;color:#fff1dc}.bar{grid-area:bar;display:flex;justify-content:space-between;align-items:center;padding:16px 20px 0 40px;gap:16px}.brand{display:flex;align-items:center;gap:12px}.brand img{height:17px;width:auto;filter:var(--logo)}.brand span{border-left:1px solid var(--line-strong);padding-left:12px}.theme{width:40px;height:40px;border-radius:50%;border:1px solid var(--line);background:transparent;color:var(--ink);cursor:pointer}.panel{grid-area:main;min-height:0;min-width:0;overflow-y:auto;padding:32px 40px 24px;scrollbar-width:thin}.content{max-width:440px}.step{font-size:13px;color:var(--muted);margin-bottom:20px}h1{font-size:32px;line-height:1.1;letter-spacing:-.03em;font-weight:650;overflow-wrap:anywhere}.lead{margin-top:10px;color:var(--muted);font-size:15.5px}.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:24px}.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:10px 22px;border:1px solid var(--line-strong);border-radius:999px;font:600 15px/1.2 system-ui;text-decoration:none;cursor:pointer;background:transparent;color:var(--ink)}.primary{background:var(--primary);color:var(--on-primary);border-color:transparent}.btn:disabled{opacity:.5;cursor:wait}.field{margin-top:22px}label{display:block;font-weight:600;margin-bottom:6px}input[type=password],select{width:100%;height:44px;border-radius:12px;padding:0 14px;border:1px solid var(--line-strong);background:var(--raised);color:var(--ink);font:16px system-ui}.box{margin-top:24px;padding:16px 18px;border:1px solid var(--line);border-radius:16px;background:var(--soft)}.hint{font-size:13px;color:var(--muted);margin-top:8px}.error{color:#b83a2d;margin-top:14px;overflow-wrap:anywhere}.notice{margin-bottom:20px;padding:14px 16px;border:1px solid var(--line-strong);border-radius:16px}.line{font-size:26px;font-weight:600;overflow-wrap:anywhere}.pal{display:flex;align-items:center;gap:12px;border:1px solid var(--line-strong);padding:16px;border-radius:16px;margin-top:10px;overflow-wrap:anywhere}.pal input{flex:none}.pal:has(input:checked){outline:1px solid var(--ink)}.pal small{display:block;color:var(--muted);font-weight:400}.qr{margin-top:24px}.qr img{width:180px;height:180px;border-radius:12px;background:white}.notes{border-top:1px solid var(--line);margin-top:28px;padding-top:14px;font-size:12.5px;color:var(--muted)}details{margin-top:24px}summary{cursor:pointer;font-weight:600}fieldset{border:0;padding:0;margin:20px 0 0}legend{font-weight:600}form{margin:0}.memory{margin-top:20px;font-size:13px;font-weight:400}.memory input{margin-right:6px}code{display:block;font-size:28px;letter-spacing:.12em;margin:16px 0}.link-btn{background:none;border:0;padding:0;color:var(--accent);font:inherit;cursor:pointer;text-decoration:underline}
@media(max-width:859px){body{display:block;padding:0;background:var(--surface)}.frame{height:auto;min-height:100svh;grid-template-columns:minmax(0,1fr);grid-template-rows:auto auto 1fr;grid-template-areas:"bar" "art" "main";padding:0;border:0;border-radius:0;box-shadow:none}.bar{padding:10px 16px}.art{height:212px;margin:0 16px;border-radius:20px}.art img{object-position:center 40%}.caption{padding:18px 20px}.caption h2{font-size:22px}.caption p{font-size:21px}.panel{padding:26px 16px 24px;overflow:visible}h1{font-size:26px}.actions .btn{flex:1 1 auto}.qr{display:none}}`;

const button = (label: string, primary = true) =>
  `<button class="btn ${primary ? "primary" : ""}" type="submit">${esc(label)}</button>`;
const form = (action: string, body: string) =>
  `<form method="post" action="${action}">${body}</form>`;
function picker(view: WebView): string {
  if (view.step === "ready" && !view.pals)
    return form(
      "/setup/refresh",
      `<p class="hint">Load your current PAL list from Tavus to choose another PAL.</p><div class="actions">${button("Choose another PAL", false)}</div>`,
    );
  const pals = view.pals ?? [];
  const eligible = pals.filter((p) => p.faceId);
  const chosen = view.pal?.id ?? (eligible.length === 1 ? eligible[0]!.id : "");
  return `${pals.length ? form("/setup/pal", `<fieldset><legend>Your PALs</legend>${pals.map((p) => `<label class="pal"><input type="radio" name="palId" value="${esc(p.id)}" ${p.id === chosen ? "checked" : ""} ${p.faceId ? "" : "disabled"} required><span>${esc(p.name)}${p.faceId ? "" : "<small>Add a face in PAL Maker, then refresh.</small>"}</span></label>`).join("")}</fieldset><label class="memory"><input type="checkbox" name="memoryEnabled" value="true" ${view.memoryEnabled ? "checked" : ""}>Let this PAL remember me across calls using Tavus memory.</label><div class="actions">${button("Connect this PAL")}</div>`) : '<p class="lead">No PALs found in this Tavus account. Create one, then refresh.</p>'}
  <div class="actions"><a class="btn" href="https://maker.tavus.io/" target="_blank" rel="noopener noreferrer">${pals.length ? "PAL settings" : "Create a PAL"}</a>${form("/setup/refresh", button("Refresh", false))}</div>`;
}

export function page(
  view: WebView,
  nonce: string,
  csrf: string,
  origin: string,
): string {
  const name = view.pal?.name ?? "your PAL";
  const project = view.projectName
    ? `<p class="hint">${esc(view.projectName)}${view.line ? ` · ${esc(view.line)}` : ""}</p>`
    : "";
  let body: string;
  switch (view.step) {
    case "signin":
      body = `<h1>Connect Chert</h1><p class="lead">Sign in, choose your project and line, and verify your phone with Chert.</p>${view.login && view.login.expiresAt > Date.now() ? `<code>${esc(view.login.code)}</code><div class="actions"><a class="btn primary" href="${esc(view.login.url)}" target="_blank" rel="noopener noreferrer">Continue with Chert</a></div><p class="hint">Return here after approving this connection.</p>${form("/setup/poll", `<div class="actions">${button("I have connected Chert", false)}</div>`)}` : '<p class="lead">Your sign-in expired. Start again.</p>'}`;
      break;
    case "key":
      body = `<h1>Connect Tavus</h1>${project}<p class="lead">In PAL Maker, create an API key named Chert. Paste it once below.</p><div class="actions"><a class="btn" href="https://maker.tavus.io/dev" target="_blank" rel="noopener noreferrer">Open API keys</a></div>${form("/setup/key", '<div class="field"><label for="key">Tavus API key</label><input id="key" name="key" type="password" autocomplete="off" required maxlength="4096"></div><p class="hint">Your key is encrypted on the server and never included in a call link.</p><div class="actions">' + button("Find my PALs") + "</div>")}`;
      break;
    case "pals":
      body = `<h1>Choose your PAL</h1>${project}<p class="lead">One PAL answers calls on this connection.</p>${picker(view)}`;
      break;
    case "ready":
      body = `<h1>FaceTime ${esc(name)}</h1>${project}<p class="lead">Call from your verified iPhone number.</p><div class="box"><p class="hint">Your Chert line</p><p class="line">${esc(view.line ?? "Line unavailable")}</p><p class="hint">Chert allowance: ${view.minutesLeft == null ? "check your Chert account" : `${view.minutesLeft} minutes remaining`}. Tavus bills conversation usage to your connected account.</p></div>${view.callsEnabled && view.line ? `<div class="actions"><a class="btn primary" href="facetime:${esc(view.line)}">FaceTime ${esc(name)}</a><a class="btn" href="/contact.vcf">Save contact</a></div><div class="qr"><img src="/qr.svg" alt="Scan with your iPhone camera to FaceTime this PAL" width="180" height="180"><p class="hint">Scan on your iPhone to call the same Chert line.</p></div>` : '<p class="notice">Calling is not available yet. Recheck your line and allowance with Chert.</p>'}<details><summary>Change PAL</summary>${form("/setup/refresh", '<div class="actions">' + button("Choose a different PAL", false) + "</div>")}</details><details><summary>Replace Tavus key</summary>${form("/setup/key", '<div class="field"><label for="key">New Tavus API key</label><input id="key" name="key" type="password" autocomplete="off" required maxlength="4096"></div><div class="actions">' + button("Replace key", false) + "</div>")}</details><div class="actions">${form("/disconnect", button("Disconnect", false))}</div>`;
      break;
    case "disconnecting":
      body =
        '<h1>Disconnecting</h1><p class="lead">New calls are blocked. We are ending the active call and removing your saved credentials.</p><p class="hint">You can close this page. Cleanup will continue automatically.</p>';
      break;
    case "disconnected":
      body = `<h1>PAL disconnected</h1><p class="lead">Your saved Tavus credential has been removed. Your PAL stays in Tavus.</p>${form("/setup/start", '<div class="actions">' + button("Connect again") + "</div>")}`;
      break;
    default:
      body = `<h1>Your PAL, on FaceTime.</h1><p class="lead">Bring your existing Tavus PAL to the FaceTime app on your iPhone.</p><div class="box"><p>1. Connect Chert and verify your phone.</p><p>2. Connect Tavus and choose your PAL.</p><p>3. FaceTime your PAL.</p></div>${form("/setup/start", '<div class="actions">' + button("Connect Chert") + "</div>")}<p class="hint">Use an eligible Chert line, or choose an available trial with its limits. No Chert project key needed.</p>`;
  }
  const title = "Tavus PAL on FaceTime | Chert";
  const description =
    "Call your existing Tavus PAL from FaceTime on your iPhone. Connect Chert, choose your PAL, and start a video conversation.";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><meta name="description" content="${description}"><link rel="canonical" href="${esc(origin)}/"><link rel="icon" type="image/png" href="${PREVIEW.src}"><meta property="og:type" content="website"><meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:url" content="${esc(origin)}/"><meta property="og:image" content="${esc(origin + PREVIEW.src)}"><meta property="og:image:width" content="894"><meta property="og:image:height" content="644"><meta property="og:image:alt" content="Colorful Nomi connector preview artwork"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${title}"><meta name="twitter:description" content="${description}"><meta name="twitter:image" content="${esc(origin + PREVIEW.src)}"><meta name="twitter:image:alt" content="Colorful Nomi connector preview artwork"><meta name="csrf-token" content="${csrf}"><style nonce="${nonce}">${style}</style><script nonce="${nonce}">try{const t=localStorage.getItem('tavus-theme');if(t==='dark'||t==='light')document.documentElement.dataset.theme=t}catch{}</script></head><body><main class="frame"><aside class="art" aria-hidden="true"><img src="${PREVIEW.src}" alt=""><div class="caption"><h2>A familiar face.</h2><p>A conversation that feels close.</p></div></aside><header class="bar"><div class="brand"><img src="${LOGO.src}" alt="Chert" width="1182" height="247"><span>Tavus</span></div><button class="theme" id="theme" aria-label="Switch color theme">◐</button></header><section class="panel"><div class="content"><p class="step">${view.step === "ready" ? "Ready to call" : view.step === "key" || view.step === "pals" ? "Step 2 of 3 · Connect Tavus" : "FaceTime for your PAL"}</p>${view.notice ? `<p class="notice" role="status">${esc(view.notice)}</p>` : ""}${body}${["signin", "key", "pals", "ready"].includes(view.step) ? form("/setup/start", '<div class="actions">' + button("Reconnect Chert", false) + "</div>") : ""}<p class="error" id="error" role="alert"></p><p class="notes">Chert connects the call. Tavus supplies your PAL’s face, voice, and conversation. Calling is limited to your verified phone during the pilot.</p></div></section></main><script nonce="${nonce}">
document.getElementById('theme').addEventListener('click',()=>{const e=document.documentElement;const dark=e.dataset.theme?e.dataset.theme==='dark':matchMedia('(prefers-color-scheme: dark)').matches;e.dataset.theme=dark?'light':'dark';try{localStorage.setItem('tavus-theme',e.dataset.theme)}catch{}});
document.querySelectorAll('form').forEach(form=>form.addEventListener('submit',async event=>{event.preventDefault();const buttons=form.querySelectorAll('button');buttons.forEach(b=>b.disabled=true);const error=document.getElementById('error');error.textContent='';try{const response=await fetch(form.action,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json','x-csrf-token':document.querySelector('meta[name=csrf-token]').content},body:JSON.stringify(Object.fromEntries(new FormData(form)))});const result=await response.json();if(!response.ok)throw Error(result.error||'Please try again.');location.assign('/')}catch(e){error.textContent=e.message;buttons.forEach(b=>b.disabled=false)}}));
${view.step === "disconnecting" ? "setTimeout(()=>location.reload(),5000);" : ""}</script></body></html>`;
}
