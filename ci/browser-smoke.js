#!/usr/bin/env node
'use strict';

// Runs an actual browser with only Node 22 built-ins and the Chrome bundled
// on GitHub ubuntu-latest runners. No Playwright install or scheduled job.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { setTimeout: sleep } = require('node:timers/promises');

function chromeBinary() {
  if (process.env.CHROME_BIN) {
    assert.ok(fs.existsSync(process.env.CHROME_BIN), 'Explicit CHROME_BIN unavailable');
    return process.env.CHROME_BIN;
  }
  for(const name of ['google-chrome','google-chrome-stable','chromium','chromium-browser']) {
    const found=spawnSync('which',[name],{encoding:'utf8'});
    if(found.status===0) return found.stdout.trim();
  }
  throw Error('Headless Chrome/Chromium unavailable; cannot claim real-browser QA');
}

class CDP {
  constructor(socket) {
    this.socket=socket;this.nextId=0;this.pending=new Map();this.requests=[];this.errors=[];
    socket.addEventListener('message', ({data})=>{
      const msg=JSON.parse(data);
      if(msg.method==='Runtime.exceptionThrown' || (msg.method==='Runtime.consoleAPICalled' && msg.params?.type==='error') || (msg.method==='Log.entryAdded' && msg.params?.entry?.level==='error')) this.errors.push(msg.method);
      if(msg.method==='Network.requestWillBeSent')this.requests.push(msg.params?.request?.url);
      const pending=this.pending.get(msg.id);
      if(!pending)return;
      this.pending.delete(msg.id);
      if(msg.error)pending.reject(Error('CDP '+JSON.stringify(msg.error)));
      else pending.resolve(msg.result);
    });
  }
  send(method, params={}) {
    return new Promise((resolve,reject)=>{
      const id=++this.nextId;
      this.pending.set(id,{resolve,reject});
      this.socket.send(JSON.stringify({id,method,params}));
    });
  }
  async eval(expression) {
    const result=await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(result.exceptionDetails)throw Error('Browser evaluation failed: '+result.exceptionDetails.text);
    return result.result.value;
  }
}
async function waitUntil(task, maxMs=12000) {
  const started=Date.now(), errors=[];
  while(Date.now()-started<maxMs){
    try{
      const value=await task();
      if(value)return value;
    }catch(error){errors.push(error.message);}
    await sleep(100);
  }
  throw Error('Browser condition timed out: '+errors.slice(-2).join('; '));
}
// Match the actual structured Chromium sandbox page, not legacy text labels.
// Additional rows (e.g. TSYNC or ptrace) do not substitute for required rows.
const SANDBOX_REQUIRED = Object.freeze({
  'Layer 1 Sandbox': 'Namespace',
  'PID namespaces': 'Yes',
  'Network namespaces': 'Yes',
  'Seccomp-BPF sandbox': 'Yes'
});
const SANDBOX_ADEQUATE = 'You are adequately sandboxed.';
const SANDBOX_TIMEOUT_MS = 5000;
const SANDBOX_SNAPSHOT_JS = `(() => {
  if (document.readyState !== 'complete' || location.href !== 'chrome://sandbox/') return null;
  return {
    rows: Array.from(document.querySelectorAll('tr'),
      row => Array.from(row.cells, cell => cell.innerText)),
    body: document.body?.innerText ?? ''
  };
})()`;

function sandboxStatusReady(status) {
  return status && Array.isArray(status.rows) && typeof status.body === 'string' &&
    Object.keys(SANDBOX_REQUIRED).every(label => status.rows.some(row =>
      Array.isArray(row) && typeof row[0] === 'string' && row[0].trim() === label &&
      typeof row[1] === 'string' && row[1].trim())) &&
    status.body.toLowerCase().includes('adequately sandboxed');
}

function sandboxStatusValid(status) {
  if (!status || !Array.isArray(status.rows) || typeof status.body !== 'string') return false;
  const found = new Set();
  for (const row of status.rows) {
    if (!Array.isArray(row) || !row.every(cell => typeof cell === 'string')) return false;
    const label = row[0]?.trim();
    if (!Object.hasOwn(SANDBOX_REQUIRED, label)) continue;
    if (row.length !== 2 || found.has(label) || row[1].trim() !== SANDBOX_REQUIRED[label]) return false;
    found.add(label);
  }
  const verdicts = status.body.split(/\r?\n/).map(line => line.trim())
    .filter(line => line.toLowerCase().includes('adequately sandboxed'));
  return found.size === Object.keys(SANDBOX_REQUIRED).length &&
    verdicts.length === 1 && verdicts[0] === SANDBOX_ADEQUATE;
}

