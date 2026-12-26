import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

function documentFor(nonce) {
  return String.raw`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>JupyterLab · 本地交互测试</title>
<style nonce="${nonce}">
* { box-sizing: border-box }
body { margin: 0; background: #f1f4f8; color: #172e43; font: 14px/1.5 system-ui,sans-serif }
main { width: min(970px, 96%); margin: 18px auto }
header, [role=tablist], .controls, .test { display: flex; align-items: center; gap: 10px; flex-wrap: wrap }
header { justify-content: space-between; margin-bottom: 12px }
h1 { margin: 0; font-size: 19px }
button, input, select { font: inherit; color: inherit; border-radius: 5px; padding: 6px 10px; border: 1px solid #aebecd; background: white; min-width: 0 }
button, select { cursor: pointer }
button:hover, button:focus-visible { background: #e9f1fb }
[role=tab] { border-bottom: 0; border-radius: 6px 6px 0 0; padding: 9px 20px }
[role=tab][aria-selected=true] { background: #192935; color: white; border-color: #192935; box-shadow: inset 0 3px #ef963a }
[hidden] { display: none !important }
.jp-Terminal { padding: 4px; background: #192935; border-radius: 0 8px 8px 8px }
.xterm { position: relative; cursor: text; padding: 13px; color: #e0eddc; font: 15px/1.6 Consolas,monospace; border-radius: 5px }
.xterm:focus-within { outline: 2px solid #71c7cb }
.xterm-screen { height: clamp(142px, 30vh, 285px); overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere }
.xterm-helper-textarea { position: absolute; left: 12px; top: 12px; height: 1px; width: 1px; margin: 0; padding: 0; border: 0; opacity: 0.01; resize: none; overflow: hidden }
.prompt { color: #9ccfe8 }
.xterm:focus-within .prompt::after { content: '▏'; color: white }
.controls { background: white; padding: 15px; margin-top: 13px; border: 1px solid #d7e0e8; border-radius: 8px; gap: 14px 24px }
.test { min-height: 35px }
.test output { min-width: 82px; max-width: 300px; color: #106945; font-weight: 600; overflow-wrap: anywhere }
input[type=file] { max-width: min(280px,70vw) }
</style>
</head>
<body>
<main>
<header><h1>JupyterLab · 交互测试</h1><span>本地模拟，不执行命令。请只用测试数据。</span></header>
<div role="tablist" aria-label="终端">
<button type="button" role="tab" id="tab1" aria-controls="panel1" aria-selected="true">终端 1</button>
<button type="button" role="tab" id="tab2" aria-controls="panel2" aria-selected="false">终端 2</button>
</div>
<section id="panel1" class="jp-Terminal" role="tabpanel" aria-labelledby="tab1">
<div class="xterm">
<div class="xterm-screen" role="log"><div>终端 1 · 演示文字</div><div class="history"></div><div class="prompt">输入 1 › <span></span></div></div>
<textarea class="xterm-helper-textarea" aria-label="Terminal input" autocapitalize="off" autocomplete="off" spellcheck="false" rows="1" cols="1"></textarea>
</div>
</section>
<section id="panel2" class="jp-Terminal" role="tabpanel" aria-labelledby="tab2" hidden>
<div class="xterm">
<div class="xterm-screen" role="log"><div>终端 2 · 演示文字</div><div class="history"></div><div class="prompt">输入 2 › <span></span></div></div>
<textarea class="xterm-helper-textarea" aria-label="Terminal input" autocapitalize="off" autocomplete="off" spellcheck="false" rows="1" cols="1"></textarea>
</div>
</section>
<section class="controls" aria-label="表单测试">
<div class="test"><label for="field">Test field</label><input id="field" type="text" aria-label="Test field" autocomplete="off"></div>
<div class="test"><button id="hover" type="button">Hover</button><output id="hoverResult"></output></div>
<div class="test"><button id="double" type="button">Double</button><output id="doubleResult"></output></div>
<div class="test"><label for="choice">Choice</label><select id="choice" aria-label="Choice"><option value="A">A</option><option value="B">B</option></select><output id="choiceResult">Choice A</output></div>
<div class="test"><label for="password">Password</label><input id="password" aria-label="Password" type="password" autocomplete="new-password" placeholder="仅模拟数据"></div>
<div class="test"><label for="upload">Upload</label><input id="upload" type="file" aria-label="Upload"><output id="uploadResult"></output></div>
</section>
</main>
<script nonce="${nonce}">
'use strict';
const byId = id => document.getElementById(id);
const panels = [byId('panel1'), byId('panel2')];
const tabs = [byId('tab1'), byId('tab2')];
function choose(index) {
  panels.forEach((panel,i) => {
    panel.hidden = index !== i;
    tabs[i].setAttribute('aria-selected', String(i === index));
  });
  panels[index].querySelector('textarea').focus({preventScroll:true});
}
panels.forEach((panel,i) => {
  const term = panel.querySelector('.xterm');
  const screen = term.querySelector('.xterm-screen');
  const prompt = term.querySelector('.prompt span');
  const history = term.querySelector('.history');
  const field = term.querySelector('textarea');
  let buffer = '';
  const display = () => {
    prompt.textContent = buffer;
    screen.scrollTop = screen.scrollHeight;
  };
  tabs[i].addEventListener('click', () => choose(i));
  term.addEventListener('click', () => field.focus({preventScroll:true}));
  field.addEventListener('input', () => {
    buffer += field.value;
    field.value = '';
    display();
  });
  field.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Backspace') {
      event.preventDefault();
      buffer = Array.from(buffer).slice(0,-1).join('');
      display();
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const line = document.createElement('div');
    line.textContent = '提交成功' + (i+1) + ' ' + buffer;
    history.append(line);
    buffer = '';
    field.value = '';
    display();
  });
});
byId('hover').addEventListener('mouseenter', () => { byId('hoverResult').textContent = 'Hover OK'; });
byId('double').addEventListener('dblclick', () => { byId('doubleResult').textContent = 'Double OK'; });
byId('choice').addEventListener('change', event => { byId('choiceResult').textContent = 'Choice ' + event.target.value; });
byId('upload').addEventListener('change', event => { byId('uploadResult').textContent = event.target.files[0]?.name || ''; });
</script>
</body>
</html>`;
}

export async function fixture() {
  const route = '/' + randomBytes(32).toString('base64url') + '/';
  const nonce = randomBytes(20).toString('base64url');
  const html = Buffer.from(documentFor(nonce), 'utf8');
  const server = createServer((req, res) => {
    if (req.headers.host !== '127.0.0.1:' + server.address()?.port ||
        req.url !== route || !['GET','HEAD'].includes(req.method)) {
      res.writeHead(404, {'Cache-Control': 'no-store', 'Content-Length': '0'});
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': html.length,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce +
        "'; style-src 'nonce-" + nonce + "'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    });
    res.end(req.method === 'HEAD' ? undefined : html);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const url = 'http://127.0.0.1:' + server.address().port + route;
  let closing;
  async function close() {
    if (!closing) {
      closing = new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections?.();
      });
    }
    return closing;
  }
  return {url, close};
}
