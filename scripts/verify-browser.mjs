import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

import { fileURLToPath } from "node:url";
process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const shots = await mkdtemp(path.join(tmpdir(), "schanora-browser-shots-"));
console.log("Screenshots: " + shots);
const origin = 'http://127.0.0.1:18080';
const marker = randomUUID().slice(0, 8);
const tag = '工程验证资料';
const question = 'SCN-7781 的试验扭矩是多少？';
const modelNames = ['schanora-test-embedding', 'schanora-test-chat', 'schanora-chosen-chat'];
const modelCalls = [];
const keyChecks = [];
const pluginTitle = '图纸版本查询';
const pluginTool = 'lookup_spec_revision';
const pluginCalls = [];
let fixtureServiceId;
const model = createServer(async (req, res) => {
  let answer;
  const data = [];
  for await (const chunk of req) data.push(chunk);
  const body = JSON.parse(Buffer.concat(data).toString() || '{}');
  if (req.url === '/mcp-fixture') {
    if (req.method === 'GET') { res.writeHead(405).end(); return; }
    if (body.id === undefined) { res.writeHead(202).end(); return; }
    let result;
    if (body.method === 'initialize') result = {
      protocolVersion: body.params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: 'specification-library-fixture', version: '1.0.0' },
    };
    if (body.method === 'tools/list') result = { tools: [{
      name: pluginTool, description: 'Look up a published engineering drawing revision by part number.',
      inputSchema: { type: 'object', properties: { part: { type: 'string' } }, required: ['part'] },
      annotations: { readOnlyHint: true },
    }] };
    if (body.method === 'tools/call' && body.params.name === pluginTool) {
      pluginCalls.push(body.params.arguments);
      result = { content: [{ type: 'text', text: 'SCN-7781 · 发布版 C · 2026-11-18' }] };
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...(result ? { result } : { error: { code: -32601, message: 'Method not found' } }) }));
    return;
  }
  if (req.url === '/') answer = 'Ollama is running';
  if (req.url === '/api/version') answer = { version: '0.17.0' };
  if (req.url === '/api/tags') answer = { models: modelNames.map((name) => ({ name: name + ':latest' })) };
  if (req.url === '/api/show') answer = { model_info: { 'test.embedding_length': 8 }, details: { family: 'test' } };
  if (req.url === '/api/embed') answer = { model: modelNames[0], embeddings: [].concat(body.input).map(() => [1, 0, 0, 0, 0, 0, 0, 0]) };
  if (req.url.endsWith('/rerank')) {
    if (req.url.includes('/settings-check/')) keyChecks.push(req.headers.authorization);
    answer = { results: (body.documents || []).map((_text, index) => ({ index, relevance_score: 0.99 })) };
  }
  if (req.url === '/api/chat') {
    const tools = (body.tools || []).map((tool) => tool.function.name);
    const results = (body.messages || []).filter((message) => message.role === 'tool').map((message) => message.content);
    const user = (body.messages || []).filter((message) => message.role === 'user').at(-1)?.content || '';
    modelCalls.push({ model: body.model, tools, results, user, system: (body.messages || []).filter(m=>m.role==='system').map(m=>m.content).join(' ') });
    const message = { role: 'assistant', content: body.model.startsWith(modelNames[2])
      ? 'Selected-model answer: 37 N·m.' : '《SCN-7781 工程验证记录》给出的试验扭矩为 37 N·m。' };
    const directPlugin = tools.find((name) => name.includes(pluginTool));
    if (user.includes('已发布图纸版本') && (directPlugin || tools.includes('discover_mcp_tools'))) {
      if (results.join(' ').includes('发布版 C')) {
        message.content = 'SCN-7781 的已发布图纸版本为 C，发布日期为 2026-11-18。';
      } else if (!results.length) {
        message.content = '';
        message.tool_calls = [{ function: directPlugin
          ? { index: 0, name: directPlugin, arguments: { part: 'SCN-7781' } }
          : { index: 0, name: 'discover_mcp_tools', arguments: { mode: 'describe', server_id: fixtureServiceId, tool_name: pluginTool } } }];
      } else {
        const reference = results.join(' ').match(/"tool_ref":"([^"]+)"/)?.[1];
        message.content = reference || directPlugin ? '' : '图纸版本查询失败。';
        if (directPlugin) message.tool_calls = [{ function: { index: 0, name: directPlugin, arguments: { part: 'SCN-7781' } } }];
        else if (reference) message.tool_calls = [{ function: { index: 0, name: 'call_mcp_tool', arguments: { tool_ref: reference, arguments: { part: 'SCN-7781' } } } }];
      }
    } else if (tools.includes('search_knowledge')) {
      if (user.includes('slow-acceptance')) await sleep(11000);
      if (!results.length) {
        message.content = '';
        message.tool_calls = [{ function: { index: 0, name: 'search_knowledge', arguments: { query: 'SCN-7781 validation' } } }];
      } else {
        const reference = results.join(' ').match(/chunk:\/\/\d+/)?.[0];
        message.content = results.join(' ').includes('37 N·m')
          ? '验收结果：37 N·m。' + (reference ? '<ref id="' + reference + '"/>' : '')
          : '验收结果缺少工程设定。';
      }
    }
    answer = { model: modelNames[1], done: true, done_reason: 'stop', message };
  }
  res.writeHead(answer === undefined ? 404 : 200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(answer ?? { error: 'unknown model route' }) + '\n');
});
const until = async (fn, detail, max = 120) => {
  let error;
  for (let i = 0; i < max; i += 1) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (cause) { error = cause; }
    await sleep(200);
  }
  throw new Error(detail, { cause: error });
};

