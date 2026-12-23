import {freshNote,id,now,fromCorners,clamp,corners,pageOrder,DIALOGUE,nextFrame} from './core.mjs';
const MAX_PDF_BYTES=512*1024*1024; // parsing/editing needs bounded memory; viewing is range-based.
const supported=new Set(['/Text','/FreeText','/Line','/Square','/Circle','/Polygon','/PolyLine','/Highlight','/Underline','/Squiggly','/StrikeOut','/Ink']);
const lib=()=>globalThis.PDFLib;
const key=(p,i)=>'page:'+(p+1)+'/annot:'+i;
const name=k=>lib().PDFName.of(k);
const dict=(ctx,obj)=>{const r=ctx.lookup(obj);return r instanceof lib().PDFDict?r:null};
const str=(d,k)=>{try{const v=d.lookup(name(k));return typeof v?.decodeText==='function'?v.decodeText():null}catch{return null}};
const strName=(d,k)=>{try{return d.lookup(name(k))?.toString()}catch{return null}};
const getRect=d=>{try{const a=d.lookup(name('Rect'));return a?.asArray().map(x=>d.context.lookup(x)?.asNumber())??[]}catch{return []}};
function parseDate(s){const m=/^(?:D:)?(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(Z|[+-]\d{2}'?\d{2}'?)$/.exec(s||'');if(!m)return null;let z=m[7].replace(/'/g,'');if(z!=='Z')z=z.slice(0,3)+':'+z.slice(3);const date=new Date(m[1]+'-'+m[2]+'-'+m[3]+'T'+m[4]+':'+m[5]+':'+m[6]+z);return isNaN(date.getTime())?null:date.toISOString()}
function rawDate(d,raw){if(raw!=null&&(!d||parseDate(raw)===d))return raw;if(!d)return null;const x=new Date(d);if(isNaN(x.getTime()))return null;return 'D:'+x.toISOString().slice(0,19).replace(/[-:T]/g,'')+"+00'00'"}
async function readPdf(file){if(file.size>MAX_PDF_BYTES)throw Error('PDF annotation import/export exceeds 512 MiB limit: '+file.name);return lib().PDFDocument.load(new Uint8Array(await file.arrayBuffer()),{updateMetadata:false,ignoreEncryption:false,throwOnInvalidObject:true})}
function regionFromRaw(view,r,subtype){if(r.length!==4||r.some(x=>!Number.isFinite(x)))return null;const [x,y,u,v]=r,points=[[x,y],[x,v],[u,y],[u,v]].map(a=>view.convertToViewportPoint(...a));let l=Math.min(...points.map(a=>a[0])),t=Math.min(...points.map(a=>a[1])),right=Math.max(...points.map(a=>a[0])),bottom=Math.max(...points.map(a=>a[1]));if(right<0||bottom<0||l>view.width||t>view.height)return null;
 if(subtype==='/Text'){const cx=clamp((l+right)/2,0,view.width),cy=clamp((t+bottom)/2,0,view.height),w=Math.min(30,2*Math.min(cx,view.width-cx)),h=Math.min(30,2*Math.min(cy,view.height-cy));return w>0&&h>0?{x:cx-w/2,y:cy-h/2,width:w,height:h}:null}
 l=clamp(l,0,view.width);t=clamp(t,0,view.height);right=clamp(right,0,view.width);bottom=clamp(bottom,0,view.height);if(subtype==='/Line'){if(l===right){l=Math.max(0,l-.5);right=Math.min(view.width,right+.5)}if(t===bottom){t=Math.max(0,t-.5);bottom=Math.min(view.height,bottom+.5)}}return right>l&&bottom>t?{x:l,y:t,width:right-l,height:bottom-t}:null}
export async function importPdfNotes(source,doc,progress=()=>{}){if(doc.pdfImportCompleted||doc.annotations.length)throw Error('PDF annotations already imported');let physical=0,failed=0,notes=[],replies=[],imported=[];
 for(const file of source.files){progress('PDF 주석 읽는 중…');const pdf=await readPdf(file),items=[],byRef=new Map();for(const p of pdf.getPages()){
 const sourcePage=source.pages[physical],arr=p.node.lookupMaybe(name('Annots'),lib().PDFArray);if(arr){for(let i=0;i<arr.size();i++){const ref=arr.get(i),d=dict(pdf.context,ref);if(!d)continue;const type=strName(d,'Subtype');if(!supported.has(type))continue;const item={key:key(physical,i),physical,ref:ref.toString(),parent:d.get(name('IRT'))?.toString(),region:regionFromRaw(sourcePage.viewport,getRect(d),type),author:str(d,'T')||'unnamed',text:str(d,'Contents')??'',createdRaw:str(d,'CreationDate'),modifiedRaw:str(d,'M')};items.push(item);byRef.set(item.ref,item)}}physical++
 }
 const roots=new Map();for(const item of items.filter(i=>!i.parent)){if(!item.region){failed++;continue}const n=freshNote(doc,item.physical,item.region,DIALOGUE,item.author);Object.assign(n,{text:item.text,created:parseDate(item.createdRaw),modified:parseDate(item.modifiedRaw),originalPdfObject:item.key,originalPdfCreated:item.createdRaw,originalPdfModified:item.modifiedRaw});notes.push(n);roots.set(item.ref,n);imported.push(item.key)}
 for(const item of items.filter(i=>i.parent)){let parent=item.parent,seen=new Set([item.ref]);while(parent&&!roots.has(parent)&&!seen.has(parent)){seen.add(parent);parent=byRef.get(parent)?.parent}const n=roots.get(parent);if(!n){failed++;continue}n.replies.push({id:id(),creationOrder:doc.nextCreationOrder++,author:item.author,text:item.text,created:parseDate(item.createdRaw),modified:parseDate(item.modifiedRaw),originalPdfObject:item.key,originalPdfCreated:item.createdRaw,originalPdfModified:item.modifiedRaw,originalPdfParent:byRef.get(item.parent)?.key||null});replies.push(item);imported.push(item.key)}
 await nextFrame();
 }doc.annotations=notes;doc.pdfImportedObjects=imported;doc.pdfImportCompleted=true;return {notes:notes.length,replies:replies.length,failed}}
function noteDict(pdf,region,sourcePage,scale,n,parent){const {PDFString,PDFHexString}=lib(),ctx=pdf.context;
 let ps=corners(region,n.rotation||0);ps=ps.map(p=>sourcePage.kind==='pdf'?sourcePage.viewport.convertToPdfPoint(p.x,p.y):[p.x*scale,(sourcePage.height-p.y)*scale]);
 const rect=[Math.min(...ps.map(p=>p[0])),Math.min(...ps.map(p=>p[1])),Math.max(...ps.map(p=>p[0])),Math.max(...ps.map(p=>p[1]))],v={Type:'Annot',Subtype:'Text',Name:'Comment',F:4,Open:false,Rect:rect,C:[1,1,0],T:PDFHexString.fromText(n.author||'unnamed'),Contents:PDFHexString.fromText(n.text??'')};
 const created=rawDate(n.created,n.originalPdfCreated),modified=rawDate(n.modified??(!n.originalPdfObject?n.created:null),n.originalPdfModified);
 if(created!=null)v.CreationDate=PDFString.of(created);if(modified!=null)v.M=PDFString.of(modified);if(parent){v.IRT=parent;v.RT='R'}
 return ctx.register(ctx.obj(v))
}
function prune(pdf,physicalStart,managed){const {PDFArray}=lib(),ctx=pdf.context;let phys=physicalStart;for(const p of pdf.getPages()){const arr=p.node.lookupMaybe(name('Annots'),PDFArray);if(arr){const remove=new Set();for(let i=0;i<arr.size();i++)if(managed.has(key(phys,i)))remove.add(arr.get(i).toString());for(let i=arr.size()-1;i>=0;i--){const item=arr.get(i),d=dict(ctx,item),parent=d?.get(name('Parent'));if(remove.has(item.toString())||strName(d||{lookup:()=>null},'Subtype')==='/Popup'&&parent&&remove.has(parent.toString()))arr.remove(i)}}phys++}}
export async function exportPdf(source,doc,opts={}){const {PDFDocument,PDFArray}=lib();const progress=opts.progress||(()=>{}),order=pageOrder(doc);let out,scale=1,pages=[];
 if(source.kind==='pdf'){
 if(source.files.reduce((sum,f)=>sum+f.size,0)>MAX_PDF_BYTES)throw Error('Combined PDF export exceeds 512 MiB input limit');
 const managed=new Set(doc.pdfImportedObjects||[]),loaded=[];let start=0;
 for(const file of source.files){progress('PDF 원본 읽는 중…');const p=await readPdf(file);prune(p,start,managed);start+=p.getPageCount();loaded.push(p)}
 if(loaded.length===1){out=loaded[0];const physical=out.getPages();if(!order.every((x,i)=>x===i)){for(let i=out.getPageCount()-1;i>=0;i--)out.removePage(i);for(const i of order)out.addPage(physical[i])}pages=out.getPages()}
 else{out=await PDFDocument.create();const physical=[];for(const p of loaded)physical.push(...await out.copyPages(p,p.getPageIndices()));for(const i of order)pages.push(out.addPage(physical[i]))}
 }else{const max=Math.max(...source.pages.map(p=>Math.max(p.width,p.height)));if(max>14400){if(!opts.allowScale)throw Error('PDF_SCALE_CONFIRM');scale=14399/max}
 out=await PDFDocument.create();let embeddedBytes=0,encodedBytes=0;for(let j=0;j<order.length;j++){const p=source.pages[order[j]];progress('PDF 이미지 '+(j+1)+' / '+order.length);await nextFrame();let blob=await p.read();let type=p.type;
 if(opts.quality==='small'||opts.quality==='balanced'&&p.type==='image/png'){
 // Re-encode only if within safe canvas geometry; long images retain original bytes.
 if(p.pixelWidth<=8192&&p.pixelHeight<=8192&&p.pixelWidth*p.pixelHeight<=16000000&&typeof document!=='undefined'){
 const u=URL.createObjectURL(new Blob([blob],{type:p.type}));try{const img=new Image();img.src=u;await img.decode();const c=document.createElement('canvas');c.width=p.pixelWidth;c.height=p.pixelHeight;const ctx=c.getContext('2d',{alpha:false});ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(img,0,0,c.width,c.height);const jpeg=await new Promise(r=>c.toBlob(r,'image/jpeg',opts.quality==='small'?.8:.9));if(jpeg&&jpeg.size<blob.size){blob=jpeg;type='image/jpeg'}c.width=c.height=1}finally{URL.revokeObjectURL(u)}}
 }
 encodedBytes+=blob.size;if(encodedBytes>MAX_PDF_BYTES)throw Error('Image PDF export exceeds 512 MiB encoded input limit');const bytes=new Uint8Array(await blob.arrayBuffer()),img=type==='image/jpeg'?await out.embedJpg(bytes):await out.embedPng(bytes),page=out.addPage([p.width*scale,p.height*scale]);page.drawRectangle({x:0,y:0,width:p.width*scale,height:p.height*scale,color:lib().rgb(1,1,1)});page.drawImage(img,{x:0,y:0,width:p.width*scale,height:p.height*scale});await img.embed();const stream=out.context.lookup(img.ref);embeddedBytes+=stream?.getContentsSize?.()||0;try{const mask=stream?.dict?.get(name('SMask'));if(mask)embeddedBytes+=out.context.lookup(mask)?.getContentsSize?.()||0}catch{}if(embeddedBytes>MAX_PDF_BYTES)throw Error('Image PDF export exceeds 512 MiB compressed stream limit');pages.push(page)}
 }
 const grouped=new Map();for(const n of doc.annotations){if(!grouped.has(n.pageIndex))grouped.set(n.pageIndex,[]);grouped.get(n.pageIndex).push(n)}
 for(let i=0;i<pages.length;i++){const ns=grouped.get(i);if(!ns?.length)continue;const p=pages[i],sourcePage=source.pages[order[i]];let arr=p.node.lookupMaybe(name('Annots'),PDFArray);if(!arr){arr=out.context.obj([]);p.node.set(name('Annots'),arr)}for(const n of ns){const main=noteDict(out,n.region,sourcePage,scale,n,null);arr.push(main);for(const r of n.replies)arr.push(noteDict(out,n.region,sourcePage,scale,{...r,rotation:n.rotation},main))}}
 progress('PDF 저장 준비…');const saved=await out.save({useObjectStreams:false});if(!saved.length)throw Error('Empty PDF output');return new Blob([saved],{type:'application/pdf'})}