async function verifySandboxStatus(cdp, timeoutMs = SANDBOX_TIMEOUT_MS) {
  // One deadline covers both readiness polling and an unanswered CDP request.
  // Validate exactly the completed snapshot, never a later re-read or a text fallback.
  const expired = Symbol('sandbox deadline');
  let timer, lastStatus = null, lastError = '';
  const deadline = new Promise(resolve => { timer = setTimeout(() => resolve(expired), timeoutMs); });
  try {
    while (true) {
      const result = await Promise.race([
        Promise.resolve().then(() => cdp.eval(SANDBOX_SNAPSHOT_JS))
          .then(status => ({status}), error => ({error})),
        deadline
      ]);
      if (result === expired) break;
      if ('error' in result) {
        lastError = String(result.error);
      } else {
        lastStatus = result.status;
        if (sandboxStatusReady(lastStatus)) {
          assert.ok(sandboxStatusValid(lastStatus),
            'Native Chromium namespace/seccomp sandbox not verified: ' + JSON.stringify(lastStatus));
          return;
        }
      }
      if (await Promise.race([sleep(100), deadline]) === expired) break;
    }
    throw Error('Native Chromium sandbox status incomplete: ' + JSON.stringify(lastStatus) +
      (lastError ? '; CDP error: ' + lastError : ''));
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  assert.ok(process.argv[2], 'Usage: node ci/browser-smoke.js generated/index.html');
  const html=path.resolve(process.argv[2]);
  const theme=process.argv[3] || 'github-compact';
  assert.ok(['github-compact','github-light'].includes(theme), 'Unknown theme');
  const scenario=fs.readFileSync(path.join(__dirname,'browser-scenario.js'),'utf8');
  assert.ok(fs.statSync(html).size>0);
  assert.equal(typeof WebSocket,'function','Node 22 built-in WebSocket required');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'deus-chromium-'));
  const browser=spawn(chromeBinary(),[
    '--headless=new','--disable-gpu',
    '--disable-dev-shm-usage','--disable-background-networking',
    '--no-first-run','--no-default-browser-check',
    '--remote-debugging-port=0','--user-data-dir='+temp,'about:blank'
  ],{stdio:['ignore','ignore','pipe']});
  browser.stderr.on('data',()=>{}); // Do not log browser diagnostic paths.
  let socket;
  try {
    const portFile=path.join(temp,'DevToolsActivePort');
    const port=await waitUntil(()=>{
      if(browser.exitCode!==null)throw Error('Chrome exited before remote debugging');
      if(!fs.existsSync(portFile))return null;
      const p=Number(fs.readFileSync(portFile,'utf8').split('\n')[0]);
      return p>0?p:null;
    });
    const targets=await waitUntil(async()=>{
      const res=await fetch('http://127.0.0.1:'+port+'/json/list');
      assert.ok(res.ok);
      return (await res.json()).find(x=>x.type==='page'&&x.webSocketDebuggerUrl);
    });
    socket=new WebSocket(targets.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{
      socket.addEventListener('open',resolve,{once:true});
      socket.addEventListener('error',reject,{once:true});
    });
    const cdp=new CDP(socket);
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate',{url:'chrome://sandbox'});
    await verifySandboxStatus(cdp);
    console.log('SANDBOX_PASS: Chromium namespace and seccomp');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    const runPhase = async phase => assert.equal(
      await cdp.eval('('+scenario+')('+JSON.stringify(phase)+','+JSON.stringify(theme)+')'),
      phase+':'+theme);
    await cdp.send('Emulation.setDeviceMetricsOverride',
      {width:1280,height:800,deviceScaleFactor:1,mobile:false});
    await cdp.send('Page.navigate',{url:pathToFileURL(html).href});
    await waitUntil(()=>cdp.eval("document.readyState==='complete' && document.querySelector('#stat-total')?.textContent !== '—'"));

    await runPhase('desktop');
    console.log('BROWSER_CHECK: desktop range switching and tooltip passed');
    await cdp.send('Emulation.setDeviceMetricsOverride',
      {width:390,height:844,deviceScaleFactor:1,mobile:true});
    await cdp.send('Page.reload',{ignoreCache:true});
    await waitUntil(()=>cdp.eval("document.readyState==='complete' && document.querySelector('#stat-total')?.textContent === '3'"));
    await runPhase('mobile');
    console.log('BROWSER_CHECK: mobile layout, ranges and focus passed');
    // A real key event activates a focused range button via the browser.
    await cdp.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13});
    await cdp.send('Input.dispatchKeyEvent',{type:'char',text:'\r',unmodifiedText:'\r',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await waitUntil(()=>cdp.eval("location.hash==='#90d' && document.querySelector('button[data-range=\"90\"]').getAttribute('aria-pressed')==='true'"),3000);
    await runPhase('keyboard');
    assert.deepEqual(cdp.errors,[], 'Browser exceptions or console errors');
    assert.equal(cdp.requests.filter(url=>/^https?:\/\//i.test(url||'')).length,0,
      'Self-contained generated HTML must not make remote network requests');
    console.log('REAL_BROWSER_PASS: desktop 30/90/365, tooltip, 390px responsive layout, scroll, keyboard, no HTTP requests');
  } finally {
    if(socket)socket.close();
    browser.kill('SIGTERM');
    for(let i=0;i<30 && browser.exitCode===null && browser.signalCode===null;i++)await sleep(100);
    if(browser.exitCode===null && browser.signalCode===null)browser.kill('SIGKILL');
    await sleep(250);
    // Do not mask the original browser assertion with Chrome profile cleanup.
    try {fs.rmSync(temp,{recursive:true,force:true,maxRetries:8,retryDelay:150});}
    catch {console.error('Browser temp profile cleanup incomplete');}
  }
}
if (require.main === module) main().catch(err=>{console.error('REAL_BROWSER_FAILURE: '+err.message);process.exitCode=1});
module.exports = {sandboxStatusValid, verifySandboxStatus};