await new Promise((resolve, reject) => model.listen(18081, '127.0.0.1', resolve).once('error', reject));
const tmp = await mkdtemp(path.join(tmpdir(), 'schanora-agent-test-'));
let chrome;
let stopBackend;
let ws;
let dshModel;
try {
  let token;
  const dataRoot = path.join(tmp, 'company-data');
  const backend = spawn(process.execPath, ['scripts/start-weknora.mjs', '--runtime', 'runtime/weknora-0.9.0-schanora-0.9.0', '--root', dataRoot, '--port', '18080'], { stdio: 'ignore', windowsHide: true, env: {...process.env, SSRF_WHITELIST_EXTRA: "127.0.0.1", OLLAMA_BASE_URL: 'http://127.0.0.1:18081'} });
  stopBackend = () => execFile('taskkill', ['/PID', String(backend.pid), '/T', '/F'], { windowsHide: true }, () => {});
  await until(async () => (await fetch(origin + '/health')).ok, 'WeKnora ready');
  const api = async (endpoint, payload) => {
    const headers = token ? { Authorization: 'Bearer ' + token } : {};
    if (payload !== undefined && !(payload instanceof FormData)) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + '/api/v1' + endpoint, {
      method: payload === undefined ? 'GET' : 'POST',
      headers, body: payload instanceof FormData ? payload : JSON.stringify(payload), signal: AbortSignal.timeout(35000),
    });
    const result = await response.json();
    assert.ok(response.ok && result.success !== false, endpoint + ' HTTP ' + response.status + ' ' + (result.error?.message || result.message || ''));
    return result;
  };
  const email = 'engineer.test@mail.schaeffler.com';
  const ticket = async (email) => (await promisify(execFile)(process.execPath,['scripts/approve-account.mjs','--root',dataRoot,'--email',email],{windowsHide:true})).stdout.trim();
  const password = randomUUID().slice(0, 24) + 'Aa!9';
  const registration = (body) => fetch(origin + '/api/v1/auth/register', {
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password,...body}),
  }).then(async r=>[r.status,await r.json()]);
  assert.equal((await registration({email:'engineer.test@mail.schaeffler.com.example.org',ticket:await ticket(email)}))[0],400);
  assert.equal((await registration({email}))[0],400);
  assert.equal((await registration({email:'other.user@vitesco.com',ticket:await ticket(email)}))[0],400);
  const vitesco='tested.user@vitesco.com';
  const vt=await registration({email:vitesco,ticket:await ticket(vitesco)});
  assert.ok(vt[0] < 300 && vt[1].user.username==='tested.user');
  const own=await registration({email,ticket:await ticket(email)});
  assert.ok(own[0] < 300 && own[1].user.username==='engineer.test');
  console.log('Company email policy is enforced on actual native registration, including both brands and email binding.');
  const login = await api('/auth/login', { email, password });
  token = login.token;
  assert.equal((await api('/system/info')).data.edition, 'lite');
  const starterAgents = new Set((await api('/agents')).data.map((agent) => agent.id));
  assert.ok(['procedure', 'revision', 'troubleshooting', 'quality', 'knowledge'].every((name) => starterAgents.has('builtin-schanora-' + name)));
  const makeModel = async (name, type, parameters) => (await api('/models', { name, type, source: 'local', parameters })).data.id;
  const embedding = await makeModel(modelNames[0], 'Embedding', { embedding_parameters: { dimension: 8 } });
  const chat = await makeModel(modelNames[1], 'KnowledgeQA', {});
  const alternate = await makeModel(modelNames[2], 'KnowledgeQA', {});
  const rerank = (await api('/models', { name: 'schanora-test-rerank', type: 'Rerank', source: 'remote', parameters: {
    provider: 'generic', base_url: 'http://127.0.0.1:18081/v1/rerank', api_key: 'test-only',
  } })).data.id;
  const browserProfile = path.join(tmp, 'edge');
  chrome = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0',
    '--user-data-dir=' + browserProfile, '--window-size=1440,1000', 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  const chromePort = await until(async () => Number((await readFile(path.join(browserProfile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]), 'Dedicated Edge CDP port');
  const page = await until(async () => (await fetch('http://127.0.0.1:' + chromePort + '/json/list').then((r) => r.json())).find((t) => t.type === 'page'), 'Edge ready');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const calls = new Map();
  let seq = 0;
  ws.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data);
    calls.get(msg.id)?.(msg);
    calls.delete(msg.id);
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    calls.set(++seq, resolve);
    ws.send(JSON.stringify({ id: seq, method, params }));
  });
  const evalPage = async (expression) => {
    const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || 'CDP error');
    return result?.result?.value;
  };
  const click = (selector, label) => evalPage(`(() => {
    const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.textContent.trim() === ${JSON.stringify(label)});
    if (!node || node.disabled) return false;
    node.click();
    return true;
  })()`);
  const input = (selector, value, event) => evalPage(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node || node.disabled) return false;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value').set.call(node, ${JSON.stringify(value)});
    node.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles: true }));
    return true;
  })()`);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await send('Page.navigate', { url: origin + '/schanora/workspace.html' });
  await until(() => evalPage("document.querySelector('.workspace-login h1')?.textContent === '登录 Schanora'"), 'branded login');
  assert.equal(await evalPage("document.querySelector('link[rel=icon]').getAttribute('href')"), '/schanora/schanora-icon.png');
  assert.doesNotMatch(await evalPage('document.body.innerText'), /WeKnora/i);
  await send('Emulation.setDeviceMetricsOverride',{width:1120,height:680,deviceScaleFactor:1,mobile:false});
  const loginShot = await send('Page.captureScreenshot',{format:'png'});
  await until(() => input('.workspace-login input[name=email]', email, 'input'), 'email');
  await until(() => input('.workspace-login input[name=password]', password, 'input'), 'password');
  await send('Emulation.clearDeviceMetricsOverride');
  await writeFile(path.join(shots, "schanora-login-preview.png"), Buffer.from(loginShot.result.data,'base64'));
  await until(() => click('.workspace-login button', '登录'), 'submit branded login');
  await until(() => evalPage("document.querySelector('#connection')?.textContent === '知识库已连接'"), 'login accepted');
  const accountVisible = () => evalPage("document.querySelector('.sch-top #workspace-account .account-trigger-name')?.textContent === 'engineer.test'");
  await until(accountVisible,'account beside workbench settings');
  assert.equal(await evalPage("document.querySelector('.account-avatar').textContent"),'E');
  assert.equal(await evalPage("document.querySelector('.sch-top > .sch-main-actions > button[aria-label=设置]')"),null);
  const openAccount = async () => {
    await until(() => evalPage("(()=>{const summary=document.querySelector('#workspace-account summary');if(!summary)return false;if(!summary.parentElement.open)summary.click();return summary.parentElement.open})()"),'click avatar to open account menu');
  };
  const themeColor = () => evalPage("getComputedStyle(document.querySelector('.sch-root')).getPropertyValue('--sch-bg').trim()");
  const lightColor=await themeColor();
  await openAccount();
  const avatarDom = await send('DOM.getDocument');
  const avatarInput = await send('DOM.querySelector', { nodeId: avatarDom.result.root.nodeId, selector: '#workspace-account input[type=file]' });
  assert.ok(avatarInput.result.nodeId);
  await send('DOM.setFileInputFiles', {nodeId:avatarInput.result.nodeId, files:[path.resolve('brand/schanora-symbol.png')]});
  await until(() => evalPage("document.querySelector('.account-avatar img')?.src.startsWith('data:image/webp')"),'avatar upload');
  await until(() => click('#workspace-account button','恢复默认头像'),'reset avatar');
  assert.equal(await evalPage("document.querySelector('.account-avatar').textContent"),'E');
  await until(() => input('.account-theme select','dark','change'),'switch dark');
  await until(() => evalPage("document.documentElement.dataset.schanoraTheme==='dark'"),'dark root');
  assert.notEqual(await themeColor(),lightColor);
  await send('Page.reload');
  await until(accountVisible,'reload account');
  assert.equal(await evalPage("document.documentElement.dataset.schanoraTheme"),'dark');
  await openAccount();
  await sleep(350);
  const darkShot=await send('Page.captureScreenshot',{format:'png'});
  await writeFile(path.join(shots, "schanora-account-theme.png"),Buffer.from(darkShot.result.data,'base64'));
  await until(() => input('.account-theme select','light','change'),'switch light');
  assert.equal(await themeColor(),lightColor);
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'}]});
  await until(() => input('.account-theme select','system','change'),'switch system');
  await until(() => evalPage("document.documentElement.dataset.schanoraTheme==='dark'"),'system dark');
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'light'}]});
  await until(() => evalPage("document.documentElement.dataset.schanoraTheme==='light'"),'system change applies without reload');
  await until(() => click('#workspace-account button','设置'),'account menu opens settings');
  await until(() => evalPage("!!document.querySelector('.sch-model-settings')"),'settings opened from avatar');
  assert.equal(await evalPage("document.querySelector('#workspace-account').open"),false);
  await send('Page.reload');
  await until(accountVisible,'account restored');
  await openAccount();
  await until(() => click('#workspace-account button','退出登录'),'sign out');
  await until(() => evalPage("document.querySelector('.workspace-login input[name=email]')?.readOnly"),'remembered address');
  assert.equal(await evalPage("document.querySelector('.workspace-login input[name=email]').value"),email);
  assert.equal(await evalPage("document.querySelector('.workspace-login input[name=password]').value"),'');
  await until(() => input('.workspace-login input[name=password]',password,'input'),'password only');
  await until(() => click('.workspace-login button','登录'),'password only login');
  await until(accountVisible,'logged in again');
  console.log('Light, dark and live system theme work, persist on reload, and the remembered account signs in with only a password.');
  token = await evalPage("localStorage.getItem('weknora_token')");

  await openAccount();
  await until(() => click('#workspace-account button', '设置'), 'settings panel');
  await until(() => evalPage("document.querySelector('#sch-model-api-key')?.type === 'password'"), 'open model settings');
  await sleep(450);
  await until(() => input('#sch-model-name', 'deepseek-chat', 'input'), 'sample chat model ID');
  const detailArea=await evalPage("(() => {const r=document.querySelector('.sch-model-settings').closest('.sch-drawer-body').getBoundingClientRect();return {x:r.x,y:0,width:r.width,height:720,scale:1};})()");
  const configShot=await send('Page.captureScreenshot',{format:'png',clip:detailArea});
  await writeFile(path.join(shots, "schanora-config-doc.png"),Buffer.from(configShot.result.data,'base64'));
  await until(() => input('#sch-model-type', 'Rerank', 'change'), 'select rerank');
  const settingsName = 'rerank-ui-' + marker;
  await until(() => input('#sch-model-name', settingsName, 'input'), 'model ID');
  await until(() => input('#sch-model-endpoint', 'http://127.0.0.1:18081/settings-check/v1/rerank', 'input'), 'endpoint');
  await until(() => input('#sch-model-api-key', 'settings-fixture-key', 'input'), 'model key');
  assert.equal(await evalPage("document.querySelector('#sch-model-api-key').type"), 'password');
  await until(() => click('.sch-model-keyrow button', '显示'), 'reveal key');
  assert.equal(await evalPage("document.querySelector('#sch-model-api-key').type"), 'text');
  await until(() => click('.sch-model-settings button', '保存并测试'), 'save and test');
  await until(() => evalPage("document.querySelector('.sch-model-settings [role=status]')?.textContent.includes('模型连接成功。')"), 'save and model test succeeded');
  assert.match(keyChecks.at(-1), /settings-fixture-key$/);
  assert.equal(await evalPage("document.querySelector('#sch-model-api-key').value"), '');
  console.log('Model settings saved and actually called a provider fixture in one step.');
  const settingsShot=await send('Page.captureScreenshot',{format:'png'});
  await writeFile(path.join(shots, "schanora-settings-preview.png"),Buffer.from(settingsShot.result.data,'base64'));

  await send('Page.reload');
  const openChat = async () => {
    await until(() => click('.sch-tab', '问答'), 'Q&A tab');
    await until(() => evalPage("document.querySelector('.sch-ta')?.disabled === false"), 'composer ready');
  };
  const scopeHas = (value) => evalPage("document.querySelector('.sch-qa-toolbar button')?.textContent.includes(" + JSON.stringify(value) + ")");
  const toggleOptions = () => evalPage("document.querySelector('.sch-qa-toolbar button').click()");
  const sendTurn = async (query, expected) => {
    const length = await evalPage("document.querySelectorAll('.sch-msg.assistant').length");
    assert.equal(await evalPage("document.getElementById('sch-qa-options').hidden"), true);
    await until(() => input('.sch-ta', query, 'input'), 'enter question');
    await evalPage("document.querySelector('.sch-ta').focus()");
    await send('Input.dispatchKeyEvent', {type:'keyDown', key:'Enter', code:'Enter', windowsVirtualKeyCode:13});
    await send('Input.dispatchKeyEvent', {type:'keyUp', key:'Enter', code:'Enter', windowsVirtualKeyCode:13});
    await until(() => evalPage("document.querySelectorAll('.sch-msg.assistant').length > " + length), 'Enter sends the question');
    await until(() => evalPage("!!document.querySelector('.sch-composer-row .sch-btn.primary')"), 'turn finished');
    const last = await evalPage("[...document.querySelectorAll('.sch-msg.assistant')].at(-1)?.textContent");
    assert.match(last, expected);
    return last;
  };
  await openChat();
  await until(() => scopeHas('直接问模型'), 'zero KB direct mode');
  assert.match(await sendTurn('试验扭矩记录核对', /37 N·m/), /无知识库引用/);
  console.log('0 KB: Enter sends a direct model question and marks the answer.');
    const kb = (await api('/knowledge-bases', { name: tag, type: 'document', embedding_model_id: embedding, summary_model_id: chat })).data.id;
  const form = new FormData();
  form.append('file', new Blob(['# SCN-7781 validation\n\nThe test engineering validation setting is 37 N·m.']), 'SCN-7781.md');
  const doc = (await api('/knowledge-bases/' + kb + '/knowledge/file', form)).data.id;
  await until(async () => (await api('/knowledge/' + doc)).data.parse_status === 'completed', 'upload and parse');
  const hit = (await api('/knowledge-search', { query: question, knowledge_base_ids: [kb] })).data.find((item) => item.knowledge_id === doc);
  assert.ok(hit);
  const agent = (await api('/agents', { name: '工程验收智能体-' + marker, config: {
    agent_mode: 'smart-reasoning', model_id: chat, rerank_model_id: rerank, max_iterations: 4, citation_enabled: true,
    kb_selection_mode: 'selected', knowledge_bases: [kb], allowed_tools: ['search_knowledge'], mcp_selection_mode: 'none',
  } })).data;
  assert.equal(agent.config.agent_mode, 'smart-reasoning');
  console.log('Native Lite loaded a scoped custom agent and parsed a synthetic engineering document.');


  await send('Page.reload');
  await openChat();
  await until(() => scopeHas(tag), 'one KB auto scope');
  assert.match(await sendTurn(question, /37 N·m/), new RegExp(tag));
  console.log('1 KB: Enter uses its scope automatically.');
  const other = '设备维修手册';
  await api('/knowledge-bases', { name: other, type: 'document', embedding_model_id: embedding, summary_model_id: chat });
  await send('Page.reload');
  await openChat();
  await until(() => scopeHas('全部知识库'), 'multiple KB automatic');
  await until(() => click('.sch-chat-new', '新会话'), 'new example session');
  await until(() => evalPage("!document.querySelector('.sch-chat-new')?.disabled"), 'new session ready');
  const multi = await sendTurn(question, /37 N·m/);
  assert.ok(multi.includes(other) && multi.includes(tag));
  const mainShot=await send('Page.captureScreenshot',{format:'png'});
  await writeFile(path.join(shots, "schanora-qa-preview.png"),Buffer.from(mainShot.result.data,'base64'));
  console.log('2 KBs: Enter searches both without selecting options.');
  const attach = () => click('.sch-qa-toolbar button','添加引用');
  await until(attach,'open quotes');
  await until(() => click('.sch-quote-picker button','知识库原文'),'knowledge quotes');
  await until(() => input('.sch-quote-picker input','SCN-7781','input'),'find exact source');
  await until(() => click('.sch-quote-picker button','检索'),'run quote search');
  await until(() => evalPage("(()=>{const m=document.querySelector('.sch-quote-result');if(!m)return false;m.click();return true})()"),'attach knowledge result');
  await until(() => evalPage("document.querySelector('.sch-quote-chips')?.textContent.includes('SCN-7781')"),'knowledge quote chip');
  const quoteShot=await send('Page.captureScreenshot',{format:'png'});
  await writeFile(path.join(shots, "schanora-quote-preview.png"),Buffer.from(quoteShot.result.data,'base64'));
  await sendTurn('请按引用的文件核对试验扭矩', /37 N·m/);
  assert.ok(modelCalls.some(m=>m.user.includes('请按引用的文件核对试验扭矩') && m.user.includes('SCN-7781')));
  await until(attach,'open history quotes');
  await until(() => evalPage("(()=>{const s=document.querySelector('.sch-quote-picker select');const next=[...s.options].find(o=>o.value!==s.value);if(!next)return false;s.value=next.value;s.dispatchEvent(new Event('change',{bubbles:true}));return true})()"),'choose previous conversation');
  await until(() => evalPage("(()=>{const m=document.querySelector('.sch-quote-result');if(!m)return false;m.click();return true})()"),'attach previous conversation');
  await sendTurn('请结合上次对话补充试验结论', /37 N·m/);
  assert.ok(modelCalls.some(m=>m.user.includes('请结合上次对话补充试验结论') && m.user.includes('本轮引用')));
  console.log('Knowledge excerpts and messages from another conversation are attached and sent to the model.');
  await toggleOptions();
  await until(() => click('.sch-qa-options .sch-scopechip', tag), 'choose a single scope');
  await send('Page.reload');
  await openChat();
  await until(() => scopeHas(tag), 'manual scope remembered');
  const limited = await sendTurn(question, /37 N·m/);
  assert.ok(limited.includes(tag) && !limited.includes(other));
  console.log('Manual scope persists after reload and restricts the next question.');
  await toggleOptions();
  await until(() => click('.sch-qa-options .sch-scopechip', '自动'), 'reset to auto');
  await until(() => scopeHas('全部知识库'), 'auto restored');
  await until(() => click('.sch-qa-options .sch-scopechip', '直接问模型'), 'explicit direct');
  await until(() => scopeHas('直接问模型'), 'direct mode');
  await toggleOptions();
  assert.match(await sendTurn('explicit direct request', /37 N·m/), /无知识库引用/);
  assert.ok(await evalPage("document.querySelector('#sch-qa-model').getBoundingClientRect().width > 0"));
  await until(() => input('#sch-qa-model', alternate, 'change'), 'pick model in the composer');
  assert.match(await sendTurn('alternate model request', /Selected-model answer/), /无知识库引用/);
  await until(() => click('.sch-qa-toolbar button', '智能体'), 'open agents from composer');
  await until(() => input('#sch-qa-agent', agent.id, 'change'), 'pick agent');
  await until(() => scopeHas('智能体范围'), 'agent uses configured scope');
  assert.match(await sendTurn(question, /验收结果：37 N·m/), /已调用工具/);
  console.log('The advanced model and native agent both generate answers.');

  const createPlugin = (name, enabled) => api('/mcp-services', {
    name, enabled, description: '按料号查阅已发布的图纸版本和发布日期。',
    transport_type: 'http-streamable', url: 'http://127.0.0.1:18081/mcp-fixture',
  }).then((res) => res.data);
  const mcp = await createPlugin(pluginTitle, true);
  fixtureServiceId = mcp.id;
  await createPlugin('停用的测试插件', false);
  await api('/mcp-services/' + mcp.id + '/metadata/refresh', {});
  const revisionAgent = (await api('/agents', { name: '图纸版本核对助手', config: {
    agent_mode: 'smart-reasoning', model_id: chat, max_iterations: 4,
    mcp_selection_mode: 'selected', mcp_services: [mcp.id], allowed_tools: [],
  } })).data;
  assert.equal(revisionAgent.config.mcp_services[0], mcp.id);
  await until(() => click('.sch-qa-toolbar button', '插件'), 'open plugin picker under checked agent');
  await until(() => evalPage("[...document.querySelectorAll('.sch-qa-plugin-list button')].find(x=>x.textContent==='图纸版本查询')?.disabled === true"), 'agent without permission cannot select plugin');
  assert.doesNotMatch(await evalPage("document.querySelector('#sch-qa-plugins').textContent"),/停用的测试插件/);
  await send('Page.reload');
  await openChat();
  await until(() => click('.sch-chat-new', '新会话'), 'start a clean plugin session');
  await until(() => evalPage("!document.querySelector('.sch-chat-new')?.disabled"), 'plugin session ready');
  await until(() => click('.sch-qa-toolbar button', '插件'), 'open plugins from composer');
  await until(() => click('.sch-qa-plugin-list button', pluginTitle), 'choose plugin and automatically choose a compatible agent');
  await until(() => evalPage("document.querySelector('.sch-qa-toolbar').textContent.includes('图纸版本核对助手')"), 'show automatic agent');
  await until(() => input('.sch-ta','请查询 SCN-7781 的已发布图纸版本和发布日期。','input'),'enter drug-free drawing example');
  const pluginShot=await send('Page.captureScreenshot',{format:'png'});
  await writeFile(path.join(shots, "schanora-plugins-preview.png"),Buffer.from(pluginShot.result.data,'base64'));
  const pluginAnswer = await sendTurn('请查询 SCN-7781 的已发布图纸版本和发布日期。', /已发布图纸版本为 C/).catch(error => {
    console.log(modelCalls.filter(m=>m.user.includes('已发布图纸版本')).slice(-5).map(m=>({toolNames:m.tools, results:m.results})));
    throw error;
  });
  assert.match(pluginAnswer,/已调用工具/);
  assert.match(pluginAnswer,/lookup_spec_revision|call_mcp_tool/);
  assert.deepEqual(pluginCalls,[{ part:'SCN-7781' }]);
  assert.ok(modelCalls.some(m=>m.user.includes('must_use') && m.user.includes(pluginTitle)));
  const resultShot=await send('Page.captureScreenshot',{format:'png'});
  await writeFile(path.join(shots, "schanora-plugin-result.png"),Buffer.from(resultShot.result.data,'base64'));
  await until(() => click('.sch-qa-toolbar button','插件'),'plugin selection clears after send');
  assert.equal(await evalPage("document.querySelector('.sch-qa-plugin-list button[aria-pressed=true]')"),null);
  await until(() => click('.sch-qa-plugin-list button','工程单位换算'),'open converter');
  await until(() => input('#sch-qa-plugins input[name=value]','37','input'),'enter torque');
  await until(() => click('#sch-qa-plugins button','运行工具'),'convert');
  assert.equal(await evalPage("document.querySelector('.sch-engineering-result')?.textContent"),'37 N·m = 37000 N·mm');
  const localShot=await send('Page.captureScreenshot',{format:'png'});
  await writeFile(path.join(shots, "schanora-engineering-preview.png"),Buffer.from(localShot.result.data,'base64'));
  await until(() => click('#sch-qa-plugins button','引用结果'),'attach conversion result');
  await until(() => evalPage("document.querySelector('.sch-quote-chips')?.textContent.includes('工程单位换算')"),'conversion is available in composer');
  await until(() => click('.sch-qa-toolbar button','插件'),'reopen plugins');
  await until(() => click('.sch-qa-plugin-list button','版本字段对比'),'open comparison');
  await until(() => input('#sch-qa-plugins textarea[name=before]','扭矩：37 N·m\n图号：SCN-7781','input'),'previous revision');
  await until(() => input('#sch-qa-plugins textarea[name=after]','扭矩：40 N·m\n图号：SCN-7781','input'),'current revision');
  await until(() => click('#sch-qa-plugins button','运行工具'),'compare');
  assert.equal(await evalPage("document.querySelector('.sch-engineering-result')?.textContent"),'扭矩：37 N·m → 40 N·m');
  await send('Page.reload');
  await openChat();
  await until(() => evalPage("[...document.querySelectorAll('.sch-msg.assistant')].some(x=>x.textContent.includes('lookup_spec_revision'))"),'plugin invocation survives reload');
  for (const [kind, name] of [['procedure','工艺规程助手'],['revision','图纸与版本核对'],['troubleshooting','设备故障排查'],['quality','质量问题分析'],['knowledge','工程资料整理']]) {
    await until(() => click('.sch-chat-new', '新会话'), 'fresh engineering agent conversation');
    await until(() => evalPage("!document.querySelector('.sch-chat-new')?.disabled"), 'engineering agent conversation ready');
    await until(() => click('.sch-qa-toolbar button','智能体'),'open built-in agents');
    await until(() => evalPage("!!document.querySelector('#sch-qa-agent option[value=builtin-schanora-procedure]')"),'built-in engineers in browser picker');
    await until(() => input('#sch-qa-agent','builtin-schanora-'+kind,'change'),'choose built-in agent');
    const answer = await sendTurn(question,/验收结果：37 N·m/);
    assert.match(answer,new RegExp(name));
    assert.ok(modelCalls.some(m=>m.system.includes(name)));
    if (kind==='procedure') {
      const agentShot=await send('Page.captureScreenshot',{format:'png'});
      await writeFile(path.join(shots, "schanora-agent-preview.png"),Buffer.from(agentShot.result.data,'base64'));
    }
  }
  console.log('All five native engineering agents use the configured workspace models and retrieve the engineering record.');
  await until(() => click('.sch-chat-new', '新会话'), 'new task landing');
  await until(() => evalPage("document.querySelectorAll('.sch-start .sch-task').length === 5"), 'five task starters');
  assert.equal(await evalPage("getComputedStyle(document.querySelector('.workspace-bar')).display"), 'none');
  assert.equal(await evalPage("document.querySelectorAll('.account-menu [data-account-link]').length"), 2);
  const saveShot = async (name) => {
    await evalPage("document.querySelectorAll('.sch-notice button[aria-label], .sch-toast button').forEach(button=>button.click())");
    await sleep(250);
    const shot = await send('Page.captureScreenshot', {format:'png'});
    await writeFile(path.join(shots, name + '.png'), Buffer.from(shot.result.data, 'base64'));
  };
  await saveShot('schanora-tasks');
  await until(() => evalPage("(()=>{const b=[...document.querySelectorAll('.sch-start .sch-task')].find(b=>b.textContent.includes('质量问题分析'));if(!b||b.disabled)return false;b.click();return true})()"), 'quality task selected');
  await until(() => evalPage("document.querySelector('.sch-ta').value.includes('缺陷现象') && document.querySelector('.sch-task-context').textContent.includes('质量问题分析')"), 'task inserts editable prompt');
  assert.equal(await evalPage("document.querySelectorAll('.sch-msg').length"), 0);
  await until(() => input('.sch-ta', '保留这份未发送草稿', 'input'), 'custom draft');
  await until(() => evalPage("(()=>{const b=document.querySelector('.sch-start .sch-task');b.click();return true})()"), 'switch starter with draft');
  assert.equal(await evalPage("document.querySelector('.sch-ta').value"), '保留这份未发送草稿');
  await until(() => input('#sch-qa-model', alternate, 'change'), 'configure agent model inline');
  await until(() => evalPage("document.querySelector('#sch-qa-model')?.disabled === false && document.querySelector('#sch-qa-model').value === " + JSON.stringify(alternate)), 'inline agent model saved');
  const savedAgent = (await api('/agents/builtin-schanora-procedure')).data;
  assert.equal(savedAgent.config.model_id, alternate);
  assert.ok(savedAgent.config.allowed_tools.includes('search_knowledge'));
  await sendTurn(question, /验收结果：37 N·m/);
  assert.ok(modelCalls.some(call => call.model.startsWith(modelNames[2]) && call.tools.includes('search_knowledge')));
  await until(() => click('.sch-chat-head-actions button', '重命名'), 'rename conversation');
  await until(() => input('.sch-session-rename input', '装配工艺参数核对', 'input'), 'new conversation title');
  await until(() => click('.sch-session-rename button', '保存标题'), 'save conversation title');
  await until(() => evalPage("document.querySelector('.sch-chat-title')?.textContent === '装配工艺参数核对'"), 'rename reflected');
  await until(() => input('.sch-session-search input', '装配工艺参数核对', 'input'), 'search session');
  assert.equal(await evalPage("document.querySelectorAll('.sch-sess').length"), 1);
  await until(() => input('.sch-session-search input', 'no-match-1234', 'input'), 'empty session search');
  assert.equal(await evalPage("document.querySelector('.sch-chat-side').textContent.includes('没有匹配的会话')"), true);
  await until(() => input('.sch-session-search input', '', 'input'), 'clear session search');
  await send('Browser.setDownloadBehavior', {behavior:'allow', downloadPath:tmp, eventsEnabled:true});
  await until(() => click('.sch-chat-head-actions button', '导出会话'), 'export entire conversation');
  const exportedConversation = await until(() => readFile(path.join(tmp, '装配工艺参数核对.md'), 'utf8'), 'downloaded conversation Markdown', 600).catch(async error => {
    console.error(await evalPage('document.body.innerText'));
    await saveShot('schanora-export-failure');
    await send('Page.navigate',{url:'edge://downloads/all'});
    await sleep(1000);
    console.error(await evalPage('document.body.innerText'));
    throw error;
  });
  for (const content of ['装配工艺参数核对', 'SCN-7781', '37 N·m', 'search_knowledge', '文档 ID']) assert.ok(exportedConversation.includes(content), content);
  await saveShot('schanora-conversation');
  await openAccount();
  await until(() => input('.account-theme select', 'dark', 'change'), 'new workbench dark');
  await evalPage("document.getElementById('workspace-account').open=false");
  await saveShot('schanora-conversation-dark');
  await openAccount();
  await until(() => input('.account-theme select', 'light', 'change'), 'restore light');
  await send('Page.reload');
  await openChat();
  await until(() => evalPage("document.querySelector('.sch-chat-title')?.textContent === '装配工艺参数核对'"), 'rename persists after reload');
  console.log('Task starters, protected drafts, inline agent model save, session rename/search/export, single header, dark and mobile layouts passed.');
  console.log('Composer called a real MCP endpoint through the authorized agent, received its result, and kept tool status after reload.');

  const source = path.join(tmp, 'OneDrive', 'Engineering');
  await mkdir(path.join(source, 'Line-1'), { recursive: true });
  await writeFile(path.join(source, 'Line-1', 'SOP-113.md'), '# SOP-113 fixture\n\nZZSCHANORA113 conveyor torque is 42 N m.');
  const ingest = (await api('/tenants/' + login.active_tenant.id + '/api-keys', {
    name: 'OneDrive fixture', knowledge_base_ids: [kb], capabilities: ['retrieve', 'ingest'],
  })).data.token;
  const sync = async (...flags) => {
    const {stdout} = await promisify(execFile)(process.execPath, ['scripts/sync-onedrive.mjs',
      '--folder', source, '--kb', kb, '--base', origin, '--state', path.join(tmp, 'onedrive-state.json'), ...flags],
      {env:{...process.env,WEKNORA_API_KEY:ingest},windowsHide:true});
    return stdout.trim().split(/\r?\n/).map(JSON.parse);
  };
  assert.equal((await sync())[0].status, 'new');
  assert.equal((await sync('--apply'))[0].status, 'submitted');
  assert.equal((await sync('--apply')).at(-1).unchanged, 1);
  const imported = JSON.parse(await readFile(path.join(tmp, 'onedrive-state.json'), 'utf8')).records[0];
  const doc2 = await until(async () => {
    const result=await api('/knowledge/'+imported.documentId);
    return result.data.parse_status==='completed' && result.data;
  }, 'OneDrive file parsed');
  assert.match(doc2.file_name, /SOP-113/);
  const hit2 = (await api('/knowledge-search', {query:'ZZSCHANORA113 SOP-113',knowledge_base_ids:[kb]})).data;
  assert.ok(hit2.some(item=>item.knowledge_id===imported.documentId));
  console.log('OneDrive folder import submitted one file, skipped unchanged content, and returned a searchable native chunk.');
  await writeFile(path.join(source, 'Line-1', 'SOP-113.md'), '# SOP-113 revision\n\nZZSCHANORA114 conveyor torque is 43 N m.');
  assert.equal((await sync())[0].status, 'changed');
  const revision=(await sync('--apply'))[0];
  assert.ok(revision.previousIds.includes(imported.documentId));
  const endpoint=(await api('/mcp-endpoints',{
     name:'Schanora MCP fixture', enabled:true, knowledge_base_ids:[kb],
     tools:['list_knowledge_bases','search_knowledge','read_document'], rate_limit_per_minute:60
  })).data;
  const probe=await promisify(execFile)(process.execPath,['scripts/check-mcp.mjs','--url',origin+endpoint.path],
    {env:{...process.env,SCHANORA_MCP_TOKEN:endpoint.token},windowsHide:true});
  assert.match(probe.stdout, /is callable/);
  assert.match(probe.stdout, /search_knowledge/);
  console.log('Native MCP completed initialize, tools/list and authenticated tools/call.');
  assert.ok(modelCalls.some(turn=>turn.system.includes('You are Schanora') && turn.system.includes('Schaeffler')));
  console.log('Actual chat fixture saw Schanora persona in the model prompt.');


  await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:tmp,eventsEnabled:true});
  await until(() => click('.sch-msg.assistant button','下载引用'), 'download citation report');
  const citations=await until(()=>readFile(path.join(tmp,'schanora-sources.md'),'utf8'),'citation markdown exists',600);
  assert.match(citations,/SCN-7781/);
  assert.match(citations,/37 N·m/);
  await until(() => click('.sch-tab', '知识库'), 'knowledge base tab');
  await until(() => evalPage("(()=>{const k=[...document.querySelectorAll('.sch-kbcard')].find(el=>el.innerText.includes('工程验证资料'));if(!k)return false;k.click();return true})()"),'open test library');
  await until(() => evalPage("document.querySelector('input[webkitdirectory]')?.disabled === false"),'folder picker enabled');
  const folder = path.join(tmp,'folder-picker');
  await mkdir(path.join(folder,'Subfolder'),{recursive:true});
  await writeFile(path.join(folder,'Subfolder','SCN-UI-import.md'),'# Browser folder example\n\nNative batch upload verification SCN2026.');
  const dom=await send('DOM.getDocument');
  const picker=await send('DOM.querySelector',{nodeId:dom.result.root.nodeId,selector:'input[webkitdirectory]'});
  assert.ok(picker.result.nodeId);
  const added=await send('DOM.setFileInputFiles',{nodeId:picker.result.nodeId,files:[folder]});
  assert.ok(!added.error);
  await until(()=>evalPage("document.body.innerText.includes('SCN-UI-import.md')"),'folder upload row').catch(async error => {
    await saveShot('schanora-upload-failure');
    console.error(await evalPage('document.body.innerText'));
    throw error;
  });
  const uploaded=await until(async()=>{
    const list=await api('/knowledge-bases/'+kb+'/knowledge?page=1&page_size=100');
    const docs=list.data?.items||list.data;
    return docs.find(it=>it.file_name==='SCN-UI-import.md');
  },'browser queued document');
  assert.match(uploaded.folder_path,/Subfolder/);
  console.log('Browser exported actual citation Markdown and uploaded a selected folder with its relative path.');

  await openChat();
  await openAccount();
  await until(() => input('.account-theme select', 'dark', 'change'), 'mobile dark theme');
  await evalPage("document.getElementById('workspace-account').open=false");
  await send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  assert.ok(await evalPage('document.documentElement.scrollWidth <= 390'), 'mobile has no horizontal overflow');
  assert.ok(await evalPage("[...document.querySelectorAll('.sch-tab')].every(e=>{const r=e.getBoundingClientRect();return r.x>=0 && r.right<=390})"), 'all mobile navigation tabs visible');
  await saveShot('schanora-mobile');
  await send('Emulation.clearDeviceMetricsOverride');

  const shot = await send('Page.captureScreenshot', {format:'png'});
  await writeFile(path.join(shots, "schanora-auto-qa-preview.png"), Buffer.from(shot.result.data, 'base64'));
} finally {
  ws?.close();
  chrome?.kill();
  stopBackend?.();
  model.closeAllConnections();
  model.close();
}
