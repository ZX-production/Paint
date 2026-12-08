'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const os=require('node:os');
const path=require('node:path');
const {Builder,By,Key}=require('selenium-webdriver');
const chrome=require('selenium-webdriver/chrome');
const firefox=require('selenium-webdriver/firefox');

const browser=String(process.env.PAINT_CROSS_BROWSER||'').toLowerCase();
if(!['chrome','firefox','safari'].includes(browser))throw new Error('Set PAINT_CROSS_BROWSER to chrome, firefox, or safari.');
if(browser==='safari'&&process.platform!=='darwin')throw new Error('Native Safari tests require macOS.');
const root=path.resolve(__dirname,'..');
let appUrl='';
const outputDir=path.join(root,'test-results','cross-browser');
const tempDir=fs.mkdtempSync(path.join(os.tmpdir(),'paint-cross-browser-'));
const modifier=process.platform==='darwin'?'\uE03D':'\uE009';
let driver,passed=0;
const log=s=>process.stdout.write('['+browser+'] '+s+'\n');


function createStaticServer(){
  const contentTypes=new Map([
    ['.css','text/css; charset=utf-8'],
    ['.html','text/html; charset=utf-8'],
    ['.ico','image/x-icon'],
    ['.js','text/javascript; charset=utf-8'],
    ['.json','application/json; charset=utf-8'],
    ['.png','image/png'],
    ['.svg','image/svg+xml'],
    ['.txt','text/plain; charset=utf-8'],
    ['.woff2','font/woff2'],
  ]);
  const server=http.createServer((request,response)=>{
    if(request.method!=='GET'&&request.method!=='HEAD'){
      response.writeHead(405,{'Allow':'GET, HEAD'});response.end();return;
    }
    let pathname;
    try{pathname=decodeURIComponent(new URL(request.url||'/', 'http://127.0.0.1').pathname);}
    catch{response.writeHead(400);response.end('Bad request');return;}
    const relativePath=pathname==='/'?'index.html':pathname.replace(/^\/+/,'');
    const filename=path.resolve(root,relativePath);
    const relative=path.relative(root,filename);
    if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)){
      response.writeHead(403);response.end('Forbidden');return;
    }
    fs.stat(filename,(statError,stat)=>{
      if(statError||!stat.isFile()){
        response.writeHead(404,{'Cache-Control':'no-store'});response.end('Not found');return;
      }
      const headers={
        'Content-Type':contentTypes.get(path.extname(filename).toLowerCase())||'application/octet-stream',
        'Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff',
      };
      if(request.method==='HEAD'){
        response.writeHead(200,{...headers,'Content-Length':stat.size});response.end();return;
      }
      if(filename===path.join(root,'index.html')){
        fs.readFile(filename,'utf8',(readError,html)=>{
          if(readError){response.writeHead(500);response.end('Unable to read application entry point');return;}
          const probe=String.raw`<script>
            window.__paintBootErrors=[];
            window.addEventListener('error',event=>{
              const target=event.target;
              const error=event.error;
              window.__paintBootErrors.push({
                type:target&&target.src?'resource-error':'runtime-error',
                message:event.message||error&&error.message||'Resource load error',
                source:event.filename||target&&target.src||'',
                line:event.lineno||0,
                column:event.colno||0,
                stack:error&&error.stack||''
              });
            },true);
            window.addEventListener('unhandledrejection',event=>{
              const reason=event.reason;
              window.__paintBootErrors.push({
                type:'unhandled-rejection',
                message:reason&&reason.message||String(reason),
                stack:reason&&reason.stack||''
              });
            });
            const originalConsoleError=console.error.bind(console);
            console.error=(...args)=>{
              window.__paintBootErrors.push({type:'console-error',message:args.map(value=>value&&value.stack||String(value)).join(' ')});
              originalConsoleError(...args);
            };
          </script>
          `;
          const marker='<script src=';
          if(!html.includes(marker)){response.writeHead(500);response.end('Application entry point has no script tags');return;}
          const instrumented=html.replace(marker,probe+marker);
          const body=Buffer.from(instrumented,'utf8');
          response.writeHead(200,{...headers,'Content-Length':body.length});response.end(body);
        });
        return;
      }
      response.writeHead(200,{'Content-Length':stat.size,...headers});
      const stream=fs.createReadStream(filename);
      stream.on('error',()=>{if(!response.headersSent)response.writeHead(500);response.destroy();});
      stream.pipe(response);
    });
  });
  return new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>{
      server.removeListener('error',reject);
      const address=server.address();
      if(!address||typeof address==='string'){server.close();reject(new Error('Local test server did not bind to a TCP port.'));return;}
      resolve({server,url:'http://127.0.0.1:'+address.port+'/index.html'});
    });
  });
}

