// Local subset of Hunspell: direct words and one affix with flag/condition checks.
// Korean decomposition and AF aliases are supported. Compound and chained
// affixes, Hunspell suggestions and morphology are not equivalent to desktop.
let cache=new Map;
async function dictionary(lang){if(cache.has(lang))return cache.get(lang);const name=lang==='ko'?'ko':'en_US',text=await (await fetch('../assets/'+name+'.dic')).text(),words=new Map,aliases=[null],suffix=new Map,prefix=new Map;
 const norm=s=>lang==='ko'?s.normalize('NFD'):s.normalize('NFC');
 for(const line of text.split(/\r?\n/).slice(1)){if(!line.trim())continue;const w=line.split(/[\t ]/)[0],split=w.lastIndexOf('/'),word=norm((split>0?w.slice(0,split):w).replace(/\\\//g,'/'));words.set(word,split>0?w.slice(split+1):'')}
 const a=await (await fetch('../assets/'+name+'.aff')).text();
 for(const line of a.split(/\r?\n/)){const p=line.trim().split(/\s+/);if(lang==='ko'&&p[0]==='AF'&&p.length===2){if(aliases.length===1&&p[1]==='68'){aliases.push(null);continue}aliases.push(new Set(p[1].split(',')));continue}if(!['SFX','PFX'].includes(p[0])||p.length<5)continue;
 const [type,flag,stripRaw,addRaw,cond]=p,strip=stripRaw==='0'?'':stripRaw,add=addRaw.split('/')[0]==='0'?'':addRaw.split('/')[0],map=type==='SFX'?suffix:prefix;
 if(!map.has(add))map.set(add,[]);map.get(add).push({flag,strip,cond,test:null})
 }
 if(lang==='ko'&&aliases[1]===null)aliases.splice(1,1);
 const obj={words,aliases,suffix,prefix,norm};cache.set(lang,obj);return obj}
function hasFlag(d,word,flag,lang){const v=d.words.get(word);if(v===undefined)return false;return lang==='ko'?d.aliases[Number(v)]?.has(flag):v.includes(flag)}
function direct(word,d,lang){if(!d.words.has(word))return false;return lang!=='ko'||!hasFlag(d,word,'15',lang)}
function valid(word,d,lang){const normalized=d.norm(word);for(const w of lang==='en'?[normalized,normalized.toLowerCase()]:[normalized]){if(direct(w,d,lang))return true;
 for(let i=0;i<=w.length;i++)for(const [map,add,stem,isSuffix] of [[d.suffix,w.slice(i),w.slice(0,i),true],[d.prefix,w.slice(0,i),w.slice(i),false]])for(const a of map.get(add)||[]){const root=isSuffix?stem+a.strip:a.strip+stem;if(!hasFlag(d,root,a.flag,lang))continue;if(!a.test){try{a.test=new RegExp(isSuffix?a.cond+'$':'^'+a.cond)}catch{a.test=/$a/}}if(a.test.test(root))return true}
 // Common Korean compound nouns can be valid without a single dictionary entry.
 if(lang==='ko')for(let i=2;i<w.length-1;i++)if(direct(w.slice(0,i),d,lang)&&direct(w.slice(i),d,lang))return true;
 }return false}
self.onmessage=async e=>{const {serial,text,lang,accepted=[]}=e.data;try{const d=await dictionary(lang),out=[],ignore=new Set(accepted),re=lang==='ko'?/[가-힣]+/g:/[A-Za-z]+(?:['’][A-Za-z]+)*/g;for(const m of text.matchAll(re)){const word=m[0],w=word.replace(/’/g,"'").normalize('NFC');if(word.length<2||word.length>80||ignore.has(lang+':'+word)||/\d/.test(text[m.index-1]||'')||/\d/.test(text[m.index+word.length]||'')||lang==='ko'&&['어떻게든','어떻게든지'].includes(w))continue;if(!valid(w,d,lang))out.push({start:m.index,length:word.length,word,kind:'spell'});if(out.length>=500)break}self.postMessage({serial,out})}catch(err){self.postMessage({serial,error:String(err)})}}
