(() => {
  'use strict';
/* ======================= Top-level knobs ======================= */
let OTP_DELAY_SEC     = 5;   // Auto pre-wait before Send OTP
let VERIFY_DELAY_SEC  = 15;  // After OTP sent, wait before auto Verify
let GET_SLOT_DELAY_SEC= 5;   // After Verify Done ✓, wait before auto Get Slot
let CAP_DELAY_SEC     = 0;   // After Get Slot success, wait before auto Load Captcha
let PAYNOW_DELAY_SEC  = 1;  // After captcha token present, wait before auto Pay Now


  /* ======================= API URL Config ======================= */
  const SAME_ORIGIN_BASE  = location.origin;
  const API_OTP_PATH      = '/api/v2/payment/pay-otp-sent';
  const API_VERIFY_PATH   = '/api/v2/payment/pay-otp-verify';
  const API_SLOTS_PATH    = '/api/v2/payment/pay-slot-time';
  const API_PAYNOW_PATH   = '/api/v2/payment/h7j3wt-now-y0k3d6';

  /* ======================= Retry configuration ======================= */
  let maxretry = "infinity";               // "infinity" → retry forever (except NO_RETRY_STATUSES)
  let Delays   = [14, 15, 16, 17, 18];     // seconds (used for retry backoffs)
  const NO_RETRY_STATUSES = new Set([403, 402, 429, 422, 419, 401]);

  /* ======================= Globals / Host setup ======================= */
  const HOST_ID = 'monster_lab_checkout_host';
  document.getElementById(HOST_ID)?.remove();
  let closedByUser = false;
  const DEFAULT_TIME = '09:00 - 09:59';

  const todayYYYYMMDD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  };

  /* ========================= TOKEN HELPERS ========================= */
  const JWT_RX = /\b([A-Za-z0-9_-]{10,})\.([A-Za-z0-9_-]{10,})\.([A-Za-z0-9_-]{10,})\b/;
  function b64urlToUtf8(s){
    s = String(s).replace(/-/g,'+').replace(/_/g,'/');
    const pad = s.length % 4; if (pad) s += '='.repeat(4 - pad);
    try { return decodeURIComponent(escape(atob(s))); } catch(e){ return ''; }
  }
  function isLikelyJWT(str){
    const m = String(str||'').match(JWT_RX); if(!m) return '';
    try {
      const h = JSON.parse(b64urlToUtf8(m[1]));
      if(!h || typeof h!=='object' || !('alg' in h)) return '';
      return `${m[1]}.${m[2]}.${m[3]}`;
    } catch { return ''; }
  }
  function cleanBearer(s){
    if (!s) return '';
    const txt = String(s).trim().replace(/^Bearer\s+/i,'').replace(/["'`]/g,'');
    const j = isLikelyJWT(txt);
    return j ? `Bearer ${j}` : '';
  }
  function autoToken(){
    const keyHints=/access[_-]?token|id[_-]?token|auth|authorization|jwt|bearer/i;
    try{
      const keys=[...Array(localStorage.length)].map((_,i)=>localStorage.key(i));
      const pr=keys.filter(k=>keyHints.test(k)).concat(keys.filter(k=>!keyHints.test(k)));
      for(const k of pr){ const v=localStorage.getItem(k); const tok=cleanBearer(v); if(tok) return tok; }
    }catch{}
    try{
      const keys=[...Array(sessionStorage.length)].map((_,i)=>sessionStorage.key(i));
      const pr=keys.filter(k=>keyHints.test(k)).concat(keys.filter(k=>!keyHints.test(k)));
      for(const k of pr){ const v=sessionStorage.getItem(k); const tok=cleanBearer(v); if(tok) return tok; }
    }catch{}
    try{ for(const c of document.cookie.split(';')){ const tok=cleanBearer(c); if(tok) return tok; } }catch{}
    try{
      const names=Object.keys(window).filter(n=>keyHints.test(n)).slice(0,200);
      for(const n of names){
        let val; try{ val=window[n]; }catch{ val=''; }
        if(typeof val==='string'){ const tok=cleanBearer(val); if(tok) return tok; }
        else if(val && typeof val==='object'){ const s=JSON.stringify(val); const tok=cleanBearer(s); if(tok) return tok; }
      }
    }catch{}
    return '';
  }

  /* ========================= StopHub ========================= */
  const StopHub = (() => {
    let epoch = 0;
    const controllers = new Set();
    const timers = new Set();

    function registerController(ctrl){ controllers.add(ctrl); }
    function unregisterController(ctrl){ controllers.delete(ctrl); }

    function sleep(ms, myEpoch){
      return new Promise((resolve, reject) => {
        const id = setTimeout(() => {
          timers.delete(id);
          if (myEpoch !== epoch) { reject(new Error('stopped')); return; }
          resolve();
        }, ms);
        timers.add(id);
      });
    }

    function stopAll(){
      epoch++; // invalidate in-flight sleeps
      for (const c of controllers) { try { c.abort(); } catch {} }
      controllers.clear();
      for (const t of timers) { clearTimeout(t); }
      timers.clear();
    }

    function getEpoch(){ return epoch; }

    return { registerController, unregisterController, sleep, stopAll, getEpoch };
  })();

  /* ========================= UI ========================= */
  function mount(){
    if (closedByUser) return;

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:auto;';
    const shadow = host.attachShadow({mode:'open'});

    shadow.innerHTML = `
      <style>
        :host,*{box-sizing:border-box}
        .wrap{position:fixed;left:20px;top:20px;width:360px;background:#0e1230;color:#e9eef7;border-radius:14px;box-shadow:0 14px 38px rgba(0,0,0,.35);user-select:none;}
        .hdr{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;background:#1b255a;cursor:move;border-radius:14px 14px 0 0;}
        .title{font-weight:700;font-size:14px}
        .btns{display:flex;gap:6px}
        .icon{width:28px;height:28px;border:0;border-radius:8px;display:grid;place-items:center;background:rgba(255,255,255,.12);color:#fff;cursor:pointer;padding:0;}
        .icon:hover{background:rgba(255,255,255,.20)}
        .chev svg{width:14px;height:14px;transition:transform .22s ease}
        .collapsed .chev svg{transform:rotate(180deg)}
        .body{background:#0f1433;overflow:hidden;transition:height .24s ease,opacity .22s ease;opacity:1;border-radius:0 0 14px 14px}
        .closing{transition:opacity .20s ease,transform .20s ease;opacity:0;transform:scale(.98)}

        .row{display:flex;gap:8px;width:100%}
        .p10{padding:10px}
        .btn{height:32px;border-radius:10px;border:1px solid rgba(255,255,255,.14);padding:0 10px;display:inline-grid;place-items:center;cursor:pointer;font-weight:700;background:#2a3a78;color:#fff;font-size:12px;flex:1;}
        .btn:hover{filter:brightness(1.06)}
        .btn-red{background:#cf2f45}
        .btn-green{background:#20b26b}
        .btn-cyan{background:#1aa8a8}
        .btn-orange{background:#e68a00}
        .btn:disabled{opacity:.6;cursor:not-allowed}

        .tokenField{flex:1;height:32px;border-radius:10px;border:1px dashed rgba(255,255,255,.18);background:rgba(0,0,0,.18);color:#b9c6ff;display:flex;align-items:center;padding:0 10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,monospace;font-size:11px;cursor:copy;}
        .tokenField.copied{outline:2px solid rgba(99,255,174,.6)}
        .tokenMsg{font-size:11px; padding:2px 4px; min-height:14px;}
        .ok{color:#20b26b;}
        .bad{color:#cf2f45;}

        .toggle{height:40px;min-width:70px;border-radius:10px;border:1px solid rgba(255,255,255,.14);display:grid;place-items:center;font-weight:700;color:#fff;cursor:pointer;font-size:12px;line-height:1.1;text-align:center;}
        .toggle span{font-weight:800}
        .retry.on{background:#4169ff}
        .retry.off{background:#1f2a5e}
        .auto.on{background:#20b26b}
        .auto.off{background:#1f5e3f}

        .delays{flex:1;min-width:120px;height:40px;display:flex;flex-direction:column;justify-content:center;}
        .delays .input{height:28px;border-radius:8px;border:1px solid rgba(255,255,255,.16);background:rgba(0,0,0,.20);color:#fff;padding:0 8px;font-size:12px;outline:none;}
        .hint{font-size:11px; opacity:.9; padding:0 4px 2px 4px; white-space:normal;}

        .otpInput{height:32px;border-radius:10px;border:1px solid rgba(255,255,255,.18);background:#0b102a;color:#fff;padding:0 10px;font-size:14px;letter-spacing:2px;text-align:center;flex:1; outline:none;}

        .labelLine{width:100%; font-size:12px; opacity:.9; padding:2px 4px;}

        .dateInput,.timeSelect,.captchaInput{height:32px;border-radius:10px;border:1px solid rgba(255,255,255,.18);background:#0b102a;color:#fff;padding:0 10px;font-size:12px;flex:1; outline:none;}
        .dateInput::-webkit-calendar-picker-indicator { filter: invert(1); cursor: pointer; }

        .btnClear{flex:0 0 auto; min-width:64px;}
        .statusDot{width:10px;height:10px;border-radius:999px;align-self:center;flex:0 0 10px;border:1px solid rgba(0,0,0,.35);}
        .statusDot.bad{background:#d12a38;}
        .statusDot.ok{background:#20b26b;}
      </style>

      <div class="wrap" id="wrap">
        <div class="hdr" id="hdr" title="Drag to move">
          <div class="title">Monster LAB Checkout Infinity Image 2.0</div>
          <div class="btns">
            <button class="icon chev" id="btnCollapse" title="Collapse / Expand">
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12 15.5c-.32 0 -.63-.12 -.87-.36l-5.3-5.3a1.24 1.24 0 0 1 1.75-1.75L12 12.83l-4.72-4.74a1.24 1.24 0 1 1 1.75 1.75l-5.3 5.3c-.24 .24 -.55 .36 -.87 .36z"/>
              </svg>
            </button>
            <button class="icon" id="btnClose" title="Close">✕</button>
          </div>
        </div>

        <div class="body" id="body">
          <div class="p10" style="display:flex;flex-direction:column;gap:8px;">

            <div class="row">
              <button class="btn" id="btnScan">Scan Token</button>
              <div class="tokenField" id="tokenField">Bearer —</div>
            </div>
            <div class="tokenMsg" id="tokenMsg"></div>

            <div class="row">
              <div class="toggle retry on" id="btnRetry">Retry<br><span id="retryState">ON</span></div>
              <div class="delays">
                <input class="input" id="delaysInput" placeholder="12,13,14,10,11">
              </div>
              <div class="toggle auto on" id="btnAuto">Auto<br><span id="autoState">ON</span></div>
            </div>
            <div class="hint" id="delaysHint"></div>

            <div class="row">
              <button class="btn btn-orange" id="btnResendOTP">Resend OTP</button>
              <button class="btn btn-green"  id="btnSendOTP">Send OTP</button>
            </div>
            <div class="row">
              <input class="otpInput" id="otpInput" inputmode="text" placeholder="Enter OTP">
              <button class="btn btn-green" id="btnVerifyOTP" disabled>Verify OTP</button>
            </div>

            <div class="labelLine">Appointment Date</div>
            <div class="row">
              <input type="date" class="dateInput" id="apptDate">
              <button class="btn btn-cyan" id="btnGetSlot">Get Slot</button>
            </div>

            <div class="labelLine">Appointment Time</div>
            <div class="row">
              <select class="timeSelect" id="apptTime">
                <option value="09:00 - 09:59">09:00 - 09:59</option>
                <option value="10:00 - 10:59">10:00 - 10:59</option>
                <option value="11:00 - 11:59">11:00 - 11:59</option>
                <option value="12:00 - 12:59">12:00 - 12:59</option>
              </select>
              <button class="btn btn-cyan" id="btnLoadCaptcha">Load Captcha</button>
            </div>

            <div class="labelLine">Image Captcha Token</div>
            <div class="row">
              <input id="captchaInput" class="captchaInput" placeholder="Auto / Paste">
              <button class="btn btn-cyan btnClear" id="btnCaptchaClear">Clear</button>
              <div class="statusDot bad" id="captchaStatus"></div>
            </div>

            <div class="row">
              <button class="btn btn-red"   id="btnStopAll" style="flex:1">Stop All</button>
              <button class="btn btn-green" id="btnPayNow"  style="flex:1">Pay Now</button>
            </div>

          </div>
        </div>
      </div>
    `;

    (document.body||document.documentElement).appendChild(host);

    /* ---------- Refs ---------- */
    const wrap  = shadow.getElementById('wrap');
    const hdr   = shadow.getElementById('hdr');
    const body  = shadow.getElementById('body');
    const btnCol= shadow.getElementById('btnCollapse');
    const btnX  = shadow.getElementById('btnClose');

    const btnRetry=shadow.getElementById('btnRetry');
    const retryState=shadow.getElementById('retryState');
    const btnAuto=shadow.getElementById('btnAuto');
    const autoState=shadow.getElementById('autoState');
    const delaysInput=shadow.getElementById('delaysInput');
    const delaysHint=shadow.getElementById('delaysHint');

    const tokenField=shadow.getElementById('tokenField');
    const tokenMsg=shadow.getElementById('tokenMsg');
    const btnScan=shadow.getElementById('btnScan');

    const btnResendOTP=shadow.getElementById('btnResendOTP');
    const btnSendOTP=shadow.getElementById('btnSendOTP');
    const otpInput=shadow.getElementById('otpInput');
    const btnVerifyOTP=shadow.getElementById('btnVerifyOTP');

    const apptDate=shadow.getElementById('apptDate');
    const btnGetSlot=shadow.getElementById('btnGetSlot');
    const apptTime=shadow.getElementById('apptTime');
    const btnLoadCaptcha=shadow.getElementById('btnLoadCaptcha');

    const captchaInput=shadow.getElementById('captchaInput');
    const btnCaptchaClear=shadow.getElementById('btnCaptchaClear');
    const captchaStatus=shadow.getElementById('captchaStatus');

    const btnStopAll=shadow.getElementById('btnStopAll');
    const btnPayNow=shadow.getElementById('btnPayNow');

    /* ---------- Utils ---------- */
    function renderGatewayFooter(shRoot, url) {
      try{
        if (!shRoot) return;
        let footer = shRoot.getElementById('__ml_footer');
        if (!footer) {
          footer = document.createElement('div');
          footer.id = '__ml_footer';
          footer.style.cssText = `
            margin-top:10px; padding:8px; border-top:1px solid rgba(255,255,255,.12);
            display:flex; gap:8px; align-items:center; flex-wrap:wrap;
            font-size:12px; line-height:1.3;
          `;
          (shRoot.querySelector('.p10') || shRoot.host).appendChild(footer);
        }
        footer.innerHTML = '';
        const lbl = document.createElement('div');
        lbl.textContent = 'Payment Gateway URL:';
        lbl.style.opacity = '0.85';

        const a = document.createElement('a');
        a.href = url || '#';
        a.textContent = url || 'Gateway URL missing';
        a.target = '_blank';
        a.rel = 'noopener';
        a.style.cssText = `max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:inline-block; text-decoration:underline;`;

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.textContent = 'Copy';
        copyBtn.style.cssText = `padding:4px 8px; border-radius:6px; border:0; background:#2ecc71; color:#000; cursor:pointer; font-weight:600;`;
        copyBtn.addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(url || ''); copyBtn.textContent = 'Copied ✓'; }
          catch { copyBtn.textContent = 'Copy failed'; }
          setTimeout(()=> copyBtn.textContent='Copy', 1500);
        });

        footer.append(lbl, a, copyBtn);
      }catch(_){}
    }

    const stop = e => { e.preventDefault(); e.stopImmediatePropagation(); };

    const today = todayYYYYMMDD();
    apptDate.value = '';
    apptDate.min   = today;
    apptTime.value = DEFAULT_TIME;

    /* ---------- Collapse / Expand ---------- */
    let anim = false;
    btnCol.addEventListener('click', e => {
      stop(e);
      if (anim) return; anim = true;
      const collapsed = wrap.classList.toggle('collapsed');
      if (collapsed) {
        body.style.height = body.scrollHeight + 'px';
        requestAnimationFrame(() => { body.style.height = '0px'; body.style.opacity='0'; });
      } else {
        body.style.opacity='1';
        body.style.height = (body.scrollHeight || 1) + 'px';
      }
      setTimeout(() => { if(!collapsed) body.style.height = body.scrollHeight + 'px'; anim=false; }, 260);
    }, {capture:true, passive:false});

    /* ---------- Close ---------- */
    btnX.addEventListener('click', e => {
      stop(e);
      closedByUser = true;
      wrap.classList.add('closing');
      setTimeout(() => host.remove(), 210);
    }, {capture:true, passive:false});

    /* ---------- Drag ---------- */
    let dragging=false, pid=null, dx=0, dy=0;
    hdr.addEventListener('pointerdown', e => {
      if (e.target.closest('.icon')) return;
      stop(e);
      if (wrap.classList.contains('collapsed')) return;
      pid = e.pointerId; try { hdr.setPointerCapture(pid); } catch {}
      const r = wrap.getBoundingClientRect(); dx = e.clientX - r.left; dy = e.clientY - r.top; dragging=true;
    }, {capture:true, passive:false});
    hdr.addEventListener('pointermove', e => { if (!dragging) return; stop(e); wrap.style.left = (e.clientX - dx) + 'px'; wrap.style.top  = (e.clientY - dy) + 'px'; }, {capture:true, passive:false});
    hdr.addEventListener('pointerup', () => { dragging=false; }, {capture:true, passive:false});
    addEventListener('pointerup', () => { dragging=false; }, {capture:true, passive:false});

    /* ---------- Toggles ---------- */
    const setRetry = on => { btnRetry.classList.toggle('on',on); btnRetry.classList.toggle('off',!on); retryState.textContent=on?'ON':'OFF'; };
    const setAuto  = on => { btnAuto .classList.toggle('on',on); btnAuto .classList.toggle('off',!on); autoState.textContent =on?'ON':'OFF'; };
    setRetry(true); setAuto(true);
    btnRetry.addEventListener('click', e => { stop(e); setRetry(!btnRetry.classList.contains('on')); });
    btnAuto .addEventListener('click', e => { stop(e); setAuto (!btnAuto .classList.contains('on')); });

    /* ---------- Delays ---------- */
    function renderDelaysHint() {
      const retryText = (String(maxretry).toLowerCase() === 'infinity') ? '∞' : String(maxretry);
      delaysHint.textContent = `Delays: [${Delays.join(', ')}] • Retries: ${retryText}`;
    }
    function parseDelaysText(txt){
      const arr = String(txt||'').split(/[,\s]+/).map(s=>Number(s)).filter(n=>Number.isFinite(n) && n>0);
      return arr.length ? arr : Delays.slice();
    }
    delaysInput.value = Delays.join(',');
    renderDelaysHint();
    delaysInput.addEventListener('input', e => { e.target.value = e.target.value.replace(/[^0-9,\s]/g,'').replace(/\s+/g,''); });
    function commitDelays(){ Delays = parseDelaysText(delaysInput.value); renderDelaysHint(); console.log('Updated Delays:', Delays); }
    delaysInput.addEventListener('blur', commitDelays);
    delaysInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); commitDelays(); } });

    /* ---------- Token scan ---------- */
    function setTokenField(val){
      tokenField.textContent = val && val.startsWith('Bearer ') ? val : 'Bearer —';
      tokenField.title = tokenField.textContent;
    }
    function scanAndFeedback(){
      const tok = autoToken();
      if (tok) { setTokenField(tok); tokenMsg.textContent = '✅ Valid token found'; tokenMsg.className = 'tokenMsg ok'; console.log('Valid token:', tok); }
      else     { setTokenField('');  tokenMsg.textContent = '❌ No valid token found'; tokenMsg.className = 'tokenMsg bad'; console.log('No valid token found.'); }
      return tok;
    }
    scanAndFeedback();
    btnScan.addEventListener('click', e => { stop(e); scanAndFeedback(); });
    tokenField.addEventListener('click', async e => {
      stop(e);
      const raw = tokenField.textContent || '';
      const jwt = isLikelyJWT(raw.replace(/^Bearer\s*/,'').trim());
      if (!jwt) return;
      try { await navigator.clipboard.writeText(jwt); tokenField.classList.add('copied'); setTimeout(()=>tokenField.classList.remove('copied'),600); } catch {}
    });

    /* ---------- Captcha -> status dot ---------- */
    function updateCaptchaStatus(){
      const has = (captchaInput.value||'').trim().length > 0;
      captchaStatus.classList.toggle('ok', has);
      captchaStatus.classList.toggle('bad', !has);
    }
    captchaInput.addEventListener('input', updateCaptchaStatus);
    captchaInput.addEventListener('paste', () => setTimeout(updateCaptchaStatus,0));
    btnCaptchaClear.addEventListener('click', e => { stop(e); captchaInput.value=''; updateCaptchaStatus(); });

    /* =================================================================
       ===== OTP + Get Slot wiring (Auto + retry countdowns) ===========
       ================================================================= */
    const otpState = { sending:false, resending:false, verifying:false, lastClickAt:0 };
    OTP_DELAY_SEC
    VERIFY_DELAY_SEC

    function getRetryOn(){ return btnRetry.classList.contains('on'); }
    function getAutoOn(){  return btnAuto .classList.contains('on'); }
    function getCaptcha(){ return (captchaInput.value || '').trim(); }
    function getBearer(){
      const tf = tokenField.textContent || '';
      const cleaned = cleanBearer(tf.replace(/^Bearer\s*/i,''));
      return cleaned || autoToken();
    }
    function setBtnBusy(el, txt){ if (!el) return; el.dataset._prev = el.textContent; el.textContent = txt; el.disabled = true; }
    function setBtnIdle(el){ if (!el) return; el.textContent = el.dataset._prev || el.textContent; el.disabled = false; }
    function* delayGen(){ let i=0; while(true){ const n = Number(Delays[i % Delays.length]) || 3; i++; yield Math.max(1, n|0); } }
    function shouldRetry(status, attempt){
      if (!getRetryOn()) return false;
      if (NO_RETRY_STATUSES.has(status)) return false;
      if (String(maxretry).toLowerCase() !== 'infinity') {
        const cap = Number(maxretry) || 0; if (attempt >= cap) return false;
      }
      return status >= 500 || status === 0;
    }
    async function perSecondSleep(totalSec, onTick){
      const myEpoch = StopHub.getEpoch();
      for (let s = totalSec; s > 0; s--){
        onTick?.(s);
        await StopHub.sleep(1000, myEpoch);
      }
    }
    async function smartPOST(path, data, onRetryTick){
      const bearer = getBearer();
      if (!bearer) throw new Error('Bearer missing');
      const headers = { 'content-type':'application/json', 'accept':'application/json', 'authorization': bearer };
      const delays = delayGen();
      let attempt = 0;
      while(true){
        attempt++;
        const ctrl = new AbortController();
        StopHub.registerController(ctrl);
        try{
          const res = await fetch(SAME_ORIGIN_BASE + path, {
            method:'POST', headers, body: JSON.stringify(data || {}),
            signal: ctrl.signal, credentials:'include', mode:'cors'
          });
          const status = res.status;
          let json = null; try { json = await res.json(); } catch{}
          StopHub.unregisterController(ctrl);

          if (res.ok) return { ok:true, status, json };
          if (status === 403) return { ok:false, status, json };
          if (!shouldRetry(status, attempt)) return { ok:false, status, json };

          const secTotal = Number(delays.next().value) || 1;
          await perSecondSleep(secTotal, (secLeft) => onRetryTick?.(attempt, secLeft, secTotal));
          continue;
        } catch(err){
          StopHub.unregisterController(ctrl);
          if (!shouldRetry(0, attempt)) return { ok:false, status:0, json:null, error:String(err?.message||err) };
          const secTotal = Number(delays.next().value) || 1;
          await perSecondSleep(secTotal, (secLeft) => onRetryTick?.(attempt, secLeft, secTotal));
          continue;
        }
      }
    }

    // Message helpers
    function showMsg(text, kind='info', persist=false, mode='sticky-any'){
      tokenMsg.textContent = text;
      tokenMsg.className = 'tokenMsg ' + (kind==='error' ? 'bad' : (kind==='ok'?'ok':''));
      if (persist) { tokenMsg.dataset.persist = '1'; tokenMsg.dataset.mode = mode; }
      else { delete tokenMsg.dataset.persist; delete tokenMsg.dataset.mode; }
    }
    function clearStickyOnNextClick(){
      const clear = () => {
        if (tokenMsg.dataset.persist === '1' && tokenMsg.dataset.mode === 'sticky-any') {
          showMsg('');
        }
        window.removeEventListener('click', clear, true);
      };
      window.addEventListener('click', clear, true);
    }
    function clearIfStickyAny(){
      if (tokenMsg.dataset.persist === '1' && tokenMsg.dataset.mode === 'sticky-any') showMsg('');
    }
    async function countdownButton(el, baseLabel, seconds){
      await perSecondSleep(seconds, (secLeft) => { el.textContent = `${baseLabel} (${secLeft}s)`; });
      el.textContent = baseLabel;
    }
    function allowClick(){
      const now = Date.now();
      if (now - otpState.lastClickAt < 300) return false;
      otpState.lastClickAt = now;
      return true;
    }

    // OTP input (no limit)
    const normOTP = v => String(v||'').replace(/[^a-zA-Z0-9]/g,'');
    otpInput.addEventListener('input', () => {
      otpInput.value = normOTP(otpInput.value);
      btnVerifyOTP.disabled = (otpInput.value.length < 1);
    });
    try { otpInput.setAttribute('inputmode','text'); otpInput.removeAttribute('maxlength'); if(!otpInput.placeholder) otpInput.placeholder='Enter OTP'; } catch {}

    for (const el of [btnSendOTP, btnResendOTP, btnVerifyOTP, btnPayNow, btnGetSlot, btnLoadCaptcha, btnStopAll]) {
      el?.addEventListener('click', () => { clearIfStickyAny(); }, {capture:true});
    }

    function setApptTimeFromDisplay(timeDisplay){
      const desired = String(timeDisplay||'').trim();
      const options = Array.from(apptTime.options).map(o=>o.value);
      if (desired && options.includes(desired)) {
        apptTime.value = desired;
      } else if (desired) {
        const opt = document.createElement('option');
        opt.value = desired; opt.textContent = desired;
        apptTime.appendChild(opt);
        apptTime.value = desired;
      } else {
        apptTime.value = DEFAULT_TIME;
      }
    }

    /* ================== SEND OTP ================== */
    btnSendOTP.addEventListener('click', async (e) => {
      stop(e);

      if (btnSendOTP.dataset.done === '1'){
        btnSendOTP.dataset.done = '';
        btnSendOTP.textContent = 'Send OTP';
        btnVerifyOTP.textContent = 'Verify OTP';
        btnVerifyOTP.disabled = (normOTP(otpInput.value).length < 1);
        showMsg('');
        return;
      }

      if (!allowClick() || otpState.sending) return;
      otpState.sending = true;

      try {
        if (btnAuto.classList.contains('on')) {
          setBtnBusy(btnSendOTP, 'Send OTP');
          await countdownButton(btnSendOTP, 'Send OTP', OTP_DELAY_SEC);
        }
        setBtnBusy(btnSendOTP, 'Sending…');

        const payload = { resend: 0 };
        const cap = getCaptcha(); if (cap) payload.captcha_token = cap;

        const r = await smartPOST(API_OTP_PATH, payload, (attempt, secLeft) => {
          btnSendOTP.textContent = `Retry #${attempt} in (${secLeft}s)`;
        });

        if (r.status === 403) {
          showMsg('Cloud Validation — Solve this', 'error', true, 'sticky-any');
          clearStickyOnNextClick();
          return;
        }
        if (r.ok) {
          btnSendOTP.textContent = 'Done ✓';
          btnSendOTP.dataset._prev = btnSendOTP.textContent;btnSendOTP.dataset.done = '1';
          showMsg('SMS sent successfully.', 'ok');
          btnVerifyOTP.disabled = (normOTP(otpInput.value).length < 1);
          if (btnAuto.classList.contains('on')) {
            await countdownButton(btnVerifyOTP, 'Verify OTP', VERIFY_DELAY_SEC);
          }
        } else {
          showMsg(`Send OTP failed (${r.status || 'ERR'}).`, 'error');
        }
      } catch(err){
        showMsg(`Send OTP error: ${err?.message || err}`, 'error');
      } finally {
        setBtnIdle(btnSendOTP);
        otpState.sending = false;
      }
    });

    /* ================= RESEND OTP ================= */
    btnResendOTP.addEventListener('click', async (e) => {
      stop(e);
      if (!allowClick() || otpState.resending) return;
      otpState.resending = true;

      try {
        setBtnBusy(btnResendOTP, 'Resending…');

        const payload = { resend: 1 };
        const cap = getCaptcha(); if (cap) payload.captcha_token = cap;

        const r = await smartPOST(API_OTP_PATH, payload, (attempt, secLeft) => {
          btnResendOTP.textContent = `Retry #${attempt} in (${secLeft}s)`;
        });

        if (r.status === 403) {
          showMsg('Cloud Validation — Solve this', 'error', true, 'sticky-any');
          clearStickyOnNextClick();
          return;
        }
        if (r.ok) {
          btnSendOTP.textContent = 'Done ✓';
          btnSendOTP.dataset.done = '1';
          showMsg('SMS resent successfully.', 'ok');
          btnVerifyOTP.disabled = (normOTP(otpInput.value).length < 1);
          if (btnAuto.classList.contains('on')) {
            await countdownButton(btnVerifyOTP, 'Verify OTP', VERIFY_DELAY_SEC);
          }
        } else {
          showMsg(`Resend OTP failed (${r.status || 'ERR'}).`, 'error');
        }
      } catch(err){
        showMsg(`Resend OTP error: ${err?.message || err}`, 'error');
      } finally {
        setBtnIdle(btnResendOTP);
        otpState.resending = false;
      }
    });

    /* ======================= VERIFY OTP ======================= */
    btnVerifyOTP.addEventListener('click', async (e) => {
      stop(e);
      if (!allowClick() || otpState.verifying) return;
      const otpStr = normOTP(otpInput.value || '');
      if (otpStr.length < 1) return;
      otpState.verifying = true;

      try {
        setBtnBusy(btnVerifyOTP, 'Verifying…');

        const payload = { otp: String(otpStr) };
        const cap = getCaptcha(); if (cap) payload.captcha_token = cap;

        const r = await smartPOST(API_VERIFY_PATH, payload, (attempt, secLeft) => {
          btnVerifyOTP.textContent = `Retry #${attempt} in (${secLeft}s)`;
        });

        if (r.status === 403) {
          showMsg('Cloud Validation — Solve this', 'error', true, 'sticky-any');
          clearStickyOnNextClick();
          return;
        }
        if (r.ok) {
          showMsg('OTP verified successfully.', 'ok');
          btnVerifyOTP.textContent = 'Verify Done ✓';
          btnVerifyOTP.dataset.done = '1';
          try{ if (btnAuto.classList.contains('on')) { (async()=>{ await countdownButton(btnGetSlot,'Get Slot',GET_SLOT_DELAY_SEC); if (btnAuto.classList.contains('on')) btnGetSlot.click(); })(); } }catch{}
          btnVerifyOTP.dataset._prev = btnVerifyOTP.textContent;
          try {
            const d = r.json?.data?.slot_dates;
            let dateFromResp = '';
            if (Array.isArray(d) && d.length) dateFromResp = String(d[0] || '').trim();
            else if (typeof d === 'string') dateFromResp = d.trim();
            if (dateFromResp && /^\d{4}-\d{2}-\d{2}$/.test(dateFromResp)) {
              const min = apptDate.min || '';
              apptDate.value = (min && dateFromResp < min) ? min : dateFromResp;
              showMsg(`Appointment date set to ${apptDate.value}.`, 'ok');
            }
          } catch {}
        } else {
          showMsg(`Verify failed (${r.status || 'ERR'}).`, 'error');
        }
      } catch(err){
        showMsg(`Verify error: ${err?.message || err}`, 'error');
      } finally {
        setBtnIdle(btnVerifyOTP);
        otpState.verifying = false;
      }
    });

    /* =================== GET SLOT =================== */
    btnGetSlot.addEventListener('click', async (e) => {
      stop(e);
      if (btnGetSlot.dataset.busy === '1') return;
      btnGetSlot.dataset.busy = '1';

      try {
        setBtnBusy(btnGetSlot, 'Get Slot…');

        const chosen = (apptDate.value || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(chosen)) {
          showMsg('Please select a valid appointment date.', 'error');
          return;
        }
        const payload = { appointment_date: chosen };

        const r = await smartPOST(API_SLOTS_PATH, payload, (attempt, secLeft) => {
          btnGetSlot.textContent = `Retry #${attempt} in (${secLeft}s)`;
          btnGetSlot.dataset._prev = btnGetSlot.textContent;
        });

        if (r.status === 403) {
          showMsg('Cloud Validation — Solve this', 'error', true, 'sticky-any');
          clearStickyOnNextClick();
          return;
        }
        if (r.ok) {
          let available = 0;
          let timeDisplay = '';
          let hasTimes = false;
          try {
            const times = r.json?.data?.slot_times;
            if (Array.isArray(times) && times.length) {
              hasTimes = true;
              const first = times[0] || {};
              available = Number.isFinite(first.availableSlot) ? first.availableSlot : 0;
              timeDisplay = String(first.time_display || '').trim();
            } else {
              hasTimes = false;
            }
          } catch {}

          if (hasTimes && Number(available) > 0) {
            btnGetSlot.textContent = `Available Slot:${available}`;
            btnGetSlot.dataset._prev = btnGetSlot.textContent;btnGetSlot.dataset.done = '1';
            const msg = `Slot Found (${available}) Time: "${timeDisplay || DEFAULT_TIME}"`;
            showMsg(msg, 'ok', true, 'until-done');
            setApptTimeFromDisplay(timeDisplay || DEFAULT_TIME);
            try{ if (btnAuto.classList.contains('on')) { (async()=>{ 
              await countdownButton(btnLoadCaptcha,'Load Captcha',CAP_DELAY_SEC); if (!btnAuto.classList.contains('on')) return; btnLoadCaptcha.click();
              const t0 = Date.now(); 
              while(btnAuto.classList.contains('on')){ const v=(captchaInput.value||'').trim(); if(v) break; if(Date.now()-t0>60000) break; await new Promise(r=>setTimeout(r,250)); }
              await countdownButton(btnPayNow,'Pay Now',PAYNOW_DELAY_SEC); if (btnAuto.classList.contains('on')) btnPayNow.click();
            })(); } }catch{}
          } else {
            btnGetSlot.textContent = 'Available Slot:0';
            btnGetSlot.dataset._prev = btnGetSlot.textContent;btnGetSlot.dataset.done = '1';
            showMsg('No Slot Go Next Your Luck', 'ok', true, 'until-done');
            setApptTimeFromDisplay(DEFAULT_TIME);
            try{ if (btnAuto.classList.contains('on')) { (async()=>{ 
              await countdownButton(btnLoadCaptcha,'Load Captcha',CAP_DELAY_SEC); if (!btnAuto.classList.contains('on')) return; btnLoadCaptcha.click();
              const t0 = Date.now(); 
              while(btnAuto.classList.contains('on')){ const v=(captchaInput.value||'').trim(); if(v) break; if(Date.now()-t0>60000) break; await new Promise(r=>setTimeout(r,250)); }
              await countdownButton(btnPayNow,'Pay Now',PAYNOW_DELAY_SEC); if (btnAuto.classList.contains('on')) btnPayNow.click();
            })(); } }catch{}
          }

          try {
            const dates = r.json?.data?.slot_dates;
            const d0 = Array.isArray(dates) && dates.length ? String(dates[0]||'').trim() : '';
            if (d0 && /^\d{4}-\d{2}-\d{2}$/.test(d0)) apptDate.value = d0;
          } catch {}
        } else {
          showMsg(`Get Slot failed (${r.status || 'ERR'}).`, 'error');
        }
      } catch (err) {
        showMsg(`Get Slot error: ${err?.message || err}`, 'error');
      } finally {
        setBtnIdle(btnGetSlot);
        btnGetSlot.dataset.busy = '';
      }
    });

    /* ================ STOP ALL ================= */
    btnStopAll.addEventListener('click', (e) => {
      stop(e);
      StopHub.stopAll();
      otpState.sending = false;
      otpState.resending = false;
      otpState.verifying = false;
      btnSendOTP.disabled = false;
      btnResendOTP.disabled = false;
      btnVerifyOTP.disabled = false;
      btnGetSlot.disabled = false;
      btnGetSlot.dataset.busy = '';
      if (/^Retry #\d+ in \(\d+s\)$/.test(btnSendOTP.textContent) || btnSendOTP.textContent.startsWith('Send OTP (')) btnSendOTP.textContent = 'Send OTP';
      if (/^Retry #\d+ in \(\d+s\)$/.test(btnResendOTP.textContent)) btnResendOTP.textContent = 'Resend OTP';
      if (/^Retry #\d+ in \(\d+s\)$/.test(btnVerifyOTP.textContent) || btnVerifyOTP.textContent.startsWith('Verify OTP (')) btnVerifyOTP.textContent = 'Verify OTP';
      if (/^Retry #\d+ in \(\d+s\)$/.test(btnGetSlot.textContent)) btnGetSlot.textContent = 'Get Slot';
      btnGetSlot.dataset._prev = btnGetSlot.textContent;
      if (/^Retry #\d+ in \(\d+s\)$/.test(btnPayNow.textContent) || btnPayNow.textContent.startsWith('Pay Now (')) btnPayNow.textContent = 'Pay Now';
      btnPayNow.disabled = false;
    });

    /* ================ Pay Now (unchanged) ================= */
    btnPayNow.addEventListener('click', async (e)=>{
      stop(e);
      const date         = (apptDate.value || '').trim();
      const selectedTime = (apptTime.value || '').trim() || DEFAULT_TIME;
      const capTok       = (captchaInput?.value || '').trim();
      const selectedSlot = window.__selectedSlot || null;

      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { showMsg('Please select a valid appointment date (YYYY-MM-DD).', 'error'); try { apptDate.focus(); } catch {} return; }
      if (!capTok) { showMsg('Solve the Turnstile captcha to obtain a token.', 'error'); try { captchaInput.focus(); } catch {} return; }

      try {
        setBtnBusy(btnPayNow, 'Pay Now…');
        const payload = {
          appointment_date: date,
          appointment_time: selectedTime,
          k5t0g8_token_y4v9f6: capTok,
          selected_payment: {
            name: 'VISA',
            slug: 'visacard',
            link: 'https://securepay.sslcommerz.com/gwprocess/v4/image/gw1/visa.png'
          },
          slot_time_id: selectedSlot?.id ?? undefined,
          hour: Number.isFinite(selectedSlot?.hour) ? selectedSlot.hour : undefined
        };

        const r = await smartPOST(API_PAYNOW_PATH, payload, (attempt, secLeft) => {
          btnPayNow.textContent = `Retry #${attempt} in (${secLeft}s)`;
        });

        if (r && r.status === 403) {
          showMsg('Cloud Validation — Solve this', 'error', true, 'sticky-any');
          if (typeof clearStickyOnNextClick === 'function') clearStickyOnNextClick();
          return;
        }

        if (r && r.ok) {
          let body = r.json || null;
          try { if (!body && typeof r.text === 'string') body = JSON.parse(r.text); } catch {}
          const gwUrl = body?.data?.url || '';
          btnPayNow.textContent = 'Hunting Time ✓';
          btnPayNow.dataset._prev = btnPayNow.textContent;
          showMsg('Payment request accepted. Redirect prepared.', 'ok');
          if (gwUrl) {
            try { window.open(gwUrl, '_blank', 'noopener,noreferrer'); } catch {}
            try { renderGatewayFooter(shadow, gwUrl); } catch {}
          } else {
            try { renderGatewayFooter(shadow, 'Gateway URL missing'); } catch {}
          }
        } else {
          const st = r && (r.status || r.statusCode);
          showMsg(`Pay Now failed (${st || 'ERR'}).`, 'error');
        }
      } catch (err) {
        showMsg(`Pay Now error: ${err?.message || err}`, 'error');
      } finally {
        setBtnIdle(btnPayNow);
      }
    });

    /* =====================================================================
   ========== Image Captcha Popup (robust delegated bindings) ===========
   ===================================================================== */

function ensureCaptchaModal(shRoot) {
  let modal = shRoot.getElementById('__ml_captcha_modal');
  if (modal) return modal;
  modal = document.createElement('div');
  modal.id = '__ml_captcha_modal';
  modal.style.cssText = 'position:fixed;inset:0;display:none;place-items:center;background:rgba(0,0,0,.45);z-index:2147483647;';
  modal.innerHTML = `
    <div style="width:320px;max-width:90vw;background:#0f1433;color:#e9eef7;border-radius:12px;box-shadow:0 12px 30px rgba(0,0,0,.35);padding:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <div style="font-weight:700">Image Captcha</div>
        <button id="__ml_c_close" class="icon" style="width:28px;height:28px;border:0;border-radius:8px;background:rgba(255,255,255,.12);color:#fff;cursor:pointer">✕</button>
      </div>
      <div id="__ml_c_body" style="display:grid;gap:8px;">
        <img id="__ml_c_img" alt="captcha" style="width:100%;height:auto;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:#0b102a"/>
        <input id="__ml_c_id" type="hidden"/>
        <input id="__ml_c_inp" class="captchaInput" placeholder="Type the text"/>
        <div style="display:flex;gap:8px;">
          <button id="__ml_c_refresh" class="btn" style="flex:1">Refresh</button>
          <button id="__ml_c_verify"  class="btn btn-green" style="flex:1">Verify</button>
          <button id="__ml_c_stop"    class="btn btn-red" style="flex:1">Stop</button>
        </div>
        <div id="__ml_c_msg" class="tokenMsg"></div>
      </div>
    </div>
  `;
  shRoot.appendChild(modal);

  // Close button
  modal.querySelector('#__ml_c_close').onclick = () => { modal.style.display = 'none'; };

  // Delegated handlers
  modal.addEventListener('click', async (e) => {
    const id = (el) => el && el.id;
    const t  = e.target;

    if (id(t) === '__ml_c_refresh') {
      e.preventDefault();
      setBtnBusy?.(t, 'Refreshing...');
      try {
        await generateImageCaptcha(shRoot, modal, t);
      } catch (err) {
        if (!err?.captchaStopped) {
          console.error('[Captcha] refresh error:', err);
          showCapMsg(modal, `Refresh error: ${err?.message||err}`, true);
        }
      } finally {
        setBtnIdle?.(t);
      }
    }

    if (id(t) === '__ml_c_verify') {
      e.preventDefault();
      setBtnBusy?.(t, 'Verifying...');
      try {
        await verifyImageCaptcha(shRoot, modal, t);
      } catch (err) {
        if (!err?.captchaStopped) {
          console.error('[Captcha] verify error:', err);
          showCapMsg(modal, `Verify error: ${err?.message||err}`, true);
        }
      } finally {
        setBtnIdle?.(t);
      }
    }

    if (id(t) === '__ml_c_stop') {
      e.preventDefault();
      stopCaptchaOps(shRoot); // stop current + upcoming retries
    }
  });

  // Enter key → Verify
  modal.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      try {
        await verifyImageCaptcha(shRoot, modal);
      } catch (err) {
        if (!err?.captchaStopped) {
          console.error('[Captcha] verify(Enter) error:', err);
          showCapMsg(modal, `Verify error: ${err?.message||err}`, true);
        }
      }
    }
  });

  return modal;
}

function showCapMsg(modal, text, bad=false){
  const msg = modal.querySelector('#__ml_c_msg');
  if (!msg) return;
  msg.textContent = String(text||'');
  msg.className = 'tokenMsg' + (bad ? ' bad' : ' ok');
}

/* ========= Shared stop state for captcha (Refresh / Verify / Load) ========= */
let captchaStopRequested = false;
let currentCaptchaCtrl   = null;

function makeCaptchaStopError(){
  const err = new Error('captcha-stopped');
  err.captchaStopped = true;
  return err;
}

function stopCaptchaOps(shRoot){
  try {
    // flag the loop + abort current fetch
    captchaStopRequested = true;
    if (currentCaptchaCtrl && typeof currentCaptchaCtrl.abort === 'function') {
      try { currentCaptchaCtrl.abort(); } catch {}
    }
    resetCaptchaUI(shRoot); // UI back to normal; stop flag stays true until loop exits
  } catch (e) {
    console.warn('[Captcha] stopCaptchaOps error:', e);
  }
}

/* ---- Auth-required request with Retry Mode support + Stop flag ---- */
async function captchaRequest(path, method='GET', payload, onRetryTick){
  const bearer = getBearer();
  if (!bearer) throw new Error('Bearer missing');
  const headers = {
    accept: 'application/json',
    authorization: bearer,
    'X-Requested-With': 'XMLHttpRequest'
  };
  if (method !== 'GET' && method !== 'HEAD') headers['content-type'] = 'application/json';

  const delays  = delayGen();
  let   attempt = 0;

  while (true) {
    // If Stop was hit before this attempt, exit immediately (no more retries)
    if (captchaStopRequested) {
      currentCaptchaCtrl   = null;
      captchaStopRequested = false;
      throw makeCaptchaStopError();
    }

    attempt++;
    const ctrl = new AbortController();
    StopHub.registerController(ctrl);
    currentCaptchaCtrl = ctrl;

    try {
      console.debug('[Captcha] fetch', method, path, payload || '', 'attempt', attempt);
      const res = await fetch(SAME_ORIGIN_BASE + path, {
        method,
        headers,
        credentials: 'include',
        mode: 'cors',
        cache: 'no-store',
        signal: ctrl.signal,
        body: (method === 'GET' || method === 'HEAD') ? undefined : JSON.stringify(payload || {})
      });

      const status = res.status|0;
      let json = null; try { json = await res.json(); } catch {}
      StopHub.unregisterController(ctrl);
      currentCaptchaCtrl = null;
      console.debug('[Captcha] response', status, json, 'attempt', attempt);

      if (captchaStopRequested) {
        captchaStopRequested = false;
        throw makeCaptchaStopError();
      }

      if (res.ok) {
        // success → clear stop flag and return
        captchaStopRequested = false;
        return { ok:true, status, json };
      }

      if (!shouldRetry(status, attempt)) {
        return { ok:false, status, json };
      }

      const total = Number(delays.next().value) || 1;
      await perSecondSleep(total, (secLeft) => {
        if (captchaStopRequested) throw makeCaptchaStopError();
        onRetryTick?.(attempt, secLeft, total);
      });
    } catch (err) {
      StopHub.unregisterController(ctrl);
      currentCaptchaCtrl = null;

      // Local Stop / Stop All / Abort → cancel fully, no more retries
      if (captchaStopRequested || err?.captchaStopped || err?.name === 'AbortError') {
        captchaStopRequested = false;
        throw makeCaptchaStopError();
      }

      if (!shouldRetry(0, attempt)) {
        return { ok:false, status:0, json:null, error:String(err?.message||err) };
      }

      const total = Number(delays.next().value) || 1;
      await perSecondSleep(total, (secLeft) => {
        if (captchaStopRequested) throw makeCaptchaStopError();
        onRetryTick?.(attempt, secLeft, total);
      });
    }
  }
}

/* ---- Generate ---- */
async function generateImageCaptcha(shRoot, modal, btn){
  // fresh run → clear stop state
  captchaStopRequested = false;
  currentCaptchaCtrl   = null;
  showCapMsg(modal, '');

  const r = await captchaRequest(
    '/api/v2/captcha/generate-pay',
    'GET',
    null,
    (attempt, secLeft, total) => {
      if (!btn) return;
      btn.textContent = `Refresh Retry #${attempt} in (${secLeft}s)`;
    }
  );

  if (!r || !r.ok) {
    showCapMsg(
      modal,
      (r?.status===401
        ? 'Generate 401 — Scan Token.'
        : `Generate failed (${r?.status||'ERR'})`),
      true
    );
    return;
  }
  const id  = r.json?.data?.captcha_id    || '';
  const img = r.json?.data?.captcha_image || '';
  modal.querySelector('#__ml_c_id').value = id;
  modal.querySelector('#__ml_c_img').src  = img;
}

/* ---- Verify (fills captcha_id as token + Auto Pay Now) ---- */
async function verifyImageCaptcha(shRoot, modal, btn){
  const id  = modal.querySelector('#__ml_c_id').value.trim();
  const val = (modal.querySelector('#__ml_c_inp').value||'').trim();
  if (!id || !val) { showCapMsg(modal, 'Enter captcha', true); return; }

  // fresh run → clear stop state
  captchaStopRequested = false;
  currentCaptchaCtrl   = null;

  showCapMsg(modal, 'Verifying...');

  const r = await captchaRequest(
    '/api/v2/captcha/verify-pay',
    'POST',
    { captcha_id:id, captcha_input:val },
    (attempt, secLeft, total) => {
      if (!btn) return;
      btn.textContent = `Verify Retry #${attempt} in (${secLeft}s)`;
    }
  );

  if (!r || !r.ok) {
    showCapMsg(
      modal,
      (r?.status===401
        ? 'Verify 401 — Scan Token.'
        : `Verify failed (${r?.status||'ERR'})`),
      true
    );
    return;
  }

  // Backend doesn't always return token; treat success as verified and use captcha_id
  let token =
    r.json?.data?.token ||
    r.json?.data?.captcha_token ||
    r.json?.token || '';

  if (!token) {
    const msg = String(r.json?.message || '').toLowerCase();
    if (r.ok && (msg.includes('verified') || r.status === 200)) token = id;
  }

  if (!token) { showCapMsg(modal, 'Verified, but token missing', true); return; }

  // Write into panel + trigger existing logic
  const input = shRoot.getElementById('captchaInput');
  const dot   = shRoot.getElementById('captchaStatus');
  if (input) {
    input.value = token;
    try { input.dispatchEvent(new Event('input', { bubbles:true })); } catch {}
  }
  if (dot) { dot.classList.add('ok'); dot.classList.remove('bad'); }

  // 🚀 Auto flow: after verify success, show delay then click Pay Now
  try {
    if (btnAuto?.classList.contains('on')) {
      await countdownButton(btnPayNow, 'Pay Now', PAYNOW_DELAY_SEC);
      if (btnAuto.classList.contains('on')) btnPayNow.click();
    }
  } catch {}

  showCapMsg(modal, 'Verified ✓', false);
  setTimeout(() => { modal.style.display = 'none'; }, 300);
}

/* ---- Hook Load Captcha button ---- */
btnLoadCaptcha.addEventListener('click', async (e) => {
  e.preventDefault();
  const modal = ensureCaptchaModal(shadow);
  modal.style.display = 'grid';

  const btn = e.currentTarget;
  setBtnBusy?.(btn, 'Loading Captcha...');
  try {
    // fresh run → clear stop state
    captchaStopRequested = false;
    currentCaptchaCtrl   = null;

    await generateImageCaptcha(shadow, modal, btn);
  } catch (err) {
    if (!err?.captchaStopped) {
      console.error('[Captcha] auto-generate error:', err);
      showCapMsg(modal, `Generate error: ${err?.message||err}`, true);
    }
  } finally {
    setBtnIdle?.(btn);
  }
});

/* ---- Stop All should also reset Captcha UI ---- */
function resetCaptchaUI(shRoot){
  try {
    // Popup (if open)
    const modal = shRoot.getElementById('__ml_captcha_modal');
    if (modal) {
      const btnR = modal.querySelector('#__ml_c_refresh');
      const btnV = modal.querySelector('#__ml_c_verify');
      const inp  = modal.querySelector('#__ml_c_inp');

      if (btnR) {
        btnR.disabled    = false;
        btnR.textContent = 'Refresh';
      }
      if (btnV) {
        btnV.disabled    = false;
        btnV.textContent = 'Verify';
      }
      if (inp) inp.value = '';

      showCapMsg(modal, '');
    }

    // Main panel "Load Captcha" button
    const loadBtn = shRoot.getElementById('btnLoadCaptcha');
    if (loadBtn) {
      loadBtn.disabled    = false;
      loadBtn.textContent = 'Load Captcha';
    }

    // NOTE: do NOT clear captchaStopRequested here.
    // It stays true until the running loop sees it and exits.
  } catch (e) {
    console.warn('[Captcha] resetCaptchaUI error:', e);
  }
}

try {
  if (typeof StopHub !== 'undefined' &&
      typeof StopHub.stopAll === 'function' &&
      !StopHub._captchaPatched) {
    const _origStopAll = StopHub.stopAll.bind(StopHub);
    StopHub.stopAll = function(...args){
      _origStopAll(...args);      // existing behaviour (OTP, Slot, PayNow, etc.)
      stopCaptchaOps(shadow);     // abort + flag stop + reset captcha UI
    };
    StopHub._captchaPatched = true;
  }
} catch (e) {
  console.warn('[Captcha] StopAll patch failed:', e);
}



  } // mount()

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once:true });
  } else {
    mount();
  }
})();