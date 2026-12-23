import {basename,ext,isImage,isArchive,sortNames,MAX_HEIGHT,MAX_PIXELS,MAX_ENTRY,nextFrame,sha256,freshNotes} from './core.mjs';
import {openZip} from './zip.mjs';
let pdfModule=null;
export async function pdfjs(){if(!pdfModule){pdfModule=import('../lib/pdfjs/pdf.min.mjs').then(p=>{p.GlobalWorkerOptions.workerSrc=new URL('../lib/pdfjs/pdf.worker.min.mjs',import.meta.url).href;return p})}return pdfModule}
export async function imageDimensions(blob){
 const first=new Uint8Array(await blob.slice(0,32).arrayBuffer()),d=new DataView(first.buffer);let width,height,type;
 if(first.length>=24&&first[0]===137&&first[1]===80&&first[2]===78&&first[3]===71&&d.getUint32(12)===0x49484452){width=d.getUint32(16);height=d.getUint32(20);type='image/png'}
 else if(first[0]===255&&first[1]===216){const bytes=new Uint8Array(await blob.slice(0,Math.min(blob.size,4*1024*1024)).arrayBuffer()),v=new DataView(bytes.buffer);let i=2;while(i+4<bytes.length){if(bytes[i++]!==255)break;while(bytes[i]===255)i++;const m=bytes[i++];if(m===0xda||m===0xd9)break;if(m>=0xd0&&m<=0xd7)continue;const len=v.getUint16(i);if(len<2||i+len>bytes.length)break;if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(m)&&len>=8){height=v.getUint16(i+3);width=v.getUint16(i+5);type='image/jpeg';break}i+=len}}
 if(!width||!height||height>MAX_HEIGHT||width*height>MAX_PIXELS)throw Error('PNG/JPG: unsupported dimensions (max height 30,000 px / 100 MP)');
 return {width:width*.75,height:height*.75,pixelWidth:width,pixelHeight:height,type};
}
export async function loadPdf(file){
 const p=await pdfjs(),chunk=65536,initial=new Uint8Array(await file.slice(0,chunk).arrayBuffer());
 if(file.size<=0)throw Error('Empty PDF');
 class LocalRange extends p.PDFDataRangeTransport{constructor(){super(file.size,initial,true);this.closed=false}requestDataRange(begin,end){file.slice(begin,end).arrayBuffer().then(b=>{if(!this.closed)this.onDataRange(begin,new Uint8Array(b))}).catch(()=>{if(!this.closed)this.task?.destroy()})}abort(){this.closed=true}}
 const transport=new LocalRange(),base=new URL('../lib/pdfjs/',import.meta.url).href;
 const task=p.getDocument({range:transport,length:file.size,rangeChunkSize:chunk,disableStream:true,disableAutoFetch:true,cMapUrl:base+'cmaps/',cMapPacked:true,standardFontDataUrl:base+'standard_fonts/',wasmUrl:base+'wasm/',iccUrl:base+'iccs/',useWorkerFetch:true,isEvalSupported:false,enableXfa:false,stopAtErrors:true,verbosity:0});transport.task=task;
 try{const doc=await task.promise;return {doc,task,file}}catch(e){await task.destroy().catch(()=>{});throw e}
}
export async function sourceFromFiles(files,onProgress=()=>{}){
 if(!files.length)throw Error('No files selected');const allPdf=files.every(f=>ext(f.name)==='pdf');
 if(!allPdf&&files.some(f=>ext(f.name)==='pdf'))throw Error('PDF and image manuscripts must be opened separately');
 const pages=[],pdfs=[],hashes=[],names=files.map(f=>basename(f.name));
 try{
 for(let fidx=0;fidx<files.length;fidx++){
  const f=files[fidx];onProgress('파일 확인 '+(fidx+1)+' / '+files.length);hashes.push(await sha256(f));
  if(allPdf){
   const pdf=await loadPdf(f);pdfs.push(pdf);
   if(pdf.doc.numPages+pages.length>10000)throw Error('Maximum 10,000 pages');
   for(let i=0;i<pdf.doc.numPages;i++){const p=await pdf.doc.getPage(i+1),v=p.getViewport({scale:1});if(!Number.isFinite(v.width)||!Number.isFinite(v.height)||v.width<=0||v.height<=0)throw Error('Invalid PDF page');pages.push({kind:'pdf',pdf,page:i+1,width:v.width,height:v.height,viewport:v,label:basename(f.name)+' · '+(i+1),sourceIndex:fidx});p.cleanup();if(i%25===0){onProgress('PDF '+(i+1)+' / '+pdf.doc.numPages);await nextFrame()}}
  }else if(isImage(f.name)){
   const dim=await imageDimensions(f);pages.push({kind:'image',...dim,label:basename(f.name),sourceIndex:fidx,read:async()=>f})
  }else if(isArchive(f.name)){
   const entries=(await openZip(f)).filter(x=>isImage(x.name));if(!entries.length)throw Error('No PNG/JPG in ZIP');
   if(pages.length+entries.length>10000)throw Error('Maximum 10,000 pages');
   for(let i=0;i<entries.length;i++){const entry=entries[i],blob=await entry.read(MAX_ENTRY),dim=await imageDimensions(blob);pages.push({kind:'image',...dim,label:entry.name,sourceIndex:fidx,read:()=>entry.read(MAX_ENTRY)});if(i%5===0){onProgress('ZIP '+(i+1)+' / '+entries.length);await nextFrame()}}
  }else throw Error('Unsupported file: '+f.name)
 }
 if(!pages.length||pages.length>10000)throw Error('Invalid page count');
 return {files,pages,pdfs,names,hashes,kind:allPdf?'pdf':'image',name:files.length===1?basename(files[0].name):basename(files[0].name)+' + '+(files.length-1),async destroy(){await Promise.all(pdfs.map(p=>p.task.destroy().catch(()=>{})))}}
 }catch(e){await Promise.all(pdfs.map(p=>p.task.destroy().catch(()=>{})));throw e}
}
export function sourceMatches(notes,source){
 if(notes.sourceHashes.length!==source.hashes.length||notes.sourceHashes.some((h,i)=>h.toUpperCase()!==source.hashes[i].toUpperCase()))return false;
 const order=notes.pageOrder||notes.pages.map((_,i)=>i);return order.length===source.pages.length&&notes.pages.every((p,i)=>Math.abs(p.width-source.pages[order[i]].width)<.03&&Math.abs(p.height-source.pages[order[i]].height)<.03)
}
export async function renderPage(sourcePage,host,width,height,signal){
 if(signal.aborted)return null;
 if(sourcePage.kind==='image'){
  const blob=await sourcePage.read();if(signal.aborted)return null;const url=URL.createObjectURL(new Blob([blob],{type:sourcePage.type})),img=document.createElement('img');img.className='page-image';img.alt='';img.draggable=false;img.src=url;
  const cleanup=()=>{img.removeAttribute('src');img.remove();URL.revokeObjectURL(url)};signal.addEventListener('abort',cleanup,{once:true});
  host.replaceChildren(img);try{if(img.decode)await img.decode();else await new Promise((a,b)=>{img.onload=a;img.onerror=b})}catch(e){if(!signal.aborted){cleanup();throw Error('Image decode failed: '+sourcePage.label)}}return cleanup
 }
 const page=await sourcePage.pdf.doc.getPage(sourcePage.page);if(signal.aborted)return null;
 // Bounded viewport tiles: never allocate a canvas as large as a long page.
 const ratio=Math.min(devicePixelRatio||1,2),scale=width/sourcePage.width,full=page.getViewport({scale:scale*ratio});
 const wrapper=document.createElement('div');wrapper.className='pdf-tiles';host.replaceChildren(wrapper);
 const tileSize=1536, viewport=host.closest('#viewport'),tasks=new Map(),rendered=new Map();let dead=false,refreshing=false,again=false;
 function clear(key){const task=tasks.get(key);if(task){task.cancel();tasks.delete(key)}const c=rendered.get(key);if(c){c.width=c.height=1;c.remove();rendered.delete(key)}}
 function cleanup(){if(dead)return;dead=true;viewport?.removeEventListener('scroll',refresh);window.removeEventListener('resize',refresh);for(const k of new Set([...tasks.keys(),...rendered.keys()]))clear(k);wrapper.remove();page.cleanup()}
 signal.addEventListener('abort',cleanup,{once:true});
 async function refresh(){if(dead)return;if(refreshing){again=true;return}refreshing=true;try{
 const p=host.getBoundingClientRect(),v=viewport?.getBoundingClientRect()||{left:0,top:0,right:innerWidth,bottom:innerHeight},m=180;
 const x0=Math.max(0,Math.floor((v.left-p.left-m)*ratio/tileSize)), y0=Math.max(0,Math.floor((v.top-p.top-m)*ratio/tileSize)),x1=Math.min(Math.ceil(full.width/tileSize)-1,Math.floor((v.right-p.left+m)*ratio/tileSize)),y1=Math.min(Math.ceil(full.height/tileSize)-1,Math.floor((v.bottom-p.top+m)*ratio/tileSize)),keys=new Set();
 for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)keys.add(x+':'+y);
 for(const key of new Set([...tasks.keys(),...rendered.keys()]))if(!keys.has(key))clear(key);
 for(const key of keys){if(dead||rendered.has(key)||tasks.has(key))continue;const [ix,iy]=key.split(':').map(Number),x=ix*tileSize,y=iy*tileSize,w=Math.min(tileSize,Math.ceil(full.width)-x),h=Math.min(tileSize,Math.ceil(full.height)-y);if(w<=0||h<=0)continue;
 const c=document.createElement('canvas');c.width=w;c.height=h;c.style.cssText='position:absolute;left:'+x/ratio+'px;top:'+y/ratio+'px;width:'+w/ratio+'px;height:'+h/ratio+'px';wrapper.append(c);rendered.set(key,c);
 const task=page.render({canvasContext:c.getContext('2d',{alpha:false}),viewport:full,transform:[1,0,0,1,-x,-y],annotationMode:0,background:'rgb(255,255,255)'});tasks.set(key,task);
 try{await task.promise}catch(e){if(!dead&&e.name!=='RenderingCancelledException'){c.remove();rendered.delete(key);host.dispatchEvent(new CustomEvent('pageerror',{bubbles:true,detail:e.message}))}}finally{if(tasks.get(key)===task)tasks.delete(key)}
 }
 }finally{refreshing=false;if(again&&!dead){again=false;queueMicrotask(refresh)}}}
 viewport?.addEventListener('scroll',refresh,{passive:true});window.addEventListener('resize',refresh);await refresh();return cleanup
}