function builder(){
  const b=new Builder().forBrowser(browser);
  if(browser==='chrome'){
    const o=new chrome.Options();
    if(process.env.CHROME_BIN)o.setChromeBinaryPath(process.env.CHROME_BIN);
    o.addArguments('--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--window-size=1280,900');
    b.setChromeOptions(o);
  }else if(browser==='firefox'){
    const o=new firefox.Options();
    if(process.env.FIREFOX_BIN)o.setBinary(process.env.FIREFOX_BIN);
    o.addArguments('-headless');
    b.setFirefoxOptions(o);
  }
  return b;
}
async function evaluatePage(expression){
  return driver.executeScript('return window.eval(arguments[0]);',expression);
}
async function waitFor(expression,message,timeout=20000){
  await driver.wait(async()=>{try{return Boolean(await evaluatePage(expression));}catch{return false;}},timeout,message);
}
async function resetApp(){
  await driver.get(appUrl);
  await driver.executeScript("window.__paintErrors=window.__paintBootErrors||[];addEventListener('error',e=>window.__paintErrors.push({message:e.message||e.type,source:e.filename||'',line:e.lineno||0}));");
  try{
    await waitFor('document.readyState === "complete" && typeof state === "object" && state.layers.length === 1 && viewCanvas.width > 0',
      'Paint must initialize a single-layer document on the local HTTP origin');
  }catch(error){
    let diagnostic={};
    try{
      diagnostic=await driver.executeScript("return ({href:location.href,readyState:document.readyState,title:document.title,bodyText:(document.body&&document.body.innerText||'').slice(0,1200),stateType:typeof state,evalStateType:(()=>{try{return window.eval('typeof state')}catch(e){return e.name+': '+e.message}})(),evalStateLayerType:(()=>{try{return window.eval('typeof state.layers.length')}catch(e){return e.name+': '+e.message}})(),stateLayers:(()=>{try{return window.eval('state.layers.length')}catch(e){return e.name+': '+e.message}})(),stateCanvas:(()=>{try{return window.eval('({w:state.canvasW,h:state.canvasH})')}catch(e){return e.name+': '+e.message}})(),viewSize:(()=>{try{return window.eval('({w:viewCanvas.width,h:viewCanvas.height})')}catch(e){return e.name+': '+e.message}})(),initTypes:(()=>{try{return window.eval('[typeof init,typeof initCanvas,typeof buildPalette,typeof updateLayerList,typeof resizeView,typeof getDefaultCanvasDimensions].join(\",\")')}catch(e){return e.name+': '+e.message}})(),windowStateType:typeof window.state,viewType:typeof viewCanvas,evalViewType:(()=>{try{return window.eval('typeof viewCanvas')}catch(e){return e.name+': '+e.message}})(),bootFlagType:typeof window.__paintBootErrors,scriptCount:document.scripts.length,scripts:Array.from(document.scripts).map(s=>({src:s.src,ready:s.readyState||'',type:s.type})),resources:performance.getEntriesByType('resource').map(r=>({name:r.name,duration:Math.round(r.duration),size:r.transferSize||0})),bootErrors:window.__paintBootErrors||[],errors:window.__paintErrors||[]});");
    }catch(captureError){diagnostic={captureError:String(captureError)};}
    let browserLogs=[];
    try{browserLogs=(await driver.manage().logs().get('browser')).slice(-30).map(entry=>({level:entry.level.name,message:entry.message}));}
    catch(logError){browserLogs=[{message:'Browser logs unavailable: '+String(logError)}];}
    fs.mkdirSync(outputDir,{recursive:true});
    const pathName=path.join(outputDir,browser+'-initialization-diagnostic.json');
    fs.writeFileSync(pathName,JSON.stringify({diagnostic,browserLogs},null,2));
    try{
      fs.writeFileSync(path.join(outputDir,browser+'-initialization.png'),Buffer.from(await driver.takeScreenshot(),'base64'));
    }catch(screenshotError){error.message+='\\nScreenshot failed: '+String(screenshotError);}
    error.message+='\\nPage diagnostic: '+JSON.stringify(diagnostic);
    error.message+='\\nBrowser log: '+JSON.stringify(browserLogs);
    error.message+='\\nDiagnostic file: '+path.relative(root,pathName);
    throw error;
  }
}
async function run(name,fn){
  try{
    await resetApp();
    log('RUN '+name);
    await fn();
    assert.deepEqual(await driver.executeScript('return window.__paintErrors||window.__paintBootErrors||[];'),[],'Unexpected uncaught page error.');
    passed++;log('PASS '+name);
  }catch(error){
    fs.mkdirSync(outputDir,{recursive:true});
    const safe=name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
    const file=path.join(outputDir,browser+'-'+safe+'.png');
    try{fs.writeFileSync(file,Buffer.from(await driver.takeScreenshot(),'base64'));error.message+='\\nScreenshot: '+path.relative(root,file);}
    catch(e){error.message+='\\nScreenshot failed: '+e.message;}
    try{error.message+='\\nURL: '+await driver.getCurrentUrl();}catch{}
    throw error;
  }
}
async function upload(file){
  await driver.executeScript("document.getElementById('fileOpen').style.display='block';");
  try{
    if(process.env.PAINT_CROSS_BROWSER==='safari'){
      // Safari's native WebDriver file-input sendKeys path can leave the
      // selected file without firing the input change handler. Keep the
      // real application file input and exercise its FileList/change path.
      const bytes=fs.readFileSync(file).toString('base64');
      const name=path.basename(file);
      const type=name.toLowerCase().endsWith('.paint')?'application/x-single-file-paint':'image/png';
      const result=await driver.executeAsyncScript(String.raw`const done=arguments[0],base64=arguments[1],name=arguments[2],type=arguments[3];
        try{
          const binary=atob(base64),data=new Uint8Array(binary.length);
          for(let index=0;index<binary.length;index++)data[index]=binary.charCodeAt(index);
          const selected=new File([data],name,{type,lastModified:Date.now()});
          const transfer=new DataTransfer();transfer.items.add(selected);
          const input=document.getElementById('fileOpen');
          input.files=transfer.files;
          input.dispatchEvent(new Event('change',{bubbles:true}));
          done({ok:true,count:input.files.length});
        }catch(error){done({ok:false,error:String(error&&error.stack||error)});}`,bytes,name,type);
      assert.equal(result.ok,true,result.error||'Safari could not assign the test file to the native input.');
      assert.equal(result.count,1,'Safari file input must expose the selected fixture.');
    }else{
      await driver.findElement(By.id('fileOpen')).sendKeys(file);
    }
  }finally{await driver.executeScript("document.getElementById('fileOpen').style.display='none';");}
}
async function picker(fileName,mime){
  await driver.executeScript(String.raw`const name=arguments[0],type=arguments[1];
    const old=Object.getOwnPropertyDescriptor(window,'showSaveFilePicker'),chunks=[];
    window.__paintSavedFile=null;
    window.__paintRestorePicker=()=>{if(old)Object.defineProperty(window,'showSaveFilePicker',old);else delete window.showSaveFilePicker;delete window.__paintRestorePicker;};
    Object.defineProperty(window,'showSaveFilePicker',{configurable:true,enumerable:true,writable:true,value:async()=>({
      name,createWritable:async()=>({
        write:async chunk=>{const data=chunk&&typeof chunk==='object'&&Object.prototype.hasOwnProperty.call(chunk,'data')?chunk.data:chunk;chunks.push(data instanceof Blob?data:new Blob([data]));},
        close:async()=>{window.__paintSavedFile=new Blob(chunks,{type});},
        abort:async()=>{chunks.length=0;},
      }),
    })});` ,fileName,mime);
}
async function readSaved(){
  const result=await driver.executeAsyncScript(String.raw`const done=arguments[0];
    (async()=>{
      const blob=window.__paintSavedFile;if(!(blob instanceof Blob))throw new Error('Output was not finalized.');
      const bytes=new Uint8Array(await blob.arrayBuffer());let raw='';
      for(let i=0;i<bytes.length;i+=32768)raw+=String.fromCharCode(...bytes.subarray(i,i+32768));
      return{type:blob.type,size:blob.size,base64:btoa(raw),signature:Array.from(bytes.subarray(0,8))};
    })().then(value=>done({ok:true,...value})).catch(error=>done({ok:false,error:String(error&&error.stack||error)}));`);
  assert.equal(result.ok,true,result.error||'Unable to inspect browser-generated output.');
  await driver.executeScript('window.__paintRestorePicker?.();');return result;
}
async function save(selector,name,mime){
  await picker(name,mime);await driver.findElement(By.css(selector)).click();
  await waitFor('window.__paintSavedFile instanceof Blob','Save must finalize',60000);return readSaved();
}
async function openLayers(){
  if(!await driver.executeScript("return document.getElementById('layersPanel').classList.contains('open');"))
    await driver.findElement(By.css('[data-act="toggleLayers"]')).click();
  await waitFor("document.getElementById('layersPanel').classList.contains('open')",'Layer panel must open');
}
async function initialization(){
  const r=await evaluatePage("({title:document.title,protocol:location.protocol,host:location.host,width:state.canvasW,height:state.canvasH,layers:state.layers.length,scripts:Array.from(document.scripts).filter(s=>s.src).length,loadedScripts:performance.getEntriesByType('resource').filter(e=>e.initiatorType==='script').length,remote:performance.getEntriesByType('resource').map(e=>e.name).filter(u=>/^https?:/i.test(u)&&new URL(u).host!==location.host)})");
  assert.equal(r.title,'Paint');assert.equal(r.protocol,'http:');assert.ok(r.host.startsWith('127.0.0.1:'),'The application must use the isolated loopback test server.');assert.ok(r.width>0&&r.height>0);
  assert.equal(r.layers,1);assert.ok(r.scripts>=20);assert.ok(r.loadedScripts>=20,'All application scripts must load from the loopback HTTP origin.');assert.deepEqual(r.remote,[],'No remote runtime assets may be required.');
}
async function mouseKeyboard(){
  await driver.findElement(By.css('[data-tool="stylus"]')).click();await waitFor("state.tool==='stylus'",'Brush tool activation');
  const canvas=await driver.findElement(By.id('view'));
  await driver.executeScript("window.__paintPointers=[];for(const t of ['pointerdown','pointermove','pointerup'])document.addEventListener(t,e=>{if(e.pointerType==='mouse')window.__paintPointers.push({type:t,trusted:e.isTrusted,buttons:e.buttons});});");
  const before=await evaluatePage('state.historyIndex');
  await driver.actions().move({origin:canvas,x:-18,y:-12}).press().pause(40).move({origin:canvas,x:20,y:14,duration:220}).release().perform();
  await waitFor('state.historyIndex>'+before,'Mouse stroke must create history');
  const events=await driver.executeScript('return window.__paintPointers;');
  assert.ok(events.some(e=>e.type==='pointerdown'&&e.trusted));assert.ok(events.some(e=>e.type==='pointermove'&&e.trusted&&(e.buttons&1)));
  assert.ok(events.some(e=>e.type==='pointerup'&&e.trusted));
  const drawn=await evaluatePage('state.historyIndex');await evaluatePage('viewCanvas.focus()');
  await driver.actions().keyDown(modifier).sendKeys('z').keyUp(modifier).perform();
  await waitFor('state.historyIndex==='+ (drawn-1),'Keyboard Undo');
  await driver.actions().keyDown(modifier).keyDown(Key.SHIFT).sendKeys('z').keyUp(Key.SHIFT).keyUp(modifier).perform();
  await waitFor('state.historyIndex==='+drawn,'Keyboard Redo');
}
async function selectionLayers(){
  await driver.findElement(By.css('[data-tool="select"]')).click();await waitFor("state.tool==='select'",'Selection tool activation');
  const canvas=await driver.findElement(By.id('view'));
  await driver.actions().move({origin:canvas,x:-52,y:-36}).press().pause(40).move({origin:canvas,x:52,y:36,duration:220}).release().perform();
  await waitFor('Boolean(state.selection&&state.selection.w>0&&state.selection.h>0)','Mouse selection drag');
  assert.equal(await evaluatePage('state.selection.type'),'rect');
  await evaluatePage('viewCanvas.focus()');await driver.actions().keyDown(modifier).sendKeys('a').keyUp(modifier).perform();
  await waitFor('state.selection&&state.selection.type==="rect"&&state.selection.x===0&&state.selection.y===0&&state.selection.w===state.canvasW&&state.selection.h===state.canvasH','Keyboard Select All');
  await openLayers();await driver.findElement(By.css('#layersPanel [data-lp="add"]')).click();
  await waitFor('state.layers.length===2','Add layer');await driver.findElement(By.css('#layersPanel [data-lp="remove"]')).click();
  await waitFor('state.layers.length===1','Remove layer');
}
async function imagePng(){
  const data=await driver.executeScript("const c=document.createElement('canvas');c.width=8;c.height=6;const x=c.getContext('2d');x.fillStyle='#dc2244';x.fillRect(0,0,8,6);return c.toDataURL('image/png');");
  const file=path.join(tempDir,'browser-import.png');fs.writeFileSync(file,Buffer.from(data.split(',')[1],'base64'));await upload(file);
  await waitFor('state.canvasW===8&&state.canvasH===6&&!document.getElementById("documentLoadOverlay").classList.contains("open")','PNG file import',30000);
  assert.deepEqual(await evaluatePage('Array.from(activeLayer().canvas.getContext("2d").getImageData(2,2,1,1).data)'),[220,34,68,255]);
  const png=await save('[data-act="save"]','canvas.png','image/png');
  assert.equal(png.type,'image/png');assert.ok(png.size>40);assert.deepEqual(png.signature,[137,80,78,71,13,10,26,10]);
}
async function projectAndFallback(){
  const originalDimensions=await evaluatePage('({width:state.canvasW,height:state.canvasH})');
  assert.ok(Number.isSafeInteger(originalDimensions.width)&&originalDimensions.width>0);
  assert.ok(Number.isSafeInteger(originalDimensions.height)&&originalDimensions.height>0);
  await openLayers();await driver.findElement(By.css('#layersPanel [data-lp="add"]')).click();await waitFor('state.layers.length===2','Add layer before save');
  const project=await save('[data-act="saveProject"]','canvas.paint','application/x-single-file-paint');assert.ok(project.size>40);
  const file=path.join(tempDir,'round-trip.paint');fs.writeFileSync(file,Buffer.from(project.base64,'base64'));
  await driver.findElement(By.css('#layersPanel [data-lp="remove"]')).click();await waitFor('state.layers.length===1','Change layer stack before reopen');
  await upload(file);
  try{
    await waitFor('state.canvasW==='+originalDimensions.width+'&&state.canvasH==='+originalDimensions.height+'&&state.layers.length===2&&!document.getElementById("documentLoadOverlay").classList.contains("open")','Project save/open round trip',30000);
  }catch(error){
    let projectState={};
    try{
      projectState=await evaluatePage('({canvasW:state.canvasW,canvasH:state.canvasH,layers:state.layers.map(layer=>({name:layer.name,width:layer.canvas&&layer.canvas.width,height:layer.canvas&&layer.canvas.height,visible:layer.visible})),historyIndex:state.historyIndex,documentLoadOverlayOpen:document.getElementById("documentLoadOverlay").classList.contains("open"),documentLoadOverlayText:document.getElementById("documentLoadOverlay").innerText,documentLoadProgress:document.getElementById("documentLoadProgress")&&document.getElementById("documentLoadProgress").value,fileInput:document.getElementById("fileOpen").value,bodyText:document.body.innerText.slice(-500),errors:window.__paintErrors||[]})');
    }catch(captureError){projectState={captureError:String(captureError)};}
    error.message+='\\nProject round-trip state: '+JSON.stringify(projectState);
    throw error;
  }
  await driver.executeScript(String.raw`const old=Object.getOwnPropertyDescriptor(window,'showSaveFilePicker'),click=HTMLAnchorElement.prototype.click;
    window.__paintDownload=null;Object.defineProperty(window,'showSaveFilePicker',{configurable:true,enumerable:true,writable:true,value:undefined});
    HTMLAnchorElement.prototype.click=function(){window.__paintDownload={name:this.download,url:this.href};};
    window.__paintRestoreDownload=()=>{HTMLAnchorElement.prototype.click=click;if(old)Object.defineProperty(window,'showSaveFilePicker',old);else delete window.showSaveFilePicker;delete window.__paintRestoreDownload;};`);
  await driver.findElement(By.css('[data-act="save"]')).click();
  await waitFor('window.__paintDownload&&window.__paintDownload.name==="canvas.png"','Blob download fallback',30000);
  const result=await driver.executeScript('return window.__paintDownload;');assert.ok(result.url.startsWith('blob:'));
  await driver.executeScript('window.__paintRestoreDownload?.();');
}
async function cancelAndStorage(){
  await driver.executeScript(String.raw`const old=Object.getOwnPropertyDescriptor(window,'showSaveFilePicker');
    Object.defineProperty(window,'showSaveFilePicker',{configurable:true,enumerable:true,writable:true,value:async()=>{throw new DOMException('User cancelled.','AbortError');}});
    window.__paintRestoreCancel=()=>{if(old)Object.defineProperty(window,'showSaveFilePicker',old);else delete window.showSaveFilePicker;delete window.__paintRestoreCancel;};`);
  const history=await evaluatePage('state.historyIndex');await driver.findElement(By.css('[data-act="save"]')).click();
  await waitFor('!savingProject','Cancel save picker must release lock');await driver.executeScript('window.__paintRestoreCancel?.();');
  assert.equal(await evaluatePage('state.historyIndex'),history);
  const storage=await driver.executeAsyncScript(String.raw`const done=arguments[0];
    window.eval('getHistoryStorageDirectory()').then(d=>done({directory:!!d,status:window.eval('historyStorageStatus'),api:typeof navigator.storage?.getDirectory==='function',
      entries:!!d&&typeof d.entries==='function'})).catch(e=>done({error:String(e&&e.stack||e)}));`);
  assert.equal(storage.error,undefined);assert.ok(['available','cleanup-pending','memory-only','unavailable'].includes(storage.status));
  if(!storage.api){assert.equal(storage.status,'memory-only');assert.equal(storage.directory,false);}
  log('History storage='+storage.status+'; OPFS API='+storage.api+'; directory enumeration='+storage.entries);
}
async function main(){
  fs.mkdirSync(outputDir,{recursive:true});log('Starting native WebDriver session');
  let server;
  try{
    const local=await createStaticServer();server=local.server;appUrl=local.url;
    log('Serving local application at '+appUrl);
    driver=await builder().build();await driver.manage().setTimeouts({implicit:0,pageLoad:60000,script:90000});
    try{await driver.manage().window().setRect({width:1280,height:900});}catch{await driver.manage().window().setSize({width:1280,height:900});}
    const caps=await driver.getCapabilities();log('Browser '+(caps.get('browserVersion')||'unknown')+'; platform '+(caps.get('platformName')||process.platform));
    await run('initialization and local resources',initialization);
    await run('trusted mouse drawing and keyboard Undo Redo',mouseKeyboard);
    await run('mouse selection keyboard Select All and layers',selectionLayers);
    await run('PNG import and PNG export',imagePng);
    await run('project save open and Blob download fallback',projectAndFallback);
    await run('save cancellation and OPFS memory history selection',cancelAndStorage);
    log('SUCCESS '+passed+' shared scenarios passed.');
  }finally{if(driver){try{await driver.quit();}catch(e){log('Shutdown warning '+e.message);}}if(server){await new Promise(resolve=>server.close(resolve));}fs.rmSync(tempDir,{recursive:true,force:true});}
}
main().catch(e=>{log('FAIL '+(e.stack||e.message));process.exitCode=1;});
