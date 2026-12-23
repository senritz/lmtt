import {MAX_ENTRY,sortNames} from './core.mjs';
const u16=(d,i)=>d.getUint16(i,true),u32=(d,i)=>d.getUint32(i,true),u64=(d,i)=>{const n=Number(d.getBigUint64(i,true));if(!Number.isSafeInteger(n))throw Error('ZIP offset exceeds safe range');return n};
const enc=new TextEncoder,dec=new TextDecoder('utf-8');
const table=new Uint32Array(256);for(let i=0;i<256;i++){let c=i;for(let k=0;k<8;k++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;table[i]=c>>>0}
export function crc32(buf){let c=0xffffffff;for(const b of buf)c=table[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0}
const slice=async(b,o,n)=>{if(o<0||n<0||o+n>b.size)throw Error('ZIP range invalid');return new Uint8Array(await b.slice(o,o+n).arrayBuffer())};
const dv=a=>new DataView(a.buffer,a.byteOffset,a.byteLength);
export async function openZip(blob){
 const tail=await slice(blob,Math.max(0,blob.size-65557),Math.min(blob.size,65557)),t=dv(tail);let e=-1;
 for(let i=tail.length-22;i>=0;i--)if(u32(t,i)===0x06054b50&&i+22+u16(t,i+20)===tail.length){e=i;break}if(e<0)throw Error('ZIP central directory not found');
 let count=u16(t,e+10),size=u32(t,e+12),off=u32(t,e+16);
 if(u16(t,e+4)||u16(t,e+6))throw Error('Split ZIP not supported');
 if(count===65535||size===0xffffffff||off===0xffffffff){const end=blob.size-tail.length+e,loc=dv(await slice(blob,end-20,20));if(u32(loc,0)!==0x07064b50)throw Error('Invalid ZIP64');const z=dv(await slice(blob,u64(loc,8),56));if(u32(z,0)!==0x06064b50||u32(z,16)||u32(z,20))throw Error('Invalid ZIP64');count=u64(z,32);size=u64(z,40);off=u64(z,48)}
 if(count>20000||size>32*1024*1024)throw Error('ZIP directory exceeds limit');
 const cd=await slice(blob,off,size),v=dv(cd),entries=[];let pos=0;
 for(let i=0;i<count;i++){
  if(pos+46>size||u32(v,pos)!==0x02014b50)throw Error('Invalid ZIP entry');
  const flags=u16(v,pos+8),method=u16(v,pos+10),crc=u32(v,pos+16),nl=u16(v,pos+28),xl=u16(v,pos+30),cl=u16(v,pos+32),end=pos+46+nl+xl+cl;
  if(end>size)throw Error('Truncated ZIP entry');let compressed=u32(v,pos+20),length=u32(v,pos+24),offset=u32(v,pos+42);
  let name=dec.decode(cd.subarray(pos+46,pos+46+nl)).replace(/\\/g,'/');let ex=pos+46+nl;while(ex+4<=pos+46+nl+xl){const typ=u16(v,ex),len=u16(v,ex+2);if(ex+4+len>pos+46+nl+xl)throw Error('Invalid ZIP extra');if(typ===1){let j=ex+4;if(length===0xffffffff){length=u64(v,j);j+=8}if(compressed===0xffffffff){compressed=u64(v,j);j+=8}if(offset===0xffffffff)offset=u64(v,j)}ex+=4+len}
  pos=end;if(name.endsWith('/')||name.startsWith('__MACOSX/')||name.includes('\u0000')||name.startsWith('/')||name.split('/').includes('..'))continue;
  entries.push({name,length,compressed,method,flags,crc,offset,async read(max=MAX_ENTRY){
   if(flags&1)throw Error('Encrypted ZIP not supported');if(![0,8].includes(method)||length>max||compressed>max||length<0)throw Error('ZIP entry unsupported or too large: '+name);
   const h=dv(await slice(blob,offset,30));if(u32(h,0)!==0x04034b50)throw Error('Invalid local ZIP entry');const start=offset+30+u16(h,26)+u16(h,28);
   const raw=await slice(blob,start,compressed);let output=raw;
   if(method===8){const p=new globalThis.pako.Inflate({raw:true,chunkSize:65536});let total=0,parts=[];p.onData=chunk=>{total+=chunk.length;if(total>length||total>max)throw Error('ZIP decompression limit');parts.push(chunk)};p.push(raw,true);if(p.err)throw Error('ZIP inflate: '+p.msg);output=new Uint8Array(total);let k=0;for(const part of parts){output.set(part,k);k+=part.length}}
   if(output.length!==length||crc32(output)!==crc)throw Error('ZIP CRC mismatch: '+name);return new Blob([output])
  }});
 }
 return entries.sort((a,b)=>sortNames(a.name,b.name));
}
export function makeZip(entries){const parts=[],central=[];let offset=0,cdSize=0;const header=(n)=>{const a=new Uint8Array(n),d=new DataView(a.buffer);return{a,d,w:(i,v)=>d.setUint32(i,v,true),s:(i,v)=>d.setUint16(i,v,true)}};
 for(const entry of entries){const name=enc.encode(entry.name),bytes=typeof entry.data==='string'?enc.encode(entry.data):entry.data;if(!(bytes instanceof Uint8Array)||bytes.length>MAX_ENTRY||name.length>65535||offset+bytes.length>0xffffffff)throw Error('Project archive exceeds limit');const z=globalThis.pako.deflateRaw(bytes,{level:3}),crc=crc32(bytes),h=header(30),c=header(46);
 h.w(0,0x04034b50);h.s(4,20);h.s(6,0x800);h.s(8,8);h.w(14,crc);h.w(18,z.length);h.w(22,bytes.length);h.s(26,name.length);
 c.w(0,0x02014b50);c.s(4,20);c.s(6,20);c.s(8,0x800);c.s(10,8);c.w(16,crc);c.w(20,z.length);c.w(24,bytes.length);c.s(28,name.length);c.w(42,offset);
 parts.push(h.a,name,z);central.push(c.a,name);offset+=30+name.length+z.length;cdSize+=46+name.length}
 if(entries.length>65535||offset+cdSize>0xffffffff)throw Error('Archive exceeds limit');const e=header(22);e.w(0,0x06054b50);e.s(8,entries.length);e.s(10,entries.length);e.w(12,cdSize);e.w(16,offset);return new Blob([...parts,...central,e.a],{type:'application/zip'})
}
