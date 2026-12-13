/* Runs the actual CityOS WebAssembly ABI in a disposable worker.
 * No host imports are supplied; the caller enforces timeout by terminating us. */
const utf8 = new TextDecoder('utf-8',{fatal:true});
const MAX_REQUEST = 32*1024*1024, MAX_RESPONSE = 16*1024*1024;
let instance=null, activeHash='';
function fail(message){throw new Error(message)}
self.onmessage = async ({data}) => {
  const {id, wasmBytes, inputBytes, hash} = data||{};
  try {
    if(!(wasmBytes instanceof Uint8Array)||!(inputBytes instanceof Uint8Array)||!inputBytes.length||inputBytes.length>MAX_REQUEST)fail('Invalid compiler binary or request size');
    const input=utf8.decode(inputBytes); const parsed=JSON.parse(input);
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||typeof parsed.operation!=='string')fail('Request must be a JSON object with an operation');
    if(!instance||activeHash!==hash){
      const module=await WebAssembly.compile(wasmBytes);
      if(WebAssembly.Module.imports(module).length)fail('Compiler modules requiring host imports are unsupported');
      const current=new WebAssembly.Instance(module,{});const x=current.exports;
      for(const name of ['cityos_alloc','cityos_call','cityos_result_ptr','cityos_result_len','cityos_free'])if(typeof x[name]!=='function')fail('The selected module does not export the CityOS compiler ABI: '+name);
      if(!(x.memory instanceof WebAssembly.Memory))fail('The selected module has no exported memory');
      instance=current;activeHash=hash;
    }
    const x=instance.exports; let ptr=0;
    try {
      ptr=x.cityos_alloc(inputBytes.length);
      if(!Number.isInteger(ptr)||ptr<=0)fail('Compiler input allocation was refused');
      new Uint8Array(x.memory.buffer,ptr,inputBytes.length).set(inputBytes);
      const length=x.cityos_call(ptr,inputBytes.length), out=x.cityos_result_ptr();
      if(!Number.isInteger(length)||length<1||length>MAX_RESPONSE||length!==x.cityos_result_len()||!Number.isInteger(out)||out<=0||out+length>x.memory.buffer.byteLength)fail('Compiler response is outside its ABI bounds');
      const result=JSON.parse(utf8.decode(new Uint8Array(x.memory.buffer,out,length)));
      if(!result||typeof result.ok!=='boolean')fail('Compiler returned a malformed response');
      self.postMessage({id,result});
    } finally { x.cityos_free() }
  } catch(error) { instance=null;activeHash='';self.postMessage({id,error:error.message||String(error)}) }
};
