import {assertProject,assertNotes,basename,safeName,jsonFile,clone,materializeDrafts,MAX_JSON} from './core.mjs';
import {openZip,makeZip} from './zip.mjs';
export async function readProjectFiles(files){
 let project=null,notes=new Map(),filename='',archiveName=null;const candidates=[];
 for(const file of files){
  const n=basename(file.name).toLowerCase();
  if(n.endsWith('.zip')){const es=await openZip(file),ps=es.filter(e=>e.name.toLowerCase().endsWith('.lapinm'));if(ps.length!==1)throw Error('Select a project ZIP with exactly one .lapinm');if(project)throw Error('Multiple project files');project=assertProject(await jsonFile(await ps[0].read(16*1024*1024)));filename=basename(ps[0].name);archiveName=file.name;
   for(const e of es.filter(e=>/\.(mtta|mttbak)$/i.test(e.name)))candidates.push({name:e.name,load:()=>e.read(MAX_JSON)})
  }else if(n.endsWith('.lapinm')){if(project)throw Error('Multiple project files');project=assertProject(await jsonFile(file,16*1024*1024));filename=file.name}
  else if(/\.(mtta|mttbak)$/.test(n))candidates.push({name:file.name,load:async()=>file})
 }
 for(const c of candidates.sort((a,b)=>Number(/\.mttbak$/i.test(a.name))-Number(/\.mttbak$/i.test(b.name)))){const d=assertNotes(await jsonFile(await c.load()));if(notes.has(d.manuscriptId)){if(/\.mttbak$/i.test(c.name))continue;throw Error('Duplicate annotation data for '+d.manuscriptId)}notes.set(d.manuscriptId,d)}
 if(project)for(const id of notes.keys())if(!project.manuscripts.some(m=>m.id===id))throw Error('Annotation data does not belong to project');
 return {project,notes,filename,archiveName}
}
export function projectZip(project,notes,filename){
 const p=assertProject(clone(project));filename=basename(filename||safeName(p.name)+'.lapinm');if(!filename.endsWith('.lapinm'))filename+='.lapinm';
 const entries=[{name:filename,data:JSON.stringify(p,null,2)}];
 for(const m of p.manuscripts){const d=notes.get(m.id);if(!d){if(m.annotationDataExpected)throw Error('Missing annotation file for '+(m.relativePaths?.[0]||m.id));continue}const data=assertNotes(clone(d),m.id);const name=safeName(data.sourceNames[0]||'manuscript')+'.'+m.id.replace(/-/g,'')+'.mtta';entries.push({name:filename+'.mttnote/'+name,data:JSON.stringify(data,null,2)})}
 return makeZip(entries)
}
