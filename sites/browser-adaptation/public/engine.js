/* A browser workspace with a bounded Bash interpreter, WebAssembly builds and a virtual filesystem. */
import { Bash, InMemoryFs, defineCommand, getCommandNames } from './vendor/just-bash-runtime.mjs';
const ROOT = '/workspace';
const decoder = new TextDecoder();
const encoder = new TextEncoder();
const MAX_FILE = 32 * 1024 * 1024;
const MAX_FILES = 3000;
const MAX_WORKSPACE = 128 * 1024 * 1024;
const HELP = `Sites browser shell: Bash syntax, pipelines, redirects, variables, loops, and common Unix text/file commands run against this browser workspace. The shell has no host filesystem, processes, network, package manager, Python, SQLite, or native executables.\n\nSite commands:\n  build [index.html|entry.js|entry.ts]   Bundle local JS/TS with esbuild WebAssembly and save to /workspace/dist\n  cityos <builtin|compiler.wasm> <request.json> [output.json]   Run the CityOS compiler WebAssembly ABI\n\nBuild resolves relative JS/TS imports only; remote and bare package imports are not fetched. The bundled CityOS compiler passed source-closure and composition checks with its matching historical selection. Its source commit and relationship to the live CityOS deployment remain unverified; use a matching selection for graph-backed generation.`;
const fail = m => { throw new Error(m); };
function pathOf(input, cwd = ROOT) {
  if (typeof input !== 'string' || input.includes('\0')) fail('Invalid path');
  if (input.startsWith('/') && input !== ROOT && !input.startsWith(ROOT + '/')) fail('Path must be inside /workspace');
  const parts = (input.startsWith('/') ? input : cwd + '/' + input).split('/');
  const out=[]; for(const p of parts){if(!p||p==='.') continue; if(p==='..'){if(out.length<=1) fail('Cannot leave /workspace'); out.pop();}else out.push(p)}
  if(out[0] !== 'workspace') fail('Path must be inside /workspace'); return '/' + out.join('/');
}
function parent(path){return path.slice(0,path.lastIndexOf('/')) || '/'}
function bytes(value){if(typeof value==='string')return encoder.encode(value); if(value instanceof Uint8Array)return value.slice();if(value instanceof ArrayBuffer)return new Uint8Array(value.slice(0));fail('Expected string or bytes')}
let buildService;
async function esbuild() {
  if(!buildService) buildService=(async()=>{const e=await import('./vendor/esbuild-browser.mjs');await e.initialize({wasmURL:new URL('./vendor/esbuild.wasm',import.meta.url).href,worker:false});return e})().catch(e=>{buildService=null;throw e});
  return buildService;
}
function openDB(name){return new Promise((resolve,reject)=>{
  const request=indexedDB.open('freehand-browser-workspace-v1',1);
  request.onupgradeneeded=()=>{request.result.createObjectStore('workspaces')};
  request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);request.onblocked=()=>reject(new Error('Workspace database is blocked'));
})}
function loadDB(db,key){return new Promise((resolve,reject)=>{let tx=db.transaction('workspaces','readonly');let r=tx.objectStore('workspaces').get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
function saveDB(db,key,value){return new Promise((resolve,reject)=>{let tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').put(value,key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('Workspace save aborted'))})}
export function createWorkspace(options={}){
  const key=String(options.storageKey||'default');let cwd=ROOT;let fs=new Map([[ROOT,{dir:true}]]), db=null,mode='memory',init,cityosWorker=null,cityosRequest=0,cityosQueue=Promise.resolve(),shellFs=null;
  const exists=p=>fs.has(p), isDir=p=>fs.get(p)?.dir===true;
  const requireDir=p=>{if(!isDir(p))fail('Not a directory: '+p)};
  const requireFile=p=>{const v=fs.get(p);if(!v||v.dir)fail('No such file: '+p);return v};
  const status=()=>({storage:mode,cwd});
  const save=async()=>{if(db)await saveDB(db,key,Array.from(fs.entries()))};
  const ready=()=>init ||= (async()=>{if(typeof indexedDB==='undefined')return status();try{db=await openDB();const saved=await loadDB(db,key);if(Array.isArray(saved)){fs=new Map(saved);if(!isDir(ROOT))fs.set(ROOT,{dir:true})}mode='indexeddb'}catch(e){db=null;mode='memory';console.warn('Persistent storage unavailable:',e.message)}return status()})();
  const mkdirImpl=(path,recursive=false,baseCwd=cwd)=>{const p=pathOf(path,baseCwd);if(exists(p)){requireDir(p);return p}if(recursive){let cur=ROOT;for(const part of p.slice(ROOT.length).split('/').filter(Boolean)){cur+='/'+part;if(exists(cur))requireDir(cur);else fs.set(cur,{dir:true})}}else{requireDir(parent(p));fs.set(p,{dir:true})}return p};
  const putImpl=(path,content,baseCwd=cwd)=>{const p=pathOf(path,baseCwd);const b=bytes(content);if(b.length>MAX_FILE)fail('File exceeds 32 MiB limit');if(!exists(p)&&fs.size>=MAX_FILES)fail('Workspace file limit reached');if(isDir(p))fail('Cannot write a directory: '+p);requireDir(parent(p));let total=b.length;for(const [name,v] of fs)if(!v.dir&&name!==p)total+=v.data.byteLength;if(total>MAX_WORKSPACE)fail('Workspace exceeds 128 MiB limit');fs.set(p,{dir:false,data:b});return p};
  async function readFile(path){await ready();return decoder.decode(requireFile(pathOf(path,cwd)).data)}
  async function readBytes(path){await ready();return requireFile(pathOf(path,cwd)).data.slice()}
  async function writeFile(path,content){await ready();const p=putImpl(path,content);shellFs=null;await save();return p}
  async function listFiles(){await ready();return [...fs].filter(([,v])=>!v.dir).map(([p])=>p).sort()}
  async function makeDir(path,recursive=true){await ready();let p=mkdirImpl(path,recursive);shellFs=null;await save();return p}
  function children(dir,recursive=false){requireDir(dir);return [...fs.keys()].filter(p=>p!==dir&&p.startsWith(dir+'/')&&(recursive||!p.slice(dir.length+1).includes('/'))).sort()}
  const existsFile=p=>fs.has(p)&&!isDir(p);
  function resolveFile(p){for(const suffix of ['', '.ts','.tsx','.js','.jsx','.mjs','.json','.css','/index.ts','/index.tsx','/index.js','/index.jsx'])if(existsFile(p+suffix))return p+suffix;return null}
  async function build(entry='index.html',baseCwd=cwd){
    await ready();const source=pathOf(entry,baseCwd);const data=requireFile(source);const outputRoot=ROOT+'/dist';const output=[];const warnings=[];let html=null,jsEntry=source;
    if(source.endsWith('.html')){
      html=decoder.decode(data.data);
      const modules=[...html.matchAll(/<script\b(?=[^>]*\btype\s*=\s*["']module["'])(?=[^>]*\bsrc\s*=\s*["']([^"']+)["'])[^>]*>\s*<\/script\s*>/gi)];
      if(modules.length>1)fail('Build supports one external module script per HTML entry');
      if(modules.length){const spec=modules[0][1];if(/^(?:[a-z]+:|\/\/|\/)/i.test(spec))fail('Module entry must be a relative workspace file');jsEntry=pathOf(spec,parent(source));if(!existsFile(jsEntry))fail('Missing module entry: '+jsEntry)}else jsEntry=null;
    }else if(!/\.(?:js|mjs|jsx|ts|tsx)$/.test(source))fail('Build entry must be HTML, JavaScript, JSX, TypeScript or TSX');
    let bundle=[];
    if(jsEntry){
      const es=await esbuild();
      const plugin={name:'workspace-vfs',setup(build){
        build.onResolve({filter:/.*/},args=>{if(args.kind==='entry-point')return {path:jsEntry,namespace:'workspace'};if(!args.path.startsWith('.'))return {errors:[{text:'Bare or remote imports are unsupported: '+args.path}]};try{const found=resolveFile(pathOf(args.path,parent(args.importer)));return found?{path:found,namespace:'workspace'}:{errors:[{text:'Cannot resolve '+args.path+' from '+args.importer}]}}catch(e){return {errors:[{text:e.message}]}}});
        build.onLoad({filter:/.*/,namespace:'workspace'},args=>{const ext=args.path.split('.').pop().toLowerCase();const loader=({js:'js',mjs:'js',jsx:'jsx',ts:'ts',tsx:'tsx',json:'json',css:'css'})[ext];if(!loader)return {errors:[{text:'Unsupported asset type: '+args.path}]};return {contents:requireFile(args.path).data,loader,resolveDir:parent(args.path)}});
      }};
      const result=await es.build({entryPoints:[jsEntry],bundle:true,write:false,format:'esm',outdir:'/out',entryNames:'app',plugins:[plugin],logLevel:'silent',metafile:true});
      bundle=result.outputFiles.map(f=>({path:outputRoot+'/assets/'+f.path.split('/').pop(),content:f.contents}));warnings.push(...result.warnings.map(w=>w.text));
    }
    // Preserve original relative assets and local modules; exclude the previous output and dotfiles.
    for(const [p,v] of fs){if(v.dir||p===outputRoot||p.startsWith(outputRoot+'/')||p.slice(ROOT.length+1).split('/').some(x=>x.startsWith('.')))continue;output.push({path:outputRoot+p.slice(ROOT.length),content:v.data.slice()})}
    if(html!==null&&jsEntry){const rel=outputRoot+source.slice(ROOT.length);const depth=source.slice(ROOT.length+1).split('/').length-1;const assetPrefix=depth?'../'.repeat(depth)+'assets/':'./assets/';const relative=assetPrefix+'app.js';
      html=html.replace(/(<script\b(?=[^>]*\btype\s*=\s*["']module["'])[^>]*\bsrc\s*=\s*["'])([^"']+)(["'][^>]*>\s*<\/script\s*>)/i,(_m,a,_b,c)=>a+relative+c);
      const existing=output.find(x=>x.path===rel);existing.content=encoder.encode(html);
      const css=bundle.find(x=>x.path.endsWith('.css'));if(css){const link='<link rel="stylesheet" href="'+assetPrefix+'app.css">';if(/<\/head\s*>/i.test(html))html=html.replace(/<\/head\s*>/i,link+'$&');else html=link+html;existing.content=encoder.encode(html)}
    }
    output.push(...bundle);const requiredTotal=output.reduce((n,f)=>n+f.content.byteLength,0);if(requiredTotal>MAX_WORKSPACE)fail('Build output exceeds workspace limit');
    // Build atomically in memory; persistence occurs only after all compilation succeeds.
    const before=new Map(fs);try{for(const p of [...fs.keys()])if(p===outputRoot||p.startsWith(outputRoot+'/'))fs.delete(p);mkdirImpl(outputRoot,true);for(const f of output){mkdirImpl(parent(f.path),true);putImpl(f.path,f.content)}shellFs=null;await save()}catch(e){fs=before;throw e}
    return {entry:html!==null?outputRoot+source.slice(ROOT.length):outputRoot+'/assets/app.js',files:output.map(f=>({path:f.path,content:f.content.slice()})),warnings};
  }
  async function runCityos(wasmPath,requestPath,baseCwd=cwd){
    if(typeof Worker==='undefined'||!globalThis.crypto?.subtle)fail('CityOS WASM bridge requires browser Workers and Web Crypto');
    let wasm; if(wasmPath==='builtin'){const response=await fetch(new URL('./vendor/cityos/engineering_compiler_remote.wasm',import.meta.url),{cache:'force-cache'});if(!response.ok)fail('Built-in CityOS compiler is unavailable');wasm=new Uint8Array(await response.arrayBuffer())}else wasm=requireFile(pathOf(wasmPath,baseCwd)).data.slice();
    const input=requireFile(pathOf(requestPath,baseCwd)).data.slice();
    if(!wasm.length||!input.length)fail('Compiler binary and request must not be empty');
    if(wasm.length>MAX_FILE)fail('Compiler binary exceeds 32 MiB limit');
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',wasm)),x=>x.toString(16).padStart(2,'0')).join('');
    if(wasmPath==='builtin'&&hash!=='c17b975c61c9006c3c6f7ad0f8e3ebf5686ba5b6571639bf99ab13506299d143')fail('Built-in CityOS compiler failed integrity verification');
    const execute=()=>new Promise((resolve,reject)=>{
      if(!cityosWorker)cityosWorker=new Worker(new URL('./cityos-wasm-worker.js',import.meta.url),{type:'module'});
      const current=cityosWorker,id=++cityosRequest;
      const cleanup=()=>{clearTimeout(timer);current.removeEventListener('message',onMessage);current.removeEventListener('error',onError)};
      const stop=()=>{current.terminate();if(cityosWorker===current)cityosWorker=null};
      const onMessage=e=>{if(e.data?.id!==id)return;cleanup();if(e.data.error)reject(new Error(e.data.error));else resolve(e.data.result)};
      const onError=e=>{cleanup();stop();reject(new Error(e.message||'CityOS compiler worker failed'))};
      const timer=setTimeout(()=>{cleanup();stop();reject(new Error('CityOS compiler exceeded the 30 second time limit'))},30000);
      current.addEventListener('message',onMessage);current.addEventListener('error',onError);
      current.postMessage({id,wasmBytes:wasm,inputBytes:input,hash},[wasm.buffer,input.buffer]);
    });
    const current=cityosQueue.then(execute,execute);cityosQueue=current.then(()=>{},()=>{});return current;
  }
  async function run(command) {
    await ready();
    try {
      if (typeof command !== 'string' || command.length > 65536) fail('Command exceeds the 64 KiB shell limit.');
      const shellVfs = new InMemoryFs(undefined, { maxTotalBytes: MAX_WORKSPACE });
      shellVfs.mkdirSync(ROOT, { recursive: true });
      for (const [path, entry] of fs) {
        if (path === ROOT) continue;
        if (entry.dir) shellVfs.mkdirSync(path, { recursive: true });
        else {
          shellVfs.mkdirSync(parent(path), { recursive: true });
          shellVfs.writeFileSync(path, entry.data);
        }
      }
      const syncFromShell = async () => {
        const next = new Map([[ROOT, { dir: true }]]);
        let total = 0, count = 0;
        for (const path of shellVfs.getAllPaths()) {
          if (path !== ROOT && !path.startsWith(ROOT + '/')) continue;
          const stat = await shellVfs.stat(path);
          if (stat.isDirectory) {
            next.set(path, { dir: true });
          } else if (stat.isFile) {
            const data = (await shellVfs.readFileBuffer(path)).slice();
            total += data.byteLength;
            count++;
            if (data.byteLength > MAX_FILE) fail('File exceeds 32 MiB limit: ' + path);
            if (total > MAX_WORKSPACE) fail('Workspace exceeds 128 MiB limit.');
            if (count > MAX_FILES) fail('Workspace file limit reached.');
            next.set(path, { dir: false, data });
          }
        }
        fs = next;
        await save();
      };
      const syncToShell = async () => {
        for (const path of shellVfs.getAllPaths().filter(path => path.startsWith(ROOT + '/')).sort((a,b)=>b.length-a.length)) {
          await shellVfs.rm(path, { recursive: true, force: true });
        }
        shellVfs.mkdirSync(ROOT, { recursive: true });
        for (const [path, entry] of fs) {
          if (path === ROOT) continue;
          if (entry.dir) shellVfs.mkdirSync(path, { recursive: true });
          else {
            shellVfs.mkdirSync(parent(path), { recursive: true });
            shellVfs.writeFileSync(path, entry.data);
          }
        }
      };
      const output = (stdout, stderr = '', exitCode = 0) => ({ stdout, stderr, exitCode });
      const buildCommand = defineCommand('build', async (args, context) => {
        try {
          await syncFromShell();
          const result = await build(args[0] || 'index.html', context.cwd || cwd);
          await syncToShell();
          const warning = result.warnings.length ? '\\nWarnings: ' + result.warnings.join('; ') : '';
          return output('Built ' + result.files.length + ' file(s). Entry: ' + result.entry + warning);
        } catch (error) {
          return output('', error.message || String(error), 1);
        }
      });
      const cityosCommand = defineCommand('cityos', async (args, context) => {
        try {
          if (args.length < 2 || args.length > 3) {
            return output('', 'Usage: cityos <builtin|compiler.wasm> <request.json> [output.json]', 2);
          }
          await syncFromShell();
          const baseCwd = context.cwd || cwd;
          if (args[2]) {
            const dest = pathOf(args[2], baseCwd);
            if (dest === pathOf(args[1], baseCwd) || (args[0] !== 'builtin' && dest === pathOf(args[0], baseCwd))) {
              return output('', 'Output file must differ from compiler and request files.', 2);
            }
          }
          const result = await runCityos(args[0], args[1], baseCwd);
          const serialized = JSON.stringify(result, null, 2);
          let displayed = serialized;
          if (args[2]) {
            const outputPath = putImpl(args[2], serialized, baseCwd);
            await save();
            const value = result.value || {};
            const summary = { ok: result.ok, outputPath, bytes: encoder.encode(serialized).length };
            for (const name of ['sourceClosureVerified','catalogPin','mappingPin','inputSha256','irSha256','openUiSha256','sourceMapSha256','classification']) {
              if (value[name] !== undefined) summary[name] = value[name];
            }
            if (result.error) summary.error = result.error;
            displayed = JSON.stringify(summary, null, 2);
          }
          await syncToShell();
          return output(displayed, result.ok ? '' : (result.error?.message || 'CityOS compiler rejected the request'), result.ok ? 0 : 1);
        } catch (error) {
          return output('', error.message || String(error), 1);
        }
      });
      const helpCommand = defineCommand('help', async () => output(HELP));
      const disabled = new Set(['gzip','gunzip','zcat','ln','readlink']);
      const commands = getCommandNames().filter(name => !disabled.has(name));
      const bash = new Bash({
        fs: shellVfs,
        cwd,
        commands,
        customCommands: [buildCommand, cityosCommand, helpCommand],
        executionLimitProfile: 'hardened',
        executionLimits: {
          maxCallDepth: 40,
          maxCommandCount: 4000,
          maxLoopIterations: 10000,
          maxSourceBytes: 65536,
          maxFileSystemBytes: MAX_WORKSPACE,
          maxOutputSize: 200000,
          maxArchiveBytes: 64 * 1024 * 1024,
          maxExecutionTimeMs: 30000,
        },
      });
      const nonce = Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16)).join('');
      const marker = '__CITYOS_SHELL_META_' + nonce + '__';
      const wrapped = command + '\n__cityos_site_status=$?; printf "\\n' + marker + '%s\\t%s\\n" "$__cityos_site_status" "$PWD";\n';
      const result = await bash.exec(wrapped, { cwd, rawScript: true });
      let stdout = String(result.stdout || ''), code = result.exitCode;
      const markerIndex = stdout.lastIndexOf('\n' + marker);
      if (markerIndex >= 0) {
        const metadata = stdout.slice(markerIndex + marker.length + 1).split('\n', 1)[0];
        const separator = metadata.indexOf('\t');
        const parsedCode = separator < 0 ? NaN : Number(metadata.slice(0, separator));
        if (Number.isInteger(parsedCode)) code = parsedCode;
        stdout = stdout.slice(0, markerIndex);
        const nextCwd = separator < 0 ? '' : metadata.slice(separator + 1);
        if (nextCwd === ROOT || nextCwd.startsWith(ROOT + '/')) {
          try { cwd = pathOf(nextCwd, ROOT); } catch { cwd = ROOT; }
        }
      }
      await syncFromShell();
      return { stdout, stderr: String(result.stderr || ''), code };
    } catch (error) {
      return { stdout: '', stderr: error.message || String(error), code: 1 };
    }
  }
  async function dispose() {
    const worker = cityosWorker;
    cityosWorker = null;
    if (worker) await worker.terminate();
    if (buildService) {
      const service = buildService;
      buildService = null;
      try { (await service).stop(); } catch { /* A failed build service is already stopped. */ }
    }
  }
  return {ready,status,run,readFile,readBytes,writeFile,listFiles,makeDir,build,dispose};
}
