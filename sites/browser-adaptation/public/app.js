const $ = id => document.getElementById(id);
let workspace = null;
let agentReady = false;
let running = false;
let history = [];
let openPath = null;
let fileDirty = false;
let fileIsText = true;
let previousPreviewUrls = [];
let activeController = null;
let stopRequested = false;

function toast(message) {
  const el = $('toast'); el.textContent = message; el.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { el.hidden = true; }, 3200);
}
function setRuntime(status, message) {
  $('runtimeDot').className = status; $('runtimeStatus').textContent = message;
}
function setAgent(ready, reason, model) {
  agentReady = ready; $('agentDot').className = ready ? 'online' : 'offline';
  $('agentStatus').textContent = ready ? 'Assistant connected' : 'Assistant unavailable';
  $('modelLabel').textContent = ready ? (model || 'Assistant ready') : (reason || 'Assistant not configured');
  updateSend();
}
function updateSend() {
  $('send').disabled = running ? false : (!agentReady || !workspace || !$('prompt').value.trim());
  $('send').textContent = running ? '■' : '↑';
  $('send').setAttribute('aria-label', running ? 'Stop task' : 'Send message');
}
function boundedMessages() {
  const first = history[0];
  const selected = []; let size = 0;
  const bytesOf = item => new TextEncoder().encode(JSON.stringify(item)).byteLength;
  const maximum = first ? Math.max(0, 85000 - bytesOf(first)) : 85000;
  for (let i = history.length - 1; i > 0 && selected.length < 19; i--) {
    const item = history[i]; const bytes = bytesOf(item);
    if (size + bytes > maximum) break;
    selected.unshift(item); size += bytes;
  }
  return first ? [first, ...selected] : selected;
}
function showTab(name) {
  for (const tab of document.querySelectorAll('.tab')) { const active = tab.dataset.tab === name; tab.classList.toggle('active', active); tab.setAttribute('aria-selected', String(active)); }
  for (const content of document.querySelectorAll('.tab-content')) content.hidden = content.id !== `tab-${name}`;
  $('bodyGrid').classList.remove('panel-hidden');
}
function addMessage(role, content, title) {
  $('welcome').hidden = true;
  const item = document.createElement('div'); item.className = `msg ${role}`;
  const icon = document.createElement('div'); icon.className = 'msg-icon'; icon.textContent = role === 'user' ? '●' : role === 'tool' ? '›' : '✳';
  const body = document.createElement('div'); body.className = 'msg-body';
  const head = document.createElement('div'); head.className = 'msg-head'; head.textContent = title || ({user:'You',assistant:'Assistant',tool:'Workspace'}[role] || role);
  const text = document.createElement('div'); text.textContent = content;
  body.append(head, text); item.append(icon, body); $('messages').append(item);
  $('chatScroll').scrollTop = $('chatScroll').scrollHeight;
  return {item, text};
}
async function refreshAgent() {
  try {
    const response = await fetch('/api/agent-health', {cache:'no-store',signal:AbortSignal.timeout(5000),headers:{Accept:'application/json'}});
    if (!response.ok || !(response.headers.get('content-type') || '').includes('application/json')) throw new Error('Assistant not configured');
    const data = await response.json();
    setAgent(data.ready === true, data.reason || 'Assistant not configured', data.model);
  } catch { setAgent(false, 'Assistant not configured'); }
}
async function refreshFiles() {
  const panel = $('files'); panel.replaceChildren();
  if (!workspace) { panel.textContent = 'Browser workspace unavailable.'; return; }
  try {
    const paths = await workspace.listFiles();
    if (!Array.isArray(paths)) throw new Error('Unexpected workspace response.');
    if (paths.length === 0) { const p=document.createElement('p');p.className='muted';p.textContent='No files yet. Create a file to get started.';panel.append(p);return; }
    for (const path of paths) {
      const button=document.createElement('button'); button.className='file-item' + (path===openPath?' selected':'');
      const icon=document.createElement('span'); icon.textContent='▤'; button.append(icon,document.createTextNode(path));
      button.addEventListener('click',()=>openFile(path)); panel.append(button);
    }
  } catch(error) { panel.textContent = `Could not list files: ${error.message}`; }
}
async function openFile(path) {
  if (fileDirty && path !== openPath && !window.confirm('Discard unsaved changes to the current file?')) return;
  try {
    const bytes=await workspace.readBytes(path); let content='';fileIsText=true;
    try {content=new TextDecoder('utf-8',{fatal:true}).decode(bytes);if(content.includes('\0'))fileIsText=false;} catch {fileIsText=false;}
    openPath=path;$('fileName').textContent=path; $('fileContent').value=fileIsText?content:'';
    $('fileContent').disabled=!fileIsText;$('saveFile').disabled=!fileIsText;
    $('editor').hidden=false; $('editorEmpty').hidden=true; $('fileStatus').textContent=fileIsText?'':'Binary file: use Download to preserve its bytes.'; fileDirty=false;
    await refreshFiles();
  } catch(error){toast(`Could not open file: ${error.message}`);}
}
async function saveFile() {
  if (!workspace || !openPath) return;
  try {await workspace.writeFile(openPath, $('fileContent').value);$('fileStatus').textContent='Saved in this browser workspace.';fileDirty=false;await refreshFiles();}
  catch(error){$('fileStatus').textContent=`Save failed: ${error.message}`;}
}
function terminalLine(text, cls) {
  const div=document.createElement('div'); if(cls)div.className=cls;div.textContent=String(text);$('terminal').append(div);$('terminal').scrollTop=$('terminal').scrollHeight;
}
async function runCommand(command, source='terminal') {
  if(!workspace) throw new Error('Browser workspace is not ready.');
  terminalLine(`› ${command}`);
  const result=await workspace.run(command);
  const stdout=typeof result.stdout==='string'?result.stdout:'';
  const stderr=typeof result.stderr==='string'?result.stderr:'';
  if(stdout) terminalLine(stdout);
  if(stderr) terminalLine(stderr);
  terminalLine(`Exit code: ${result.code}`, 'dim');
  await refreshFiles();
  return {stdout,stderr,code:result.code};
}
async function askAgent(prompt) {
  if(!agentReady||!workspace||running) return;
  running=true;stopRequested=false;updateSend();$('prompt').value='';addMessage('user',prompt);
  history.push({role:'user',content:prompt});
  const progress=addMessage('assistant','Working in the browser workspace…','Assistant');
  try {
    for(let n=0;n<18;n++) {
      if(stopRequested) throw new Error('Stopped by you.');
      const messages=boundedMessages(); activeController=new AbortController();
      const response=await fetch('/api/agent',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({messages}),signal:activeController.signal});
      activeController=null;
      const ct=response.headers.get('content-type')||'';
      const data=ct.includes('application/json')?await response.json():{};
      if(!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status}).`);
      if(!data || !['command','final'].includes(data.action) || typeof data.message!=='string') throw new Error('The assistant returned an invalid response.');
      const reply={action:data.action,command:typeof data.command==='string'?data.command.slice(0,16000):'',message:data.message.slice(0,12000)};
      history.push({role:'assistant',content:JSON.stringify(reply)});
      if(data.action==='final') {progress.text.textContent=reply.message||'Finished.';return;}
      if(!reply.command.trim()) throw new Error('The assistant did not supply a command.');
      progress.text.textContent=reply.message || 'Running a workspace command…';
      let output;
      try {const r=await runCommand(reply.command,'agent');output=`$ ${reply.command}\n${r.stdout}${r.stderr ? `\n${r.stderr}` : ''}\nExit code: ${r.code}`;}
      catch(error) {output=`$ ${reply.command}\nCommand failed: ${error.message}`;}
      addMessage('tool', output.slice(0,12000),'Workspace command');
      history.push({role:'tool',content:output.slice(0,12000)});
    }
    progress.text.textContent='Reached the 18-command turn budget. Send a follow-up to continue.';
  } catch(error) {
    progress.text.textContent=stopRequested ? 'Stopped. A command already running may finish before the stop takes effect.' : `The task did not complete: ${error.message}`;
    // Remove an unmatched user/tool entry so the next attempt does not imply a successful answer.
  } finally { activeController=null;running=false; updateSend(); }
}
function escapeAttr(s){return String(s).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');}
function normalizePath(path){return '/'+String(path||'').replace(/^\/+/, '').replace(/^\.\//, '');}
function workspacePath(path){
  let input=String(path||'').replaceAll('\\','/');
  if(input.startsWith('/workspace/'))input=input.slice('/workspace/'.length);
  else if(input.startsWith('/'))throw new Error('Use a path inside /workspace.');
  const parts=input.split('/').filter(part=>part!==''&&part!=='.');
  if(!parts.length || parts.some(part=>part==='..'||/[\x00-\x1f]/.test(part))) throw new Error('Invalid file path.');
  return '/workspace/'+parts.join('/');
}
async function ensureParent(path){const parent=path.slice(0,path.lastIndexOf('/'));await workspace.makeDir(parent,true);}
function saveDownload(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
async function downloadFile(){if(!workspace||!openPath)return;try{saveDownload(new Blob([await workspace.readBytes(openPath)]),openPath.split('/').pop());}catch(e){toast(`Download failed: ${e.message}`);}}
async function importSelection(fileList){
  if(!workspace||!fileList.length)return;
  const files=Array.from(fileList);
  if(files.some(file=>file.size>32*1024*1024)){toast('Import stopped: each file must be at most 32 MiB.');return;}
  if(files.reduce((n,file)=>n+file.size,0)>128*1024*1024){toast('Import stopped: selected files exceed the 128 MiB workspace limit.');return;}
  let entries;
  try{entries=files.map(file=>({file,path:workspacePath(file.webkitRelativePath||file.name)}));}
  catch(e){toast(`Import stopped: ${e.message}`);return;}
  const paths=await workspace.listFiles();const existing=new Set(paths);
  const collisions=entries.filter(item=>existing.has(item.path)).length;
  if(collisions&&!window.confirm(`${collisions} existing file(s) will be replaced. Continue?`))return;
  if(fileDirty&&entries.some(item=>item.path===openPath)&&!window.confirm('This import replaces your open file and discards its unsaved changes. Continue?'))return;
  let count=0;
  try{
    for(const item of entries){await ensureParent(item.path);await workspace.writeFile(item.path,new Uint8Array(await item.file.arrayBuffer()));count++;}
    if(entries.some(item=>item.path===openPath)){fileDirty=false;await openFile(openPath);}
    await refreshFiles();toast(`Imported ${count} file${count===1?'':'s'}.`);
  }catch(error){await refreshFiles();toast(`Imported ${count} of ${entries.length} files; stopped: ${error.message}`);}
}
// Write a standards-compliant, uncompressed ZIP without server access or dependencies.
function crc32(bytes){let crc=0xffffffff;for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^(0xedb88320&-(crc&1));}return (crc^0xffffffff)>>>0;}
function zipHeader(size){return new Uint8Array(size);}
function write16(b,o,n){new DataView(b.buffer).setUint16(o,n,true);}
function write32(b,o,n){new DataView(b.buffer).setUint32(o,n>>>0,true);}
async function exportWorkspace(){
  if(!workspace)return;
  const button=$('exportWorkspace');button.disabled=true;
  try{
    const paths=await workspace.listFiles();if(!paths.length){toast('No files to export.');return;}
    const chunks=[],central=[];let offset=0,centralSize=0;const enc=new TextEncoder();
    for(const path of paths){
      if(!path.startsWith('/workspace/'))throw new Error('Unexpected workspace path.');
      const name=enc.encode(path.slice('/workspace/'.length));const data=await workspace.readBytes(path);const crc=crc32(data);
      const head=zipHeader(30);write32(head,0,0x04034b50);write16(head,4,20);write16(head,6,0x0800);write16(head,8,0);write32(head,14,crc);write32(head,18,data.length);write32(head,22,data.length);write16(head,26,name.length);
      const directory=zipHeader(46);write32(directory,0,0x02014b50);write16(directory,4,20);write16(directory,6,20);write16(directory,8,0x0800);write16(directory,10,0);write32(directory,16,crc);write32(directory,20,data.length);write32(directory,24,data.length);write16(directory,28,name.length);write32(directory,42,offset);
      chunks.push(head,name,data);central.push(directory,name);offset+=head.length+name.length+data.length;centralSize+=directory.length+name.length;
    }
    const end=zipHeader(22);write32(end,0,0x06054b50);write16(end,8,paths.length);write16(end,10,paths.length);write32(end,12,centralSize);write32(end,16,offset);
    saveDownload(new Blob([...chunks,...central,end],{type:'application/zip'}),'freehand-workspace.zip');toast(`Exported ${paths.length} file${paths.length===1?'':'s'}.`);
  }catch(e){toast(`Export failed: ${e.message}`);}finally{button.disabled=false;}
}
function localPreview(result) {
  if (!result || !Array.isArray(result.files)) throw new Error('Builder returned an unexpected result.');
  const files=new Map(result.files.map(f=>[normalizePath(f.path), f.content]));
  const entry=normalizePath(result.entry || '/index.html'); const content=files.get(entry);
  if (content == null) throw new Error(`Build entry ${entry} was not found in output.`);
  if(!/\.html?$/i.test(entry)) throw new Error('Build succeeded. Add an HTML entry file to preview the output.');
  const html=typeof content==='string'?content:new TextDecoder().decode(content);
  const urls=[];const resolve=(base,relative)=>{try{return new URL(relative,`https://workspace.invalid${base}`).pathname;}catch{return null;}};
  const doc=new DOMParser().parseFromString(html,'text/html');
  // Give each preview an opaque origin and restrict its network access.
  const csp=doc.createElement('meta');csp.httpEquiv='Content-Security-Policy';csp.content="default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline' blob:; img-src data: blob:; font-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'";doc.head.prepend(csp);
  for(const node of doc.querySelectorAll('[src],link[href]')) {
    const attr=node.hasAttribute('src')?'src':'href';const original=node.getAttribute(attr);
    if(!original || /^(?:[a-z]+:|\/\/|#)/i.test(original)) continue;
    const path=resolve(entry,original);if(!files.has(path))continue;
    const ext=(path.split('.').pop()||'').toLowerCase();
    const mime=({js:'text/javascript',mjs:'text/javascript',css:'text/css',svg:'image/svg+xml',html:'text/html',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',ico:'image/x-icon'})[ext]||'application/octet-stream';
    const url=URL.createObjectURL(new Blob([files.get(path)],{type:mime}));urls.push(url);node.setAttribute(attr,url);
  }
  const frame=$('previewFrame');frame.srcdoc='<!doctype html>\n'+doc.documentElement.outerHTML;frame.hidden=false;
  for(const url of previousPreviewUrls) URL.revokeObjectURL(url);previousPreviewUrls=urls;
}
async function buildProject() {
  if(!workspace)return;const button=$('build');button.disabled=true;$('buildStatus').textContent='Building workspace…';
  try {
    const result=await workspace.build();
    const warnings=Array.isArray(result.warnings)?result.warnings:[];
    if(/\.html?$/i.test(result.entry||'')){localPreview(result);$('buildStatus').textContent=`Build complete: ${result.files.length} output file${result.files.length===1?'':'s'}. ${warnings.join(' ')} Preview runs in a restricted frame; some project features may not work.`;}
    else{$('previewFrame').hidden=true;$('buildStatus').textContent=`Build complete: ${result.files.length} output files. Add an HTML entry file to preview the result.`;}
  } catch(error){$('previewFrame').hidden=true;$('buildStatus').textContent=`Build failed: ${error.message}`;}
  finally{button.disabled=false;}
}
$('prompt').addEventListener('input',updateSend);
$('send').addEventListener('click',event=>{if(running){event.preventDefault();stopRequested=true;if(activeController)activeController.abort();toast('Stopping after any active workspace command finishes.');}});
$('prompt').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();$('chatForm').requestSubmit();}});
$('chatForm').addEventListener('submit',event=>{event.preventDefault();const text=$('prompt').value.trim();if(text)askAgent(text);});
document.querySelectorAll('[data-prompt]').forEach(el=>el.addEventListener('click',()=>{$('prompt').value=el.dataset.prompt;$('prompt').focus();updateSend();}));
document.querySelectorAll('.tab').forEach(el=>el.addEventListener('click',()=>showTab(el.dataset.tab)));
$('newTask').addEventListener('click',()=>{if(running){toast('Wait for the current task to finish.');return;}history=[];$('messages').replaceChildren();$('welcome').hidden=false;$('prompt').value='';updateSend();$('prompt').focus();});
$('showWorkspace').addEventListener('click',()=>{$('bodyGrid').classList.remove('panel-hidden');showTab('files');});
$('togglePanel').addEventListener('click',()=>$('bodyGrid').classList.toggle('panel-hidden'));
$('refreshStatus').addEventListener('click',refreshAgent);$('refreshFiles').addEventListener('click',refreshFiles);
$('newFile').addEventListener('click',async()=>{if(!workspace)return;const input=window.prompt('New file path (for example, notes.txt):');if(!input)return;try {const existing=await workspace.listFiles();const path=workspacePath(input);if(existing.includes(path)){toast('A file with that path already exists.');return;}await ensureParent(path);await workspace.writeFile(path,'');await refreshFiles();await openFile(path);}catch(e){toast(`Could not create file: ${e.message}`);}});
$('importFiles').addEventListener('click',()=>$('filePicker').click());$('importFolder').addEventListener('click',()=>$('folderPicker').click());
for(const id of ['filePicker','folderPicker'])$(id).addEventListener('change',async event=>{try{await importSelection(event.target.files);}finally{event.target.value='';}});
$('exportWorkspace').addEventListener('click',exportWorkspace);$('downloadFile').addEventListener('click',downloadFile);
$('saveFile').addEventListener('click',saveFile);$('fileContent').addEventListener('input',()=>{fileDirty=true;$('fileStatus').textContent='Unsaved changes';});
$('terminalForm').addEventListener('submit',async event=>{event.preventDefault();const input=$('command'),command=input.value.trim();if(!command||!workspace)return;input.value='';try{await runCommand(command);}catch(e){terminalLine(`Error: ${e.message}`);}});
$('clearTerminal').addEventListener('click',()=>{$('terminal').replaceChildren();});$('build').addEventListener('click',buildProject);
window.addEventListener('pagehide',()=>{workspace?.dispose?.();});
(async()=>{try{const mod=await import('./engine.js');workspace=await mod.createWorkspace();const state=await workspace.ready();if(state?.storage==='memory'){setRuntime('offline','Temporary workspace');$('runtimeStatus').title='Storage is unavailable. Your files will be lost when this page closes.';toast('Temporary workspace: files will be lost when this page closes.');}else setRuntime('online','Browser workspace ready');await refreshFiles();}catch(e){setRuntime('offline','Workspace unavailable');$('files').textContent=`Workspace could not start: ${e.message}`;}finally{updateSend();}await refreshAgent();})();
