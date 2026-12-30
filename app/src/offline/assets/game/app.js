// The Bench — client v0.2
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { PaintGPU, CAP_PHYS } from './paint.js?v=0.22.0';
import { SceneFX, makeNoise, weather, rbox, sweepX, rock } from './scenefx.js?v=0.22.0';

/* =====================================================================
   DATA
   ===================================================================== */
// QUALITY: how much detail the paint and screen use. Auto picks by device; changeable in Settings.
const QUALITY={ high:{px:400,dpr:2,fx:1,undoTiles:40,undoSteps:30,shadow:2048,geo:1,maps:2048,label:'High'}, medium:{px:320,dpr:1.5,fx:.7,undoTiles:26,undoSteps:20,shadow:1024,geo:.6,maps:1536,label:'Medium'}, low:{px:240,dpr:1,fx:.45,undoTiles:14,undoSteps:12,shadow:0,geo:.3,maps:1024,label:'Low'} };
function autoQuality(){
  const ua=navigator.userAgent, mem=navigator.deviceMemory||0, cores=navigator.hardwareConcurrency||4;
  const touch=matchMedia('(pointer:coarse)').matches, ipad=/iPad|Macintosh/.test(ua)&&navigator.maxTouchPoints>1, small=Math.min(screen.width,screen.height)<600;
  if(!touch||ipad) return 'high';
  if(small) return (mem&&mem<4)||cores<6 ? 'low' : 'medium';
  return mem&&mem<4 ? 'medium' : 'high';
}
let qualityPref='auto'; try{ qualityPref=JSON.parse(localStorage.getItem('bench.prefs')||'{}').quality||'auto'; }catch{}
const qualityKey=()=>qualityPref==='auto'?autoQuality():qualityPref;
let Q=QUALITY[qualityKey()]||QUALITY.high;
let PX = Q.px;              // paint texels per metre (2.5 mm per texel on High)
// Spots you can paint. Each one builds its own 3D scene; pieces remember which spot they were painted on.
const DIORAMAS = {
  'subway-1': { name:'Subway Bench',   desc:'Tiled station wall with a bench', cam:{y:2.05,z:[10,7.4,6.1],x:5.2,ymin:.6,ymax:3.6} },
  'container-1': { name:'Shipping Container', desc:'Pick its colour', model:true,
                   variants:{ red:['Red','#8e2a22'], blue:['Blue','#1d4f8f'], green:['Green','#2e6440'], orange:['Orange','#c25a1c'] }, def:'red' },
  'truck-1':     { name:'Box Truck', desc:'Flat side of the cargo box', model:true },
  'train-1':     { name:'Bench Train', desc:'A train car at the platform', model:true },
  'lot-1':       { name:'Vacant Lot', desc:'Old brick wall by an empty lot', model:true },
  'yard-1':      { hidden:true, alias:'container-1:green', model:true },   // early test spot → now the container
};
// Caps are modelled on real caps. Their spray physics live in paint.js (CAP_PHYS); every number can be
// tuned live in the Cap Lab and copied back.
const CAPS = [
  {id:'sskinny', name:'Super Skinny', desc:'Finest lines · outlines'},
  {id:'skinny',  name:'Pink Dot',     desc:'Skinny · tags & outlines'},
  {id:'stock',   name:'Stock',        desc:'The cap on the can'},
  {id:'soft',    name:'Soft Cap',     desc:'Medium, soft edge'},
  {id:'nyfat',   name:'NY Fat',       desc:'Classic fat cap tags'},
  {id:'rusto',   name:'Rusto Fat',    desc:'OG soft flare fat cap'},
  {id:'superfat',name:'Super Fat',    desc:'Wide fills'},
  {id:'astro',   name:'Astro Fat',    desc:'Very wide fills'},
  {id:'trans',   name:'Transversal',  desc:'Flat chisel line'},
];
const CAP_KEYS=[['R','Size (mm)',10,320,1],['p','Edge hardness',1.5,9,.1],['build','Paint flow',2,60,.5],['grain','Mist grain',0,1,.01],
  ['drops','Speckle droplets',0,120,1],['dsize','Droplet size',.4,3,.05],['dust','Fine mist dots',0,600,5],['over','Overspray reach',1,3,.05],
  ['overAmt','Overspray haze',0,.5,.01],['spit','Spits when you start',0,1,.01],['drip','Drips (higher = sooner)',.3,2,.05],['flat','Flatness (1 = round)',.1,1,.01]];
let capTune={}; try{ capTune=JSON.parse(localStorage.getItem('bench.capTune.v9')||'{}'); }catch{}
const baseCap=id=>CAPS.find(c=>c.id===id)||CAPS[4];
const getCap=id=>{ const b=baseCap(id); return {flat:1,...b,...CAP_PHYS[b.id],...(capTune[b.id]||{})}; };
const RACKS = {
  starter:{name:'Starter Rack', colors:[
    ['Black','#111111'],['White','#f4f2ec'],['Chrome','#b9bcc0'],['Fire Red','#e3241b'],['Blood Red','#8e1015'],['Orange','#f26a1b'],
    ['Sun Yellow','#ffd21f'],['Cream','#f1e3b5'],['Lime','#9bd23a'],['Leaf Green','#2f9b45'],['Bottle Green','#14533a'],['Teal','#11928f'],
    ['Sky Blue','#5ab7ea'],['Royal Blue','#1f4fc4'],['Navy','#13204e'],['Purple','#6a2fa3'],['Lilac','#b49ad8'],['Hot Pink','#ff3d8b'],
    ['Salmon','#f59a84'],['Brown','#6b3e22'],['Sand','#c9a46b'],['Light Grey','#c5c5c2'],['Grey','#7a7a78'],['Dark Grey','#3b3b3c']]},
  gold:{name:'Montana GOLD',soon:true}, black:{name:'Montana BLACK',soon:true}, loop:{name:'LOOP',soon:true}, mtn94:{name:'MTN 94',soon:true},
};

/* =====================================================================
   STATE & HELPERS
   ===================================================================== */
const state = {allowWatch:true,sound:true,vol:.7,distance:.35,pressureOn:true,sizes:{},smooth:.25,tilt:false,nozzle:.5,pressureMode:'artist',capId:'nyfat', color:'#e3241b', colorName:'Fire Red', rack:'starter', drips:true, penOnly:false,
  me:null, server:'', mode:'wall', parent:null, wall:[], wallSize:200};
try{ const s=JSON.parse(localStorage.getItem('bench.prefs')||'{}'); if(s.cap&&CAPS.find(c=>c.id===s.cap)) state.capId=s.cap; if(s.color){state.color=s.color;state.colorName=s.colorName||'';} if(s.drips===false) state.drips=false; if(s.penOnly) state.penOnly=true; if(s.pressureMode) state.pressureMode=s.pressureMode; if(s.nz3&&s.nozzle) state.nozzle=Math.min(1,s.nozzle); if(s.tilt) state.tilt=true; if(typeof s.smooth==='number') state.smooth=s.smooth; if(s.pressureOn===false) state.pressureOn=false; if(s.sizes&&typeof s.sizes==='object') state.sizes=s.sizes; if(typeof s.distance==='number') state.distance=Math.min(1,Math.max(0,s.distance)); if(s.live===false) state.allowWatch=false; if(s.sound===false) state.sound=false; if(typeof s.vol==='number') state.vol=Math.min(1,Math.max(0,s.vol)); }catch{}
const savePrefs=()=>{try{localStorage.setItem('bench.prefs',JSON.stringify({cap:state.capId,color:state.color,colorName:state.colorName,drips:state.drips,penOnly:state.penOnly,pressureMode:state.pressureMode,nozzle:state.nozzle,nz3:1,tilt:state.tilt,smooth:state.smooth,pressureOn:state.pressureOn,sizes:state.sizes,distance:state.distance,live:state.allowWatch,sound:state.sound,vol:state.vol,quality:qualityPref}))}catch{}};

const $=s=>document.querySelector(s);
const el=(tag,cls,txt)=>{const e=document.createElement(tag); if(cls) e.className=cls; if(txt!=null) e.textContent=txt; return e;};
const toastEl=$('#toast'); let toastT;
function toast(m,ms=2200){toastEl.textContent=m;toastEl.classList.add('show');clearTimeout(toastT);toastT=setTimeout(()=>toastEl.classList.remove('show'),ms)}
function ago(t){const s=(Date.now()-t)/1000; if(s<60) return 'just now'; if(s<3600) return Math.floor(s/60)+'m ago'; if(s<86400) return Math.floor(s/3600)+'h ago'; return Math.floor(s/86400)+'d ago';}

// login token kept on the device too (iPad Safari can drop the cookie)
// OFFLINE build (the "The Bench Offline" Android app): the game files ship inside the app and nothing talks
// to a server. Painting, saving and exporting all work; the wall, rooms, crews, chat and XP are switched off.
const OFFLINE=!!window.BENCH_OFFLINE;
if(OFFLINE) document.documentElement.classList.add('offline');
let authToken=''; try{ authToken=localStorage.getItem('bench.token')||''; }catch{}
function setToken(t){ authToken=t||''; try{ t?localStorage.setItem('bench.token',t):localStorage.removeItem('bench.token'); }catch{} }
async function api(path,opts={}){
  if(OFFLINE){ const e=new Error('Not available in the offline version'); e.status=0; throw e; }
  const o={credentials:'same-origin',...opts}; o.headers={...(o.headers||{})};
  if(authToken) o.headers['authorization']='Bearer '+authToken;
  if(o.json){o.method=o.method||'POST';o.headers['content-type']='application/json';o.body=JSON.stringify(o.json);delete o.json;}
  const r=await fetch(path,o); let data={}; try{data=await r.json();}catch{}
  if(!r.ok){const e=new Error(data.error||('Error '+r.status)); e.status=r.status; throw e;}
  return data;
}
function modal(build,{narrow=false,dismiss=true,onDismiss=null}={}){
  const m=el('div','modal'), box=el('div','box'+(narrow?' narrow':'')); m.append(box); build(box,()=>m.remove());
  if(dismiss) m.addEventListener('click',e=>{ if(e.target===m){ m.remove(); onDismiss&&onDismiss(); } });
  document.body.append(m); return m;
}
function confirmBox(title,msg,ok,fn){
  modal((b,close)=>{
    b.append(el('h3',null,title)); const p=el('p','note',msg); p.style.margin='0 0 16px'; b.append(p);
    const r=el('div','row'); r.style.justifyContent='flex-end';
    const c=el('button','btn','Cancel'); c.onclick=close; const y=el('button','btn primary',ok); y.onclick=()=>{close();fn();};
    r.append(c,y); b.append(r);
  },{narrow:true});
}
const LINES=['#0039a6','#ff6319','#6cbe45','#a7a9ac','#fccc0a','#ee352e','#00933c','#b933ad','#996633'];
function lineFor(t){ let h=0; for(const ch of String(t)) h=(h*31+ch.charCodeAt(0))|0; return LINES[Math.abs(h)%LINES.length]; }
function tagEl(t){ const e=el('span','tag link',t); e.dataset.tag=t; e.style.setProperty('--c',lineFor(t)); e.title=t+'’s profile'; return e; }
function creditsLine(credits,max=3){
  const frag=document.createDocumentFragment();
  const show=credits.length>max?credits.slice(0,max):credits;
  show.forEach((t,i)=>{ if(i) frag.append(el('span','arrow',' → ')); frag.append(tagEl(t)); });
  if(credits.length>max) frag.append(el('span','more',` +${credits.length-max}`));
  return frag;
}
/* Android app (window.BenchApp): saves go to the phone gallery, shares use the Android share sheet */
const IN_APP=!!(window.BenchApp&&typeof window.BenchApp.saveImage==='function');
const blobToDataUrl=b=>new Promise((res,rej)=>{ const r=new FileReader(); r.onload=()=>res(r.result); r.onerror=rej; r.readAsDataURL(b); });
async function downloadBlob(blob,name){
  if(IN_APP&&/^image\//.test(blob.type||'image/')){ try{ window.BenchApp.saveImage(await blobToDataUrl(blob),name); return; }catch{} }
  const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=name; document.body.append(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}

/* =====================================================================
   3D SCENE
   ===================================================================== */
const view=$('#view');
let renderer, scene, camera, dio=null, surfaces=[], solids=[], bases=[];
const CAM={x:0,y:2,z:8.6,minZ:.45,maxZ:10,fov:45};

// fill a canvas with a scanned material at s pixels per metre, starting from the top-left corner
function phFill(g,P,s,w,h,alpha=1){ const k=s*P.m/P.img.width; g.save(); g.globalAlpha=alpha; g.scale(k,k); g.fillStyle=g.createPattern(P.img,'repeat'); g.fillRect(0,0,w/k+1,h/k+1); g.restore(); }
function tileTexture(wM,hM,{band=true,sign=false}={}){
  const TP=PHI.tile, s=TP?176:128, c=document.createElement('canvas'); c.width=Math.round(wM*s); c.height=Math.round(hM*s);
  const g=c.getContext('2d');
  g.fillStyle='#8f8a7c'; g.fillRect(0,0,c.width,c.height);
  const tw=.15*s, th=.075*s;
  if(TP) phFill(g,TP,s,c.width,c.height);                                   // scanned glazed tile
  else for(let y=0,row=0;y<c.height;y+=th,row++) for(let x=(row%2?-tw/2:0);x<c.width;x+=tw){
    const v=225+Math.random()*18|0, t=Math.random()*8|0; g.fillStyle=`rgb(${v},${v-8-t},${v-38-t})`; g.fillRect(x+1.5,y+1.5,tw-3,th-3);
  }
  if(band){
    const by=hM*s*.12, bh=.32*s;
    g.fillStyle='#55705f'; g.fillRect(0,by,c.width,bh);
    for(let x=0;x<c.width;x+=10) for(let y=by;y<by+bh;y+=10){ g.fillStyle=Math.random()<.5?'#c9a75a':'#6f8a6e'; if((x/10+y/10)%3<1) g.fillRect(x+1,y+1,8,8);}
    g.fillStyle='#3c4a42'; g.fillRect(0,by-4,c.width,4); g.fillRect(0,by+bh,c.width,4);
  }
  if(sign){
    const sw=c.width*.62, sh=.42*s, sx=(c.width-sw)/2, sy=hM*s*.12-.05*s;
    g.fillStyle='#0b0b0b'; g.fillRect(sx,sy,sw,sh);
    g.fillStyle='#fff'; g.font=`bold ${sh*.62}px Helvetica, Arial, sans-serif`; g.textBaseline='middle'; g.fillText('The Bench',sx+sh*.35,sy+sh/2);
  }
  let gr=g.createLinearGradient(0,c.height*.55,0,c.height); gr.addColorStop(0,'rgba(60,45,25,0)'); gr.addColorStop(1,'rgba(60,45,25,.38)'); g.fillStyle=gr; g.fillRect(0,0,c.width,c.height);
  gr=g.createLinearGradient(0,0,0,c.height*.15); gr.addColorStop(0,'rgba(0,0,0,.45)'); gr.addColorStop(1,'rgba(0,0,0,0)'); g.fillStyle=gr; g.fillRect(0,0,c.width,c.height);
  for(let i=0;i<900;i++){g.fillStyle=`rgba(70,55,35,${Math.random()*.08})`; const r=Math.random()*6; g.fillRect(Math.random()*c.width,Math.random()*c.height,r,r);}
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=4; return t;
}
function noiseTexture(w,h,base,amt,repeat=1){
  const c=document.createElement('canvas'); c.width=w;c.height=h; const g=c.getContext('2d');
  g.fillStyle=base; g.fillRect(0,0,w,h);
  for(let i=0;i<w*h/6;i++){const v=Math.random()*amt|0, k=v>amt/2?255:0; g.fillStyle=`rgba(${k},${k},${k},.05)`; g.fillRect(Math.random()*w,Math.random()*h,2,2);}
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; t.wrapS=t.wrapT=THREE.RepeatWrapping; t.repeat.set(repeat,repeat); return t;
}
function woodTexture(){
  const c=document.createElement('canvas'); c.width=512;c.height=64; const g=c.getContext('2d');
  g.fillStyle='#7a5a3a'; g.fillRect(0,0,512,64);
  for(let i=0;i<70;i++){g.strokeStyle=`rgba(${40+Math.random()*40|0},25,10,${.15+Math.random()*.2})`; g.lineWidth=1+Math.random()*2; g.beginPath(); const y=Math.random()*64; g.moveTo(0,y); for(let x=0;x<=512;x+=32) g.lineTo(x,y+Math.sin(x*.02+i)*3); g.stroke();}
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; return t;
}
// Each paintable surface = one big paint canvas (for painting, saving, posting) shown through
// 512px tiles, so only the tiles you're spraying on get re-uploaded to the GPU each frame.
// A paintable surface: its paint lives on the graphics chip (see paint.js); one mesh shows it, lit with the wall's bumps.
// Every scene material is physically based: colour + baked normal / roughness / AO maps (see scenefx.js).
// The second argument is a hint for the baker: {rough, metal, depth (relief in metres), cell, noise, …}
let fx=null, sunLight=null, hemiLight=null;
function M(p,hint={}){ const m=new THREE.MeshStandardMaterial({roughness:hint.rough??.85,metalness:hint.metal??0,...p}); m.userData.pbr=hint; return m; }
/* Real scanned materials (Poly Haven, CC0 — see /tex/CREDITS.txt): colour, normal and AO/roughness/metal pictures.
   m = how many metres one copy of the picture covers. Each spot loads only the sets it uses; if a set can't be
   loaded the spot falls back to its drawn material. */
const PH={brick:{m:2.5},mud:{m:3.5},conc:{m:3},conc2:{m:2.4},planks:{m:1.8},tile:{m:1.3},flute:{m:.7},pmetal:{m:1.6,lin:true}}, PHI={};
const SPOT_TEX={'lot-1':['brick','mud','conc2'],'subway-1':['conc','planks','tile'],'train-1':['conc','tile','flute'],'container-1':['pmetal'],'truck-1':['pmetal']};
const loadImg=src=>new Promise((res,rej)=>{ const i=new Image(); i.onload=()=>res(i); i.onerror=rej; i.src=src; });
async function loadPH(names){ await Promise.all(names.map(async n=>{ if(PHI[n]) return;
  try{ const [d,nn,a]=await Promise.all(['d','n','a'].map(k=>loadImg(`/tex/${n}_${k}.jpg`)));
    const mk=(img,srgb)=>{ const t=new THREE.Texture(img); t.wrapS=t.wrapT=THREE.RepeatWrapping; t.colorSpace=srgb?THREE.SRGBColorSpace:THREE.NoColorSpace; t.anisotropy=4; t.needsUpdate=true; return t; };
    // the AO channel on its own (lifted a little), for shading joints through painted-over patches
    const ao=document.createElement('canvas'); ao.width=a.width; ao.height=a.height; const ag=ao.getContext('2d'); ag.drawImage(a,0,0);
    const id=ag.getImageData(0,0,ao.width,ao.height), px=id.data; for(let i=0;i<px.length;i+=4){ const v=95+px[i]*.63; px[i]=px[i+1]=px[i+2]=v; } ag.putImageData(id,0,0);
    PHI[n]={img:d,ao,d:mk(d,!PH[n].lin),n:mk(nn,false),a:mk(a,false),m:PH[n].m}; }catch{} })); }
const phTex=(t,rx,ry)=>{ const x=t.clone(); x.repeat.set(rx,ry); x.needsUpdate=true; return x; };
// a material made straight from a scanned set, repeated rx × ry times across the mesh
function phMat(name,rx,ry,fallback,extra={}){ const P=PHI[name]; if(!P) return fallback();
  const orm=phTex(P.a,rx,ry), m=new THREE.MeshStandardMaterial({map:phTex(P.d,rx,ry),normalMap:phTex(P.n,rx,ry),aoMap:orm,roughnessMap:orm,metalnessMap:orm,roughness:1,metalness:1,...extra});
  m.userData.pbr={}; return m; }
function addSurface(key,wM,hM,mesh,wallTex,{dry=10,drip=1,gloss=0,pbr={}}={}){
  const S={key,wM,hM,mesh,dryTime:dry,dripMul:drip};
  // one set of baked maps drives both the wall and the paint on it, so paint sits in the joints and cracks
  const maps=fx.derive(wallTex,{sizeM:[wM,hM],depth:.004,noise:.04,fine:.05,cell:.2,...pbr});
  if(mesh.material.isMeshStandardMaterial) fx.apply(mesh.material,maps);
  if(wallTex&&wallTex!==mesh.material.map) wallTex.dispose();
  paint.attach(S,Math.round(wM*PX),Math.round(hM*PX),{maps,gloss});
  const group=new THREE.Group(); group.position.copy(mesh.position); group.quaternion.copy(mesh.quaternion); group.translateZ(.003); dio.add(group);
  const m=new THREE.Mesh(new THREE.PlaneGeometry(wM,hM),S.material); m.renderOrder=2; group.add(m); S.group=group;
  mesh.userData.surface=S; surfaces.push(S); return S;
}
// Map a texel on one wall onto a neighbouring wall, "unfolded" across the corner so a stamp
// that hangs over the seam continues seamlessly instead of being cut off.
const _mv=new THREE.Vector3();
function mapTo(S,x,y,S2){
  _mv.set(-S.wM/2+x/PX,S.hM/2-y/PX,0); S.mesh.localToWorld(_mv); S2.mesh.worldToLocal(_mv);
  let mx=(_mv.x+S2.wM/2)*PX, my=(S2.hM/2-_mv.y)*PX; const z=Math.abs(_mv.z*PX), W=S2.cw;
  if(mx<0) mx=-Math.hypot(mx,z); else if(mx>W) mx=W+Math.hypot(mx-W,z);
  return {x:mx,y:my};
}
// paint the GPU engine has queued this frame → draw it (returns true if anything changed)
const flushAll=()=>paint?paint.flush():false;
function initRenderer(){
  if(renderer) return;
  renderer=new THREE.WebGLRenderer({canvas:view,antialias:true,alpha:true,preserveDrawingBuffer:true});
  renderer.setPixelRatio(Math.min(devicePixelRatio,Q.dpr));
  scene=new THREE.Scene(); scene.background=new THREE.Color('#121214');
  camera=new THREE.PerspectiveCamera(CAM.fov,1,.1,100);
  hemiLight=new THREE.HemisphereLight('#fffaf0','#3a3530',1.7); scene.add(hemiLight);
  fx=new SceneFX(renderer);
  watchContext();
  paint=new PaintGPU(renderer); paint.mapTo=mapTo; paint.onDrip=()=>Sound.drip(); paint.fx=Q.fx; paint.poolMax=Q.undoTiles;
  if(/[?&]debug/.test(location.search)) window.__bench={paint,surfaces,get scene(){return scene;},get renderer(){return renderer;},get stroke(){return stroke;},saveWork:(...a)=>saveWork(...a),loadWork:(...a)=>loadWork(...a),clearSurfaces:()=>clearSurfaces(),dbDo:(...a)=>dbDo(...a),Rec,replayStroke:r=>replayStroke(r),applyQuality:q=>applyQuality(q),undo:()=>undo(),redo:()=>redo(),get PX(){return PX;},get undoN(){return undoStack.length;},get redoN(){return redoStack.length;}};
  sunLight=new THREE.DirectionalLight('#fff3dc',1.9); sunLight.position.set(2,6,6); scene.add(sunLight);
  onResize();
}
// swap to another spot: throw away the old scene objects + paint surfaces, build the new one
let curDio=null, dioLoading=null, paint=null;
const dioBase=id=>{ const [b,v]=String(id||'').split(':'); const d=DIORAMAS[b]; if(d&&d.alias) return dioBase(d.alias); return d?{base:b,variant:v&&d.variants&&d.variants[v]?v:(d.def||null)}:{base:'subway-1',variant:null}; };
const dioId=id=>{ const {base,variant}=dioBase(id); return variant?base+':'+variant:base; };
async function setDiorama(id,force){
  id=dioId(id);
  initRenderer();
  if(curDio===id&&!force) return;
  if(dioLoading) await dioLoading;
  if(curDio===id&&!force) return;
  dioLoading=(async()=>{
    if(dio){ scene.remove(dio); dio.traverse(o=>{ if(o.geometry) o.geometry.dispose(); const ms=o.material?[].concat(o.material):[]; ms.forEach(m=>{ m.map&&m.map.dispose(); m.normalMap&&m.normalMap.dispose(); m.roughnessMap&&m.roughnessMap.dispose(); m.dispose(); }); }); }
    await loadPH(SPOT_TEX[dioBase(id).base]||[]);
    fx.disposeMaps(); fx.maxSize=Q.maps;
    for(const S of surfaces) paint.detach(S); for(const u of undoStack) paint.giveTiles(u);
    needRender=true; surfaces.length=0; solids.length=0; bases.length=0; undoStack.length=0; fitBox=null; dioPivot=null; tilt.x=tilt.y=0;
    dio=new THREE.Group(); scene.add(dio);
    const {base,variant}=dioBase(id);
    if(base==='container-1') await buildContainer(variant); else if(base==='truck-1') await buildTruck(); else if(base==='train-1') buildTrain(); else if(base==='lot-1') buildLot();
    if(base==='subway-1'){ buildSubway(); const pv=new THREE.Group(), inner=new THREE.Group(); pv.position.set(0,2,0); inner.position.set(0,-2,0);
      while(dio.children.length) inner.add(dio.children[0]); pv.add(inner); dio.add(pv); dioPivot=pv; pv.updateMatrixWorld(true); }
    if(base==='train-1'||base==='lot-1'){   // tilt around the middle of the paint area; the camera frames it
      const pv=new THREE.Group(), inner=new THREE.Group(), cy=base==='lot-1'?LOT.paintH/2:(TRAIN.top+TRAIN.bot)/2; pv.position.set(0,cy,0); inner.position.set(0,-cy,0);
      while(dio.children.length) inner.add(dio.children[0]); pv.add(inner); dio.add(pv); dioPivot=pv; pv.updateMatrixWorld(true);
      fitBox=new THREE.Box3(); for(const S of surfaces) fitBox.expandByObject(S.group); }
    scene.updateMatrixWorld(true);
    // lighting: one soft-shadowed sun per spot. Its strength is set so walls facing you stay as bright as before
    // (paint colours were matched under that light), while everything it can't reach falls into shadow.
    let key=null, fillZ=0; dio.traverse(o=>{ if(o.isDirectionalLight){ if(!key) key=o; else fillZ+=o.intensity*Math.max(0,o.position.clone().normalize().z); } });
    if(key){ const kz=Math.max(.25,key.position.clone().normalize().z), old=1.46+.9+key.intensity*kz+fillZ; key.intensity=Math.min(4.4,(old-1.04-fillZ)/kz); }
    sunLight.position.set(2,6,6);
    fx.finish(dio,{shadow:Q.shadow,env:dio.userData.env??1,sun:sunLight,box:dio.userData.shadowBox||null});
    curDio=id; state.diorama=id; resetView();
  })();
  try{ await dioLoading; } finally{ dioLoading=null; }
}
function buildSubway(){
  scene.background=new THREE.Color('#121214');
  const add=(geo,mat,solid=true)=>{const m=new THREE.Mesh(geo,mat); dio.add(m); if(solid){ solids.push(m); bases.push(m); } return m;};
  const cos=Math.cos(35*Math.PI/180), sin=Math.sin(35*Math.PI/180), g=Q.geo;
  // glazed tile: glossy faces, rough recessed grout
  const TP=PHI.tile, tile={depth:TP?.0012:.0035,rough:.34,roughH:-.4,roughVar:.18,cell:.35,noise:.025,fine:.03,ao:1.3,...(TP?{base:{n:TP.n,a:TP.a,tile:TP.m,origin:[0,-4]}}:{})}, wallOpt={dry:14,drip:1.3,gloss:.04,pbr:tile};
  const backTex=tileTexture(8,4,{sign:true}); const back=add(new THREE.PlaneGeometry(8,4),M({map:backTex})); back.position.set(0,2,0); addSurface('back',8,4,back,backTex,wallOpt);
  const rTex=tileTexture(3,4); const right=add(new THREE.PlaneGeometry(3,4),M({map:rTex})); right.rotation.y=-35*Math.PI/180; right.position.set(4+1.5*cos,2,1.5*sin); addSurface('right',3,4,right,rTex,wallOpt);
  const lTex=tileTexture(3,4); const left=add(new THREE.PlaneGeometry(3,4),M({map:lTex})); left.rotation.y=35*Math.PI/180; left.position.set(-4-1.5*cos,2,1.5*sin); addSurface('left',3,4,left,lTex,wallOpt);
  const floor=add(new THREE.PlaneGeometry(16,6),phMat('conc',16/3,6/3,()=>M({map:noiseTexture(256,256,'#2c2a27',255,4)},{rough:.82,roughVar:.35,depth:.004,cell:.3,noise:.5,fine:.3}),{color:'#9a9894'})); floor.rotation.x=-Math.PI/2; floor.position.set(0,0,3);
  const ceil=add(new THREE.PlaneGeometry(16,6),M({map:noiseTexture(128,128,'#3a3834',200,3)},{rough:.95,depth:.004,cell:.4,noise:.6,fine:.3})); ceil.rotation.x=Math.PI/2; ceil.position.set(0,4,3); ceil.userData.noShadow=true;
  // light fittings: a pressed-steel tray with two tubes
  const tray=M({color:'#8d8f8c'},{metal:.6,rough:.45}), glow=new THREE.MeshBasicMaterial({color:'#f4f0e2'});
  for(const x of[-3,0,3]){ const t=add(rbox(1.7,.05,.2,.012),tray,false); t.position.set(x,3.972,1.4); t.userData.noShadow=true;
    for(const z of [-.045,.045]){ const tube=add(new THREE.CylinderGeometry(.018,.018,1.55,14),glow,false); tube.rotation.z=Math.PI/2; tube.position.set(x,3.93,1.4+z); } }
  // conduit along the top of the wall, on pipe clamps
  const iron=M({color:'#4a4640'},{metal:.55,rough:.55});
  const pipe=add(new THREE.CylinderGeometry(.06,.06,16,Math.round(28*g)+8,1),iron); pipe.rotation.z=Math.PI/2; pipe.position.set(0,3.85,.12);
  for(let x=-7.2;x<=7.2;x+=1.8){ const c=add(new THREE.TorusGeometry(.068,.012,10,28),iron,false); c.rotation.y=Math.PI/2; c.position.set(x,3.85,.12);
    const st=add(rbox(.03,.16,.03,.006),iron,false); st.position.set(x,3.93,.12); }
  // the bench: slatted oak seat on three cast-iron frames, tube armrests
  const RW=PHI.planks, wood=phMat('planks',1/1.8,1/1.8,()=>M({map:woodTexture()},{rough:.62,roughVar:.25,depth:.0025,cell:.2,noise:.2,fine:.15})), cast=M({color:'#2a211a'},{metal:.5,rough:.6,depth:.002});
  for(let i=0;i<5;i++){ const sl=add(rbox(3.25,.04,.086,.01,Math.round(2+2*g)),wood); sl.position.set(0,.48,.3+.05+i*.1); }
  const backBox=add(rbox(3.25,.5,.05,.008,Math.round(2+2*g)),wood); backBox.position.set(0,.82,.27);
  const wTex=RW?null:woodTexture(); const benchFace=add(new THREE.PlaneGeometry(3.25,.5),M({map:RW?phTex(RW.d,3.25/1.8,.5/1.8):wTex})); benchFace.position.set(0,.82,.296);
  addSurface('bench',3.25,.5,benchFace,wTex,{dry:7,drip:.8,pbr:RW?{key:'bench-planks',res:[1560,240],rough:.6,depth:.001,noise:.02,fine:.03,base:{n:RW.n,a:RW.a,tile:1.8}}:{rough:.6,depth:.002,cell:.2,noise:.2,fine:.15}});
  for(const x of[-1.25,0,1.25]){ const l=add(rbox(.06,.44,.44,.014,3),cast); l.position.set(x,.22,.5);
    const foot=add(rbox(.12,.03,.5,.012,2),cast,false); foot.position.set(x,.015,.5);
    const up=add(rbox(.05,.56,.05,.012,2),cast,false); up.position.set(x,.76,.235); }
  for(const x of[-1.64,1.64]){
    const path=new THREE.CatmullRomCurve3([new THREE.Vector3(x,.46,.3),new THREE.Vector3(x,.7,.3),new THREE.Vector3(x,.74,.42),new THREE.Vector3(x,.72,.68),new THREE.Vector3(x,.6,.76),new THREE.Vector3(x,.46,.74)]);
    add(new THREE.TubeGeometry(path,Math.round(60*g)+12,.022,14),cast,false); }
  // walls that meet at a corner: paint near a seam carries over onto the next wall
  const byKey=k=>surfaces.find(s=>s.key===k), B=byKey('back'), R=byKey('right'), L=byKey('left');
  B.nb=[R,L]; R.nb=[B]; L.nb=[B];
  dio.userData.env=.6; dio.userData.shadowBox=new THREE.Box3(new THREE.Vector3(-7.5,0,-.2),new THREE.Vector3(7.5,4,4.5));
}
let needRender=true;   // set when the 3D view must redraw next frame
// The visible screen size. Phones change it all the time (address bar sliding, rotating, keyboard), and the
// numbers the browser reports can be stale for a moment — so the view always stretches to the app box (CSS 100%),
// and we just read the box's real size. Nothing ever gets a fixed pixel size that could push the page wider than the screen.
const APP={w:window.innerWidth,h:window.innerHeight};
function measureApp(){ const a=$('#app'), r=a&&a.getBoundingClientRect(); APP.w=Math.max(1,Math.round(r&&r.width||window.innerWidth)); APP.h=Math.max(1,Math.round(r&&r.height||window.innerHeight)); }
function onResize(){ measureApp(); needRender=true; if(scrollX||scrollY) scrollTo(0,0); if(!renderer) return;
  renderer.setSize(APP.w,APP.h,false); camera.aspect=APP.w/APP.h; camera.updateProjectionMatrix(); }
let resizeT=0; const resizeSoon=()=>{ onResize(); clearTimeout(resizeT); resizeT=setTimeout(()=>{ onResize(); setTimeout(onResize,350); },120); };
addEventListener('resize',resizeSoon); addEventListener('orientationchange',resizeSoon);
if(window.visualViewport){ visualViewport.addEventListener('resize',resizeSoon); visualViewport.addEventListener('scroll',()=>{ if(scrollX||scrollY) scrollTo(0,0); }); }
addEventListener('scroll',()=>{ if(scrollX||scrollY) scrollTo(0,0); },{passive:true});
// Every model spot gets the same camera: straight at the model, whole thing in view,
// pan up/down/across and zoom, with limits worked out from the model's own size.
let fitBox=null;
function modelCam(){
  const b=fitBox, c=b.getCenter(new THREE.Vector3()), sz=b.getSize(new THREE.Vector3());
  const t=Math.tan(CAM.fov*Math.PI/360), a=camera?camera.aspect:1.6;
  const fit=Math.max(sz.y/2/t, sz.x/2/(t*a))*1.15+b.max.z;   // distance that fits the whole front in view
  return {y:c.y, cx:c.x, zfit:fit, x:sz.x/2+.6, ymin:b.min.y+.15, ymax:b.max.y+.25, minZ:b.max.z+.35, maxZ:fit*1.6};
}
const dcam=()=>{ const d=DIORAMAS[dioBase(curDio).base]||DIORAMAS['subway-1']; return d.model&&fitBox?modelCam():d.cam; };
function clampCam(){ const d=dcam(); if(d.minZ) CAM.minZ=d.minZ; CAM.z=Math.min(CAM.maxZ,Math.max(CAM.minZ,CAM.z)); const cx=d.cx||0; CAM.x=Math.min(cx+d.x,Math.max(cx-d.x,CAM.x)); CAM.y=Math.min(d.ymax,Math.max(d.ymin,CAM.y)); camera.position.set(CAM.x,CAM.y,CAM.z); camera.rotation.set(0,0,0); }
function resetView(animate=false){ straighten(animate); const a=camera.aspect, d=dcam(); if(d.zfit!=null){ CAM.x=d.cx; CAM.y=d.y; CAM.z=d.zfit; CAM.maxZ=d.maxZ; clampCam(); return; } CAM.minZ=.45; CAM.x=0; CAM.y=d.y; CAM.z=a<.8?d.z[0]:a<1.4?d.z[1]:d.z[2]; CAM.maxZ=a<.8?d.z[0]+1.5:d.z[2]+3; clampCam(); }
const worldPerPx=()=>2*Math.tan(CAM.fov*Math.PI/360)*CAM.z/APP.h;
function clearSurfaces(){ for(const S of surfaces) paint.clear(S); for(const u of undoStack) paint.giveTiles(u); undoStack.length=0; clearRedo(); Rec.reset(); }

/* =====================================================================
   SPRAY ENGINE
   ===================================================================== */
const ray=new THREE.Raycaster(), ndc=new THREE.Vector2(), _pv=new THREE.Vector3(), _pn=new THREE.Vector3();
function pick(x,y){
  ndc.set(x/APP.w*2-1,-(y/APP.h)*2+1); ray.setFromCamera(ndc,camera);
  const h=ray.intersectObjects(solids,false)[0]; if(!h) return null;
  if(h.object.userData.model){ const S=pickModelSurface(h); if(!S) return {S:null,dist:h.distance};
    S.mesh.worldToLocal(_pv.copy(h.point)); return {S,px:(_pv.x+S.wM/2)*PX,py:(S.hM/2-_pv.y)*PX,dist:h.distance}; }
  const S=h.object.userData.surface; if(!S||!h.uv) return {S:null,dist:h.distance};
  return {S,px:h.uv.x*S.cw,py:(1-h.uv.y)*S.ch,dist:h.distance};
}
const lerp=(a,b,t)=>a+(b-a)*t;
const linCache=new Map(); const linColor=hex=>{ let c=linCache.get(hex); if(!c){ c=new THREE.Color(hex); linCache.set(hex,c); } return c; };
const isMetallic=()=>/chrome|silver|gold/i.test(state.colorName||'');

let lastInput='mouse', noSize=false, rotDrag=null, holdT=null;
const SIZE_MIN=.6, SIZE_MAX=1.5;
const sizeActive=()=>!state.pressureOn||lastInput!=='pen';
const sizeMul=c=>noSize||!sizeActive()?1:Math.min(SIZE_MAX,Math.max(SIZE_MIN,state.sizes[c.id]||1));
// What the can is doing right now → the paint engine's inputs.
// PRESSURE = paint flow (slider × pen pressure). DISTANCE: close = small and dense, far = wide and soft.
// Pen pressure works like moving a real can: press hard = can close to the wall = thin, dense line;
// a light touch = can pulled back = wider, softer line. (Pressure slider still sets the overall flow.)
const penSize=pp=>lerp(1.45,.6,pp), penFlow=pp=>lerp(.62,1.35,pp);
function sprayOpts(st){
  const c=st.cap, pen=state.pressureOn&&st.kind==='pen', pp=pen?Math.max(.05,st.pressure||.5):.5;
  return {cap:c, color:st.col, metallic:st.metal, pressure:state.nozzle*1.25*(pen?penFlow(pp):1), distance:state.distance,
    size:sizeMul(c)*(pen?penSize(pp):1), tilt:st.tilt, px:PX};
}
// spray radius in texels for the current settings (cursor ring, icons)
const capRadius=c=>c.R*PX/1000*sizeMul(c)*(.55+state.distance*1.05)*(.86+.14*Math.min(1,state.nozzle*1.25));

/* ----- strokes ----- */
let stroke=null; const undoStack=[], redoStack=[];
function readTilt(e){
  if(e.pointerType!=='pen'||!state.tilt) return null;
  if(typeof e.altitudeAngle==='number'&&e.altitudeAngle>0) return {t:Math.max(0,Math.min(1,1-e.altitudeAngle/(Math.PI/2))),az:e.azimuthAngle||0};
  if(e.tiltX||e.tiltY){ const tx=e.tiltX*Math.PI/180, ty=e.tiltY*Math.PI/180; return {t:Math.min(1,Math.hypot(e.tiltX,e.tiltY)/90),az:Math.atan2(Math.tan(ty),Math.tan(tx))}; }
  return null;
}
function beginStroke(e,kind){ if(Room.loading()){ toast('Loading the room…'); return; } Sound.start(); stroke={q:[],at:performance.now(),id:e.pointerId,kind,sx:e.clientX,sy:e.clientY,cx:e.clientX,cy:e.clientY,pressure:e.pressure,tilt:readTilt(e),last:null,snaps:new Map(),t0:performance.now(),col:linColor(state.color),metal:isMetallic()?1:0,cap:getCap(state.capId),v:0,ord:Room.ord()};
  paint.curSnaps=stroke.snaps; paint.dripsOn=state.drips; paint.beginStroke(stroke); clearRedo(); Rec.begin(stroke); }
function catchUp(){
  if(!stroke) return; if(stroke.q&&stroke.q.length){ const last=stroke.q[stroke.q.length-1]; sprayFrame(0,Math.max(last.t,stroke.at)); }
  for(let i=0;i<40&&Math.hypot(stroke.sx-stroke.cx,stroke.sy-stroke.cy)>1.5;i++){
    stroke.cx+=(stroke.sx-stroke.cx)*.35; stroke.cy+=(stroke.sy-stroke.cy)*.35;
    const hit=pick(stroke.cx,stroke.cy); if(!hit||!hit.S){stroke.last=null;continue;} applySpray(hit.S,hit.px,hit.py,1/240);
  }
}
function endStroke(){ if(!stroke) return; if(stroke.id!==0) catchUp(); paint.flush(stroke.snaps); const r=Rec.end(stroke);
  if(stroke.snaps.size){ stroke.snaps.rec=r?[r]:[]; stroke.snaps.ord=stroke.ord; undoStack.push(stroke.snaps); trimUndo(); scheduleDraft(); } stroke=null; }
// undo keeps the tiles each stroke touched (kept small so phones don't run out of memory)
function trimUndo(){ let n=undoStack.reduce((a,m)=>a+m.size,0); while(undoStack.length>1&&(undoStack.length>Q.undoSteps||n>Q.undoTiles)){ const o=undoStack.shift(); n-=o.size; paint.giveTiles(o); } }
function clearRedo(){ for(const r of redoStack) paint.giveTiles(r); redoStack.length=0; syncUndoBtns(); }
function syncUndoBtns(){ const u=$('#undoBtn'), r=$('#redoBtn'); if(u) u.classList.toggle('dim',!undoStack.length); if(r) r.classList.toggle('dim',!redoStack.length); }
function restore(snaps){ paint.restore(snaps); needRender=true; }
function cancelStroke(){ if(!stroke) return; paint.flush(stroke.snaps); paint.drips=[]; restore(stroke.snaps); paint.giveTiles(stroke.snaps); Rec.cancel(stroke); stroke=null; }
function undo(){ if(stroke) return; if(Room.active()&&undoStack.length){ const why=Room.undoBlock(undoStack[undoStack.length-1]); if(why){ toast(why,2600); return; } }
  const s=undoStack.pop(); if(!s){toast('Nothing to undo');return;}
  paint.flush(); paint.drips=[]; const now=paint.snapshotLike(s); now.rec=s.rec; now.ord=Room.ord(); restore(s); paint.giveTiles(s);
  redoStack.push(now); while(redoStack.length>Q.undoSteps) paint.giveTiles(redoStack.shift()); Rec.undone(s.rec); syncUndoBtns(); scheduleDraft(); }
function redo(){ if(stroke) return; if(Room.active()&&redoStack.length){ const why=Room.undoBlock(redoStack[redoStack.length-1],true); if(why){ toast(why,2600); return; } }
  const r=redoStack.pop(); if(!r){toast('Nothing to redo');return;}
  paint.flush(); paint.drips=[]; const before=paint.snapshotLike(r); before.rec=r.rec; before.ord=r.ord; restore(r); paint.giveTiles(r);
  undoStack.push(before); trimUndo(); Rec.redone(r.rec); syncUndoBtns(); scheduleDraft(); }
// Plays the pen's real path back in time order. If the page hiccups, the samples that piled up
// are painted at their true times/positions instead of one big straight jump.
function sprayStep(dt){
  // Speed-aware steadying: slow, careful moves get the most smoothing (that's where hand shake shows),
  // fast moves get very little (so quick tags don't lag behind the pen).
  const mv=Math.hypot(stroke.sx-(stroke.psx??stroke.sx),stroke.sy-(stroke.psy??stroke.sy))/Math.max(dt,1e-3); stroke.psx=stroke.sx; stroke.psy=stroke.sy;
  stroke.tv=lerp(stroke.tv??mv,mv,1-Math.exp(-dt/.05));
  const sm=state.smooth, slowTau=.02+Math.pow(sm,1.2)*.22, fastTau=.003+Math.pow(sm,1.5)*.03, f=Math.pow(Math.min(1,stroke.tv/1500),.7);
  const tau=slowTau+(fastTau-slowTau)*f, k=1-Math.exp(-dt/tau); stroke.cx+=(stroke.sx-stroke.cx)*k; stroke.cy+=(stroke.sy-stroke.cy)*k;
  const hit=pick(stroke.cx,stroke.cy); if(!hit||!hit.S){stroke.last=null;return;}
  applySpray(hit.S,hit.px,hit.py,dt);
}
function advance(to,x,y){
  // x,y given = the pointer reached (x,y) at time `to`: glide there across the gap instead of sitting at
  // the old spot and jumping (sitting still was read as a "hold" and left bead-like dots after any hiccup)
  let gap=(to-stroke.at)/1000; if(gap<=0){ if(x!=null){ stroke.sx=x; stroke.sy=y; } return; } if(gap>2) gap=2; // never replay more than 2s
  const n=Math.ceil(gap/(1/60)), x0=stroke.sx, y0=stroke.sy;
  for(let i=0;i<n;i++){ if(x!=null){ const f=(i+1)/n; stroke.sx=x0+(x-x0)*f; stroke.sy=y0+(y-y0)*f; } sprayStep(gap/n); }
  stroke.at=to;
}
function sprayFrame(dt,now){
  if(!stroke) return;
  if(!stroke.q){ sprayStep(dt); return; }
  now=now??performance.now();
  const q=stroke.q; let i=0;
  for(;i<q.length&&q[i].t<=now;i++){ const s=q[i]; if(s.p!=null) stroke.pressure=s.p; if(s.t-stroke.at>=1/240*1000) advance(s.t,s.x,s.y); else { stroke.sx=s.x; stroke.sy=s.y; } }
  q.splice(0,i);
  // Only treat the gap after the newest sample as "holding still" once samples have really stopped arriving.
  // If the app hiccups, events show up late; counting that wait as a hold left round bead-like dots.
  if(stroke.id===0||!stroke.arrive||performance.now()-stroke.arrive>70) advance(now);
}
// the nozzle moved to (px,py) on S over dt seconds → spray (carried across a corner if it just crossed one)
function applySpray(S,px,py,dt){
  let x0=px, y0=py; const L=stroke.last;
  if(L){ if(L.S===S){ x0=L.px; y0=L.py; } else if(S.nb&&S.nb.includes(L.S)){ const m=mapTo(L.S,L.px,L.py,S); x0=m.x; y0=m.y; } }
  paint.emit(S,x0,y0,px,py,dt,sprayOpts(stroke),stroke);
  stroke.last={S,px,py}; Rec.sample(stroke,S,px,py,dt);
}

/* =====================================================================
   INPUT
   ===================================================================== */
const pointers=new Map(); let lastPen=0, gesture=null, spaceDown=false, panDrag=null;
const cursor=$('#cursor');
function updateCursor(x,y,type){
  // mouse always; Apple Pencil / stylus while HOVERING over the screen (shows how big the spray will be)
  if(!(type==='mouse'||(type==='pen'&&!stroke))){cursor.style.display='none';return;}
  const h=pick(x,y); if(!h||!h.S){cursor.style.display='none';return;}
  const r=capRadius(getCap(state.capId))/PX/(2*Math.tan(CAM.fov*Math.PI/360)*h.dist)*APP.h;
  cursor.style.display='block'; cursor.style.left=x+'px'; cursor.style.top=y+'px'; cursor.style.width=cursor.style.height=(r*2)+'px';
}
view.addEventListener('contextmenu',e=>e.preventDefault());
view.addEventListener('pointerdown',e=>{ if(e.pointerType!==lastInput){ lastInput=e.pointerType; syncSize(); }
  Sound.unlock();
  closeSheets(); try{view.setPointerCapture(e.pointerId);}catch{} pointers.set(e.pointerId,{x:e.clientX,y:e.clientY,type:e.pointerType});
  if(picking&&!camShot){ pickColorAt(e.clientX,e.clientY); pointers.delete(e.pointerId); return; }
  if(tiltMode&&dioPivot&&(e.pointerType!=='touch'||[...pointers.values()].filter(p=>p.type==='touch').length===1)&&(e.pointerType!=='mouse'||e.button===0)){ rotDrag={id:e.pointerId,x:e.clientX,y:e.clientY}; return; }
  if(camShot){ // framing a photo: drag pans, pinch / scroll zooms — no paint
    if(camShot.taken) return;
    if(e.pointerType==='touch'&&[...pointers.values()].filter(p=>p.type==='touch').length>=2){ panDrag=null; startGesture(); return; }
    panDrag={id:e.pointerId,x:e.clientX,y:e.clientY}; return; }
  if(e.pointerType==='pen'){ lastPen=performance.now(); if(!stroke) beginStroke(e,'pen'); return; }
  if(e.pointerType==='touch'){
    const touches=[...pointers.values()].filter(p=>p.type==='touch');
    clearTimeout(holdT);
    if(dioPivot&&touches.length===1){ const id=e.pointerId, sx=e.clientX, sy=e.clientY;
      holdT=setTimeout(()=>{ const p=pointers.get(id); if(!p||Math.hypot(p.x-sx,p.y-sy)>8||[...pointers.values()].filter(q=>q.type==='touch').length!==1) return;
        if(stroke&&stroke.id===id) cancelStroke(); panDrag=null; rotDrag={id,x:p.x,y:p.y}; toast('Rotate — drag to tilt the model'); },450); }
    if(touches.length>=2){ if(stroke&&stroke.kind==='touch'){ if(performance.now()-stroke.t0<250) cancelStroke(); else endStroke(); } panDrag=null; startGesture(); return; }
    if(!state.penOnly&&performance.now()-lastPen>800&&!stroke) beginStroke(e,'touch'); else if(state.penOnly) panDrag={id:e.pointerId,x:e.clientX,y:e.clientY};
    return;
  }
  if(e.button===0&&e.shiftKey&&dioPivot){ rotDrag={id:e.pointerId,x:e.clientX,y:e.clientY}; return; }
  if(e.button===0&&!spaceDown) beginStroke(e,'mouse'); else panDrag={id:e.pointerId,x:e.clientX,y:e.clientY};
});
view.addEventListener('pointermove',e=>{
  const p=pointers.get(e.pointerId); if(p){p.x=e.clientX;p.y=e.clientY;}
  if(stroke&&stroke.id===e.pointerId){
    const evs=(e.getCoalescedEvents&&e.getCoalescedEvents().length)?e.getCoalescedEvents():[e];
    stroke.arrive=performance.now(); for(const ev of evs) stroke.q.push({x:ev.clientX,y:ev.clientY,t:ev.timeStamp||performance.now(),p:e.pointerType==='pen'?ev.pressure:null});
    if(stroke.q.length>2000) stroke.q.splice(0,stroke.q.length-2000);
    if(e.pointerType==='pen'){ stroke.tilt=readTilt(e); lastPen=performance.now(); } }
  if(gesture) moveGesture();
  if(rotDrag&&rotDrag.id===e.pointerId){ rotateModel(e.clientX-rotDrag.x,e.clientY-rotDrag.y); rotDrag.x=e.clientX; rotDrag.y=e.clientY; return; }
  if(panDrag&&panDrag.id===e.pointerId){ const k=worldPerPx(); CAM.x-=(e.clientX-panDrag.x)*k; CAM.y+=(e.clientY-panDrag.y)*k; panDrag.x=e.clientX; panDrag.y=e.clientY; clampCam(); }
  updateCursor(e.clientX,e.clientY,e.pointerType);
});
const pUp=e=>{ pointers.delete(e.pointerId); clearTimeout(holdT); if(rotDrag&&rotDrag.id===e.pointerId) rotDrag=null; if(stroke&&stroke.id===e.pointerId) endStroke(); if(panDrag&&panDrag.id===e.pointerId) panDrag=null; if(gesture&&[...pointers.values()].filter(p=>p.type==='touch').length<2) gesture=null; };
view.addEventListener('pointerup',pUp); view.addEventListener('pointercancel',pUp);
view.addEventListener('pointerleave',()=>cursor.style.display='none');
function touchPair(){const t=[...pointers.values()].filter(p=>p.type==='touch');return t.length>=2?[t[0],t[1]]:null}
function startGesture(){const p=touchPair(); if(!p)return; gesture={cx:(p[0].x+p[1].x)/2,cy:(p[0].y+p[1].y)/2,d:Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y)};}
function moveGesture(){ const p=touchPair(); if(!p) return; const cx=(p[0].x+p[1].x)/2, cy=(p[0].y+p[1].y)/2, d=Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y), k=worldPerPx();
  CAM.x-=(cx-gesture.cx)*k; CAM.y+=(cy-gesture.cy)*k; if(gesture.d>10&&d>10) CAM.z*=gesture.d/d; gesture={cx,cy,d}; clampCam(); }
view.addEventListener('wheel',e=>{e.preventDefault(); CAM.z*=1+Math.max(-.3,Math.min(.3,e.deltaY*.0015)); clampCam();},{passive:false});
const keys=new Set();
addEventListener('keydown',e=>{
  if(state.mode!=='paint'||e.target.tagName==='INPUT') return;
  if(e.code==='Space'){spaceDown=true;e.preventDefault();}
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault(); e.shiftKey?redo():undo(); return;}
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='y'){e.preventDefault();redo();return;}
  keys.add(e.key.toLowerCase());
  if(e.key==='+'||e.key==='='){CAM.z*=.9;clampCam();} if(e.key==='-'){CAM.z*=1.1;clampCam();}
});
addEventListener('keyup',e=>{ if(e.code==='Space')spaceDown=false; keys.delete(e.key.toLowerCase()); });
function keyPan(dt){ const s=CAM.z*.5*dt; let m=false;
  if(keys.has('a')||keys.has('arrowleft')){CAM.x-=s;m=true} if(keys.has('d')||keys.has('arrowright')){CAM.x+=s;m=true}
  if(keys.has('w')||keys.has('arrowup')){CAM.y+=s;m=true} if(keys.has('s')||keys.has('arrowdown')){CAM.y-=s;m=true} if(m) clampCam(); }

let lastT=performance.now(), lastSig='', lastDraw=0, lastRot='';
// Only redraw when something changed (paint, camera, tilt, drips) — saves battery and keeps phones cool.
// A slow safety redraw every 400ms catches anything that loads in the background (models, textures).
function loop(t){
  const dt=Math.min(.05,(t-lastT)/1000); lastT=t;
  if(state.mode==='paint'){
    keyPan(dt); easeTilt(dt); paint.dripsOn=state.drips; sprayFrame(dt,t); Room.tick(); const dried=paint.update(dt); Room.labels(); Sound.update(dt); liveTick(t);
    const painted=flushAll()||dried, p=camera.position, r=dioPivot?dioPivot.rotation:null;
    const sig=p.x.toFixed(4)+','+p.y.toFixed(4)+','+p.z.toFixed(4)+(r?','+r.x.toFixed(4)+','+r.y.toFixed(4):'')+','+camera.aspect;
    const rs=r?r.x.toFixed(4)+','+r.y.toFixed(4):''; if(rs!==lastRot||needRender){ renderer.shadowMap.needsUpdate=true; lastRot=rs; }
    if(painted||needRender||sig!==lastSig||stroke||paint.busy||t-lastDraw>400){ renderer.render(scene,camera); lastSig=sig; lastDraw=t; needRender=false; }
  }
  requestAnimationFrame(loop);
}

/* =====================================================================
   PAINT UI
   ===================================================================== */
// cap icons are drawn once and cached (drawing all 9 every time the caps menu opened caused a hitch)
const iconCache=new Map();
function capIcon(cv,c,rgb=[20,20,20]){
  const key=cv.width+':'+c.id+':'+c.R+':'+c.p+':'+c.flat+':'+rgb.join(','), hit=iconCache.get(key);
  if(hit){ const g=cv.getContext('2d'); g.clearRect(0,0,cv.width,cv.height); g.drawImage(hit,0,0); return; }
  drawCapIcon(cv,c,rgb); const k=document.createElement('canvas'); k.width=cv.width; k.height=cv.height; k.getContext('2d').drawImage(cv,0,0); iconCache.set(key,k);
}
// draw the icons quietly in the background a moment after painting opens
function warmIcons(){ let i=0; const step=()=>{ if(i>=CAPS.length) return; const c=getCap(CAPS[i++].id), cv=document.createElement('canvas'); cv.width=cv.height=52; capIcon(cv,c); setTimeout(step,40); }; setTimeout(step,600); }
function drawCapIcon(cv,c,rgb=[20,20,20]){
  // icons share one scale (Astro Fat fills the icon) so they show the real size difference between caps
  const g=cv.getContext('2d'), W=cv.width, cx=W/2, r=Math.max(2.2,W*.4*c.R/CAP_PHYS.astro.R); g.clearRect(0,0,W,W);
  g.save(); g.translate(cx,cx); if(c.flat<1){ g.rotate(-.35); g.scale(1,c.flat); }
  const gr=g.createRadialGradient(0,0,0,0,0,r*1.6), col=a=>`rgba(${rgb},${a})`, k=Math.min(.9,.2+c.p*.1);
  gr.addColorStop(0,col(1)); gr.addColorStop(k*.62,col(.95)); gr.addColorStop(.62,col(.35)); gr.addColorStop(1,col(0));
  g.fillStyle=gr; g.beginPath(); g.arc(0,0,r*1.6,0,7); g.fill(); g.restore();
  let seed=c.R*13+c.p*7; const rnd=()=>(seed=(seed*9301+49297)%233280)/233280;
  g.fillStyle=col(.7); for(let i=0;i<10+c.drops*.6;i++){ const a=rnd()*7, d=r*(.9+rnd()*c.over*.7), s=.5+rnd()*c.dsize*.6; g.fillRect(cx+Math.cos(a)*d,cx+Math.sin(a)*d*(c.flat<1?c.flat+.3:1),s,s); }
}
function renderCaps(){
  const box=$('#caps'); box.innerHTML='';
  for(const base of CAPS){
    const cap=getCap(base.id), b=el('button','cap'+(cap.id===state.capId?' on':'')), cv=document.createElement('canvas'); cv.width=cv.height=52; capIcon(cv,cap);
    const t=el('span'); t.append(el('b',null,cap.name+(capTune[cap.id]?' ✎':'')),el('small',null,cap.desc)); b.append(cv,t);
    b.onclick=()=>{ if(state.capId!==cap.id) Sound.cap(); state.capId=cap.id;savePrefs();syncTools();closeSheets(); if(labOpen) renderLab();}; box.append(b);
  }
}
function renderRack(){
  const tabs=$('#racks'); tabs.innerHTML='';
  for(const [k,r] of Object.entries(RACKS)){
    const t=el('button','tab'+(k===state.rack?' on':'')+(r.soon?' soon':''),r.name+(r.soon?' · soon':''));
    t.onclick=()=>{ if(r.soon){toast(r.name+' rack comes in a later build');return;} state.rack=k; renderRack(); }; tabs.append(t);
  }
  const sw=$('#swatches'); sw.innerHTML='';
  for(const [name,hex] of RACKS[state.rack].colors){
    const b=el('button','swatch'+(hex===state.color?' on':'')), i=el('i'); i.style.background=hex; b.append(i,name);
    b.onclick=()=>{ if(state.color!==hex) Sound.rattle(); state.color=hex;state.colorName=name;savePrefs();renderRack();syncTools();}; sw.append(b);
  }
  const cust=el('label','swatch'), inp=document.createElement('input'); inp.type='color'; inp.value=state.color; cust.append(inp,'Custom');
  inp.oninput=e=>{state.color=e.target.value;state.colorName='Custom';savePrefs();syncTools();}; sw.append(cust);
}
function syncTools(){ const c=getCap(state.capId); $('#capName').textContent=c.name; capIcon($('#capBtn canvas'),c,[240,236,228]); $('#curSw').style.background=state.color; $('#colName').textContent=state.colorName||'Colour'; if(typeof syncSize==='function') try{syncSize();}catch{} }
const sheets=['#capSheet','#colSheet','#exportSheet','#savesSheet','#setSheet'];
function closeSheets(){sheets.forEach(s=>$(s).classList.add('hidden'));document.querySelectorAll('.tb').forEach(b=>b.classList.remove('on'));}
function toggleSheet(id,btn){const open=$(id).classList.contains('hidden'); closeSheets(); if(open){$(id).classList.remove('hidden'); btn&&btn.classList.add('on');}}
$('#capBtn').onclick=e=>{renderCaps();toggleSheet('#capSheet',e.currentTarget)};
$('#swatchBtn').onclick=e=>{renderRack();toggleSheet('#colSheet',e.currentTarget)};
$('#exportBtn').onclick=e=>toggleSheet('#exportSheet',e.currentTarget);
$('#saveBtn').onclick=e=>{renderSaves();toggleSheet('#savesSheet',e.currentTarget)};
$('#undoBtn').onclick=()=>undo(); $('#redoBtn').onclick=()=>redo();
$('#viewBtn').onclick=()=>{ resetView(true); if(tiltMode) setTiltMode(false); };
$('#tiltBtn').onclick=()=>setTiltMode(!tiltMode);
$('#postBtn').onclick=()=>postFlow();
$('#buffBtn').onclick=()=>Room.active()?Room.buffAsk():confirmBox('Buff the whole wall?','This wipes all paint on your canvas. You can undo it.','Buff it',()=>{
  const snaps=new Map(); for(const S of surfaces){ paint.snapshotAll(S,snaps); paint.clear(S); }
  clearRedo(); snaps.rec=[Rec.buff()]; undoStack.push(snaps); trimUndo(); syncUndoBtns(); needRender=true; scheduleDraft(); toast('Wall buffed');
});
$('#optDrips').checked=state.drips; $('#optDrips').onchange=e=>{state.drips=e.target.checked;savePrefs();};

const dst=$('#distRange'), dstVal=$('#distVal');
dst.value=Math.round(state.distance*100); dstVal.textContent=dst.value;
dst.oninput=()=>{ state.distance=Number(dst.value)/100; dstVal.textContent=dst.value; savePrefs(); };
dst.addEventListener('pointerdown',e=>e.stopPropagation());
const noz=$('#nozzleRange'), nozVal=$('#nozzleVal');
function syncNozzle(){ noz.value=Math.round(state.nozzle*100); nozVal.textContent=Math.round(state.nozzle*100); }
noz.oninput=()=>{ state.nozzle=Number(noz.value)/100; nozVal.textContent=noz.value; savePrefs(); };
noz.addEventListener('pointerdown',e=>e.stopPropagation()); syncNozzle();
const szR=$('#sizeRange'), szV=$('#sizeVal');
function syncSize(){ const c=getCap(state.capId), v=Math.round((state.sizes[c.id]||1)*100); szR.value=v; szV.textContent=v+'%';
  $('#nozzle').classList.toggle('withSize',sizeActive()); if(typeof nzMini==='function') try{ nzMini(); }catch{} }
szR.oninput=()=>{ state.sizes[state.capId]=Number(szR.value)/100; szV.textContent=szR.value+'%'; savePrefs(); };
szR.addEventListener('pointerdown',e=>e.stopPropagation());
// the slider panel can be tucked away into a small tab that still shows the current values
const nzP=$('#nozzle');
function nzMini(){ $('#nzMs').textContent=szR.value+'%'; $('#nzMd').textContent=dst.value; $('#nzMp').textContent=noz.value; }
function setNzMin(on){ nzP.classList.toggle('min',on); nzMini(); try{ localStorage.setItem('bench.nzMin',on?'1':''); }catch{} }
$('#nzHide').onclick=()=>setNzMin(true); $('#nzMini').onclick=()=>setNzMin(false);
for(const b of [$('#nzHide'),$('#nzMini')]) b.addEventListener('pointerdown',e=>e.stopPropagation());
for(const r of [szR,dst,noz]) r.addEventListener('input',nzMini);
try{ setNzMin(localStorage.getItem('bench.nzMin')==='1'); }catch{ nzMini(); }
$('#optPressure').checked=state.pressureOn; $('#optPressure').onchange=e=>{ state.pressureOn=e.target.checked; savePrefs(); syncSize(); };
syncSize();
const sm=$('#optSmooth'), smV=$('#optSmoothVal');
sm.value=Math.round(state.smooth*100); smV.textContent=sm.value+'%';
sm.oninput=()=>{ state.smooth=Number(sm.value)/100; smV.textContent=sm.value+'%'; savePrefs(); };
$('#optTilt').checked=state.tilt; $('#optTilt').onchange=e=>{state.tilt=e.target.checked;savePrefs();};
$('#optPenOnly').checked=state.penOnly; $('#optPenOnly').onchange=e=>{state.penOnly=e.target.checked;savePrefs();};

/* ----- Cap Lab: tune caps live with the real pen, then copy the numbers ----- */
let labOpen=false;
function renderLab(){
  const box=$('#labBody'), c=getCap(state.capId); box.innerHTML='';
  $('#labTitle').textContent='Cap Lab · '+c.name;
  for(const [k,label,min,max,step] of CAP_KEYS){
    const row=el('label','labRow'), top=el('div','labTop'), val=el('span','labVal',String(c[k]));
    top.append(el('span',null,label),val);
    const inp=document.createElement('input'); inp.type='range'; inp.min=min; inp.max=max; inp.step=step; inp.value=c[k];
    inp.oninput=()=>{ const v=Number(inp.value); val.textContent=v; capTune[c.id]={...(capTune[c.id]||{}),[k]:v};
      try{localStorage.setItem('bench.capTune.v9',JSON.stringify(capTune));}catch{} iconCache.clear(); syncTools(); };
    row.append(top,inp); box.append(row);
  }
}
function openLab(o=true){ labOpen=o; $('#lab').classList.toggle('hidden',!o); if(o){ closeSheets(); renderLab(); } }
$('#labClose').onclick=()=>openLab(false);
$('#labReset').onclick=()=>{ delete capTune[state.capId]; try{localStorage.setItem('bench.capTune.v9',JSON.stringify(capTune));}catch{} iconCache.clear(); renderLab(); syncTools(); toast('Cap reset'); };
$('#labCopy').onclick=async()=>{
  const out={}; for(const id of Object.keys(capTune)) out[id]={...CAP_PHYS[id],...capTune[id]};
  const text=JSON.stringify(Object.keys(out).length?out:{[state.capId]:getCap(state.capId)},null,1);
  try{ await navigator.clipboard.writeText(text); toast('Cap settings copied — paste them to Claude'); }
  catch{ modal((b,close)=>{ b.append(el('h3',null,'Copy these settings'),el('p','note','Select all and copy:')); const t=document.createElement('textarea'); t.value=text; t.style.cssText='width:100%;height:240px;background:#000;color:#ddd;border-radius:8px;font:12px monospace'; b.append(t); const x=el('button','btn primary','Done'); x.onclick=close; b.append(x); }); }
};
$('#openLabBtn').onclick=()=>openLab(true);
$('#openLabBtn2').onclick=()=>openLab(true);

/* ----- renders & export ----- */
function renderBlob(mode,q=.92){
  return new Promise(res=>{
    const hide=mode==='png', prevBg=scene.background;
    flushAll();
    if(hide){ bases.forEach(m=>m.visible=false); scene.background=null; renderer.setClearColor(0x000000,0); }
    renderer.render(scene,camera);
    view.toBlob(b=>res(b),hide?'image/png':'image/jpeg',q);
    if(hide){ bases.forEach(m=>m.visible=true); scene.background=prevBg; }
  });
}
const toBlob=(c,t='image/png',q)=>new Promise(r=>c.toBlob(r,t,q));
async function thumbFrom(blob,w=480){ const img=await createImageBitmap(blob); const c=document.createElement('canvas'); c.width=w; c.height=Math.round(w*img.height/img.width); c.getContext('2d').drawImage(img,0,0,c.width,c.height); return toBlob(c,'image/jpeg',.8); }
async function exportImg(mode){ closeSheets(); const b=await renderBlob(mode); downloadBlob(b,`the-bench-${Date.now()}.${mode==='png'?'png':'jpg'}`); }
$('#jpgBtn').onclick=()=>exportImg('jpg'); $('#pngBtn').onclick=()=>exportImg('png');

/* ----- saved work (IndexedDB, this device only) ----- */
let dbP=null;
function db(){ if(dbP) return dbP; dbP=new Promise((res,rej)=>{ try{ const r=indexedDB.open('the-bench',1); r.onupgradeneeded=()=>r.result.createObjectStore('works',{keyPath:'id'}); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error);}catch(e){rej(e)} }); return dbP; }
async function dbDo(mode,fn){ const d=await db(); return new Promise((res,rej)=>{ const tx=d.transaction('works',mode); const r=fn(tx.objectStore('works')); tx.oncomplete=()=>res(r&&r.result); tx.onerror=()=>rej(tx.error); }); }
async function saveWork(id,name){
  const layers={}; for(const S of surfaces) if(S.painted) layers[S.key]=await toBlob(paint.readCanvas(S));
  const dio=state.diorama||'subway-1';
  const strokes=Rec.export();
  await dbDo('readwrite',st=>st.put({id,name,dio,date:Date.now(),thumb:null,layers,cam:{...CAM},parent:state.parent,strokes}));
  const thumb=await thumbFrom(await renderBlob('jpg'),320);
  await dbDo('readwrite',st=>st.put({id,name,dio,date:Date.now(),thumb,layers,cam:{...CAM},parent:state.parent,strokes}));
}
// autosave = compressing every wall to PNG, which freezes the page for a moment on iPad.
// So it only ever runs after 4s with the can down — never in the middle of a stroke.
let draftT; function scheduleDraft(){clearTimeout(draftT); if(Room.active()) return;draftT=setTimeout(()=>{ if(stroke||paint.busy){scheduleDraft();return;} saveDraft(); },4000);}
async function saveDraft(){ try{ await saveWork('draft','Autosaved draft'); }catch{} }
async function loadLayers(getBlob){
  for(const S of surfaces){ paint.clear(S); const b=await getBlob(S.key); if(b) paint.load(S,await createImageBitmap(b)); }
  for(const u of undoStack) paint.giveTiles(u); undoStack.length=0; clearRedo(); Rec.reset(); needRender=true;
}
async function loadWork(id){
  if(Room.active()) Room.leave();
  const rec=await dbDo('readonly',st=>st.get(id)); if(!rec) return;
  await enterPaint(rec.dio||'subway-1'); await loadLayers(async k=>rec.layers[k]); Rec.load(rec.strokes); state.parent=rec.parent||null; updateBanner();
  if(rec.cam){Object.assign(CAM,rec.cam);clampCam();} toast('Loaded '+rec.name);
}
let saveURLs=[];   // thumbnails for the saves list; freed each time the list is rebuilt
async function renderSaves(){
  const list=$('#savesList'); list.textContent='Loading…'; saveURLs.forEach(u=>URL.revokeObjectURL(u)); saveURLs=[];
  try{
    const here=dioBase(curDio).base, everything=(await dbDo('readonly',st=>st.getAll()))||[];
    const all=everything.filter(r=>dioBase(r.dio||'subway-1').base===here); all.sort((a,b)=>b.date-a.date); list.innerHTML='';
    if(!all.length) list.append(el('p','note',`Nothing saved on ${dioName(here)} yet.`));
    for(const r of all){
      const card=el('div','save'), img=document.createElement('img'); img.alt=''; if(r.thumb){ const u=URL.createObjectURL(r.thumb); saveURLs.push(u); img.src=u; }
      const info=el('div'), nm=el('span'); nm.append(r.name,document.createElement('br'),el('small',null,new Date(r.date).toLocaleString())); info.append(nm);
      const btns=el('div'), l=el('button','btn','Load'), d=el('button','btn danger','Delete');
      l.onclick=()=>{closeSheets();loadWork(r.id);}; d.onclick=()=>confirmBox('Delete this save?','This cannot be undone.','Delete',async()=>{await dbDo('readwrite',st=>st.delete(r.id));renderSaves();});
      const up=el('button','btn'+(OFFLINE?' hidden':''),'↑ Blackbook'); up.onclick=async()=>{ closeSheets(); try{ if(surfaces.some(S=>S.painted)) await saveDraft(); }catch{} await loadWork(r.id); bbUpload(r.name); };
      btns.append(l,up,d); card.append(img,info,btns); list.append(card);
    }
  }catch{ list.innerHTML=''; list.append(el('p','note','Saving isn’t available in this browser view. Add The Bench to your Home Screen or open it in Safari/Chrome directly.')); }
}
$('#saveNowBtn').onclick=async()=>{ try{ await saveWork('w'+Date.now(),'Piece · '+new Date().toLocaleString()); toast('Saved to this device'); renderSaves(); }catch{ toast('Could not save in this view'); } };

/* =====================================================================
   MODES: WALL ⇄ PAINT
   ===================================================================== */
let sceneReady=false;
function setMode(m){ state.mode=m; $('#app').classList.toggle('mode-home',m==='home'); $('#app').classList.toggle('mode-wall',m==='wall'); $('#app').classList.toggle('mode-paint',m==='paint'); closeSheets(); if(m!=='paint'){ setPicking(false); Sound.stop(); } sendStatus(); }
async function enterPaint(dioId){
  await setDiorama(dioId||state.diorama||'subway-1');
  if(!sceneReady){ syncTools(); sceneReady=true; }
  setMode('paint'); onResize(); setTimeout(()=>{ if(!iconCache.size) warmIcons(); },50);
}
// "where do you want to paint?"
function pickDiorama(){
  return new Promise(res=>{
    modal((b,close)=>{
      b.classList.add('nsBox');
      b.append(el('h3',null,'New Session'));
      let spot=state.diorama&&!String(state.diorama).startsWith('yard')?state.diorama:'subway-1', friends=false;
      const label=id=>{ const [k,v]=String(id).split(':'), d=DIORAMAS[k]; if(!d) return id; return d.variants&&v?`${d.name} · ${d.variants[v][0]}`:d.name; };
      // the spot: a dropdown that opens into the list
      const dd=el('div','nsDrop'), head=el('button','nsHead'), list=el('div','nsList');
      const headTxt=el('div'), cur=el('b'), sub=el('small'); headTxt.append(el('span','nsLbl','Spot'),cur,sub); head.append(headTxt,el('span','nsCaret','▾'));
      const sync=()=>{ const k=String(spot).split(':')[0]; cur.textContent=label(spot); sub.textContent=(DIORAMAS[k]||{}).desc||''; };
      head.onclick=()=>dd.classList.toggle('open');
      for(const [id,d] of Object.entries(DIORAMAS)){ if(d.hidden) continue;
        const row=el('button','nsItem'); const t=el('div'); t.append(el('b',null,d.name),el('small',null,d.desc)); row.append(t);
        row.onclick=()=>{ spot=d.variants?id+':'+d.def:id; sync(); dd.classList.remove('open'); };
        if(d.variants){ const cs=el('div','dioColors'); for(const [v,[nm,hex]] of Object.entries(d.variants)){ const chip=el('span','dioChip'); chip.title=nm; chip.style.background=hex;
          chip.onclick=e=>{ e.stopPropagation(); spot=id+':'+v; sync(); dd.classList.remove('open'); }; cs.append(chip); } row.append(cs); }
        list.append(row); }
      dd.append(head,list); sync();
      // who can join
      const who=el('div','nsWho'); who.append(el('span','nsLbl','Who can join'));
      const seg=el('div','nsSeg'), pv=el('button','on','Private'), fr=el('button',null,'Friends');
      const hint=el('p','note','Just you. Saves stay on this device.');
      const pick=f=>{ friends=f; pv.classList.toggle('on',!f); fr.classList.toggle('on',f);
        hint.textContent=f?'Writers you follow who follow you back can join you live (up to 4). It won’t show in the public Rooms list.':'Just you. Saves stay on this device.'; };
      pv.onclick=()=>pick(false); fr.onclick=()=>pick(true); seg.append(pv,fr); who.append(seg,hint);
      const r=el('div','row'); r.style.justifyContent='flex-end'; r.style.marginTop='16px';
      const c=el('button','btn','Cancel'); c.onclick=()=>{ close(); res(null); };
      const go=el('button','btn primary','Start'); go.onclick=()=>{ close(); res({id:spot,friends}); };
      r.append(c,go); b.append(dd,who,r);
    },{narrow:true,dismiss:false});
  });
}
function showWall(){ if(Room.active()) Room.leave(); setMode('wall'); loadWall(); }
function updateBanner(){
  const b=$('#parentBanner'); b.innerHTML='';
  if(!state.parent){ b.classList.add('hidden'); return; }
  b.classList.remove('hidden'); b.append('Painting over ',el('b',null,state.parent.credits.join(' → ')));
}
async function newPiece(){
  if(Room.active()) Room.leave();
  let draft=null; try{ draft=await dbDo('readonly',st=>st.get('draft')); }catch{}
  if(draft){ await enterPaint(draft.dio||'subway-1'); await loadLayers(async k=>draft.layers[k]); state.parent=draft.parent||null; updateBanner(); toast('Picked up your draft'); return; }
  const pick=await pickDiorama(); if(!pick) return;
  if(pick.friends) return startFriendsSession(pick.id);
  await enterPaint(pick.id); state.parent=null; updateBanner(); clearSurfaces(); resetView();
}
async function freshPiece(){
  if(Room.active()) Room.leave();
  // keep what's on the wall as a normal save, then start clean on the spot you pick
  if(state.mode==='paint'&&surfaces.some(S=>S.painted)){ try{ await saveWork('w'+Date.now(),'Piece · '+new Date().toLocaleString()); toast('Your last piece is in Saved Work'); }catch{} }
  try{ await dbDo('readwrite',st=>st.delete('draft')); }catch{}
  const pick=await pickDiorama(); if(!pick) return;
  if(pick.friends) return startFriendsSession(pick.id);
  await enterPaint(pick.id); clearSurfaces(); state.parent=null; updateBanner(); resetView();
}
{ const b=$('#newPieceBtn'); if(b) b.onclick=()=>newPiece(); }
$('#refreshBtn').onclick=()=>loadWall();

/* =====================================================================
   GALLERY WALL
   ===================================================================== */
const fileUrl=(id,name)=>`/api/file/p/${id}/${name}`;
async function loadWall(){
  try{
    const d=await api('/api/wall'); state.wall=d.pieces; state.wallSize=d.size;
    $('#wallCount').textContent=`${d.pieces.length} / ${d.size}`;
    { const m=$('#wallMeter'); if(m) m.style.width=Math.min(100,d.pieces.length/Math.max(1,d.size)*100)+'%'; }
    renderWall(); loadWotd();
  }catch(e){ toast('Couldn’t load the wall — '+e.message); }
}
let wallFilter='all';
function renderWall(){
  const all=state.wall||[], f=state.following||new Set();
  const list=wallFilter==='following'?all.filter(p=>p.credits.some(t=>f.has(String(t).toLowerCase()))):all;
  const grid=$('#wallGrid'); grid.innerHTML='';
  const empty=$('#wallEmpty'); empty.classList.toggle('hidden',list.length>0);
  empty.textContent=wallFilter==='following'?(f.size?'Nobody you follow is on the wall right now.':'You’re not following anyone yet. Tap a writer’s tag to open their profile and follow them.'):'The wall is clean. Be the first to hit it — open the menu and tap New Piece.';
  for(const p of list){
    const card=el('button','piece'), img=document.createElement('img'); img.loading='lazy'; img.alt=''; img.src=fileUrl(p.id,'thumb.jpg');
    const cr=el('div','cr'); cr.append(creditsLine(p.credits));
    card.append(img,cr,el('div','when',ago(p.created))); if(p.props) card.append(el('div','propsTag',`▲ ${p.props}`)); card.onclick=()=>openPiece(p); grid.append(card);
  }
}
document.querySelectorAll('#wallTabs .wt').forEach(b=>b.onclick=()=>{ wallFilter=b.dataset.f; document.querySelectorAll('#wallTabs .wt').forEach(x=>x.classList.toggle('on',x===b)); renderWall(); });
function openPiece(p){
  modal((b,close)=>{
    const h=el('div','credits'); p.credits.forEach((t,i)=>{ if(i) h.append(el('span','arrow','→')); h.append(tagEl(t)); });
    const img=document.createElement('img'); img.className='big'; img.src=fileUrl(p.id,'full.jpg'); img.alt='';
    const meta=el('p','note',`${p.credits.length} writer${p.credits.length>1?'s':''} · posted ${ago(p.created)}`);
    const row=el('div','row'); row.style.marginTop='12px';
    const paint=el('button','btn primary','Paint on it'), jpg=el('button','btn','Save as JPG'), png=el('button','btn','Save as PNG'), x=el('button','btn','Close');
    paint.onclick=async()=>{ close(); await paintOn(p); };
    jpg.onclick=async()=>{ const r=await fetch(fileUrl(p.id,'full.jpg')); downloadBlob(await r.blob(),`the-bench-${p.id.slice(0,8)}.jpg`); };
    png.onclick=async()=>{ const r=await fetch(fileUrl(p.id,'graffiti.png')); downloadBlob(await r.blob(),`the-bench-${p.id.slice(0,8)}.png`); };
    const rp=el('button','btn ghost','Report'); rp.onclick=()=>openReport('piece',p.id,'this piece');
    x.onclick=close; row.append(propsBtn(p),paint,jpg,png,rp,x);
    if(state.me&&state.me.role==='admin'){ const rm=el('button','btn danger','Remove (admin)'); rm.onclick=()=>confirmBox('Remove this piece?','It is deleted from the wall for everyone.','Remove',async()=>{ try{ await api('/api/admin/remove',{json:{id:p.id}}); close(); toast('Removed'); loadWall(); }catch(e){ toast(e.message); } }); row.append(rm); }
    b.append(h,img,meta,row);
  });
}
async function paintOn(p){
  toast('Loading piece…',4000); await enterPaint(p.diorama||'subway-1');
  try{
    await loadLayers(async k=> p.layers.includes(k) ? (await fetch(fileUrl(p.id,`layer_${k}.png`))).blob() : null);
    state.parent={id:p.id,credits:p.credits}; updateBanner(); resetView(); scheduleDraft(); toast('Go over it — your version takes a new slot');
  }catch{ toast('Couldn’t load that piece'); showWall(); }
}

/* ----- posting ----- */
/* ----- Post: a camera viewfinder comes up, you frame the shot, snap it, then post ----- */
let camShot=null;
function frameRect(){ const W=APP.w,H=APP.h, mT=Math.max(64,H*.09), mB=Math.max(132,H*.17), m=Math.max(mT,mB);
  let fw=Math.min(W-28,(H-2*m)*1.6); fw=Math.max(200,fw); const fh=fw/1.6; return {x:(W-fw)/2,y:(H-fh)/2,w:fw,h:fh}; }
function postFlow(){
  if(!surfaces.some(S=>S.painted)){ toast('Paint something first'); return; }
  if(stroke) endStroke(); closeSheets(); if(tiltMode) setTiltMode(false);
  const next=[...(state.parent?state.parent.credits:[])]; if(next[next.length-1]!==state.me.tag) next.push(state.me.tag);
  const saved={...CAM};
  const ov=el('div','camOv'), frame=el('div','camFrame'), grid=el('div','camGrid'), shot=document.createElement('img'); shot.className='camShot'; shot.alt='';
  for(const k of ['tl','tr','bl','br']) frame.append(el('i','camCorner '+k));
  const rec=el('div','camRec'); rec.append(el('span','camDot'),document.createTextNode('1600×1000'));
  const top=el('div','camTop'), cr=el('div','credits'); next.forEach((t,i)=>{ if(i) cr.append(el('span','arrow','→')); cr.append(tagEl(t)); }); top.append(cr);
  frame.append(grid,shot,rec);
  const bar=el('div','camBar');
  const cancel=el('button','camSide','Cancel'), shutter=el('button','camShutter'), reset=el('button','camSide','Reset view');
  shutter.setAttribute('aria-label','Take the picture');
  const retake=el('button','camSide hidden','Retake'), post=el('button','btn primary camPost hidden','Post it');
  bar.append(cancel,retake,shutter,post,reset);
  const hint=el('div','camHint',matchMedia('(pointer:coarse)').matches?'Drag to move · pinch to zoom':'Drag to move · scroll to zoom');
  ov.append(top,frame,hint,bar); document.body.append(ov); document.body.classList.add('camMode');
  const place=()=>{ const r=frameRect(); Object.assign(frame.style,{left:r.x+'px',top:r.y+'px',width:r.w+'px',height:r.h+'px'});
    top.style.top=Math.max(10,r.y-48)+'px'; hint.style.top=(r.y+r.h+10)+'px'; };
  // start (and "Reset view") with the whole spot framed inside the viewfinder, on any screen shape
  const fitShot=()=>{ const r=frameRect(), asp=camera.aspect; camera.aspect=1.6; resetView(); camera.aspect=asp; camera.updateProjectionMatrix();
    const z=CAM.z*APP.h/r.h; CAM.maxZ=Math.max(CAM.maxZ,z); CAM.z=z; clampCam(); needRender=true; };
  place(); addEventListener('resize',place); fitShot();
  camShot={taken:null};
  const close=()=>{ removeEventListener('resize',place); ov.remove(); document.body.classList.remove('camMode'); if(camShot&&camShot.url) URL.revokeObjectURL(camShot.url); camShot=null; Object.assign(CAM,saved); clampCam(); needRender=true; };
  const keyEsc=e=>{ if(e.key==='Escape'&&camShot){ close(); removeEventListener('keydown',keyEsc); } }; addEventListener('keydown',keyEsc);
  cancel.onclick=()=>{ removeEventListener('keydown',keyEsc); close(); };
  reset.onclick=()=>fitShot();
  const showTaken=on=>{ shot.classList.toggle('on',on); [shutter,reset].forEach(b=>b.classList.toggle('hidden',on)); [retake,post].forEach(b=>b.classList.toggle('hidden',!on)); hint.classList.toggle('hidden',on); };
  shutter.onclick=async()=>{ shutter.disabled=true;
    try{ const r=frameRect(); camShot.taken=await renderShot(r.h/APP.h);
      camShot.url=URL.createObjectURL(camShot.taken.full); shot.src=camShot.url;
      ov.classList.remove('flash'); void ov.offsetWidth; ov.classList.add('flash'); showTaken(true); }
    catch{ toast('Couldn’t take the picture'); } shutter.disabled=false; };
  retake.onclick=()=>{ camShot.taken=null; if(camShot.url){ URL.revokeObjectURL(camShot.url); camShot.url=null; } shot.removeAttribute('src'); showTaken(false); };
  post.onclick=async()=>{ post.disabled=true; post.textContent='Posting…';
    try{ await doPost(camShot.taken); removeEventListener('keydown',keyEsc); close(); showWall(); }
    catch(e){ post.disabled=false; post.textContent='Post it'; toast(e.message,3500); } };
}
// the photo: exactly what's inside the viewfinder, always 1600×1000
async function renderShot(hFrac){
  const fov=CAM.fov; renderer.setPixelRatio(1); renderer.setSize(1600,1000,false);
  camera.fov=2*Math.atan(Math.tan(fov*Math.PI/360)*hFrac)*180/Math.PI; camera.aspect=1.6; camera.updateProjectionMatrix();
  let full,png; try{ full=await renderBlob('jpg',.88); png=await renderBlob('png'); }
  finally{ camera.fov=fov; renderer.setPixelRatio(Math.min(devicePixelRatio,Q.dpr)); onResize(); }
  return {full,png};
}
// every post / Blackbook page is rendered the same size and framing, whatever device it came from
async function renderFixed(withPng=true){
  const saved={...CAM}; renderer.setPixelRatio(1); renderer.setSize(1600,1000,false); camera.aspect=1.6; camera.updateProjectionMatrix(); resetView();
  let full,png; try{ full=await renderBlob('jpg',.88); if(withPng) png=await renderBlob('png'); }
  finally{ renderer.setPixelRatio(Math.min(devicePixelRatio,Q.dpr)); onResize(); Object.assign(CAM,saved); clampCam(); }
  return {full,png};
}
async function doPost(shot){
  const {full,png}=shot||await renderFixed(true);
  const thumb=await thumbFrom(full,480);
  const fd=new FormData(); fd.append('diorama',state.diorama||'subway-1'); if(state.parent) fd.append('parent',state.parent.id);
  fd.append('full',full,'full.jpg'); fd.append('png',png,'graffiti.png'); fd.append('thumb',thumb,'thumb.jpg'); if(Room.active()) fd.append('room',Room.id());
  for(const S of surfaces) if(S.painted) fd.append('layer_'+S.key,await toBlob(paint.readCanvas(S)),S.key+'.png');
  await api('/api/wall',{method:'POST',body:fd});
  if(Room.active()){ toast('Posted to the wall 🔥 — everyone who painted is credited'); return; }
  try{ await dbDo('readwrite',st=>st.delete('draft')); }catch{}
  state.parent=null; clearSurfaces(); toast('Posted to the wall 🔥');
}

/* =====================================================================
   MENU
   ===================================================================== */
const side=$('#side'), scrim=$('#scrim');
const openSide=o=>{side.classList.toggle('open',o);scrim.classList.toggle('hidden',!o);};
$('#menuBtn').onclick=()=>openSide(!side.classList.contains('open'));
scrim.onclick=()=>openSide(false);
side.querySelectorAll('[data-nav]').forEach(b=>b.onclick=()=>{ openSide(false); navTo(b.dataset.nav,b); });
async function navTo(n,b){
  if(n==='soon') toast(b.firstChild.textContent.trim()+' comes in a later build');
  if(n==='home'){ showHome(); return; }
  if(n==='wall') showWall();
  if(n==='new'){ if(state.mode==='paint'&&surfaces.some(S=>S.painted)) confirmBox('Start a new piece?','Your current piece is kept in Saved Work as a draft.','New piece',freshPiece); else freshPiece(); }
  if(n==='rooms'){ openRooms(); return; }
  if(n==='crew'){ openCrew(); return; }
  if(n==='stats'){ openStats(); return; }
  if(n==='blackbook'){ if(state.me) openProfile(state.me.tag); return; }
  if(n==='saves'){ if(state.mode!=='paint') enterPaint(); renderSaves(); toggleSheet('#savesSheet',$('#saveBtn')); }
  if(n==='settings'){ if(state.mode==='wall') enterPaint(); toggleSheet('#setSheet'); }
  if(n==='logout'){ try{ await api('/api/logout',{method:'POST'}); }catch{} setToken(''); location.reload(); }
}

/* =====================================================================
   CHAT + ONLINE COUNT (WebSocket)
   ===================================================================== */
let ws=null, wsTry=0, unread=0, chatOpen=false, kickedReason='';
function setChatOpen(o){ chatOpen=o; $('#chat').classList.toggle('hidden',!o); $('#chatOpen').classList.toggle('hidden',o); if(o){unread=0;$('#chatUnread').classList.add('hidden'); const l=$('#chatLog'); l.scrollTop=l.scrollHeight;} }
$('#chatMin').onclick=()=>setChatOpen(false); $('#chatOpen').onclick=()=>setChatOpen(true);
function chatLine(m){
  if(!m.sys&&m.tag&&isMuted(m.tag)) return;              // you muted this writer
  const log=$('#chatLog'), d=el('div','m'+(m.sys?' sys':''));
  if(m.sys) d.textContent=m.text; else { if(m.crew){ const c=el('span','chatCrew link',`[${m.crew}]`); c.dataset.crew=m.crew; d.append(c); } { const b=el('b','role-'+(m.role||'player')+' link',m.tag); b.dataset.tag=m.tag; d.append(b); } d.append(m.text); }
  const stick=log.scrollTop+log.clientHeight>=log.scrollHeight-20; log.append(d); while(log.children.length>150) log.firstChild.remove(); if(stick) log.scrollTop=log.scrollHeight;
  if(!chatOpen&&!m.sys&&!m.old){ unread++; const u=$('#chatUnread'); u.textContent=unread; u.classList.remove('hidden'); }
}
function setServerPill(count){ hmServer(count);
  const s=$('#server'), t=$('#serverText'); const test=/test/i.test(state.server);
  s.classList.toggle('test',test); s.classList.toggle('live',!test&&count!=null);
  t.textContent=count==null?'Reconnecting…':`${state.server||'Live Server'} · ${count} online`;
}
function connectLobby(){
  if(OFFLINE) return;
  const url=(location.protocol==='https:'?'wss://':'ws://')+location.host+'/api/lobby'+(authToken?'?token='+encodeURIComponent(authToken):'');
  try{ ws=new WebSocket(url); }catch{ return retryLobby(); }
  ws.onopen=()=>{ wsTry=0; lastStatus=''; sendStatus(); if(watching) wsSend({type:'watch',tag:watching.tag}); };
  ws.onmessage=e=>{ let m; try{m=JSON.parse(e.data);}catch{return;}
    if(m.type==='hello'&&m.version) checkVersion(m.version);
    if(m.type==='hello'){ $('#chatLog').innerHTML=''; m.history.forEach(h=>chatLine({...h,old:true})); chatLine({sys:true,text:'Connected. Be cool.'}); }
    if(m.type==='count') setServerPill(m.n);
    if((m.type==='count'||m.type==='hello')&&m.live) setLive(m.live);
    if((m.type==='rooms'||m.type==='hello')&&m.rooms) setRooms(m.rooms);
    if(m.type==='crewInvite'){ toast(`${m.by} invited you to ${m.name} [${m.tag}] — open Crew to answer`,4500); refreshCrew(); }
    if(m.type==='crewChanged') refreshCrew();
    if(m.type==='xp') onXP(m);
    if(m.type==='friendSession') toast(`${m.host} started a session on ${dioName(m.spot)} — join from Home or Rooms`,5000);
    if(m.type==='watchers') setWatchers(m.n);
    if(m.type==='frame') onFrame(m);
    if(m.type==='liveEnd') onLiveEnd(m.tag);
    if(m.type==='wotd') setWotd(m);
    if(m.type==='chat') chatLine(m);
    if(m.type==='slow') toast('Slow mode — wait a sec between messages');
    if(m.type==='announce') setAnnouncement(m.text);
    if(m.type==='kicked') kickedReason=m.reason;
  };
  ws.onclose=e=>{
    setServerPill(null); setWatchers(0);
    if(e.code>=4001&&e.code<=4004){ kicked(kickedReason||'You were disconnected by an admin.'); return; }
    retryLobby();
  };
}
function retryLobby(){ wsTry++; setTimeout(connectLobby,Math.min(15000,1000*2**Math.min(wsTry,4))); }
$('#chatForm').onsubmit=e=>{ e.preventDefault(); const i=$('#chatInput'), t=i.value.trim(); if(!t) return; if(!ws||ws.readyState!==1){toast('Chat is reconnecting…');return;} ws.send(JSON.stringify({type:'chat',text:t})); i.value=''; };

function setAnnouncement(text){
  const a=$('#announce'); a.textContent=text?'📣 '+text:''; a.classList.toggle('hidden',!text);
  const t=$('#titleAnnounce'); t.textContent=text?'📣 '+text:''; t.classList.toggle('hidden',!text);
}
function kicked(reason){
  modal((b)=>{ b.append(el('h3',null,'Disconnected'),el('p','note',reason)); const r=el('button','btn primary','Back to title'); r.style.marginTop='14px'; r.onclick=()=>location.reload(); b.append(r); },{narrow:true,dismiss:false});
}

/* =====================================================================
   START: title → connect → login / auto-login → (tester picker) → wall
   ===================================================================== */
const titleMsg=$('#titleMsg');
api('/api/health').then(h=>{ setAnnouncement(h.announcement); if(h.maintenance){ titleMsg.textContent='🚧 The Bench is under maintenance — back soon.'; titleMsg.classList.remove('hidden'); } }).catch(()=>{});
function titleError(msg){ titleMsg.textContent=msg; titleMsg.classList.remove('hidden'); $('#playBtn').disabled=false; $('#playBtn').textContent='RETRY'; }
$('#playBtn').onclick=async()=>{
  const b=$('#playBtn'); b.disabled=true; b.textContent='…'; titleMsg.classList.add('hidden');
  if(OFFLINE){ state.server='Offline'; state.me={tag:'Writer',role:'player'}; return enterApp(); }
  let health;
  try{ health=await api('/api/health'); }catch{ return titleError('Can’t connect to The Bench. Check your connection and try again.'); }
  state.server=health.server; setAnnouncement(health.announcement);
  try{ const me=await api('/api/me'); return afterLogin(me.user); }
  catch(e){
    if(e.status===401) setToken('');
    if(e.status===503) return titleError('🚧 '+e.message);
    if(e.status!==401) return titleError('Can’t connect to The Bench. Try again in a moment.');
  }
  if(health.maintenance){ titleError('🚧 The Bench is under maintenance — back soon. (Admins can still log in.)'); $('#playBtn').textContent='PLAY'; b.disabled=false; authBox(health.testOnly); return; }
  b.disabled=false; b.textContent='PLAY'; authBox(health.testOnly);
};
function authBox(testOnly){
  let tab='login';
  modal((b,close)=>{
    const draw=()=>{
      b.innerHTML='';
      b.append(el('h3',null,tab==='login'?'Log in':'Create your account'));
      if(testOnly) b.append(el('p','note','Test server — tester accounts only. New accounts need an admin to approve them.'));
      { const tabs=el('div','authTabs'), a=el('button','tab'+(tab==='login'?' on':''),'Log in'), c=el('button','tab'+(tab==='signup'?' on':''),'Create account');
        a.onclick=()=>{tab='login';draw();}; c.onclick=()=>{tab='signup';draw();}; tabs.append(a,c); b.append(tabs); }
      const f=document.createElement('form'); const field=(label,name,type,ph)=>{const w=el('label','field',label), i=document.createElement('input'); i.name=name; i.type=type; i.placeholder=ph||''; i.required=true; i.autocomplete=name==='password'?(tab==='login'?'current-password':'new-password'):name; w.append(i); f.append(w); return i;};
      if(tab==='login'){ field('Tag or email','login','text'); field('Password','password','password'); }
      else { field('Tag name (your username)','tag','text','3–15 letters, numbers or _'); field('Email','email','email'); field('Password','password','password','at least 8 characters'); }
      const err=el('div','err'), go=el('button','btn primary',tab==='login'?'Log in':'Create account'); go.style.width='100%'; go.style.marginTop='6px';
      f.append(err,go); b.append(f);
      f.onsubmit=async e=>{ e.preventDefault(); go.disabled=true; err.textContent='';
        const data=Object.fromEntries(new FormData(f));
        try{ const r=await api(tab==='login'?'/api/login':'/api/signup',{json:data}); setToken(r.token); close(); afterLogin(r.user); }
        catch(x){ err.textContent=x.message; go.disabled=false; } };
      setTimeout(()=>f.querySelector('input')?.focus(),50);
    };
    draw();
  },{narrow:true});
}
function afterLogin(user){
  state.me=user; $('#adminGroup')&&$('#adminGroup').classList.toggle('hidden',user.role!=='admin');
  api('/api/me').then(d=>{ state.following=new Set((d.following||[]).map(t=>t.toLowerCase())); if(wallFilter==='following') renderWall(); setCrew(d); }).catch(()=>{});
  if(user.testUrl&&!/test/i.test(state.server)){
    modal((b,close)=>{
      b.append(el('h3',null,'Choose a server'), el('p','note',`Hey ${user.tag} — you’re a ${user.role}, so you can join the test server.`));
      const pick=el('div','serverPick'), live=el('button',null,'Live Server'), test=el('button',null,'Test Server');
      live.append(el('small',null,'Where everyone plays')); test.append(el('small',null,'Unfinished features — expect bugs. Log in again there with your tester account.'));
      live.onclick=()=>{close();enterApp();}; test.onclick=()=>{location.href=user.testUrl;};
      pick.append(live,test); b.append(pick);
    },{narrow:true,dismiss:false});
  } else enterApp();
}
function enterApp(){
  $('#title').classList.add('hidden'); $('#app').classList.remove('hidden');
  const me=$('#meTag'); me.innerHTML=''; me.append('Signed in as ',el('b','role-'+state.me.role,state.me.tag), state.me.role!=='player'?` · ${state.me.role}`:'');
  setServerPill(null); setChatOpen(chatOpen); connectLobby(); showHome();
  let back=null; try{ back=JSON.parse(sessionStorage.getItem('bench.room')||'null'); }catch{}
  if(back&&back.id) Room.resume(back);
  else try{ if(sessionStorage.getItem('bench.resume')){ sessionStorage.removeItem('bench.resume'); newPiece(); } }catch{}
  requestAnimationFrame(loop);
}


/* =====================================================================
   UPDATES — when a new version is deployed, offer a one-tap refresh
   ===================================================================== */
const MY_VERSION=document.querySelector('meta[name=bench-version]')?.content||'';
let updateShownFor=null, updateLaterFor=null;
const vnum=v=>String(v).split('.').map(n=>parseInt(n)||0).reduce((a,n)=>a*1000+n,0);
function checkVersion(v){
  if(!v||!MY_VERSION||vnum(v)<=vnum(MY_VERSION)) return;
  if(updateShownFor===v||updateLaterFor===v) return;
  updateShownFor=v; $('#updVer').textContent=`v${MY_VERSION} → v${v}`; $('#updateBar').classList.remove('hidden');
}
async function pollVersion(){ if(OFFLINE) return; try{ const r=await fetch('/api/health?t='+Date.now(),{cache:'no-store'}); const h=await r.json(); checkVersion(h.version); if(h.wotd) setWotd(h.wotd); }catch{} }
setInterval(pollVersion,120000); setTimeout(pollVersion,5000);   // also check soon after opening, in case the browser served an old cached copy
document.addEventListener('visibilitychange',()=>{ if(!document.hidden) pollVersion(); });
addEventListener('focus',pollVersion);
$('#updLater').onclick=()=>{ updateLaterFor=updateShownFor; $('#updateBar').classList.add('hidden'); setTimeout(()=>{ updateLaterFor=null; updateShownFor=null; pollVersion(); },10*60000); };
$('#updNow').onclick=async()=>{
  const b=$('#updNow'); b.disabled=true; b.textContent='Updating…';
  // keep whatever is on the wall: save it as the autosaved draft first
  try{ if(typeof stroke!=='undefined'&&stroke) endStroke(); if(state.mode==='paint'&&surfaces.some(S=>S.painted)){ await saveDraft(); sessionStorage.setItem('bench.resume','1'); } }catch{}
  const u=new URL(location.href); u.searchParams.set('u',Date.now()); location.replace(u.toString());
};
// clean the ?u= marker off the address after an update reload
if(new URL(location.href).searchParams.has('u')){ const u=new URL(location.href); u.searchParams.delete('u'); history.replaceState(null,'',u.pathname+u.search+u.hash); setTimeout(()=>toast(`Updated to v${MY_VERSION}`),1200); }


/* =====================================================================
   BLACKBOOK — every writer's own collection: view & share, never painted over
   ===================================================================== */
const bbUrl=(id,name)=>`/api/file/b/${id}/${name}`;
const shareLink=(tag,id)=>`${location.origin}/#bb=${encodeURIComponent(tag)}${id?'&p='+id:''}`;
async function shareIt(url,text){
  if(IN_APP&&window.BenchApp.share){ try{ window.BenchApp.share('','',text?`${text}\n${url}`:url); return; }catch{} }
  try{ if(navigator.share){ await navigator.share({title:'The Bench',text,url}); return; } }catch(e){ if(e&&e.name==='AbortError') return; }
  try{ await navigator.clipboard.writeText(url); toast('Link copied'); }catch{ prompt('Copy this link',url); }
}
async function bbUpload(defTitle=''){
  if(!surfaces.some(S=>S.painted)){ toast('Paint something first'); return; }
  await enterPaint(state.diorama); toast('Getting it ready…',2500);
  let full; try{ ({full}=await renderFixed(false)); }catch{ toast('Couldn’t render this piece'); return; }
  const preview=URL.createObjectURL(full);
  modal((b,close)=>{
    b.append(el('h3',null,'Upload to your Blackbook'));
    const img=document.createElement('img'); img.className='big'; img.src=preview; img.alt='';
    const f=el('label','field'); f.append('Title'); const inp=document.createElement('input'); inp.maxLength=60; inp.placeholder='Untitled'; inp.value=/^Piece · |^Autosaved/.test(defTitle)?'':defTitle; f.append(inp);
    const note=el('p','note','It goes on your profile for anyone to see and share. Nobody can paint over Blackbook pieces.');
    const err=el('div','err'), row=el('div','row'); row.style.justifyContent='flex-end'; row.style.marginTop='10px';
    const c=el('button','btn','Cancel'), go=el('button','btn primary','Upload');
    c.onclick=()=>{ URL.revokeObjectURL(preview); close(); };
    go.onclick=async()=>{ go.disabled=true; go.textContent='Uploading…'; err.textContent='';
      try{ const fd=new FormData(); fd.append('title',inp.value.trim()); fd.append('full',full,'full.jpg'); fd.append('thumb',await thumbFrom(full,480),'thumb.jpg');
        await api('/api/blackbook',{method:'POST',body:fd}); URL.revokeObjectURL(preview); close(); toast('Added to your Blackbook');
        openBlackbook(state.me.tag);
      }catch(e){ err.textContent=e.message; go.disabled=false; go.textContent='Upload'; } };
    row.append(c,go); b.append(img,f,note,err,row); setTimeout(()=>inp.focus(),50);
  });
}
$('#bbNowBtn').onclick=()=>{ closeSheets(); bbUpload(); };

function openBlackbook(tag,openId){ return openProfile(tag,{tab:'bb',openId}); }
function viewBlackbookPiece(d,p,{mine,admin,onDelete}){
  modal((b,close)=>{
    const h=el('h3',null,p.title), by=el('div','credits'); by.append('by ',tagEl(d.tag),el('span','arrow',' · '+ago(p.created)));
    const img=document.createElement('img'); img.className='big'; img.src=bbUrl(p.id,'full.jpg'); img.alt='';
    const row=el('div','row'); row.style.marginTop='12px';
    const sh=el('button','btn primary','Share'), jpg=el('button','btn','Save as JPG'), x=el('button','btn','Close');
    sh.onclick=()=>shareIt(shareLink(d.tag,p.id),`“${p.title}” by ${d.tag} on The Bench`);
    jpg.onclick=async()=>{ const r=await fetch(bbUrl(p.id,'full.jpg')); downloadBlob(await r.blob(),`${d.tag}-${p.title.replace(/[^\w-]+/g,'_')}.jpg`); };
    x.onclick=close; row.append(sh,jpg,x);
    if(mine||admin){ const del=el('button','btn danger',mine?'Delete':'Delete (admin)');
      del.onclick=()=>confirmBox('Delete from Blackbook?','It is removed from the profile for good.','Delete',async()=>{ try{ await api('/api/blackbook?id='+p.id,{method:'DELETE'}); close(); toast('Deleted'); onDelete&&onDelete(); }catch(e){ toast(e.message); } });
      row.append(del); }
    b.append(h,by,img,row,el('p','note','Blackbook pieces are view-only — they can’t be painted over.'));
  });
}
// tap any writer's tag (wall, chat, credits) to open their Blackbook
document.addEventListener('click',e=>{ const t=e.target.closest&&e.target.closest('.link[data-tag]'); if(!t) return; e.stopPropagation(); e.preventDefault(); openProfile(t.dataset.tag); },true);
// shared links: thebench.mbrew.studio/#bb=TAG(&p=ID) open straight away, no login needed to look
(function(){ const m=location.hash.match(/^#bb=([^&]+)(?:&p=([0-9a-f-]{36}))?/); if(!m) return;
  history.replaceState(null,'',location.pathname+location.search); setTimeout(()=>openBlackbook(decodeURIComponent(m[1]),m[2]),400); })();




/* =====================================================================
   ERROR REPORTING — problems on players' devices show up in the server panel
   ===================================================================== */
window.__benchUp=true;   // from here on the app reports its own errors
const ErrReport=(()=>{
  const seen=new Set(); let sent=0;
  const version=()=>(document.querySelector('meta[name=bench-version]')||{}).content||'';
  function send(msg,stack,where){
    msg=String(msg||'').slice(0,300); if(!msg||sent>=15) return;
    if(/ResizeObserver loop|Script error\.?$|chrome-extension|moz-extension|safari-extension/i.test(msg+' '+where)) return;
    const k=msg+'|'+where; if(seen.has(k)) return; seen.add(k); sent++;
    const device=`${navigator.userAgent} · ${screen.width}×${screen.height}@${devicePixelRatio} · quality ${qualityKey()}${paint&&!paint.floatOK?' · 8-bit paint':''}`;
    if(OFFLINE) return;
    try{ fetch('/api/client-error',{method:'POST',keepalive:true,headers:{'content-type':'application/json'},
      body:JSON.stringify({msg,stack:String(stack||'').slice(0,1500),where,version:version(),device,tag:state.me?state.me.tag:''})}).catch(()=>{}); }catch{}
  }
  addEventListener('error',e=>{ if(e.filename&&!e.filename.startsWith(location.origin)) return; send(e.message,e.error&&e.error.stack,`${(e.filename||'').replace(location.origin,'')}:${e.lineno}:${e.colno}`); });
  addEventListener('unhandledrejection',e=>{ const r=e.reason; if(r&&r.name==='AbortError') return; send('Unhandled: '+(r&&r.message||r),r&&r.stack,'promise'); });
  return {send};
})();
// if the graphics chip resets (rare, low memory), say so instead of showing a frozen wall
function watchContext(){ if(!view||view._watched) return; view._watched=true;
  view.addEventListener('webglcontextlost',e=>{ e.preventDefault(); ErrReport.send('WebGL context lost','', 'gpu'); toast('The graphics chip reset — reloading…',5000); try{ if(!Room.active()) saveDraft&&saveDraft(); }catch{} setTimeout(()=>location.reload(),1800); }); }

/* =====================================================================
   QUALITY (Settings → Quality)
   ===================================================================== */
async function applyQuality(pref){
  if(Room.active()&&renderer){ toast('Leave the room to change quality'); syncQualityUI(); return; }
  qualityPref=pref; savePrefs();
  const next=QUALITY[qualityKey()]; if(next===Q){ syncQualityUI(); return; }
  Q=next; syncQualityUI();
  if(!renderer){ PX=Q.px; return; }
  renderer.setPixelRatio(Math.min(devicePixelRatio,Q.dpr)); onResize(); paint.fx=Q.fx; paint.poolMax=Q.undoTiles;
  // repaint the current spot at the new detail, keeping the paint
  if(curDio&&surfaces.length){
    toast('Changing quality…',2500);
    const keep={}; for(const S of surfaces) if(S.painted) keep[S.key]=paint.readCanvas(S);
    const rec=Rec.export(), cam={...CAM};
    PX=Q.px; await setDiorama(curDio,true);
    for(const S of surfaces) if(keep[S.key]) paint.load(S,keep[S.key]);
    Rec.load(rec); Object.assign(CAM,cam); clampCam(); needRender=true; toast(`Quality: ${Q.label}`);
  } else PX=Q.px;
}
function syncQualityUI(){ const sel=$('#optQuality'); if(!sel) return; sel.value=qualityPref; const n=$('#optQualityNow'); if(n) n.textContent=qualityPref==='auto'?`Auto picked ${QUALITY[autoQuality()].label} for this device.`:'Lower it if painting stutters or the app reloads.'; }
$('#optQuality').onchange=e=>applyQuality(e.target.value); syncQualityUI();

/* =====================================================================
   STROKE RECORDING — every stroke as data (cap, colour, pressure, distance, path, timing).
   This is what rooms will send between players; saves keep it too.
   Format per stroke: {id, t, cap:{…physics}, color, metal, nozzle, dist, size, pmode, drips, kind,
     s:[ [dtMs, surfaceKey, x‰‰, y‰‰, pressure%, tilt%, azimuth*100], … ]}   x,y are 0..10000 across the surface
   ===================================================================== */
const Rec=(()=>{
  let strokes=[], cur=null, lastChunk=0; const listeners=new Set();
  const uid=()=>Math.random().toString(36).slice(2,10)+Date.now().toString(36).slice(-4);
  const emit=m=>{ for(const f of listeners){ try{ f(m); }catch{} } };
  function begin(st){
    if(st.id===0) return;          // Cap Lab test strokes aren't part of the piece
    const c=st.cap, phys={}; for(const [k] of CAP_KEYS) phys[k]=c[k];
    cur={id:uid(), t:Date.now(), cap:{id:c.id,...phys}, color:state.color, metal:st.metal, nozzle:+state.nozzle.toFixed(3), dist:+state.distance.toFixed(3),
      size:+sizeMul(c).toFixed(3), pmode:state.pressureOn?'can':'off', drips:!!state.drips, kind:st.kind, s:[], sent:0, live:true};
    st.recId=cur.id; lastChunk=performance.now(); emit({type:'begin', stroke:head(cur)});
  }
  const head=c=>({id:c.id,t:c.t,cap:c.cap,color:c.color,metal:c.metal,nozzle:c.nozzle,dist:c.dist,size:c.size,pmode:c.pmode,drips:c.drips,kind:c.kind});
  function sample(st,S,px,py,dt){
    if(!cur||st.recId!==cur.id) return;
    const pen=st.kind==='pen'&&state.pressureOn, tl=st.tilt;
    cur.s.push([Math.round(dt*1000), S.key, Math.round(px/S.cw*10000), Math.round(py/S.ch*10000), pen?Math.round((st.pressure||.5)*100):-1, tl?Math.round(tl.t*100):0, tl?Math.round(tl.az*100):0]);
    const now=performance.now(); if(now-lastChunk>100) flushChunk(false);
  }
  function flushChunk(final){ if(!cur) return; const part=cur.s.slice(cur.sent); cur.sent=cur.s.length; lastChunk=performance.now(); if(part.length||final) emit({type:'chunk', id:cur.id, s:part, final}); }
  function end(st){ if(!cur||st.recId!==cur.id) return null; flushChunk(true); const r={...head(cur), s:cur.s}; strokes.push(r); cur=null; return r; }
  function cancel(st){ if(cur&&st.recId===cur.id){ emit({type:'cancel', id:cur.id}); cur=null; } }
  function buff(){ const r={id:uid(), t:Date.now(), buff:true}; strokes.push(r); emit({type:'buff', id:r.id}); return r; }
  const undone=list=>{ for(const r of list||[]){ r.undone=true; emit({type:'undo', id:r.id}); } };
  const redone=list=>{ for(const r of list||[]){ r.undone=false; emit({type:'redo', id:r.id}); } };
  return {
    begin, sample, end, cancel, buff, undone, redone,
    reset(){ strokes=[]; cur=null; },
    export(){ return strokes.filter(r=>!r.undone).map(r=>({...r})); },
    load(list){ strokes=Array.isArray(list)?list.map(r=>({...r})):[]; },
    get strokes(){ return strokes; },
    on(f){ listeners.add(f); return ()=>listeners.delete(f); },
  };
})();
// A recorded stroke → paint. strokeCtx holds what's needed to keep feeding samples in (live room strokes
// arrive a few samples at a time); replayStroke paints a whole one at once (saves, room history).
function strokeCtx(r,snaps=new Map()){
  return {r, cap:{flat:1,...baseCap(r.cap.id),...CAP_PHYS[r.cap.id],...r.cap}, col:linColor(r.color), st:{snaps}, last:null, pos:null};
}
function strokeEmit(c,samples,flushEvery=0){
  const r=c.r; let n=0;
  for(const [dms,key,xn,yn,pp,tt,az] of samples){
    const S=surfaces.find(q=>q.key===key); if(!S) continue;
    const px=xn/10000*S.cw, py=yn/10000*S.ch, dt=Math.max(.001,dms/1000), last=c.last;
    let x0=px, y0=py; if(last){ if(last.S===S){ x0=last.px; y0=last.py; } else if(S.nb&&S.nb.includes(last.S)){ const m=mapTo(last.S,last.px,last.py,S); x0=m.x; y0=m.y; } }
    const pen=pp>=0, p=pen?pp/100:.5;
    paint.emit(S,x0,y0,px,py,dt,{cap:c.cap, color:c.col, metallic:r.metal, pressure:r.nozzle*1.25*(pen?penFlow(p):1), distance:r.dist,
      size:r.size*(pen?penSize(p):1), tilt:tt?{t:tt/100,az:az/100}:null, px:PX}, c.st);
    c.last={S,px,py}; c.pos={S,px,py,at:performance.now()};
    if(flushEvery&&++n%flushEvery===0) paint.flush(c.st.snaps);          // draw as it goes, like live painting
  }
}
// Paint a recorded stroke (from a save) onto this wall.
function replayStroke(r){
  if(!r) return; if(r.buff){ for(const S of surfaces) paint.clear(S); needRender=true; return; }
  if(r.undone||!r.s||!r.s.length) return;
  const c=strokeCtx(r,null); paint.beginStroke(c.st); const dripsWas=paint.dripsOn; paint.dripsOn=r.drips;
  strokeEmit(c,r.s,12); paint.flush(); paint.dripsOn=dripsWas; needRender=true;
}

/* =====================================================================
   REPORTS + PERSONAL MUTE
   ===================================================================== */
let mutedTags=new Set(); try{ mutedTags=new Set(JSON.parse(localStorage.getItem('bench.muted')||'[]')); }catch{}
const isMuted=t=>mutedTags.has(String(t).toLowerCase());
function setMuted(t,on){ const k=String(t).toLowerCase(); on?mutedTags.add(k):mutedTags.delete(k); try{ localStorage.setItem('bench.muted',JSON.stringify([...mutedTags])); }catch{} }
function openReport(kind,target,label){
  if(!state.me){ toast('Log in to report'); return; }
  modal((b,close)=>{
    b.append(el('h3',null,`Report ${label}`), el('p','note','Admins review every report. Pieces reported by several people are hidden until checked.'));
    const reasons=[['offensive','Offensive or harassing'],['hate','Hate or slurs'],['sexual','Sexual content'],['spam','Spam or advertising'],['other','Something else']];
    const list=el('div','reportList'); let pick='offensive';
    for(const [v,t] of reasons){ const l=el('label','repOpt'), r=document.createElement('input'); r.type='radio'; r.name='rr'; r.value=v; r.checked=v===pick; r.onchange=()=>pick=v; l.append(r,el('span',null,t)); list.append(l); }
    const note=document.createElement('input'); note.placeholder='Anything else? (optional)'; note.maxLength=200; note.className='repNote';
    const row=el('div','row'); row.style.justifyContent='flex-end'; row.style.marginTop='12px';
    const cancel=el('button','btn','Cancel'), send=el('button','btn primary','Send report'); cancel.onclick=close;
    send.onclick=async()=>{ send.disabled=true; try{ await api('/api/report',{json:{kind,target,reason:pick,note:note.value}}); close(); toast('Thanks — report sent'); }catch(e){ send.disabled=false; toast(e.message); } };
    row.append(cancel,send); b.append(list,note,row);
  },{narrow:true});
}

/* =====================================================================
   EYEDROPPER — tap the wall to pick up a colour
   ===================================================================== */
let picking=false;
function setPicking(on){ picking=!!on; document.body.classList.toggle('picking',picking); const b=$('#pickBtn'); if(b) b.classList.toggle('on',picking); }
$('#pickBtn').onclick=()=>{ setPicking(!picking); if(picking) toast('Tap the wall to pick a colour'); };
const toHex=(r,g,b)=>'#'+[r,g,b].map(v=>Math.round(v).toString(16).padStart(2,'0')).join('');
function pickColorAt(x,y){
  setPicking(false);
  let rgb=null;
  const h=pick(x,y);
  if(h&&h.S){ // paint first: average a few texels of the paint layer
    const px=Math.round(h.px), py=Math.round(h.py), R=2, x0=Math.max(0,px-R), y0=Math.max(0,py-R), w=Math.min(h.S.cw-x0,R*2+1), ht=Math.min(h.S.ch-y0,R*2+1);
    if(w>0&&ht>0){ const d=paint.readCanvas(h.S,x0,y0,w,ht).getContext('2d').getImageData(0,0,w,ht).data; let r=0,g=0,b=0,a=0;
      for(let i=0;i<d.length;i+=4){ const k=d[i+3]/255; r+=d[i]*k; g+=d[i+1]*k; b+=d[i+2]*k; a+=k; }
      if(a/(d.length/4)>.35) rgb=[r/a,g/a,b/a]; }
  }
  if(!rgb){ // no paint there: take what you see (the wall, the truck…)
    try{ const c=document.createElement('canvas'); c.width=c.height=1; const dpr=renderer.getPixelRatio(), g=c.getContext('2d',{willReadFrequently:true});
      g.drawImage(view,Math.round(x*dpr),Math.round(y*dpr),1,1,0,0,1,1); const d=g.getImageData(0,0,1,1).data; rgb=[d[0],d[1],d[2]]; }catch{}
  }
  if(!rgb){ toast('Couldn’t pick a colour there'); return; }
  const hex=toHex(...rgb);
  if(hex!==state.color) Sound.rattle();
  state.color=hex; state.colorName='Picked '+hex.toUpperCase(); savePrefs(); syncTools(); if(typeof renderRack==='function') try{ renderRack(); }catch{}
  toast('Picked '+hex.toUpperCase());
}
addEventListener('keydown',e=>{ if(e.key==='Escape'&&picking) setPicking(false); if(state.mode==='paint'&&e.target.tagName!=='INPUT'&&e.key.toLowerCase()==='i'&&!e.ctrlKey&&!e.metaKey) setPicking(!picking); });

/* =====================================================================
   WORD OF THE DAY
   ===================================================================== */
function setWotd(w){ if(!w||!w.word) return; state.wotd=w; $('#wotdWord').textContent=w.word; $('#wotd').classList.remove('hidden'); if(state.mode==='home') renderHomeTiles(); }
let wotdLoaded=0;
const OFF_WORDS=['BENCH','STYLE','KINGS','BURNER','FRESH','CHROME','UPTOWN','LOCAL','EXPRESS','TOKEN','RACKS','FLOW','CROWN','LAYUP','YARD','PANEL','WHOLE','WILD','FADE','DRIP','FUNK','BOMB','CAPS','LINES','TRACK','NIGHT','STEEL','WAVE','SOUL','BRONX','QUEENS','HARLEM','CONEY','STOMP','BLAZE','GHOST','ROCK','JAM','ZONE','VIBE'];
async function loadWotd(){ if(OFFLINE){ const d=new Date(), n=Math.floor((d.getTime()-d.getTimezoneOffset()*60000)/86400000); setWotd({word:OFF_WORDS[n%OFF_WORDS.length]}); return; }
  if(Date.now()-wotdLoaded<60000&&state.wotd) return; try{ setWotd(await api('/api/wotd')); wotdLoaded=Date.now(); }catch{} }
$('#wotdForm').onsubmit=async e=>{ e.preventDefault(); const i=$('#wotdInput'), word=i.value.trim(); if(!word) return;
  try{ setWotd(await api('/api/wotd',{json:{word}})); i.value=''; toast('Word of the day posted'); }catch(err){ toast(err.message); } };

/* =====================================================================
   WRITER PROFILES + FOLLOW
   ===================================================================== */
state.following=new Set();
const fmtDate=t=>new Date(t).toLocaleDateString(undefined,{month:'short',year:'numeric'});
async function openProfile(tag,{tab='bb',openId=null}={}){
  let d; try{ d=await api('/api/profile?tag='+encodeURIComponent(tag)); }catch(e){ toast(e.message||'Couldn’t open that profile'); return; }
  const admin=state.me&&state.me.role==='admin', mine=d.isYou;
  modal((b,close)=>{
    b.classList.add('profBox');
    const head=el('div','profHead'), who=el('div');
    const nm=el('h2','profName',d.tag); nm.style.color=lineFor(d.tag);
    who.append(nm,el('div','profSince',`${d.lvl?`Level ${d.lvl.level} ${d.lvl.rank} · `:''}${d.role!=='player'?d.role[0].toUpperCase()+d.role.slice(1)+' · ':''}Writing since ${fmtDate(d.since)}`));
    if(d.crew){ const cc=el('button','profCrew'); cc.append(el('b',null,d.crew.tag),document.createTextNode(` ${d.crew.name}${d.crew.role==='leader'?' · leader':''}`)); cc.onclick=()=>{ close(); openCrewPage(d.crew.tag); }; who.append(cc); }
    const acts=el('div','profActs');
    if(state.me&&!mine){
      const fb=el('button','btn'); const paint=()=>{ fb.textContent=d.youFollow?'Following':'Follow'; fb.className='btn '+(d.youFollow?'following':'primary'); };
      paint(); fb.onclick=async()=>{ fb.disabled=true;
        try{ await api('/api/follow',{json:{tag:d.tag,on:!d.youFollow}}); d.youFollow=!d.youFollow; d.stats.followers+=d.youFollow?1:-1;
          const k=d.tag.toLowerCase(); d.youFollow?state.following.add(k):state.following.delete(k); paint(); fol.querySelector('b').textContent=d.stats.followers; if(wallFilter==='following') renderWall(); }
        catch(e){ toast(e.message); } fb.disabled=false; };
      acts.append(fb);
    }
    if(liveNow[d.tag]&&!mine){ const w=el('button','btn liveBtn'); w.append(el('i','liveDot'),'Watch live'); w.onclick=()=>{ close(); openWatch(d.tag); }; acts.append(w); }
    const sh=el('button','btn','Share'), x=el('button','btn','Close');
    sh.onclick=()=>shareIt(shareLink(d.tag),`${d.tag} on The Bench`); x.onclick=close;
    if(state.me&&!mine){ const mu=el('button','btn ghost'), paintMu=()=>mu.textContent=isMuted(d.tag)?'Unmute in chat':'Mute in chat'; paintMu();
      mu.onclick=()=>{ setMuted(d.tag,!isMuted(d.tag)); paintMu(); toast(isMuted(d.tag)?`You won't see ${d.tag}'s chat`:`${d.tag} unmuted`); };
      const rp=el('button','btn ghost','Report'); rp.onclick=()=>openReport('player',d.tag,d.tag); acts.append(mu,rp); }
    acts.append(sh,x);
    head.append(who,acts); b.append(head);
    const stats=el('div','profStats'), stat=(n,label,btn)=>{ const s=el(btn?'button':'div','pStat'); s.append(el('b',null,String(n)),el('span',null,label)); return s; };
    const fol=stat(d.stats.followers,d.stats.followers===1?'Follower':'Followers',true), fing=stat(d.stats.following,'Following',true);
    fol.onclick=()=>openFollowList(d.tag,'followers'); fing.onclick=()=>openFollowList(d.tag,'following');
    stats.append(stat(d.stats.wall,'On the wall'),stat(d.stats.blackbook,'Blackbook'),fol,fing); b.append(stats);
    const tabs=el('div','profTabs'), tBB=el('button','wt','Blackbook'), tW=el('button','wt','On the wall'), grid=el('div','profGrid');
    tabs.append(tBB,tW); b.append(tabs,grid);
    const reopen=()=>{ close(); openProfile(d.tag,{tab:'bb'}); };
    const show=t=>{ tBB.classList.toggle('on',t==='bb'); tW.classList.toggle('on',t==='wall'); grid.innerHTML='';
      if(t==='bb'){
        if(!d.pieces.length) grid.append(el('p','note',mine?'Empty so far. Save a piece, then hit “Upload to Blackbook” in Saved Work.':'Nothing in this Blackbook yet.'));
        for(const p of d.pieces){ const c=el('button','pp'), img=document.createElement('img'); img.loading='lazy'; img.alt=''; img.src=bbUrl(p.id,'thumb.jpg');
          c.append(img,el('span',null,p.title)); c.onclick=()=>viewBlackbookPiece(d,p,{mine,admin,onDelete:reopen}); grid.append(c); }
      } else {
        if(!d.wall.length) grid.append(el('p','note','Nothing on the wall right now.'));
        for(const p of d.wall){ const c=el('button','pp'), img=document.createElement('img'); img.loading='lazy'; img.alt=''; img.src=fileUrl(p.id,'thumb.jpg');
          c.append(img,el('span',null,ago(p.created))); c.onclick=()=>openPiece(p); grid.append(c); }
      } };
    tBB.onclick=()=>show('bb'); tW.onclick=()=>show('wall'); show(tab==='wall'?'wall':'bb');
    if(openId){ const p=d.pieces.find(q=>q.id===openId); if(p) viewBlackbookPiece(d,p,{mine,admin,onDelete:reopen}); }
  });
}
async function openFollowList(tag,kind){
  let d; try{ d=await api(`/api/follows?tag=${encodeURIComponent(tag)}&kind=${kind}`); }catch(e){ toast(e.message); return; }
  modal((b,close)=>{
    b.append(el('h3',null,kind==='following'?`${tag} follows`:`${tag}’s followers`));
    const list=el('div','followList');
    if(!d.list.length) list.append(el('p','note',kind==='following'?'Not following anyone yet.':'No followers yet.'));
    for(const u of d.list){ const t=tagEl(u.tag); t.addEventListener('click',()=>close(),true); list.append(t); }
    const x=el('button','btn','Close'); x.onclick=close; const r=el('div','row'); r.style.justifyContent='flex-end'; r.style.marginTop='12px'; r.append(x);
    b.append(list,r);
  },{narrow:true});
}

/* =====================================================================
   LIVE — let people watch you paint, and watch others
   ===================================================================== */
let liveNow={}, watchers=0, lastFrame=0, lastStatus='', watching=null;
const wsSend=o=>{ try{ if(ws&&ws.readyState===1) ws.send(JSON.stringify(o)); }catch{} };
function sendStatus(){ const st={type:'status',painting:state.mode==='paint'?(state.diorama||'subway-1'):null,live:!!state.allowWatch}; const k=JSON.stringify(st); if(k===lastStatus) return; lastStatus=k; wsSend(st); }
function setLive(map){ liveNow=map||{}; const me=state.me&&state.me.tag; const list=$('#liveList'); if(!list) return; list.innerHTML='';
  const tags=Object.keys(liveNow).filter(t=>t!==me);
  for(const t of tags){ const b=el('button','liveBtn'); b.append(el('i','liveDot'),el('b',null,t),el('small',null,dioName(liveNow[t]))); b.onclick=()=>openWatch(t); list.append(b); }
  $('#liveStrip').classList.toggle('hidden',!tags.length); }
const dioName=id=>{ const d=DIORAMAS[String(id||'').split(':')[0]]; return d?d.name:''; };
function setWatchers(n){ watchers=n||0; $('#watchN').textContent=watchers; $('#watchPill').classList.toggle('hidden',!(watchers>0&&state.mode==='paint')); }
// while someone's watching: send a small picture of the view about once a second (only then — costs nothing otherwise)
const liveCanvas=document.createElement('canvas');
function liveTick(t){
  if(!watchers||!state.allowWatch||document.hidden||!renderer||t-lastFrame<(stroke?700:1500)) return;
  lastFrame=t;
  try{ const w=560, h=Math.round(w*view.height/view.width); liveCanvas.width=w; liveCanvas.height=h; liveCanvas.getContext('2d').drawImage(view,0,0,w,h);
    wsSend({type:'frame',data:liveCanvas.toDataURL('image/jpeg',.62)}); }catch{}
}
function openWatch(tag){
  if(state.me&&tag===state.me.tag) return;
  if(watching) watching.close();
  modal((b,close)=>{
    b.classList.add('watchBox');
    const head=el('div','watchHead'), lt=el('span','liveTag'); lt.append(el('i','liveDot'),'LIVE');
    const nm=tagEl(tag), where=el('span','note',liveNow[tag]?'painting on '+dioName(liveNow[tag]):'');
    const sp=el('span'); sp.style.flex='1'; const x=el('button','btn small','Close');
    head.append(lt,nm,where,sp,x);
    const stage=el('div','watchStage'), img=document.createElement('img'); img.alt=''; const msg=el('div','wMsg','Connecting to '+tag+'…');
    stage.append(img,msg); b.append(head,stage);
    const end=()=>{ wsSend({type:'watch',tag:null}); watching=null; };
    const doClose=()=>{ end(); close(); };
    x.onclick=doClose;
    watching={tag,img,msg,where,close:doClose};
    wsSend({type:'watch',tag});
  },{dismiss:true,onDismiss:()=>{ wsSend({type:'watch',tag:null}); watching=null; }});
}
function onFrame(m){ if(!watching||m.tag!==watching.tag) return; watching.img.src=m.data; watching.msg.style.display='none'; if(m.spot) watching.where.textContent='painting on '+dioName(m.spot); }
function onLiveEnd(tag){ if(!watching||watching.tag!==tag) return; watching.msg.style.display='grid'; watching.msg.textContent=`${tag} stopped painting.`; watching.img.style.opacity=.35; wsSend({type:'watch',tag:null}); }
$('#optLive').checked=state.allowWatch; $('#optLive').onchange=e=>{ state.allowWatch=e.target.checked; savePrefs(); sendStatus(); if(!state.allowWatch) setWatchers(0); };

/* =====================================================================
   SOUND — spray hiss, can rattle, cap click, drips (all made live, no audio files)
   ===================================================================== */
const Sound=(()=>{
  let ac=null, master=null, hiss=null, hissGain=null, hissBP=null, hissHP=null, noise=null, lastUse=0, dripAt=0;
  const on=()=>state.sound&&state.vol>0;
  function init(){
    if(ac) return true;
    const AC=window.AudioContext||window.webkitAudioContext; if(!AC) return false;
    try{ ac=new AC(); }catch{ return false; }
    master=ac.createGain(); master.gain.value=state.vol; master.connect(ac.destination);
    const len=ac.sampleRate*2; noise=ac.createBuffer(1,len,ac.sampleRate); const d=noise.getChannelData(0);
    let b0=0,b1=0; for(let i=0;i<len;i++){ const w=Math.random()*2-1; b0=.99*b0+w*.06; b1=.6*b1+w*.4; d[i]=(b1+b0*.3)*.7; }   // airy, slightly pink noise
    hiss=ac.createBufferSource(); hiss.buffer=noise; hiss.loop=true;
    hissHP=ac.createBiquadFilter(); hissHP.type='highpass'; hissHP.frequency.value=900;
    hissBP=ac.createBiquadFilter(); hissBP.type='bandpass'; hissBP.frequency.value=5200; hissBP.Q.value=.55;
    hissGain=ac.createGain(); hissGain.gain.value=0;
    hiss.connect(hissHP); hissHP.connect(hissBP); hissBP.connect(hissGain); hissGain.connect(master); hiss.start();
    return true;
  }
  function unlock(){ if(!on()) return; if(init()&&ac.state==='suspended') ac.resume().catch(()=>{}); }
  // one ball-bearing click
  function click(t,amp,freq){
    const src=ac.createBufferSource(); src.buffer=noise; const bp=ac.createBiquadFilter(); bp.type='bandpass'; bp.frequency.value=freq; bp.Q.value=6;
    const g=ac.createGain(); g.gain.setValueAtTime(0,t); g.gain.linearRampToValueAtTime(amp,t+.003); g.gain.exponentialRampToValueAtTime(.001,t+.05);
    src.connect(bp); bp.connect(g); g.connect(master); src.start(t,Math.random()*1.5,.07);
    const o=ac.createOscillator(), og=ac.createGain(); o.frequency.value=freq*.62; o.type='triangle';   // the metal "tink"
    og.gain.setValueAtTime(amp*.25,t); og.gain.exponentialRampToValueAtTime(.001,t+.06); o.connect(og); og.connect(master); o.start(t); o.stop(t+.07);
  }
  function rattle(n){ if(!on()||!init()) return; unlock(); const t0=ac.currentTime+.01; n=n||8+((Math.random()*4)|0);
    let t=t0; for(let i=0;i<n;i++){ const up=i%2===0; click(t,(up?.55:.4)*(.8+Math.random()*.4),up?3300+Math.random()*500:2600+Math.random()*400); t+=.075+Math.random()*.045; }
    lastUse=performance.now(); }
  function cap(){ if(!on()||!init()) return; unlock(); const t=ac.currentTime+.01;
    const o=ac.createOscillator(), g=ac.createGain(); o.type='sine'; o.frequency.setValueAtTime(420,t); o.frequency.exponentialRampToValueAtTime(140,t+.07);
    g.gain.setValueAtTime(.0001,t); g.gain.exponentialRampToValueAtTime(.5,t+.005); g.gain.exponentialRampToValueAtTime(.001,t+.09); o.connect(g); g.connect(master); o.start(t); o.stop(t+.1);
    click(t+.01,.35,4200); }
  function drip(){ if(!on()||!ac||performance.now()-dripAt<350) return; dripAt=performance.now(); const t=ac.currentTime+.01;
    const o=ac.createOscillator(), g=ac.createGain(); o.type='sine'; o.frequency.setValueAtTime(1300+Math.random()*400,t); o.frequency.exponentialRampToValueAtTime(500,t+.06);
    g.gain.setValueAtTime(.0001,t); g.gain.exponentialRampToValueAtTime(.12,t+.004); g.gain.exponentialRampToValueAtTime(.001,t+.08); o.connect(g); g.connect(master); o.start(t); o.stop(t+.09); }
  // a quick shake when you pick the can back up after a break
  function start(){ unlock(); if(on()&&ac&&performance.now()-lastUse>6000) rattle(5); lastUse=performance.now(); }
  function update(){
    if(!ac||!hissGain) return;
    const t=ac.currentTime, spraying=!!stroke&&on();
    if(spraying){ lastUse=performance.now();
      const c=stroke.cap, flow=Math.min(1.2,state.nozzle*1.25), big=Math.min(1,(c.R||100)/300), far=state.distance;
      hissGain.gain.setTargetAtTime(.1+.32*Math.sqrt(flow),t,.025);
      hissBP.frequency.setTargetAtTime(6400-big*2200-far*1400+(Math.random()-.5)*300,t,.05);   // fat caps + far = deeper, softer
      hissBP.Q.setTargetAtTime(.45+far*.3,t,.1);
    } else hissGain.gain.setTargetAtTime(0,t,.035);
    master.gain.setTargetAtTime(on()?state.vol:0,t,.05);
  }
  function stop(){ if(hissGain&&ac) hissGain.gain.setTargetAtTime(0,ac.currentTime,.02); }
  return {unlock,rattle,cap,drip,start,update,stop};
})();
$('#optSound').checked=state.sound; $('#optSound').onchange=e=>{ state.sound=e.target.checked; savePrefs(); if(state.sound){ Sound.unlock(); Sound.rattle(4); } };
{ const v=$('#optVol'), vv=$('#optVolVal'); v.value=Math.round(state.vol*100); vv.textContent=v.value+'%';
  v.oninput=()=>{ state.vol=Number(v.value)/100; vv.textContent=v.value+'%'; savePrefs(); }; v.onchange=()=>Sound.rattle(3); }

/* =====================================================================
   MODEL SURFACES — paint on imported 3D models (GLB)
   Paint is projected straight onto each visible side (like spraying at it),
   so it wraps into ridges and dents. The model's own UVs are never needed.
   ===================================================================== */
const gltfLoader=new GLTFLoader();
const loadGLB=url=>new Promise((res,rej)=>gltfLoader.load(url,g=>res(g.scene),undefined,rej));
// sides: which way each paint surface faces, in the model's own space
const SIDE_DIRS={front:[0,0,1],back:[0,0,-1],right:[1,0,0],left:[-1,0,0],top:[0,1,0]};
function addModelSurfaces(root,keyPrefix,sides){
  root.updateMatrixWorld(true);
  const inv=new THREE.Matrix4().copy(root.matrixWorld).invert();
  // all triangles in the model's own (root) space
  const tris=[]; const box=new THREE.Box3();
  root.traverse(o=>{ if(!o.isMesh) return; o.userData.model=root; solids.push(o); bases.push(o);
    const m=new THREE.Matrix4().multiplyMatrices(inv,o.matrixWorld), g=o.geometry, pos=g.attributes.position, idx=g.index;
    const n=idx?idx.count:pos.count, P=i=>new THREE.Vector3().fromBufferAttribute(pos,idx?idx.getX(i):i).applyMatrix4(m);
    for(let i=0;i<n;i+=3){ const a=P(i),b=P(i+1),c=P(i+2); tris.push([a,b,c]); box.expandByPoint(a).expandByPoint(b).expandByPoint(c); } });
  const size=box.getSize(new THREE.Vector3()), ctr=box.getCenter(new THREE.Vector3());
  root.userData.sides=[];
  const made={};
  for(const side of sides){
    const d=new THREE.Vector3(...SIDE_DIRS[side]);
    // a virtual flat "wall" on that side of the model; its local frame is the paint canvas
    const proj=new THREE.Object3D(); const up=side==='top'?new THREE.Vector3(0,0,-1):new THREE.Vector3(0,1,0);
    const right=new THREE.Vector3().crossVectors(up,d).normalize();
    proj.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right,up,d));
    const half=new THREE.Vector3(Math.abs(d.x)?size.x/2:0,Math.abs(d.y)?size.y/2:0,Math.abs(d.z)?size.z/2:0);
    const sc=root.scale.x; proj.scale.setScalar(1/sc);   // canvas works in real metres, whatever the model's scale
    proj.position.copy(ctr).add(new THREE.Vector3(d.x*half.x,d.y*half.y,d.z*half.z)); root.add(proj);
    const wM=(Math.abs(right.x)*size.x+Math.abs(right.y)*size.y+Math.abs(right.z)*size.z)*sc;
    const hM=(Math.abs(up.x)*size.x+Math.abs(up.y)*size.y+Math.abs(up.z)*size.z)*sc;
    const faceAt=ctr.clone().add(new THREE.Vector3(d.x*size.x/2,d.y*size.y/2,d.z*size.z/2)).dot(d);
    // triangles that belong to this side: facing it, and near that face of the model (ridges, door bars…)
    const own=tris.filter(([a,b,c])=>{ const nrm=new THREE.Vector3().subVectors(b,a).cross(new THREE.Vector3().subVectors(c,a)).normalize();
      return nrm.dot(d)>-.35 && faceAt-Math.max(a.dot(d),b.dot(d),c.dot(d))<.25/root.scale.x; });   // within 25 cm of that side
    const S=makeProjectedSurface(keyPrefix+'_'+side,wM,hM,proj,root,own,d);
    S.dir=d; S.faceAt=faceAt; S.root=root; root.userData.sides.push(S); made[side]=S;
  }
  // sides that share a corner carry paint across it
  const ring=['front','right','back','left'];
  for(const k of Object.keys(made)){ const S=made[k]; S.nb=[];
    if(k==='top') S.nb=Object.values(made).filter(x=>x!==S);
    else { const i=ring.indexOf(k); for(const j of [i-1,i+1]){ const o=made[ring[(j+4)%4]]; if(o) S.nb.push(o); } if(made.top) S.nb.push(made.top); } }
  return made;
}
function makeProjectedSurface(key,wM,hM,proj,root,tris,dir){
  // every face is lifted the same way (toward you), so neighbouring faces stay joined — no hairline cracks
  const lift=dir.clone().multiplyScalar(.004/root.scale.x);
  const S={key,wM,hM,mesh:proj,model:true,dryTime:16,dripMul:1.45};      // painted steel: glossy, slow to dry, runs
  paint.attach(S,Math.round(wM*PX),Math.round(hM*PX),{gloss:.06});
  proj.updateMatrix(); const toProj=new THREE.Matrix4().copy(proj.matrix).invert();
  const pos=[], uv=[];
  for(const t of tris) for(const v of t){ const q=v.clone().applyMatrix4(toProj); pos.push(v.x+lift.x,v.y+lift.y,v.z+lift.z); uv.push((q.x+wM/2)/wM,(q.y+hM/2)/hM); }
  if(pos.length){
    const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3)); g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2)); g.computeVertexNormals();
    const m=new THREE.Mesh(g,S.material); m.renderOrder=2; root.add(m);
  }
  surfaces.push(S); return S;
}
// which side of the model did the can hit?
function pickModelSurface(h){
  const root=h.object.userData.model; if(!root||!root.userData.sides) return null;
  const nW=_pn.copy(h.face.normal).transformDirection(h.object.matrixWorld);
  const inv=new THREE.Matrix4().copy(root.matrixWorld).invert(), pL=h.point.clone().applyMatrix4(inv), nL=nW.clone().transformDirection(inv);
  let best=null, bd=.1;
  for(const S of root.userData.sides){ const dd=nL.dot(S.dir); if(dd>bd && S.faceAt-pL.dot(S.dir)<.3/root.scale.x){ bd=dd; best=S; } }
  if(!best) return null;
  // a side you only see edge-on can't be painted from here (tiny pen moves would streak right across it)
  const sideW=best.dir.clone().transformDirection(root.matrixWorld), toCam=camera.position.clone().sub(h.point).normalize();
  return sideW.dot(toCam)>.3?best:null;
}

/* ----- Bench Train: a stainless A train car (R46 style) at 181 St. The whole platform side of the car
   is the canvas — doors, windows and all, like a real top-to-bottom. It's three joined sections
   (a 60 ft car side is too big for one paint surface on a phone); paint carries across the joins. ----- */
const TRAIN={L:18.3, W:3.05, bot:-.12, top:2.4, segs:3};
function trainSideCanvas(x0,x1,ppm,bump){
  const T=TRAIN, H=T.top-T.bot, c=document.createElement('canvas'); c.width=Math.round((x1-x0)*ppm); c.height=Math.round(H*ppm);
  const g=c.getContext('2d'), X=m=>(m-x0)*ppm, Y=m=>(T.top-m)*ppm, R=(x,y,w,h)=>[X(x),Y(y+h),w*ppm,h*ppm];
  const rr=(x,y,w,h,r)=>{ const [a,b,cw,ch]=R(x,y,w,h); g.beginPath(); g.roundRect(a,b,cw,ch,r*ppm); };
  const doors=[-6.86,-2.29,2.29,6.86].map(d=>d+T.L/2), dw=1.27, dh=1.95;
  // window bays between the doors (car-relative metres)
  const wins=[]; const edges=[0,...doors.flatMap(d=>[d-dw/2,d+dw/2]),T.L];
  for(let i=0;i<edges.length;i+=2){ const a=edges[i]+.18, b=edges[i+1]-.18, span=b-a; if(span<.6) continue;
    const n=span>2.4?2:1, gap=.16, w=(span-gap*(n-1))/n; for(let k=0;k<n;k++) wins.push([a+k*(w+gap),w]); }
  const FL=PHI.flute, BELT=.62;       // fluted stainless below the belt line, between the doors
  if(bump){
    g.fillStyle='#808080'; g.fillRect(0,0,c.width,c.height);
    if(FL){ g.fillStyle='rgb(118,118,200)'; g.fillRect(0,0,c.width,Y(BELT)); for(const d of doors) g.fillRect(...R(d-dw/2,0,dw,dh)); }   // bluish = smooth panel, no fluting
    g.strokeStyle='#4a4a4a'; g.lineWidth=Math.max(2,.012*ppm);
    for(const d of doors){ g.strokeRect(...R(d-dw/2,0,dw,dh)); g.beginPath(); g.moveTo(X(d),Y(0)); g.lineTo(X(d),Y(dh)); g.stroke(); }
    for(const [x,w] of wins){ rr(x,.86,w,.9,.07); g.stroke(); }
    for(const y of [.62,2.18]){ g.beginPath(); g.moveTo(0,Y(y)); g.lineTo(c.width,Y(y)); g.stroke(); }
    g.fillStyle='#5c5c5c'; g.fillRect(0,Y(.02),c.width,c.height-Y(.02));
    const t=new THREE.CanvasTexture(c); return t;
  }
  // brushed stainless: lit from the platform lights above, picks up the dark track bed low down
  let gr=g.createLinearGradient(0,0,0,c.height);
  gr.addColorStop(0,'#d5d8da'); gr.addColorStop(.12,'#c3c7ca'); gr.addColorStop(.45,'#b3b7ba'); gr.addColorStop(.7,'#9fa3a6'); gr.addColorStop(.86,'#b4b8bb'); gr.addColorStop(1,'#6d7073');
  g.fillStyle=gr; g.fillRect(0,0,c.width,c.height);
  for(let i=0;i<c.width*1.4;i++){ g.fillStyle=`rgba(${Math.random()<.5?255:40},${Math.random()<.5?255:40},${Math.random()<.5?255:45},${Math.random()*.05})`; g.fillRect(Math.random()*c.width,0,1,c.height); }
  for(let i=0;i<10;i++){ const x=Math.random()*c.width, w=(.3+Math.random()*1.2)*ppm; gr=g.createLinearGradient(x,0,x+w,0); gr.addColorStop(0,'rgba(255,255,255,0)'); gr.addColorStop(.5,`rgba(255,255,255,${.04+Math.random()*.06})`); gr.addColorStop(1,'rgba(255,255,255,0)'); g.fillStyle=gr; g.fillRect(x,0,w,c.height); }
  if(FL){ const k=ppm*FL.m/FL.img.width; g.save(); g.beginPath(); g.rect(0,Y(BELT),c.width,c.height-Y(BELT)); g.clip();
    g.globalCompositeOperation='multiply'; g.globalAlpha=.8; g.translate(X(0),c.height); g.scale(k,k); g.fillStyle=g.createPattern(FL.img,'repeat'); g.fillRect(-1e5,-1e5,2e5,2e5); g.restore();
    g.fillStyle='rgba(255,255,255,.16)'; g.fillRect(0,Y(BELT),c.width,c.height-Y(BELT)); }
  // panel seams + rivet lines
  g.strokeStyle='rgba(40,42,44,.55)'; g.lineWidth=Math.max(1.5,.006*ppm);
  for(const y of [.62,2.18]){ g.beginPath(); g.moveTo(0,Y(y)); g.lineTo(c.width,Y(y)); g.stroke(); }
  g.fillStyle='rgba(50,52,55,.5)'; for(const y of [.6,2.2]) for(let x=0;x<c.width;x+=.11*ppm) g.fillRect(x,Y(y)-1,2,2);
  // windows
  for(const [x,w] of wins){
    rr(x-.025,.835,w+.05,.95,.09); g.fillStyle='#3b3e41'; g.fill();
    rr(x,.86,w,.9,.07); gr=g.createLinearGradient(0,Y(1.76),0,Y(.86)); gr.addColorStop(0,'#59626a'); gr.addColorStop(.25,'#2a3035'); gr.addColorStop(1,'#14171a'); g.fillStyle=gr; g.fill();
    g.save(); rr(x,.86,w,.9,.07); g.clip();
    g.fillStyle='rgba(255,240,205,.5)'; g.fillRect(X(x),Y(1.74),w*ppm,.025*ppm);                 // interior light strip
    g.fillStyle='rgba(120,135,150,.22)'; g.fillRect(X(x),Y(1.12),w*ppm,.26*ppm);                  // seat backs
    for(let k=0;k<3;k++){ g.fillStyle=`rgba(255,255,255,${.05+Math.random()*.06})`; g.beginPath(); const sx=X(x+Math.random()*w); g.moveTo(sx,Y(1.76)); g.lineTo(sx+.25*ppm,Y(1.76)); g.lineTo(sx-.1*ppm,Y(.86)); g.lineTo(sx-.35*ppm,Y(.86)); g.fill(); }
    g.restore();
  }
  // doors: two leaves, rubber edges, tall windows
  for(const d of doors){
    g.fillStyle='rgba(255,255,255,.05)'; g.fillRect(...R(d-dw/2,0,dw,dh));
    g.strokeStyle='#2b2d2f'; g.lineWidth=Math.max(2,.014*ppm); g.strokeRect(...R(d-dw/2,0,dw,dh));
    g.fillStyle='#161718'; g.fillRect(X(d)-.012*ppm,Y(dh),.024*ppm,dh*ppm);
    for(const side of [-1,1]){ const wx=d+side*.32-.13;
      rr(wx-.02,.98,.3,.82,.05); g.fillStyle='#3b3e41'; g.fill();
      rr(wx,1.0,.26,.78,.04); gr=g.createLinearGradient(0,Y(1.78),0,Y(1)); gr.addColorStop(0,'#525b62'); gr.addColorStop(1,'#16191c'); g.fillStyle=gr; g.fill(); }
    g.fillStyle='#ff8a1e'; for(const side of [-1,1]){ g.beginPath(); g.arc(X(d+side*(dw/2+.09)),Y(2.06),.022*ppm,0,7); g.fill(); }   // door lights
  }
  // route sign behind the first window, car numbers by the ends
  const [sx]=wins[0]; g.fillStyle='#0b0b0c'; g.fillRect(...R(sx+.08,1.42,.62,.24));
  g.fillStyle='#2850ad'; g.beginPath(); g.arc(X(sx+.2),Y(1.54),.095*ppm,0,7); g.fill();
  g.fillStyle='#fff'; g.font=`bold ${.15*ppm}px Helvetica, Arial, sans-serif`; g.textAlign='center'; g.textBaseline='middle'; g.fillText('A',X(sx+.2),Y(1.535));
  g.fillStyle='#ffb347'; g.font=`bold ${.07*ppm}px Helvetica, Arial, sans-serif`; g.textAlign='left'; g.fillText('207 ST',X(sx+.33),Y(1.54));
  g.fillStyle='#1d1e20'; g.font=`bold ${.13*ppm}px Helvetica, Arial, sans-serif`; g.textAlign='left'; g.fillText('6158',X(.45),Y(2.3)); g.textAlign='right'; g.fillText('6158',X(T.L-.45),Y(2.3));
  // sill + grime along the bottom
  g.fillStyle='#55585b'; g.fillRect(0,Y(.02),c.width,c.height-Y(.02));
  gr=g.createLinearGradient(0,Y(.5),0,c.height); gr.addColorStop(0,'rgba(60,45,30,0)'); gr.addColorStop(1,'rgba(60,45,30,.35)'); g.fillStyle=gr; g.fillRect(0,Y(.5),c.width,c.height-Y(.5));
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=4; return t;
}
function trainWallTex(){   // the far wall across the tracks: cream tile with maroon "181" plaques
  const s=96, wM=48, hM=5, c=document.createElement('canvas'); c.width=wM*s; c.height=hM*s; const g=c.getContext('2d');
  g.fillStyle='#8f8a7c'; g.fillRect(0,0,c.width,c.height);
  const tw=.15*s, th=.075*s;
  if(PHI.tile) phFill(g,PHI.tile,s,c.width,c.height);
  else for(let y=0,row=0;y<c.height;y+=th,row++) for(let x=(row%2?-tw/2:0);x<c.width;x+=tw){ const v=222+Math.random()*16|0; g.fillStyle=`rgb(${v},${v-10},${v-34})`; g.fillRect(x+1,y+1,tw-2,th-2); }
  for(let x=1.5;x<wM;x+=4.2){ const px=x*s, py=1.25*s, w=.95*s, h=.42*s;
    g.fillStyle='#5a1a17'; g.fillRect(px,py,w,h); g.strokeStyle='#c8b27a'; g.lineWidth=3; g.strokeRect(px+4,py+4,w-8,h-8);
    g.fillStyle='#efe6cf'; g.font=`bold ${h*.62}px Helvetica, Arial, sans-serif`; g.textAlign='center'; g.textBaseline='middle'; g.fillText('181',px+w/2,py+h/2+2); }
  const gr=g.createLinearGradient(0,0,0,c.height); gr.addColorStop(0,'rgba(0,0,0,.55)'); gr.addColorStop(.35,'rgba(0,0,0,0)'); gr.addColorStop(1,'rgba(40,30,20,.45)'); g.fillStyle=gr; g.fillRect(0,0,c.width,c.height);
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=4; return t;
}
function tactileTex(dots=true){   // the yellow platform edge with raised dots
  const c=document.createElement('canvas'); c.width=c.height=128; const g=c.getContext('2d');
  g.fillStyle='#e8b923'; g.fillRect(0,0,128,128);
  if(dots) for(let y=8;y<128;y+=16) for(let x=(y/16%2?16:8);x<128;x+=16){ g.fillStyle='#c79a12'; g.beginPath(); g.arc(x+1,y+1,5,0,7); g.fill(); g.fillStyle='#f6d04a'; g.beginPath(); g.arc(x,y,4.2,0,7); g.fill(); }
  for(let i=0;i<300;i++){ g.fillStyle=`rgba(60,45,10,${Math.random()*.12})`; g.fillRect(Math.random()*128,Math.random()*128,2,2); }
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; t.wrapS=t.wrapT=THREE.RepeatWrapping; return t;
}
function buildTrain(){
  const T=TRAIN; scene.background=new THREE.Color('#0c0c0e');
  const add=(geo,mat,solid=true)=>{ const m=new THREE.Mesh(geo,mat); dio.add(m); if(solid){ solids.push(m); bases.push(m); } return m; };
  const steel=M({color:'#a9adb0'},{metal:.7,rough:.38,env:1}), dark=M({color:'#1b1c1e'},{rough:.7,metal:.2}), roofM=M({color:'#8d9194'},{metal:.5,rough:.5,env:1}), g=Q.geo;
  const skin={metal:.55,rough:.36,roughVar:.22,depth:.0022,cell:.6,noise:.03,fine:.07,ao:1.2,env:1};   // brushed stainless
  const ppm=Math.min(300,Math.max(150,Q.px*.6)), segW=T.L/T.segs, H=T.top-T.bot, yc=(T.top+T.bot)/2;
  const sideTex=[], bumpTex=[];
  for(let i=0;i<T.segs;i++){ sideTex.push(trainSideCanvas(i*segW,(i+1)*segW,ppm,false)); bumpTex.push(trainSideCanvas(i*segW,(i+1)*segW,Math.min(ppm,160),true)); }
  // roof: an arc swept along the car
  const roofGeo=()=>{ const g=new THREE.BufferGeometry(), pos=[], idx=[], N=Math.max(16,Math.round(72*g)), rise=.36, half=T.W/2, r=(half*half+rise*rise)/(2*rise);
    for(let i=0;i<=N;i++){ const a=-Math.asin(half/r)+2*Math.asin(half/r)*i/N, z=-half+r*Math.sin(a), y=T.top+rise-r+r*Math.cos(a);
      pos.push(-T.L/2,y,z, T.L/2,y,z); if(i<N){ const k=i*2; idx.push(k,k+2,k+1, k+1,k+2,k+3); } }
    g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3)); g.setIndex(idx); g.computeVertexNormals(); return g; };
  const makeCar=(cx,paintable)=>{
    const shell=add(new THREE.BoxGeometry(T.L,H,T.W-.02),steel,paintable); shell.position.set(cx,yc,-T.W/2-.01);
    const roof=add(roofGeo(),roofM,paintable); roof.position.set(cx,0,-T.W/2); roof.material.side=THREE.DoubleSide;
    const gutter=add(rbox(T.L,.05,.07,.02,3),steel,false); gutter.position.set(cx,T.top+.02,.0);
    const under=add(new THREE.BoxGeometry(T.L-1,.8,T.W-.4),dark,false); under.position.set(cx,T.bot-.4,-T.W/2);
    for(let i=0;i<T.segs;i++){
      const m=add(new THREE.PlaneGeometry(segW,H),M({map:sideTex[i]},skin),paintable);
      m.position.set(cx-T.L/2+segW*(i+.5),yc,0);
      const FL=PHI.flute, sk=FL?{...skin,key:'train-side-'+i,base:{n:FL.n,a:FL.a,tile:FL.m,origin:[i*segW,0],rough:.62}}:skin;
      if(paintable) addSurface('train_'+'abc'[i],segW,H,m,bumpTex[i],{dry:16,drip:1.45,gloss:.06,pbr:sk});
      else if(FL) fx.apply(m.material,fx.derive(bumpTex[i],{sizeM:[segW,H],...sk}));        // the other cars reuse the same baked maps
    }
    for(const e of [-1,1]){   // car ends: end door window + (cab end) the A sign
      const end=add(new THREE.PlaneGeometry(.7,1.1),M({color:'#1a1d20'}),false);
      end.position.set(cx+e*(T.L/2+.002),1.3,-T.W/2); end.rotation.y=e*Math.PI/2;
    }
  };
  makeCar(0,true); makeCar(-(T.L+.9),false); makeCar(T.L+.9,false);
  // the bellows between cars: rubber pleats
  const rubber=M({color:'#161617'},{rough:.8});
  for(const e of [-1,1]) for(let k=0;k<9;k++){ const big=k%2, dia=add(rbox(.11,2.02+big*.12,2.1+big*.12,.035,3),rubber,false); dia.position.set(e*(T.L/2+.05+k*.1),1.1,-T.W/2); }
  // platform: concrete, yellow tactile edge, the drop to the track bed
  const conc=noiseTexture(256,256,'#4a4844',255,5); conc.wrapS=conc.wrapT=THREE.RepeatWrapping; conc.repeat.set(16,8);
  const floor=add(new THREE.PlaneGeometry(90,40),phMat('conc',90/3,40/3,()=>M({map:conc},{rough:.8,roughVar:.4,depth:.005,cell:.5,noise:.6,fine:.3}))); floor.rotation.x=-Math.PI/2; floor.position.set(0,0,20.75);
  const domes=g>=.5, tt=tactileTex(!domes); tt.repeat.set(90/.4,1.5);
  const strip=add(new THREE.PlaneGeometry(90,.61),M({map:tt},{rough:.6,depth:.002,sizeM:[.4,.4]})); strip.rotation.x=-Math.PI/2; strip.position.set(0,.002,.48);
  if(domes){   // the warning strip's raised domes, modelled for real
    const dg=new THREE.SphereGeometry(.0125,12,5,0,Math.PI*2,0,Math.PI/2); dg.scale(1,.42,1);
    const span=g>=1?13:8, nx=Math.round(span*2/.05), nz=11, im=new THREE.InstancedMesh(dg,M({color:'#e6b521'},{rough:.5,plain:true}),nx*nz), mt=new THREE.Matrix4(); let k=0;
    for(let i=0;i<nx;i++) for(let j=0;j<nz;j++) im.setMatrixAt(k++,mt.makeTranslation(-span+i*.05+(j%2?.025:0),.002,.215+j*.05));
    im.frustumCulled=false; dio.add(im); }
  const lip=add(rbox(90,.09,.12,.025,4),M({color:'#bfb9a8'},{rough:.8,depth:.003,noise:.6})); lip.position.set(0,-.04,.2);
  const pit=add(new THREE.BoxGeometry(90,1.2,.05),dark,false); pit.position.set(0,-.62,.16);
  const bed=add(new THREE.PlaneGeometry(90,10),M({color:'#141210'}),false); bed.rotation.x=-Math.PI/2; bed.position.set(0,-1.15,-3);
  // across the tracks: tiled wall with 181 plaques; overhead: steel girders + fluorescent strips
  const wall=add(new THREE.PlaneGeometry(48,5),M({map:trainWallTex()},{rough:.36,roughH:-.35,depth:.003,noise:.03}),false); wall.position.set(0,2.2,-6.2);
  const ceil=add(new THREE.PlaneGeometry(90,40),M({color:'#17171a'}),false); ceil.rotation.x=Math.PI/2; ceil.position.set(0,4.7,14); ceil.userData.noShadow=true;
  // steelwork: real I-sections (flanges and web), riveted look from the baked grain; fluorescent tubes in trays
  const ibeam=M({color:'#2d2a28'},{metal:.45,rough:.65,depth:.003,noise:.7}), lamp=new THREE.MeshBasicMaterial({color:'#f4f1e6'}), trayM=M({color:'#7d7f7c'},{metal:.6,rough:.5});
  const I=(w,h,t)=>[[-w/2,-h/2],[w/2,-h/2],[w/2,-h/2+t],[t/2,-h/2+t],[t/2,h/2-t],[w/2,h/2-t],[w/2,h/2],[-w/2,h/2],[-w/2,h/2-t],[-t/2,h/2-t],[-t/2,-h/2+t],[-w/2,-h/2+t]];
  for(const z of [1.1,-1.6]){ const b=add(sweepX(I(.2,.34,.03),90),ibeam,false); b.position.set(0,4.35,z); b.userData.noShadow=true;
    for(let x=-40;x<=40;x+=2.6){ const tr=add(rbox(2,.035,.13,.01,2),trayM,false); tr.position.set(x,4.175,z); tr.userData.noShadow=true;
      const l=add(new THREE.CylinderGeometry(.019,.019,1.85,12),lamp,false); l.rotation.z=Math.PI/2; l.position.set(x,4.14,z); } }
  const colG=sweepX(I(.3,.3,.035),4.7); colG.rotateZ(Math.PI/2);
  for(let x=-39;x<=39;x+=6.5){ const col=add(colG,ibeam,false); col.position.set(x,2.35,-4.7); }
  const key=new THREE.DirectionalLight('#fff6e6',1.05); key.position.set(-3,6,7); dio.add(key);
  const fill=new THREE.DirectionalLight('#dfe8ff',.3); fill.position.set(5,1.5,4); dio.add(fill);
  // the sections of the car side sit edge to edge, so paint runs straight across the joins
  dio.userData.env=.75; dio.userData.shadowBox=new THREE.Box3(new THREE.Vector3(-13,-1.3,-3.4),new THREE.Vector3(13,4.2,6));
  const segsS=surfaces.filter(S=>S.key.startsWith('train_'));
  segsS.forEach((S,i)=>{ S.nb=[segsS[i-1],segsS[i+1]].filter(Boolean); });
}

/* ----- Vacant Lot: the windowless side wall of an apartment building over an empty, fenced dirt lot.
   Old paint over cement parge — faded, streaked, cracked, peeled to brick in spots, with old buff patches.
   Every mark on the wall is placed once (in metres) and drawn at whatever detail each piece needs,
   so the paint area and the rest of the wall line up exactly. ----- */
const LOT={W:14, H:15, paintW:11, paintH:5.2};
function lotFeatures(){
  let seed=1987; const R=()=>{ seed=(seed*16807)%2147483647; return seed/2147483647; };
  const W=LOT.W, H=LOT.H, f={blot:[],streak:[],peel:[],crack:[],buff:[],anchor:[]};
  for(let i=0;i<70;i++) f.blot.push({x:R()*W,y:R()*H,r:.5+R()*2.6,d:R()<.5?-1:1,a:.04+R()*.08});
  for(let i=0;i<120;i++) f.streak.push({x:R()*W,y:H-R()*3.5,len:1+R()*7,w:.03+R()*.18,a:.03+R()*.07});
  for(let i=0;i<55;i++){ f.streak.push({x:R()*W,y:3.2+R()*(H-3.2),len:.4+R()*2.2,w:.02+R()*.08,a:.03+R()*.06}); }
  const peel=(x,y,sz,brick)=>{ const pts=[], n=9+(R()*6|0); for(let k=0;k<n;k++){ const a=k/n*Math.PI*2, rr=sz*(.55+R()*.6); pts.push([x+Math.cos(a)*rr*1.3,y+Math.sin(a)*rr*.8]); } f.peel.push({pts,brick}); };
  f.white=[]; for(let i=0;i<16;i++) f.white.push({x:R()*W,y:R()<.5?R()*5:R()*H,r:.5+R()*1.6});
  const crack=(x,y,len,dir,depth)=>{ const pts=[[x,y]]; let a=dir; for(let k=0;k<len/.07;k++){ a+=(R()-.5)*.7; x+=Math.cos(a)*.07; y+=Math.sin(a)*.07; pts.push([x,y]);
      if(depth<2&&R()<.025) crack(x,y,len*.35*R(),a+(R()<.5?1:-1)*(.6+R()*.6),depth+1); }
    f.crack.push({pts,w:depth?.6:1}); };
  crack(3.2,0,4.8,Math.PI/2.3,0); crack(8.4,5.2,3.6,-Math.PI/2.6,0); crack(.4,2.8,2.2,-.25,0); crack(12.9,.2,3.2,Math.PI/1.8,0); crack(6.2,4.9,1.6,-Math.PI/2.1,0);
  crack(5,11,5,-Math.PI/2.4,0); crack(10,14.6,4,-Math.PI/1.7,0); crack(1.5,8,2.5,.3,0);
  for(let i=0;i<14;i++) crack(R()*W,R()*H,.3+R()*.9,R()*Math.PI*2,1);
  // years of buffing: patches rolled on in whatever red was to hand, overlapping, most of them near the ground
  const REDS=['#8e2a22','#a3322a','#7a231d','#b23b2c','#962f2b','#843027','#a84034','#6f221e','#b54a3c','#9b2c25','#8a3b31','#c05443'];
  for(let i=0;i<20;i++){ const low=R()<.8, w=.6+R()*(low?3.6:5), h=.4+R()*(low?2.2:4), x=R()*W-.3, y=low?R()*4.6:4+R()*(H-5);
    f.buff.push({x,y,w,h,c:REDS[(R()*REDS.length)|0],a:.5+R()*.32,rough:R(),vert:R()<.5}); }
  for(const y of [6.1,9.1,12.1]) for(const x of [1.2,7,12.8]) f.anchor.push({x,y});
  return f;
}
const LOTF=lotFeatures();
// draw the part of the wall from x0..x1 / y0..y1 (metres, y up from the ground) at ppm pixels per metre
function lotWallCanvas(x0,y0,x1,y1,ppm,bump){
  const c=document.createElement('canvas'); c.width=Math.round((x1-x0)*ppm); c.height=Math.round((y1-y0)*ppm);
  const g=c.getContext('2d'), X=m=>(m-x0)*ppm, Y=m=>(y1-m)*ppm, f=LOTF, FOOT=.42;
  const BW=.215, BH=.073, J=Math.max(1,.011*ppm);                       // brick + joint size
  const hh=(a,b)=>{ const h=Math.sin(a*127.1+b*311.7)*43758.5453; return h-Math.floor(h); };
  // every brick in view, by its row/column number, so all pieces of the wall line up
  const bricks=fn=>{ for(let row=Math.floor(y0/BH)-1;row<=y1/BH;row++){ const off=row%2?BW/2:0, hdr=row%6===5;     // every 6th course is headers, like old NYC walls
      const w=hdr?BW/2:BW; for(let ix=Math.floor((x0-off)/w)-1;ix<=(x1-off)/w;ix++) fn(ix,row,off+ix*w,row*BH,w); } };
  const P=PHI.brick;
  const tiled=src=>{ const k=ppm*P.m/src.width; g.save(); g.translate(X(0),Y(LOT.H)); g.scale(k,k); g.fillStyle=g.createPattern(src,'repeat'); g.fillRect(-1e5,-1e5,2e5,2e5); g.restore(); };
  if(bump){
    if(P){ g.fillStyle='#808080'; g.fillRect(0,0,c.width,c.height); }     // the scanned brick supplies the relief; this adds cracks + footing
    else { g.fillStyle='#4e4e4e'; g.fillRect(0,0,c.width,c.height);             // joints sit back
    bricks((ix,row,x,y,w)=>{ const v=120+hh(ix,row)*26|0; g.fillStyle=`rgb(${v},${v},${v})`; g.fillRect(X(x)+J/2,Y(y+BH)+J/2,w*ppm-J,BH*ppm-J); }); }
    for(let i=0;i<c.width*c.height/16;i++){ const k=Math.random()<.5?0:255; g.fillStyle=`rgba(${k},${k},${k},.06)`; g.fillRect(Math.random()*c.width,Math.random()*c.height,2,2); }
    for(const k of f.crack){ g.strokeStyle='#2e2e2e'; g.lineWidth=Math.max(1.2,.008*ppm*k.w); g.beginPath(); k.pts.forEach(([x,y],i)=>i?g.lineTo(X(x),Y(y)):g.moveTo(X(x),Y(y))); g.stroke(); }
    g.fillStyle=P?'rgb(86,106,160)':'#727272'; g.fillRect(0,Y(FOOT),c.width,c.height-Y(FOOT));   // bluish = "not brick" for the baker
    return new THREE.CanvasTexture(c);
  }
  // mortar, then the bricks: mostly red, with burnt dark ones, pale ones and orange ones mixed in
  g.fillStyle='#8f887c'; g.fillRect(0,0,c.width,c.height);
  if(P) tiled(P.img);
  else bricks((ix,row,x,y,w)=>{
    const t=hh(ix,row), u=hh(ix+31,row+17), big=hh(Math.floor(ix/9),Math.floor(row/7));
    let r=148+u*34+big*14, gg=66+u*22+big*8, bb=50+u*16+big*6;
    if(t<.09){ r=92+u*22; gg=48+u*12; bb=42+u*10; } else if(t<.15){ r=184+u*18; gg=104+u*18; bb=76+u*14; } else if(t<.2){ r=128+u*14; gg=62+u*8; bb=62+u*10; }
    g.fillStyle=`rgb(${r|0},${gg|0},${bb|0})`; g.fillRect(X(x)+J/2,Y(y+BH)+J/2,w*ppm-J,BH*ppm-J);
    // old white paint / salt still clinging to some bricks
    let wv=0; for(const k of f.white){ const d=Math.hypot(x-k.x,y-k.y)/k.r; if(d<1) wv=Math.max(wv,1-d); }
    if(wv&&hh(ix+5,row+3)<wv*.75){ const a=.25+hh(ix+9,row+2)*.5, px=X(x)+J/2, py=Y(y+BH)+J/2, pw=w*ppm-J, ph=BH*ppm-J; g.fillStyle=`rgba(226,220,208,${a})`;
      g.fillRect(px+pw*hh(ix,row+40)*.3,py,pw*(.4+hh(ix+40,row)*.6),ph); }
  });
  let gr;
  // uneven weathering across the wall
  for(const b of f.blot){ const r=b.r*ppm; gr=g.createRadialGradient(X(b.x),Y(b.y),0,X(b.x),Y(b.y),r); const k=b.d>0?'235,215,190':'40,28,22'; gr.addColorStop(0,`rgba(${k},${b.a*1.2})`); gr.addColorStop(1,`rgba(${k},0)`); g.fillStyle=gr; g.fillRect(X(b.x)-r,Y(b.y)-r,r*2,r*2); }
  for(let i=0;i<c.width*c.height/9;i++){ const k=Math.random()<.55?20:255; g.fillStyle=`rgba(${k},${k-6},${k-14},${Math.random()*.09})`; g.fillRect(Math.random()*c.width,Math.random()*c.height,1.5,1.5); }
  // buffed spots: reds rolled straight over the brick. Thin paint, so the bricks still show through
  for(const b of f.buff){
    if(b.x>x1+.5||b.x+b.w<x0-.5||b.y>y1+.5||b.y+b.h<y0-.5) continue;
    const hh2=(a)=>{ const h=Math.sin(a*12.9898+b.x*78.233+b.y*37.719)*43758.5453; return h-Math.floor(h); };
    g.beginPath(); const n=28;
    for(let k=0;k<=n;k++){ const t=k/n; g.lineTo(X(b.x+b.w*t),Y(b.y+b.h+(hh2(k)-.5)*.1*b.rough)); }
    for(let k=0;k<=n;k++){ const t=k/n; g.lineTo(X(b.x+b.w+(hh2(k+40)-.5)*.12*b.rough),Y(b.y+b.h*(1-t))); }
    for(let k=0;k<=n;k++){ const t=k/n; g.lineTo(X(b.x+b.w*(1-t)),Y(b.y+(hh2(k+80)-.5)*.1*b.rough)); }
    for(let k=0;k<=n;k++){ const t=k/n; g.lineTo(X(b.x+(hh2(k+120)-.5)*.12*b.rough),Y(b.y+b.h*t)); }
    g.closePath(); g.globalAlpha=b.a; g.fillStyle=b.c; g.fill();
    g.save(); g.clip();
    for(let o=0,k=0;o<(b.vert?b.w:b.h);k++){ const wd=.14+hh2(k+300)*.22, al=.02+hh2(k+500)*.04;
      const t=b.vert?g.createLinearGradient(X(b.x+o),0,X(b.x+o+wd),0):g.createLinearGradient(0,Y(b.y+o),0,Y(b.y+o+wd)), col=hh2(k+200)<.5?'0,0,0':'255,215,195';
      t.addColorStop(0,`rgba(${col},0)`); t.addColorStop(.5,`rgba(${col},${al})`); t.addColorStop(1,`rgba(${col},0)`); g.fillStyle=t;
      if(b.vert) g.fillRect(X(b.x+o),Y(b.y+b.h),wd*ppm,b.h*ppm); else g.fillRect(X(b.x),Y(b.y+o+wd),b.w*ppm,wd*ppm);
      o+=wd*(.6+hh2(k+700)*.5); }
    g.restore(); g.globalAlpha=1; }
  // shadow in every joint, over paint and brick alike, so the wall keeps its relief
  if(P){ g.globalCompositeOperation='multiply'; tiled(P.ao); g.globalCompositeOperation='source-over'; }
  else { g.fillStyle='rgba(28,20,16,.3)';
  bricks((ix,row,x,y,w)=>{ g.fillRect(X(x)-J/2,Y(y+BH)-J/2,w*ppm,J*.75); g.fillRect(X(x)-J/2,Y(y+BH),J*.75,BH*ppm); });
  g.fillStyle='rgba(255,235,215,.07)'; bricks((ix,row,x,y,w)=>g.fillRect(X(x)+J/2,Y(y+BH)+J/2,w*ppm-J,Math.max(1,J*.5))); }
  // soot and rain streaks down from the roof line
  for(const st of f.streak){ gr=g.createLinearGradient(0,Y(st.y),0,Y(st.y-st.len)); gr.addColorStop(0,`rgba(22,16,14,${st.a*1.6})`); gr.addColorStop(1,'rgba(22,16,14,0)'); g.fillStyle=gr; g.fillRect(X(st.x),Y(st.y),st.w*ppm*1.6,st.len*ppm); }
  gr=g.createLinearGradient(0,Y(LOT.H),0,Y(LOT.H-1.2)); gr.addColorStop(0,'rgba(20,14,12,.5)'); gr.addColorStop(1,'rgba(20,14,12,0)'); g.fillStyle=gr; g.fillRect(0,Y(LOT.H),c.width,1.2*ppm);
  for(const k of f.crack){ g.strokeStyle='rgba(24,18,14,.7)'; g.lineWidth=Math.max(1,.005*ppm*k.w); g.beginPath(); k.pts.forEach(([x,y],i)=>i?g.lineTo(X(x),Y(y)):g.moveTo(X(x),Y(y))); g.stroke(); }
  for(const a of f.anchor){ g.save(); g.translate(X(a.x),Y(a.y)); g.fillStyle='#2b211c'; for(let k=0;k<4;k++){ g.rotate(Math.PI/2); g.beginPath(); g.moveTo(0,-.035*ppm); g.lineTo(.17*ppm,0); g.lineTo(0,.035*ppm); g.fill(); } g.restore();
    gr=g.createLinearGradient(0,Y(a.y),0,Y(a.y-1.4)); gr.addColorStop(0,'rgba(60,30,18,.4)'); gr.addColorStop(1,'rgba(60,30,18,0)'); g.fillStyle=gr; g.fillRect(X(a.x)-.03*ppm,Y(a.y),.06*ppm,1.4*ppm); }
  // damp and dirt climbing up from the ground, then the poured-concrete footing
  gr=g.createLinearGradient(0,Y(1.5),0,Y(FOOT)); gr.addColorStop(0,'rgba(40,30,22,0)'); gr.addColorStop(1,'rgba(40,30,22,.42)'); g.fillStyle=gr; g.fillRect(0,Y(1.5),c.width,(1.5-FOOT)*ppm);
  gr=g.createLinearGradient(0,Y(FOOT),0,Y(0)); gr.addColorStop(0,'#9a968d'); gr.addColorStop(.15,'#86827a'); gr.addColorStop(1,'#6f6b63'); g.fillStyle=gr; g.fillRect(0,Y(FOOT),c.width,c.height-Y(FOOT));
  g.fillStyle='rgba(25,20,16,.45)'; g.fillRect(0,Y(FOOT),c.width,Math.max(2,.012*ppm));
  for(let i=0;i<c.width*FOOT*ppm/40;i++){ const k=Math.random()<.6?25:230; g.fillStyle=`rgba(${k},${k},${k-8},${Math.random()*.16})`; g.fillRect(Math.random()*c.width,Y(FOOT)+Math.random()*FOOT*ppm,2,2); }
  for(let sx=Math.floor(x0/.7);sx<=x1/.7;sx++){ if(hh(sx,3)<.45) continue; const xx=sx*.7+hh(sx,8)*.5, len=FOOT*(.4+hh(sx,5)*.6);
    gr=g.createLinearGradient(0,Y(FOOT),0,Y(FOOT-len)); gr.addColorStop(0,'rgba(30,24,18,.35)'); gr.addColorStop(1,'rgba(30,24,18,0)'); g.fillStyle=gr; g.fillRect(X(xx),Y(FOOT),(.04+hh(sx,1)*.12)*ppm,len*ppm); }
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=4; return t;
}
function lotGroundTex(){
  const S=1024, c=document.createElement('canvas'); c.width=c.height=S; const g=c.getContext('2d');
  g.fillStyle='#6b5a43'; g.fillRect(0,0,S,S);
  for(let i=0;i<260;i++){ const x=Math.random()*S, y=Math.random()*S, r=20+Math.random()*110, gr=g.createRadialGradient(x,y,0,x,y,r), grass=Math.random()<.55;
    const col=grass?(Math.random()<.5?'86,104,48':'128,122,64'):(Math.random()<.5?'92,76,56':'120,104,80'); gr.addColorStop(0,`rgba(${col},.55)`); gr.addColorStop(1,`rgba(${col},0)`); g.fillStyle=gr; g.fillRect(x-r,y-r,r*2,r*2); }
  for(let i=0;i<26000;i++){ const x=Math.random()*S, y=Math.random()*S, v=Math.random(); g.strokeStyle=v<.5?`rgba(${70+Math.random()*50|0},${95+Math.random()*50|0},${40+Math.random()*20|0},.6)`:`rgba(${140+Math.random()*40|0},${130+Math.random()*30|0},${80},.45)`;
    g.lineWidth=1; g.beginPath(); g.moveTo(x,y); g.lineTo(x+(Math.random()-.5)*5,y-3-Math.random()*7); g.stroke(); }
  for(let i=0;i<5000;i++){ const v=90+Math.random()*90|0; g.fillStyle=`rgba(${v},${v-8},${v-20},.7)`; g.fillRect(Math.random()*S,Math.random()*S,2+Math.random()*3,2+Math.random()*2); }
  for(let i=0;i<40;i++){ g.fillStyle=['#d9d4c8','#3d6b8f','#a33','#e3c25a','#ddd'][i%5]; g.globalAlpha=.7; g.fillRect(Math.random()*S,Math.random()*S,3+Math.random()*7,2+Math.random()*4); } g.globalAlpha=1;
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; t.wrapS=t.wrapT=THREE.RepeatWrapping; t.anisotropy=4; return t;
}
function chainLinkTex(){
  const c=document.createElement('canvas'); c.width=c.height=64; const g=c.getContext('2d');
  g.strokeStyle='rgba(185,190,192,.95)'; g.lineWidth=3;
  g.beginPath(); g.moveTo(0,0); g.lineTo(64,64); g.moveTo(64,0); g.lineTo(0,64); g.moveTo(-32,0); g.lineTo(32,64); g.moveTo(32,0); g.lineTo(96,64); g.stroke();
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; t.wrapS=t.wrapT=THREE.RepeatWrapping; return t;
}
function weedTex(){
  const c=document.createElement('canvas'); c.width=128; c.height=128; const g=c.getContext('2d');
  for(let i=0;i<46;i++){ const x=64+(Math.random()-.5)*70, h=40+Math.random()*80, lean=(Math.random()-.5)*50;
    g.strokeStyle=`rgb(${70+Math.random()*80|0},${90+Math.random()*60|0},${30+Math.random()*30|0})`; g.lineWidth=1.5+Math.random()*2.5;
    g.beginPath(); g.moveTo(x,128); g.quadraticCurveTo(x+lean*.3,128-h*.6,x+lean,128-h); g.stroke(); }
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; return t;
}
function skylineTex(){
  const c=document.createElement('canvas'); c.width=2048; c.height=512; const g=c.getContext('2d');
  let gr=g.createLinearGradient(0,0,0,512); gr.addColorStop(0,'#6f8fb3'); gr.addColorStop(.6,'#b9c6cf'); gr.addColorStop(1,'#d9cfbd'); g.fillStyle=gr; g.fillRect(0,0,2048,512);
  for(let x=0;x<2048;){ const w=60+Math.random()*180, h=120+Math.random()*260; g.fillStyle=`rgb(${70+Math.random()*30|0},${68+Math.random()*25|0},${70+Math.random()*25|0})`; g.fillRect(x,512-h,w,h);
    g.fillStyle='rgba(230,220,180,.25)'; for(let wy=512-h+12;wy<500;wy+=22) for(let wx=x+8;wx<x+w-10;wx+=16) if(Math.random()<.5) g.fillRect(wx,wy,7,10);
    if(Math.random()<.3){ g.fillStyle='#4b3b30'; g.fillRect(x+w*.3,512-h-26,22,26); g.fillRect(x+w*.3-4,512-h-30,30,6); } x+=w+2; }
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; return t;
}
function buildLot(){
  const L=LOT, ppm=Math.min(260,Math.max(140,Q.px*.55)), half=L.paintW/2;
  scene.background=new THREE.Color('#9fb3c6');
  const add=(geo,mat,solid=true)=>{ const m=new THREE.Mesh(geo,mat); dio.add(m); if(solid){ solids.push(m); bases.push(m); } return m; };
  const brick={depth:.007,rough:.9,roughVar:.18,roughH:.1,noise:.05,fine:.1,cell:.12,ao:1.4}, g=Q.geo, N=makeNoise(77);
  const RB=PHI.brick, brickAt=(x0,y0)=>RB?{...brick,depth:.003,noise:.02,fine:.03,base:{n:RB.n,a:RB.a,tile:RB.m,origin:[x0+L.W/2,y0]}}:brick;
  const wallAt=(x0,y0,x1,y1,res,own=true)=>{ const m=add(new THREE.PlaneGeometry(x1-x0,y1-y0),M({map:lotWallCanvas(x0+L.W/2,y0,x1+L.W/2,y1,res,false)})); m.position.set((x0+x1)/2,(y0+y1)/2,0);
    if(own){ const h=lotWallCanvas(x0+L.W/2,y0,x1+L.W/2,y1,Math.min(res,110),true); fx.apply(m.material,fx.derive(h,{...brickAt(x0,y0),sizeM:[x1-x0,y1-y0]})); h.dispose(); }
    return m; };
  // the paint area: two sections side by side
  for(const [i,x0] of [[0,-half],[1,0]]){
    const m=wallAt(x0,0,x0+half,L.paintH,ppm,false);
    addSurface('lot_'+'ab'[i],half,L.paintH,m,lotWallCanvas(x0+L.W/2,0,x0+half+L.W/2,L.paintH,Math.min(ppm,RB?260:170),true),{dry:9,drip:1,pbr:brickAt(x0,0)});
  }
  // the rest of the wall, same marks at lower detail
  wallAt(-L.W/2,0,-half,L.paintH,90); wallAt(half,0,L.W/2,L.paintH,90); wallAt(-L.W/2,L.paintH,L.W/2,L.H,80);
  const stone=phMat('conc2',1/2.4,1/2.4,()=>M({color:'#3a3836'},{rough:.85,depth:.004,noise:.7}),{color:'#6b6964'});
  const coping=add(rbox(L.W+.3,.3,.5,.04,3),stone,false); coping.position.set(0,L.H+.15,-.1);
  const sideM=M({color:'#7a3b2e'},{rough:.9,depth:.004,noise:.7,cell:.2});
  for(const e of [-1,1]){ const side=add(new THREE.BoxGeometry(.4,L.H,8),sideM,false); side.position.set(e*(L.W/2+.2),L.H/2,-4); }
  // a cast-iron drain pipe down the wall, on brackets
  const iron=M({color:'#2c2623'},{metal:.5,rough:.6,depth:.002});
  const dp=add(new THREE.CylinderGeometry(.06,.06,L.H-.6,Math.round(20*g)+8),iron,false); dp.position.set(L.W/2-.45,(L.H-.6)/2+.3,.1);
  for(let y=1;y<L.H;y+=2.2){ const br=add(new THREE.TorusGeometry(.07,.014,8,24),iron,false); br.rotation.x=Math.PI/2; br.position.set(L.W/2-.45,y,.1); }
  const shoe=add(new THREE.TorusGeometry(.12,.06,12,20,Math.PI/2),iron,false); shoe.rotation.y=-Math.PI/2; shoe.position.set(L.W/2-.45,.3,.22);

  // the lot: real ground relief (mounds, ruts, a worn path), flat where it meets the footing
  const gh=(x,z)=>{ const ramp=Math.min(1,Math.max(0,(z-.3)/2)), path=Math.exp(-Math.pow((x-1.5-Math.sin(z*.35)*1.2)/1.1,2));
    return ramp*((N.fbm(x*.16+5,z*.16,4)-.5)*.7+(N.fbm(x*1.1,z*1.1,3)-.5)*.09)*(1-path*.6)-path*ramp*.05; };
  const gt=lotGroundTex(); gt.repeat.set(7,5);
  const gw=Math.round(60+200*g), gd=Math.round(50+150*g), gg=new THREE.PlaneGeometry(56,40,gw,gd), gp=gg.attributes.position;
  for(let i=0;i<gp.count;i++) gp.setZ(i,gh(gp.getX(i),20-gp.getY(i)));
  gg.computeVertexNormals();
  const ground=add(gg,phMat('mud',56/3.5,40/3.5,()=>M({map:gt},{rough:.95,roughVar:.1,depth:.03,cell:.25,noise:.5,fine:.4,ao:1.2})),false); ground.rotation.x=-Math.PI/2; ground.position.set(0,0,20);
  // grass and weeds: thousands of real blades, in clumps, thickest along the wall and the fences
  const blade=new THREE.PlaneGeometry(.016,1,1,5); blade.translate(0,.5,0);
  { const bp=blade.attributes.position; for(let i=0;i<bp.count;i++){ const y=bp.getY(i); bp.setX(i,bp.getX(i)*(1-y*.9)); bp.setZ(i,y*y*.32); } blade.computeVertexNormals(); }
  const clumps=[]; const R=N.rand;
  for(let i=0;i<34;i++) clumps.push([-L.W/2+.3+R()*(L.W-.6),.14+R()*.4,.32+R()*.3,26]);
  for(let i=0;i<90;i++){ const z=2.5+R()*19, x=(R()-.5)*14; if(Math.abs(x-1.5-Math.sin(z*.35)*1.2)<.9) continue; clumps.push([x,z,.4+R()*.6,44]); }
  for(let i=0;i<30;i++) clumps.push([(R()<.5?-1:1)*(L.W/2-.25-R()*.9),.8+R()*21,.55+R()*.6,50]);
  const per=g, total=Math.round(clumps.reduce((n,c)=>n+c[3],0)*per), grass=new THREE.InstancedMesh(blade,M({color:'#ffffff',side:THREE.DoubleSide},{rough:.7,plain:true}),total);
  { const mt=new THREE.Matrix4(), q=new THREE.Quaternion(), e=new THREE.Euler(), v=new THREE.Vector3(), sc=new THREE.Vector3(), col=new THREE.Color(); let k=0;
    for(const [cx,cz,cs,n] of clumps) for(let j=0;j<Math.round(n*per)&&k<total;j++){
      const a=R()*6.283, rr=Math.sqrt(R())*.28*cs, x=cx+Math.cos(a)*rr, z=cz+Math.sin(a)*rr, h=cs*(.35+R()*.75), dry=R();
      e.set((R()-.5)*.5,R()*6.283,(R()-.5)*.5); q.setFromEuler(e); sc.set(.8+R()*1.4,h,1); v.set(x,gh(x,z)-.01,z);
      grass.setMatrixAt(k,mt.compose(v,q,sc)); col.setRGB(.24+dry*.36,.36+dry*.2,.1+dry*.08); grass.setColorAt(k,col); k++; }
    grass.count=k; grass.instanceMatrix.needsUpdate=true; if(grass.instanceColor) grass.instanceColor.needsUpdate=true; }
  grass.frustumCulled=false; dio.add(grass);
  // junk: hollow cinder blocks, a treaded tire, a milk crate, rubble and loose bricks
  const cb=new THREE.Shape(); cb.moveTo(-.2,-.1); cb.lineTo(.2,-.1); cb.lineTo(.2,.1); cb.lineTo(-.2,.1); cb.closePath();
  for(const hx of [-.095,.095]){ const hp=new THREE.Path(); hp.moveTo(hx-.065,-.065); hp.lineTo(hx-.065,.065); hp.lineTo(hx+.065,.065); hp.lineTo(hx+.065,-.065); hp.closePath(); cb.holes.push(hp); }
  const cbG=new THREE.ExtrudeGeometry(cb,{depth:.19,bevelEnabled:true,bevelThickness:.006,bevelSize:.006,bevelSegments:2}); cbG.rotateX(-Math.PI/2);
  const block=phMat('conc2',1/1.2,1/1.2,()=>M({color:'#8d8a83'},{rough:.95,depth:.004,noise:.8,fine:.5,cell:.05,tile:.4}),{color:'#c9c6bf'});
  for(const [x,z,ry,tip] of [[-3.9,1.4,.3,0],[-3.45,1.55,-.1,0],[-3.7,1.45,.9,1],[4.8,2.6,.9,0]]){ const bk=add(cbG,block,false); bk.position.set(x,gh(x,z)+(tip?.2:0),z); bk.rotation.y=ry; if(tip) bk.rotation.z=.12; }
  const tg=new THREE.TorusGeometry(.3,.115,Math.round(10+14*g),Math.round(36+60*g)), tp=tg.attributes.position, tv=new THREE.Vector3();
  for(let i=0;i<tp.count;i++){ tv.fromBufferAttribute(tp,i); const ang=Math.atan2(tv.y,tv.x), rad=Math.hypot(tv.x,tv.y), out=Math.max(0,(rad-.3)/.115);   // tread blocks on the outer half
    const k=1+out*.035*(Math.sin(ang*44+tv.z*30)>0?1:-.4); tp.setXYZ(i,tv.x*k,tv.y*k,tv.z*(1-out*.25)); }
  tg.computeVertexNormals();
  const tire=add(tg,M({color:'#1b1b1c'},{rough:.82,depth:.002}),false); tire.rotation.x=-Math.PI/2+.12; tire.position.set(2.6,gh(2.6,2.2)+.11,2.2);
  const crate=add(rbox(.33,.28,.33,.012,3),M({color:'#2a5ca8'},{rough:.55}),false); crate.position.set(-1.2,gh(-1.2,3.2)+.14,3.2); crate.rotation.y=.5;
  const rockM=M({color:'#7b766c'},{rough:.95,plain:true}), rockGs=[rock(.1,N,1,g>=.6?3:2),rock(.1,N,5,g>=.6?3:2),rock(.1,N,9,g>=.6?3:2)];
  for(let i=0;i<Math.round(46*g)+10;i++){ const x=(R()-.5)*13, z=.5+R()*14, sc=.3+R()*R()*2.2, rk=add(rockGs[i%3],rockM,false); rk.scale.setScalar(sc); rk.rotation.set(R()*3,R()*6,R()*3); rk.position.set(x,gh(x,z)+.03*sc,z); }
  const brickM=M({color:'#8a4636'},{rough:.9,depth:.003,noise:.8,tile:.3});
  for(let i=0;i<9;i++){ const x=-5.6+R()*2.2, z=.5+R()*1.4, bk=add(rbox(.2,.062,.095,.006,2),brickM,false); bk.position.set(x,gh(x,z)+.03+(i%3===0?.06:0),z); bk.rotation.set((R()-.5)*.5,R()*6,(R()-.5)*.4); }
  // chain-link fences down both sides of the lot, and across the street end
  const link=chainLinkTex(), post=M({color:'#8d9294'},{metal:.8,rough:.45,env:1});
  const fence=(x0,z0,x1,z1)=>{ const len=Math.hypot(x1-x0,z1-z0), t=link.clone(); t.needsUpdate=true; t.repeat.set(len/.11,1.83/.11);
    const m=add(new THREE.PlaneGeometry(len,1.83),M({map:t,transparent:true,alphaTest:.35,side:THREE.DoubleSide},{metal:.8,rough:.5,plain:true,env:1}),false);
    m.position.set((x0+x1)/2,.92,(z0+z1)/2); m.rotation.y=-Math.atan2(z1-z0,x1-x0);
    const rail=add(new THREE.CylinderGeometry(.022,.022,len,12),post,false); rail.rotation.z=Math.PI/2; rail.rotation.y=-Math.atan2(z1-z0,x1-x0); rail.position.set((x0+x1)/2,1.84,(z0+z1)/2);
    const n=Math.ceil(len/3); for(let k=0;k<=n;k++){ const px=x0+(x1-x0)*k/n, pz=z0+(z1-z0)*k/n, p=add(new THREE.CylinderGeometry(.032,.032,2.1,16),post,false); p.position.set(px,.85,pz);
      const cap=add(new THREE.SphereGeometry(.04,14,8,0,Math.PI*2,0,Math.PI/2),post,false); cap.position.set(px,1.9,pz); } };
  fence(-L.W/2-.1,.05,-L.W/2-.1,24); fence(L.W/2+.1,.05,L.W/2+.1,24); fence(-L.W/2-.1,24,L.W/2+.1,24);
  dio.userData.shadowBox=new THREE.Box3(new THREE.Vector3(-8.6,-.4,-.6),new THREE.Vector3(8.6,7.5,12));
  // the city behind
  const sky=add(new THREE.PlaneGeometry(160,40),new THREE.MeshBasicMaterial({map:skylineTex()}),false); sky.position.set(0,14,-40);
  const sun=new THREE.DirectionalLight('#fff1d6',1.15); sun.position.set(-10,8.5,9); dio.add(sun);   // a low afternoon sun: long soft shadows
  const fill=new THREE.DirectionalLight('#cfdcff',.35); fill.position.set(6,4,6); dio.add(fill);
  const segsS=surfaces.filter(S=>S.key.startsWith('lot_')); segsS.forEach((S,i)=>{ S.nb=[segsS[i-1],segsS[i+1]].filter(Boolean); });
}

/* ----- Container Yard ----- */
async function buildContainer(variant){
  scene.background=new THREE.Color('#121214');
  let root; try{ root=await loadGLB('/models/container.glb'); }catch(e){ toast('Couldn’t load the container'); return; }
  root.scale.setScalar(.01);   // model is in centimetres
  const body=(DIORAMAS['container-1'].variants[variant]||DIORAMAS['container-1'].variants.red)[1];
  root.updateMatrixWorld(true); const ws=new THREE.Vector3();
  root.traverse(o=>{ if(o.isMesh&&o.material){ const alum=/alum/i.test(o.material.name||''); o.getWorldScale(ws); o.material=weather(M({color:new THREE.Color(alum?'#9a9ea2':body)},{metal:alum?.75:.3,rough:alum?.4:.55,env:1}),{scale:.01,grime:alum?.2:.45,bump:.7,scan:alum?null:PHI.pmetal,scanScale:ws.x}); } });
  dio.userData.env=.8;
  setupModel(root);
  addModelSurfaces(root,'container',['front','left','right']);
}
async function buildTruck(){
  scene.background=new THREE.Color('#121214');
  let root; try{ root=await loadGLB('/models/truck.glb'); }catch(e){ toast('Couldn’t load the truck'); return; }
  root.updateMatrixWorld(true); const ws=new THREE.Vector3();
  root.traverse(o=>{ if(o.isMesh&&o.material){ const map=o.material.map; if(map) map.colorSpace=THREE.SRGBColorSpace; o.getWorldScale(ws);
    o.material=M({map:map||null,color:map?0xffffff:0xdddddd,side:THREE.DoubleSide},{rough:.6,metal:.12,depth:.002,noise:.04,fine:.06,sizeM:[2.5,2.5],env:.6});
    if(PHI.pmetal) weather(o.material,{scale:1,grime:0,bump:0,scan:PHI.pmetal,scanScale:ws.x,scanColor:.45,scanMask:true,keepBake:true}); } });
  dio.userData.env=.8;   // some of the model's wheel faces point inward; draw both sides so you see the tyre's outside, not its inside
  // the flat, door-less side of the cargo box faces you (cab on the left, cargo doors on the right)
  root.rotation.y=Math.PI/2;
  setupModel(root);
  addModelSurfaces(root,'truck',['left','back']);
}
// every model spot: centred on a pivot (for the slight rotate), lit from the side so its shape reads
let dioPivot=null;
function setupModel(root){
  const box=new THREE.Box3().setFromObject(root), c=box.getCenter(new THREE.Vector3());
  root.position.set(-c.x,-c.y,-c.z);
  dioPivot=new THREE.Group(); dioPivot.position.set(0,c.y-box.min.y,0); dioPivot.add(root); dio.add(dioPivot);
  const key=new THREE.DirectionalLight('#fff4e0',1.1); key.position.set(-6,4,5); dio.add(key);
  const fill=new THREE.DirectionalLight('#dfe8ff',.35); fill.position.set(6,2,3); dio.add(fill);
  dioPivot.updateMatrixWorld(true); fitBox=new THREE.Box3().setFromObject(root);
}
// slight rotate: Shift+drag (PC) or press-and-hold then drag (touch)
const ROT={yaw:.44,pitch:.14};
const tilt={y:0,x:0};
function rotateModel(dx,dy){ if(!dioPivot) return;
  tilt.y=Math.max(-ROT.yaw,Math.min(ROT.yaw,tilt.y+dx*.004));
  tilt.x=Math.max(-ROT.pitch,Math.min(ROT.pitch,tilt.x+dy*.003)); }
function easeTilt(dt){ if(!dioPivot) return; const r=dioPivot.rotation, k=1-Math.exp(-dt*12);
  if(Math.abs(r.y-tilt.y)<1e-4&&Math.abs(r.x-tilt.x)<1e-4) return;
  r.y+=(tilt.y-r.y)*k; r.x+=(tilt.x-r.x)*k; dioPivot.updateMatrixWorld(true); }
function straighten(animate){ tilt.x=tilt.y=0; if(!animate&&dioPivot){ dioPivot.rotation.set(0,0,0); dioPivot.updateMatrixWorld(true); } }
// Tilt button: while it's on, dragging tilts instead of painting (pen, finger or mouse)
let tiltMode=false;
function setTiltMode(on){ tiltMode=on; $('#tiltBtn').classList.toggle('on',on); if(on) toast('Tilt on — drag to angle the wall. Tap Tilt again to paint.'); }


/* =====================================================================
   ANDROID APP — back button + app version in Settings
   ===================================================================== */
// The app calls this on the back button. Close the top-most thing; return true if we handled it.
window.benchBack=()=>{
  const ms=document.querySelectorAll('.modal'); if(ms.length){ ms[ms.length-1].click(); return true; }
  if(document.querySelector('.camOv')){ dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})); return true; }
  if(typeof picking!=='undefined'&&picking){ setPicking(false); return true; }
  if(side.classList.contains('open')){ openSide(false); return true; }
  if(sheets.some(s=>!$(s).classList.contains('hidden'))){ closeSheets(); return true; }
  if(chatOpen){ setChatOpen(false); return true; }
  if(state.mode==='paint'&&Room.active()){ Room.leaveAsk(); return true; }
  if(state.mode==='wall'){ showHome(); return true; }
  if(state.mode==='paint'){
    try{ if(typeof stroke!=='undefined'&&stroke) endStroke(); }catch{}
    const go=()=>showHome();
    if(surfaces.some(S=>S.painted)) saveDraft().catch(()=>{}).finally(go); else go();
    return true;
  }
  return false;
};
(()=>{
  const g=$('#appGroup'); if(!g) return;
  const isAndroid=/Android/i.test(navigator.userAgent);
  if(IN_APP){
    let v='?'; try{ v=window.BenchApp.version(); }catch{}
    $('#appVer').textContent=`App ${v} · game v${MY_VERSION}`;
    $('#appCheck').onclick=()=>{ try{ window.BenchApp.checkUpdate(); }catch{ toast('Update check failed'); } };
    $('#appGet').classList.add('hidden'); g.classList.remove('hidden');
  } else if(isAndroid){
    $('#appVer').textContent='Play full-screen with the Android app. It updates itself.';
    $('#appCheck').classList.add('hidden'); g.classList.remove('hidden');
  }
})();


/* =====================================================================
   ROOMS — up to 4 writers on the same spot, live. Every stroke is sent as data (Rec) and painted
   on everyone else's wall as it happens. 3 public walls keep their paint forever; player rooms close
   a few minutes after the last person leaves. Someone joining loads the room's latest snapshot
   (a picture of the walls) and replays the strokes made since.
   ===================================================================== */
var Room=(()=>{
  let ws=null, R=null, pw='', me='', host=null, players=[], ready=false, leaving=false, tries=0, retryT=0, pingT=0;
  let snapSeq=0, applied=0, ord=1, snapWant=false, snapBusy=false, tail=[], tailDone=false, snapLoaded=false;
  const remote=new Map();      // strokes others are painting right now: id → {tag, c, q, all, ended, seq}
  const kept=new Map();        // finished strokes from others (for their undo): id → {r, snaps, undone}
  const touch=new Map();       // tile → last time someone else's paint landed on it
  const mySeq=new Map(), unacked=new Set();
  const labels=new Map();      // tag → name label element
  const KEEP=40;

  const send=o=>{ if(ws&&ws.readyState===1) try{ ws.send(JSON.stringify(o)); }catch{} };
  const spotName=sp=>{ const [b,v]=String(sp||'').split(':'), d=DIORAMAS[b]; if(!d) return sp; return d.variants&&v&&d.variants[v]?`${d.name} · ${d.variants[v][0]}`:d.name; };

  // my strokes → the room
  Rec.on(m=>{
    if(!R||!ready) return;
    if(m.type==='begin'){ unacked.add(m.stroke.id); send({type:'begin',id:m.stroke.id,stroke:m.stroke}); }
    else if(m.type==='chunk') send({type:'chunk',id:m.id,s:m.s,final:m.final});
    else if(m.type==='cancel'){ unacked.delete(m.id); send({type:'cancel',id:m.id}); }
    else if(m.type==='undo'||m.type==='redo') send({type:m.type,id:m.id});
  });

  function resetState(){
    for(const e of remote.values()) paint.giveTiles(e.c.st.snaps); remote.clear();
    for(const k of kept.values()) if(k.snaps) paint.giveTiles(k.snaps); kept.clear();
    touch.clear(); mySeq.clear(); unacked.clear(); tail=[]; tailDone=false; snapLoaded=false; ready=false; snapWant=false;
    for(const l of labels.values()) l.remove(); labels.clear();
  }
  function keep(id,r,snaps){
    kept.set(id,{r,snaps,undone:false});
    while(kept.size>KEEP){ const [k,v]=kept.entries().next().value; if(v.snaps) paint.giveTiles(v.snaps); kept.delete(k); }
  }

  // ---------- joining ----------
  async function join(room,password=''){
    if(R) leave(true);
    if(stroke) endStroke();
    if(state.mode==='paint'&&surfaces.some(S=>S.painted)) try{ await saveWork('draft','Autosaved draft'); }catch{}   // your own piece stays safe
    R={...room}; pw=password; leaving=false; tries=0; resetState();
    await enterPaint(room.spot); state.parent=null; updateBanner(); clearSurfaces(); resetView();
    try{ sessionStorage.setItem('bench.room',JSON.stringify({id:room.id,pw})); }catch{}
    bar(); connect();
  }
  function connect(){
    clearTimeout(retryT);
    const url=(location.protocol==='https:'?'wss://':'ws://')+location.host+'/api/room?id='+encodeURIComponent(R.id)+'&pw='+encodeURIComponent(pw)+(authToken?'&token='+encodeURIComponent(authToken):'');
    try{ ws=new WebSocket(url); }catch{ return lost(); }
    const mine=ws;
    ws.onmessage=e=>{ if(ws!==mine) return; let m; try{ m=JSON.parse(e.data); }catch{ return; } onMsg(m); };
    ws.onclose=()=>{ if(ws===mine&&R&&!leaving) lost(); };
    clearInterval(pingT); pingT=setInterval(()=>send({type:'ping'}),25000);
  }
  function lost(){
    // connection dropped → start over from the room's current state
    if(!R||leaving) return; ready=false; bar();
    if(++tries>6){ toast('Lost the room connection'); leave(); showWall(); return; }
    retryT=setTimeout(()=>{ if(!R) return; resetState(); clearSurfaces(); connect(); },Math.min(8000,1000*tries));
  }
  function onMsg(m){
    switch(m.type){
      case 'denied': {
        const r=R; leave(true);
        showWall(); toast(m.reason,3500);
        if(/password/i.test(m.reason)) askPassword(r);
        break; }
      case 'welcome':
        tries=0; R={...R,...m.room}; me=m.you; host=m.host; players=m.players||[]; snapSeq=applied=m.snap.seq;
        for(const l of m.live||[]) remote.set(l.id,{tag:l.tag,c:begun(l.head),q:[...l.s],all:[...l.s],ended:false,seq:0});
        loadSnap(m.snap); bar(); break;
      case 'tail': tail.push(...m.strokes); if(m.done){ tailDone=true; finishLoad(); } break;
      case 'players': players=m.players||[]; host=m.host; bar(); syncPeople(); break;
      case 'begin': remote.set(m.stroke.id,{tag:m.tag,c:begun(m.stroke),q:[],all:[],ended:false,seq:0}); break;
      case 'chunk': { const e=remote.get(m.id); if(e){ e.q.push(...m.s); e.all.push(...m.s); } break; }
      case 'end': { const e=remote.get(m.id); if(e){ e.ended=true; e.seq=m.seq; } else applied=Math.max(applied,m.seq); break; }
      case 'ack': unacked.delete(m.id); mySeq.set(m.id,m.seq); applied=Math.max(applied,m.seq); if(snapWant) trySnap(); break;
      case 'cancel': { const e=remote.get(m.id); if(e){ paint.flush(); restore(e.c.st.snaps); paint.giveTiles(e.c.st.snaps); remote.delete(m.id); } break; }
      case 'undo': { const k=kept.get(m.id); if(k&&!k.undone&&k.snaps){ paint.flush(); restore(k.snaps); paint.giveTiles(k.snaps); k.snaps=null; k.undone=true; } break; }
      case 'redo': { const k=kept.get(m.id); if(k&&k.undone){ paint.flush(); const c=begun(k.r), mine=paint.curSnaps; paint.curSnaps=c.st.snaps; paint.dripsOn=false; strokeEmit(c,k.r.s); paint.flush(c.st.snaps); paint.curSnaps=mine; paint.dripsOn=state.drips; k.snaps=c.st.snaps; k.undone=false; markTouch(c.st.snaps); ord++; needRender=true; } break; }
      case 'buff':
        if(stroke) cancelStroke();
        resetBuffers(); clearSurfaces(); snapSeq=applied=m.seq; needRender=true;
        toast(m.tag===me?'Wall buffed for everyone':`${m.tag==='SERVER'?'An admin':m.tag} buffed the wall`); break;
      case 'snapped': snapSeq=m.seq; break;
      case 'snapReq': snapWant=true; trySnap(); break;
      case 'locked': toast('That stroke is locked in now — too far back to undo'); break;
      case 'notice': toast(m.text,2800); break;
      case 'kicked': case 'closed': { const why=m.reason; leave(true); toast(why,4000); showHome(); break; }
    }
  }
  function resetBuffers(){ for(const e of remote.values()) paint.giveTiles(e.c.st.snaps); remote.clear(); for(const k of kept.values()) if(k.snaps) paint.giveTiles(k.snaps); kept.clear(); touch.clear(); }
  function begun(head){ const c=strokeCtx(head); paint.beginStroke(c.st); return c; }
  async function loadSnap(sn){
    try{
      for(const k of sn.keys||[]){
        const S=surfaces.find(q=>q.key===k); if(!S) continue;
        const r=await fetch(`/api/file/r/${R.id}/${sn.seq}/layer_${k}.png`); if(!r.ok) continue;
        if(!R) return; paint.load(S,await createImageBitmap(await r.blob()));
      }
    }catch{}
    snapLoaded=true; needRender=true; finishLoad();
  }
  async function finishLoad(){
    if(!snapLoaded||!tailDone||ready||!R) return;
    const list=tail; tail=[]; const t0=performance.now(), dw=paint.dripsOn;
    if(list.length>20) toast(`Catching up… (${list.length} strokes)`,4000);
    for(let i=0;i<list.length;i++){
      const {seq,tag,r}=list[i]; if(!R) return;
      if(r.s&&r.s.length){ const c=begun(r); paint.curSnaps=c.st.snaps; paint.dripsOn=false; strokeEmit(c,r.s); paint.flush(c.st.snaps); keep(r.id,r,c.st.snaps); if(tag===me) mySeq.set(r.id,seq); }
      applied=Math.max(applied,seq);
      if(performance.now()-t0>30*(1+i/8|0)){ paint.dripsOn=dw; needRender=true; await new Promise(f=>requestAnimationFrame(f)); }
    }
    paint.dripsOn=dw; paint.curSnaps=null; ready=true; needRender=true; bar();
    toast(`You're in ${R.name}${players.length>1?` with ${players.filter(p=>p.tag!==me).map(p=>p.tag).join(', ')}`:''}`,3000);
    if(snapWant) trySnap();
  }

  // ---------- every frame: paint what the others sprayed since last frame ----------
  function markTouch(snaps){ if(snaps) for(const k of snaps.keys()) touch.set(k,ord); }
  function tick(){
    if(!R||!ready||!remote.size) return false;
    let any=false; const mine=paint.curSnaps, dw=paint.dripsOn;
    for(const [id,e] of remote){
      if(!e.q.length&&!e.ended) continue;
      if(!any){ paint.flush(); any=true; }                 // my own paint first, into my undo
      if(e.q.length){ paint.curSnaps=e.c.st.snaps; paint.dripsOn=!!e.c.r.drips; strokeEmit(e.c,e.q); e.q.length=0; paint.flush(e.c.st.snaps); markTouch(e.c.st.snaps); }
      if(e.ended){ remote.delete(id); keep(id,{...e.c.r,s:e.all},e.c.st.snaps); applied=Math.max(applied,e.seq); }
    }
    paint.curSnaps=mine; paint.dripsOn=dw;
    if(any){ ord++; needRender=true; if(snapWant) trySnap(); }
    return any;
  }
  // a little name tag where each other writer is spraying
  function labelsTick(){
    if(!R) return; const now=performance.now();
    for(const e of remote.values()){ const p=e.c.pos; if(!p) continue;
      let l=labels.get(e.tag); if(!l){ l=el('div','roomTag',e.tag); document.body.append(l); labels.set(e.tag,l); }
      _mv.set(-p.S.wM/2+p.px/PX,p.S.hM/2-p.py/PX,0); p.S.mesh.localToWorld(_mv); _mv.project(camera);
      const rc=view.getBoundingClientRect();
      l.style.transform=`translate(${(rc.left+(_mv.x+1)/2*rc.width).toFixed(1)}px,${(rc.top+(1-_mv.y)/2*rc.height).toFixed(1)}px)`; l._at=now; l.classList.add('on'); }
    for(const l of labels.values()) if(now-(l._at||0)>1400) l.classList.remove('on');
  }

  // ---------- undo rules: your own strokes, as long as nobody painted over them since ----------
  function undoBlock(s,isRedo){
    for(const r of s.rec||[]){
      if(r.buff) return 'A buff can’t be undone in a room';
      if(unacked.has(r.id)) return 'One sec — still sending that stroke';
      const q=mySeq.get(r.id); if(q&&q<=snapSeq) return 'That stroke is locked in now — too far back to undo';
    }
    const since=s.ord??0;
    for(const k of s.keys()) if((touch.get(k)??-1)>=since) return isRedo?'Someone painted there since — can’t redo it':'Someone painted over that — can’t undo it';
    return null;
  }

  // ---------- snapshots: when asked, upload a picture of the walls ----------
  function trySnap(){
    if(!snapWant||snapBusy||!R||!ready) return;
    if(stroke||unacked.size||remote.size||paint.busy){ clearTimeout(trySnap._t); trySnap._t=setTimeout(trySnap,1500); return; }
    snapBusy=true; snapWant=false; const id=R.id, seq=applied;
    (async()=>{
      try{
        const fd=new FormData(); for(const S of surfaces) if(S.painted) fd.append('layer_'+S.key,await toBlob(paint.readCanvas(S)),S.key+'.png');
        if(R&&R.id===id) await api(`/api/room/snap?id=${id}&seq=${seq}`,{method:'POST',body:fd});
      }catch{}
      snapBusy=false;
    })();
  }

  // ---------- leaving ----------
  function leave(quiet){
    if(!R) return; leaving=true; clearTimeout(retryT); clearInterval(pingT);
    try{ if(ws) ws.close(1000,'leave'); }catch{} ws=null;
    if(stroke) cancelStroke();
    resetState(); R=null; host=null; players=[];
    try{ sessionStorage.removeItem('bench.room'); }catch{}
    clearSurfaces(); bar(); needRender=true;
    if(!quiet) toast('Left the room');
  }
  function leaveAsk(){ confirmBox('Leave the room?','The room keeps the paint. Save or post first if you want your own copy.','Leave',()=>showHome()); }
  function buffAsk(){
    if(R.pub&&state.me.role!=='admin'){ toast('Only admins can buff a public wall'); return; }
    if(!R.pub&&host!==me&&state.me.role!=='admin'){ toast('Only the host can buff the room'); return; }
    confirmBox('Buff the wall for everyone?','This wipes all paint in the room for every writer. It can’t be undone.','Buff it',()=>send({type:'buff'}));
  }
  async function resume(b){
    try{ const d=await api('/api/rooms'); const r=d.rooms.find(x=>x.id===b.id); if(r) return join(r,b.pw||''); }catch{}
    try{ sessionStorage.removeItem('bench.room'); }catch{}
  }

  // ---------- the bar along the top while you're in a room ----------
  function bar(){
    const b=$('#roomBar'); if(!b) return;
    if(!R){ b.classList.add('hidden'); return; }
    b.classList.remove('hidden'); b.innerHTML='';
    const nm=el('span','rbName'); nm.append(el('i','rbDot'+(ready?' on':'')), el('b',null,R.name));
    const ppl=el('button','rbPeople'); ppl.title='Who’s here';
    ppl.append(el('span',null,ready?`${players.length}/${R.max||4}`:'Joining…'));
    ppl.onclick=people;
    const out=el('button','rbLeave','Leave'); out.onclick=leaveAsk;
    b.append(nm,ppl,out);
  }
  let peopleBox=null;
  function people(){
    modal((b,close)=>{ peopleBox={b,close}; renderPeople(); },{narrow:true,onDismiss:()=>peopleBox=null});
  }
  function renderPeople(){
    if(!peopleBox||!R) return; const {b,close}=peopleBox; b.innerHTML='';
    b.append(el('h3',null,R.name), el('p','note',`${spotName(R.spot)} · ${R.pub?'Public wall — the paint stays here':'Hosted by '+(host||'—')} · ${players.length}/${R.max||4} writers`));
    const list=el('div','roomPeople');
    for(const p of players){
      const row=el('div','rpRow'), t=el('b','link role-'+(p.role||'player'),p.tag); t.dataset.tag=p.tag;
      row.append(t); if(p.tag===host) row.append(el('small',null,'host')); if(p.tag===me) row.append(el('small',null,'you'));
      if((host===me||state.me.role==='admin')&&p.tag!==me){ const k=el('button','btn small danger','Remove'); k.onclick=()=>confirmBox(`Remove ${p.tag}?`,'They can’t come back into this room.','Remove',()=>send({type:'kick',tag:p.tag})); row.append(k); }
      list.append(row);
    }
    const r=el('div','row'); r.style.justifyContent='flex-end'; r.style.marginTop='14px';
    const c=el('button','btn','Close'); c.onclick=()=>{ peopleBox=null; close(); }; r.append(c);
    b.append(list,r);
  }
  function syncPeople(){ renderPeople(); }

  return { join, leave, leaveAsk, buffAsk, resume, tick, labels:labelsTick, undoBlock, spotName,
    active:()=>!!R, loading:()=>!!R&&!ready, id:()=>R&&R.id, ord:()=>ord, current:()=>R };
})();

// ---------- the rooms list ----------
let roomList=[], roomsView=null;
function setRooms(list){ roomList=list||[]; if(roomsView) roomsView(); if(state.mode==='home') renderHomeTiles(); }
function askPassword(room){
  modal((b,close)=>{
    b.append(el('h3',null,room.name), el('p','note','This room has a password.'));
    const f=document.createElement('form'); const i=document.createElement('input'); i.type='password'; i.placeholder='Password'; i.maxLength=32; i.autocomplete='off'; i.className='roomInput';
    const r=el('div','row'); r.style.justifyContent='flex-end'; r.style.marginTop='14px';
    const c=el('button','btn','Cancel'); c.type='button'; c.onclick=close; const go=el('button','btn primary','Join'); r.append(c,go);
    f.append(i,r); f.onsubmit=e=>{ e.preventDefault(); if(!i.value) return; close(); Room.join(room,i.value); };
    b.append(f); setTimeout(()=>i.focus(),50);
  },{narrow:true});
}
function openRooms(){
  modal((b,close)=>{
    const done=()=>{ roomsView=null; close(); };
    roomsView=()=>{
      if(!b.isConnected){ roomsView=null; return; }
      b.innerHTML='';
      const pubs=roomList.filter(r=>r.vis!=='friends'), frs=roomList.filter(r=>r.vis==='friends');
      const head=el('div','roomsHead'); head.append(el('h3',null,'Rooms'), el('span','count',`${pubs.length} / 15`));
      b.append(head, el('p','note','Paint live with up to 4 writers. Public walls keep their paint for good; player rooms close a few minutes after everyone leaves.'));
      const list=el('div','roomList');
      if(frs.length){ list.append(el('div','roomSec','Friends’ sessions')); }
      for(const r of [...frs,...pubs]){
        if(r===pubs[0]&&frs.length) list.append(el('div','roomSec','Public rooms'));
        const full=r.players.length>=r.max, here=Room.id()===r.id;
        const row=el('div','roomRow'+(r.pub?' pub':'')+(here?' here':''));
        const info=el('div','rrInfo'), top=el('div','rrTop');
        top.append(el('b',null,r.name)); if(r.locked) top.append(el('span','rrLock','🔒')); if(r.pub) top.append(el('span','rrPub','PUBLIC')); if(r.vis==='friends') top.append(el('span','rrPub fr','FRIENDS'));
        info.append(top, el('small',null,`${Room.spotName(r.spot)}${r.pub?'':' · host '+(r.host||'—')}`));
        if(r.players.length) info.append(el('small','rrWho',r.players.join(' · ')));
        const n=el('span','rrCount'+(full?' full':''),`${r.players.length}/${r.max}`);
        const go=el('button','btn small'+(here?'':' primary'),here?'Here':full?'Full':'Join'); go.disabled=here||full;
        go.onclick=()=>{ done(); if(r.locked&&r.host!==state.me.tag&&state.me.role!=='admin') askPassword(r); else Room.join(r); };
        row.append(info,n,go); list.append(row);
      }
      const foot=el('div','row'); foot.style.justifyContent='space-between'; foot.style.marginTop='14px';
      const host=el('button','btn primary','Host a room'); host.disabled=pubs.length>=15; host.onclick=()=>{ done(); hostRoom(); };
      const c=el('button','btn','Close'); c.onclick=done; foot.append(host,c);
      b.append(list,foot);
    };
    const v=roomsView; setTimeout(()=>{ if(roomsView===v) v(); },0);    // once the pop-up is on screen
    api('/api/rooms').then(d=>setRooms(d.rooms)).catch(()=>{});
  },{onDismiss:()=>roomsView=null});
}
function hostRoom(){
  modal((b,close)=>{
    b.append(el('h3',null,'Host a room'), el('p','note','You can remove anyone from your room. It closes a few minutes after everyone leaves.'));
    const f=document.createElement('form'); f.className='roomForm';
    const field=(label,input)=>{ const l=el('label','rfField'); l.append(el('span',null,label),input); return l; };
    const name=document.createElement('input'); name.maxLength=24; name.value=`${state.me.tag}'s room`; name.className='roomInput';
    const spot=document.createElement('select'); spot.className='roomInput';
    for(const [id,d] of Object.entries(DIORAMAS)){ if(d.hidden) continue;
      if(d.variants) for(const [v,[nm]] of Object.entries(d.variants)){ const o=document.createElement('option'); o.value=id+':'+v; o.textContent=`${d.name} · ${nm}`; spot.append(o); }
      else { const o=document.createElement('option'); o.value=id; o.textContent=d.name; spot.append(o); } }
    if(state.diorama) spot.value=state.diorama;
    const max=document.createElement('select'); max.className='roomInput'; for(const n of [2,3,4]){ const o=document.createElement('option'); o.value=n; o.textContent=`${n} writers`; max.append(o); } max.value='4';
    const pass=document.createElement('input'); pass.type='password'; pass.maxLength=32; pass.placeholder='Optional'; pass.autocomplete='new-password'; pass.className='roomInput';
    f.append(field('Room name',name), field('Spot',spot), field('Writers',max), field('Password',pass));
    const r=el('div','row'); r.style.justifyContent='flex-end'; r.style.marginTop='16px';
    const c=el('button','btn','Cancel'); c.type='button'; c.onclick=close; const go=el('button','btn primary','Open room'); r.append(c,go); f.append(r);
    f.onsubmit=async e=>{ e.preventDefault(); go.disabled=true;
      try{ const d=await api('/api/rooms',{json:{name:name.value,spot:spot.value,max:+max.value,password:pass.value}}); close();
        Room.join({id:d.id,name:name.value.trim(),spot:spot.value,max:+max.value,pub:false,host:state.me.tag,locked:!!pass.value,players:[]},pass.value);
      }catch(err){ go.disabled=false; toast(err.message,3500); } };
    b.append(f); setTimeout(()=>name.select(),50);
  },{narrow:true});
}


/* =====================================================================
   CREWS — one crew per writer. The leader invites, removes, hands it over and sets it open or invite-only.
   ===================================================================== */
state.crew=null; state.crewInvites=[];
function setCrew(d){
  if(d.propped) state.propped=new Set(d.propped);
  if(d.lvl) setLevel(d.lvl);
  if(state.mode==='home') setTimeout(renderHomeTiles,0);
  state.crew=d.crew||null; state.crewInvites=d.crewInvites||[];
  const b=$('#crewBadge'); if(b){ const n=state.crewInvites.length; b.textContent=n?`${n} invite${n>1?'s':''}`:''; b.classList.toggle('hidden',!n); }
  if(crewView) crewView();
}
let crewView=null;
async function refreshCrew(){ try{ setCrew(await api('/api/me')); }catch{} }
const crewDo=async(body,ok)=>{ try{ const r=await api('/api/crew',{json:body}); if(ok) toast(ok); await refreshCrew(); return r; }catch(e){ toast(e.message,3500); return null; } };
// chat: tap a crew tag to see the crew
document.addEventListener('click',e=>{ const c=e.target.closest&&e.target.closest('.chatCrew'); if(c&&c.dataset.crew) openCrewPage(c.dataset.crew); });
function openCrew(){ if(state.crew) openCrewPage(state.crew.tag); else openCrews(); }

function openCrews(){
  modal((b,close)=>{
    const done=()=>{ crewView=null; close(); };
    let crews=null;
    const render=()=>{
      b.innerHTML=''; b.append(el('h3',null,'Crews'), el('p','note','Start your own crew or join one. You can be in one crew at a time, up to 20 writers each.'));
      if(state.crewInvites.length){
        const inv=el('div','crewInvites'); inv.append(el('h4',null,'Invites'));
        for(const i of state.crewInvites){
          const row=el('div','crewRow inv'), info=el('div','crInfo'); info.append(el('b',null,`[${i.tag}] ${i.name}`), el('small',null,`Invited by ${i.by_tag||'—'} · ${ago(i.created)}`));
          const y=el('button','btn small primary','Join'), n=el('button','btn small','Decline');
          y.onclick=async()=>{ crewView=null; if(await crewDo({action:'join',tag:i.tag},`Welcome to ${i.name}`)){ done(); openCrewPage(i.tag); } else crewView=render; };
          n.onclick=()=>crewDo({action:'decline',tag:i.tag});
          row.append(info,y,n); inv.append(row);
        }
        b.append(inv);
      }
      const list=el('div','crewList');
      if(!crews) list.append(el('p','note','Loading…'));
      else if(!crews.length) list.append(el('p','note','No crews yet. Be the first.'));
      else for(const c of crews){
        const row=el('button','crewRow'), info=el('div','crInfo');
        info.append(el('b',null,`[${c.tag}] ${c.name}`), el('small',null,`${c.members}/20 writers · led by ${c.leader||'—'} · ${c.open?'Open':'Invite only'}${c.motto?' · '+c.motto:''}`));
        row.append(info, el('span','crGo','›')); row.onclick=()=>{ done(); openCrewPage(c.tag); }; list.append(row);
      }
      const foot=el('div','row'); foot.style.justifyContent='space-between'; foot.style.marginTop='14px';
      const mk=el('button','btn primary','Start a crew'); mk.onclick=()=>{ done(); createCrew(); };
      const x=el('button','btn','Close'); x.onclick=done; foot.append(mk,x);
      b.append(list,foot);
    };
    crewView=()=>{ if(state.crew){ done(); openCrewPage(state.crew.tag); return; } render(); };
    render();
    api('/api/crews').then(d=>{ crews=d.crews; render(); }).catch(()=>{ crews=[]; render(); });
  },{onDismiss:()=>crewView=null});
}

function createCrew(){
  modal((b,close)=>{
    b.append(el('h3',null,'Start a crew'), el('p','note','Pick a name and a short crew tag — it shows next to your name in chat.'));
    const f=document.createElement('form'); f.className='roomForm';
    const field=(label,input)=>{ const l=el('label','rfField'); l.append(el('span',null,label),input); return l; };
    const name=document.createElement('input'); name.maxLength=24; name.className='roomInput'; name.placeholder='e.g. Night Writers';
    const tag=document.createElement('input'); tag.maxLength=5; tag.className='roomInput'; tag.placeholder='2–5 letters, e.g. NW'; tag.style.textTransform='uppercase';
    tag.oninput=()=>{ tag.value=tag.value.toUpperCase().replace(/[^A-Z0-9]/g,''); };
    name.oninput=()=>{ if(!tag._edited) tag.value=name.value.split(/\s+/).filter(Boolean).map(w=>w[0]).join('').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,5); };
    tag.addEventListener('input',()=>tag._edited=true);
    const motto=document.createElement('input'); motto.maxLength=80; motto.className='roomInput'; motto.placeholder='Optional';
    const open=document.createElement('select'); open.className='roomInput';
    for(const [v,t] of [['0','Invite only — you choose who joins'],['1','Open — anyone can join']]){ const o=document.createElement('option'); o.value=v; o.textContent=t; open.append(o); }
    f.append(field('Crew name',name), field('Crew tag',tag), field('Motto',motto), field('Who can join',open));
    const r=el('div','row'); r.style.justifyContent='flex-end'; r.style.marginTop='16px';
    const c=el('button','btn','Cancel'); c.type='button'; c.onclick=close; const go=el('button','btn primary','Start crew'); r.append(c,go); f.append(r);
    f.onsubmit=async e=>{ e.preventDefault(); go.disabled=true;
      const res=await crewDo({action:'create',name:name.value,tag:tag.value,motto:motto.value,open:open.value==='1'},'Crew started 🔥');
      if(res){ close(); openCrewPage(res.tag); } else go.disabled=false; };
    b.append(f); setTimeout(()=>name.focus(),50);
  },{narrow:true});
}

async function openCrewPage(tag){
  let d; const load=async()=>{ d=await api('/api/crew?tag='+encodeURIComponent(tag)); };
  try{ await load(); }catch(e){ toast(e.message||'Couldn’t open that crew'); return; }
  modal((b,close)=>{
    b.classList.add('profBox');
    const done=()=>{ crewView=null; close(); };
    const act=async(body,msg)=>{ const r=await crewDo(body,msg); if(r){ try{ await load(); render(); }catch{ done(); } } return r; };
    const render=()=>{
      b.innerHTML='';
      const lead=d.you==='leader', member=!!d.you;
      const head=el('div','profHead'), who=el('div');
      const nm=el('h2','profName'); nm.append(el('span','crewTagBig',d.tag),document.createTextNode(' '+d.name));
      who.append(nm, el('div','profSince',`${d.members.length}/${d.max} writers · ${d.open?'Open':'Invite only'} · since ${fmtDate(d.created)}`));
      if(d.motto) who.append(el('div','crewMotto',`“${d.motto}”`));
      const acts=el('div','profActs');
      if(!member&&!state.crew&&(d.open||d.invited)){ const j=el('button','btn primary','Join crew'); j.onclick=()=>act({action:'join',tag:d.tag},`Welcome to ${d.name}`); acts.append(j); }
      if(lead){ const st=el('button','btn','Settings'); st.onclick=()=>crewSettings(d,async()=>{ await load(); render(); }); acts.append(st); }
      if(member){ const lv=el('button','btn ghost','Leave'); lv.onclick=()=>confirmBox(`Leave ${d.name}?`,lead&&d.members.length>1?'The writer who has been in the crew longest becomes leader.':lead?'You’re the only one in it, so the crew is deleted.':'You can join again if you’re invited (or it’s open).','Leave',async()=>{ if(await crewDo({action:'leave'},'You left the crew')) done(); }); acts.append(lv); }
      const sh=el('button','btn','Share'); sh.onclick=()=>shareIt(`${location.origin}/#crew=${encodeURIComponent(d.tag)}`,`${d.name} [${d.tag}] on The Bench`);
      const x=el('button','btn','Close'); x.onclick=done; acts.append(sh,x);
      head.append(who,acts); b.append(head);

      if(lead){
        const inv=el('form','crewInviteForm'); const i=document.createElement('input'); i.className='roomInput'; i.placeholder='Invite a writer by tag'; i.maxLength=24;
        const go=el('button','btn primary','Invite'); inv.append(i,go);
        inv.onsubmit=async e=>{ e.preventDefault(); const t=i.value.trim(); if(!t) return; if(await act({action:'invite',player:t},`Invite sent to ${t}`)) i.value=''; };
        b.append(inv);
        if(d.invites.length){ const pend=el('div','crewPend'); pend.append(el('span','note','Waiting on: '));
          for(const v of d.invites){ const chip=el('span','crewChip'); chip.append(v.tag); const xx=el('button',null,'×'); xx.title='Cancel invite'; xx.onclick=()=>act({action:'uninvite',player:v.tag}); chip.append(xx); pend.append(chip); }
          b.append(pend); }
      }

      const tabs=el('div','profTabs'), tM=el('button','wt on','Writers'), tW=el('button','wt','On the wall'), grid=el('div','crewBody');
      tabs.append(tM,tW); b.append(tabs,grid);
      const show=t=>{ tM.classList.toggle('on',t==='m'); tW.classList.toggle('on',t==='w'); grid.innerHTML=''; grid.className=t==='m'?'crewBody':'profGrid';
        if(t==='m') for(const m of d.members){
          const row=el('div','rpRow'), tg=el('b','link role-'+(m.urole||'player'),m.tag); tg.dataset.tag=m.tag; row.append(tg);
          if(m.role==='leader') row.append(el('small',null,'leader')); if(state.me&&m.tag===state.me.tag) row.append(el('small',null,'you'));
          row.append(el('span','crewJoined',`joined ${ago(m.joined)}`));
          if(lead&&m.role!=='leader'){
            const pr=el('button','btn small','Make leader'); pr.onclick=()=>confirmBox(`Make ${m.tag} the leader?`,'You’ll become a normal member.','Hand it over',()=>act({action:'promote',player:m.tag},`${m.tag} leads ${d.name} now`));
            const k=el('button','btn small danger','Remove'); k.onclick=()=>confirmBox(`Remove ${m.tag} from ${d.name}?`,'They can come back if you invite them again.','Remove',()=>act({action:'kick',player:m.tag},`${m.tag} removed`));
            row.append(pr,k);
          }
          grid.append(row);
        }
        else { if(!d.wall.length) grid.append(el('p','note','Nothing from this crew on the wall right now.'));
          for(const p of d.wall){ const c=el('button','pp'), img=document.createElement('img'); img.loading='lazy'; img.alt=''; img.src=fileUrl(p.id,'thumb.jpg');
            c.append(img,el('span',null,p.credits.join(' → '))); c.onclick=()=>{ done(); openPiece(p); }; grid.append(c); } }
      };
      tM.onclick=()=>show('m'); tW.onclick=()=>show('w'); show('m');
    };
    crewView=async()=>{ try{ await load(); render(); }catch{ done(); } };
    render();
  },{onDismiss:()=>crewView=null});
}
function crewSettings(d,after){
  modal((b,close)=>{
    b.append(el('h3',null,'Crew settings'));
    const f=document.createElement('form'); f.className='roomForm';
    const field=(label,input)=>{ const l=el('label','rfField'); l.append(el('span',null,label),input); return l; };
    const motto=document.createElement('input'); motto.maxLength=80; motto.className='roomInput'; motto.value=d.motto||'';
    const open=document.createElement('select'); open.className='roomInput';
    for(const [v,t] of [['0','Invite only'],['1','Open — anyone can join']]){ const o=document.createElement('option'); o.value=v; o.textContent=t; open.append(o); } open.value=d.open?'1':'0';
    f.append(field('Motto',motto), field('Who can join',open));
    const r=el('div','row'); r.style.justifyContent='space-between'; r.style.marginTop='16px';
    const del=el('button','btn danger','Disband'); del.type='button';
    del.onclick=()=>confirmBox(`Disband ${d.name}?`,'Everyone is removed and the crew is deleted. This can’t be undone.','Disband',async()=>{ if(await crewDo({action:'disband'},'Crew disbanded')){ close(); document.querySelectorAll('.modal').forEach(m=>m.remove()); crewView=null; } });
    const right=el('div','row'); right.style.gap='8px'; const c=el('button','btn','Cancel'); c.type='button'; c.onclick=close; const go=el('button','btn primary','Save'); right.append(c,go);
    r.append(del,right); f.append(r);
    f.onsubmit=async e=>{ e.preventDefault(); if(await crewDo({action:'settings',motto:motto.value,open:open.value==='1'},'Saved')){ close(); after(); } };
    b.append(f);
  },{narrow:true});
}
// links like thebench.mbrew.studio/#crew=TAG open that crew
(()=>{ const m=location.hash.match(/crew=([A-Za-z0-9]{2,5})/); if(!m) return; const t=m[1]; const wait=setInterval(()=>{ if(state.me){ clearInterval(wait); history.replaceState(null,'',location.pathname+location.search); openCrewPage(t); } },500); setTimeout(()=>clearInterval(wait),60000); })();


/* =====================================================================
   XP + LEVELS — all earned on the server. The game only reports, once a minute, how much it sprayed;
   the server decides whether that was a real active minute.
   ===================================================================== */
state.lvl=null;
const XP_SAY={post:'posted to the wall',remix:'someone painted over your piece',follower:'new follower',blackbook:'Blackbook upload',daily:'first paint today',room:'painting together'};
function setLevel(l){
  state.lvl=l; const b=$('#meLevel'); if(!b||!l) return;
  const pct=Math.max(0,Math.min(100,(l.xp-l.from)/Math.max(1,l.to-l.from)*100));
  b.innerHTML=''; const top=el('span','mlTop'); top.append(el('b',null,`Lv ${l.level}`),el('span',null,l.rank),el('em',null,`${l.xp-l.from} / ${l.to-l.from} XP`));
  const bar=el('span','mlBar'), fill=el('i'); fill.style.width=pct.toFixed(1)+'%'; bar.append(fill); b.append(top,bar); b.classList.remove('hidden');
}
$('#meLevel').onclick=()=>{ openSide(false); openStats(); };
function onXP(m){
  setLevel(m);
  if(m.levelUp){ toast(`⬆ Level ${m.levelUp} — you're a ${m.rank} now`,4500); Sound&&Sound.click&&Sound.click(); }
  else if(XP_SAY[m.kind]) toast(`+${m.gained} XP · ${XP_SAY[m.kind]}`);
  if(statsView) statsView();
}
// count what this device sprayed in the last minute, and report it
let actN=0, actS=0;
Rec.on(m=>{ if(m.type==='begin') actN++; else if(m.type==='chunk') actS+=(m.s||[]).length; });
setInterval(()=>{ if(state.mode==='paint'&&(actN||actS)&&ws&&ws.readyState===1) wsSend({type:'act',n:actN,s:actS}); actN=0; actS=0; },60000);

let statsView=null;
function openStats(){
  modal((b,close)=>{
    b.classList.add('profBox');
    const done=()=>{ statsView=null; close(); };
    let d=null, tab='week';
    const render=()=>{
      b.innerHTML='';
      const head=el('div','profHead'), who=el('div');
      who.append(el('h2','profName','Player Stats'));
      const x=el('button','btn','Close'); x.onclick=done; const acts=el('div','profActs'); acts.append(x);
      head.append(who,acts); b.append(head);
      if(!d){ b.append(el('p','note','Loading…')); return; }
      if(d.me){ const l=d.me, pct=Math.max(0,Math.min(100,(l.xp-l.from)/Math.max(1,l.to-l.from)*100));
        const card=el('div','lvCard'), big=el('div','lvBig'); big.append(el('b',null,String(l.level)),el('span',null,'LEVEL'));
        const info=el('div','lvInfo'); info.append(el('div','lvRank',l.rank), el('div','lvXp',`${l.xp.toLocaleString()} XP · ${(l.to-l.xp).toLocaleString()} to level ${l.level+1}`));
        const bar=el('div','lvBar'), f=el('i'); f.style.width=pct.toFixed(1)+'%'; bar.append(f); info.append(bar); card.append(big,info); b.append(card);
        const today=el('div','lvToday'); today.append(el('h4',null,'Today'));
        for(const k of l.today){ const row=el('div','ltRow'), w=Math.min(100,k.today/k.cap*100);
          row.append(el('span','ltLabel',k.label), el('span','ltAmt',`+${k.amount}`)); const tb=el('span','ltBar'), ti=el('i'); ti.style.width=w+'%'; tb.append(ti); row.append(tb, el('span','ltN',`${k.today}/${k.cap}`)); today.append(row); }
        today.append(el('p','note','Each way of earning has a daily limit, so nobody can grind past everyone else. Limits reset at midnight New York time.'));
        b.append(today);
      }
      const tabs=el('div','profTabs');
      for(const [k,t] of [['week','This week'],['all','All time'],['crews','Crews'],['ranks','Ranks']]){ const bt=el('button','wt'+(tab===k?' on':''),t); bt.onclick=()=>{ tab=k; render(); }; tabs.append(bt); }
      b.append(tabs);
      const list=el('div','lbList');
      if(tab==='ranks'){ for(const [lvl,name] of d.ranks){ const r=el('div','lbRow'+(d.me&&d.me.rank===name?' me':'')); r.append(el('span','lbN',`Lv ${lvl}+`),el('b',null,name),el('span','lbX',`${(50*lvl*(lvl-1)).toLocaleString()} XP`)); list.append(r); } }
      else {
        const rows=tab==='crews'?d.crews:tab==='all'?d.all:d.week;
        if(!rows.length) list.append(el('p','note',tab==='week'?`Nobody has earned XP since Monday (${d.weekStart}) yet.`:'Nothing here yet.'));
        rows.forEach((r,i)=>{ const row=el('div','lbRow'+(tab!=='crews'&&state.me&&r.tag===state.me.tag?' me':'')+(state.crew&&tab==='crews'&&r.tag===state.crew.tag?' me':''));
          row.append(el('span','lbN',String(i+1)));
          if(tab==='crews'){ const t=el('b','link',`[${r.tag}] ${r.name}`); t.onclick=()=>{ done(); openCrewPage(r.tag); }; row.append(t, el('small',null,`${r.members} writers`)); }
          else { const t=el('b','link role-'+(r.role||'player'),r.tag); t.dataset.tag=r.tag; row.append(t); if(r.level) row.append(el('small',null,`Lv ${r.level}`)); }
          row.append(el('span','lbX',`${Number(r.xp).toLocaleString()} XP`)); list.append(row); });
      }
      b.append(list);
    };
    const load=()=>api('/api/leaderboard').then(r=>{ d=r; if(r.me) setLevel(r.me); render(); }).catch(()=>{});
    statsView=load; render(); load();
  },{onDismiss:()=>statsView=null});
}


/* =====================================================================
   HOME — the main menu the game opens to: the top piece on the wall, big tiles for everything, latest posts
   ===================================================================== */
state.propped=new Set();
function propsBtn(p){
  const mine=state.me&&(p.credits||[]).includes(state.me.tag);
  const b=el('button','btn propsBtn'); const draw=()=>{ const on=state.propped.has(p.id); b.classList.toggle('on',on); b.textContent=`▲ ${p.props||0} prop${(p.props||0)===1?'':'s'}`; b.title=mine?'You painted on this':on?'Take your props back':'Give it props'; };
  draw(); if(mine) b.disabled=true;
  b.onclick=async()=>{ const on=!state.propped.has(p.id);
    try{ const r=await api('/api/props',{json:{id:p.id,on}}); p.props=r.props; on?state.propped.add(p.id):state.propped.delete(p.id); draw(); if(on) toast('Props given 🔥'); if(state.mode==='home') loadHome(); }catch(e){ toast(e.message); } };
  return b;
}
const HOME_TILES=[
  {n:'new',  t:'New Session', d:'Pick a spot and start painting', big:true},
  {n:'wotd', t:'Word of the day', d:'Paint today’s word', wide:true},
  {n:'wall', t:'Gallery Wall', d:'Everyone’s pieces'},
  {n:'rooms',t:'Rooms', d:'Public & password lobbies'},
  {n:'blackbook',t:'My Profile', d:'Your Blackbook & followers'},
  {n:'crew', t:'Crew', d:'Your crew'},
];
function showHome(){ if(Room.active()) Room.leave(); setMode('home'); renderHomeTiles(); loadWotd();
  if(OFFLINE){ const f=$('#hmFeature'); f.innerHTML=''; const c=el('div','hmOff'); c.append(el('b',null,'Offline version'),el('p',null,'Everything you paint is saved on this device. Use Save inside a spot to keep pieces, and Export to send them to your gallery.')); f.append(c); return; }
  loadHome(); }
function renderHomeTiles(){
  const g=$('#hmGrid'); g.innerHTML='';
  for(const t of HOME_TILES){
    if(OFFLINE&&t.n!=='new'&&t.n!=='wotd') continue;
    const src=side.querySelector(`[data-nav="${t.n}"] .ico`), b=el('button','hmTile'+(t.big?' big':'')+(t.wide?' wide':'')+(t.n==='wotd'?' wotd':''));
    const ico=src?src.cloneNode(true):el('i','ico ln-wotd','✍'); b.append(ico);
    const txt=el('div','hmTxt'); txt.append(el('b',null,t.t),el('small',null,homeSub(t)));
    b.append(txt); if(t.n==='crew'&&state.crewInvites.length) b.append(el('span','hmBadge',`${state.crewInvites.length}`));
    b.onclick=()=>navTo(t.n==='wotd'?'new':t.n,b); g.append(b);
  }
  const me=$('#hmMe'); me.innerHTML='';
  if(state.me){ const l=state.lvl; me.append(el('b','role-'+state.me.role,state.me.tag));
    if(l){ me.append(el('span',null,`Lv ${l.level} · ${l.rank}`)); const bar=el('span','hmXp'), f=el('i'); f.style.width=Math.max(0,Math.min(100,(l.xp-l.from)/Math.max(1,l.to-l.from)*100)).toFixed(1)+'%'; bar.append(f); me.append(bar); } }
  me.onclick=()=>openStats(); $('#hmMenu').onclick=()=>openSide(true); $('#hmSet').onclick=()=>navTo('settings');
  renderFriendSessions();
  $('#hmVer').textContent=`v${MY_VERSION}`;
}
function homeSub(t){
  if(t.n==='rooms'){ const r=roomList||[], ppl=r.reduce((n,x)=>n+x.players.length,0); return r.length?`${r.length} open · ${ppl} painting`:t.d; }
  if(t.n==='crew') return state.crew?`[${state.crew.tag}] ${state.crew.name}`:'Join or start one';
  if(t.n==='stats'&&state.lvl) return `Level ${state.lvl.level} · ${state.lvl.rank}`;
  if(t.n==='wotd'&&state.wotd) return state.wotd.word;
  return t.d;
}
function hmServer(count){ const s=$('#hmServer'); if(!s) return; const test=/test/i.test(state.server||'');
  s.classList.toggle('on',count!=null); s.querySelector('span').textContent=count==null?'Connecting…':`${test?'Test':'Live'} Server · ${count} online`; }
let homeData=null;
async function loadHome(){
  try{ homeData=await api('/api/featured'); }catch{ return; }
  if(state.mode!=='home') return;
  showcase(homeData.random||[]);
  const L=$('#hmLatest'); L.innerHTML='';
  const list=(homeData.latest||[]).slice(0,4);
  if(list.length){ const h=el('div','hmLHead'); h.append(el('b',null,'Latest on the wall')); const all=el('button','link','See all →'); all.onclick=()=>showWall(); h.append(all); L.append(h);
    const row=el('div','hmLRow'); for(const x of list){ const c=el('button','hmThumb'), im=document.createElement('img'); im.loading='lazy'; im.alt=''; im.src=fileUrl(x.id,'thumb.jpg'); c.append(im,el('span',null,x.credits[x.credits.length-1])); c.onclick=()=>openPiece(x); row.append(c); } L.append(row); }
}
// keep the home tiles' little status lines fresh
setInterval(()=>{ if(state.mode==='home') renderHomeTiles(); },15000);

// the big picture on the home screen: random pieces from the wall, changing every few seconds
let showT=0, showI=0, showList=[];
function showcase(list){
  clearInterval(showT); showList=list; showI=0; const f=$('#hmFeature'); f.innerHTML='';
  if(!list.length){ f.append(el('div','hmEmpty','The wall is empty. Be the first to post a piece.')); return; }
  const imgs=[document.createElement('img'),document.createElement('img')]; imgs.forEach(i=>{ i.className='hmImg'; i.alt=''; f.append(i); });
  const cap=el('div','hmCap'); f.append(cap);
  const dots=el('div','hmDots'); list.forEach((_,i)=>{ const d=el('button'); d.onclick=()=>{ go(i); restart(); }; dots.append(d); }); if(list.length>1) f.append(dots);
  let front=0;
  const go=i=>{
    showI=(i+list.length)%list.length; const p=list[showI], next=imgs[1-front];
    next.onload=()=>{ next.classList.add('on'); imgs[front].classList.remove('on'); front=1-front; }; next.src=fileUrl(p.id,'full.jpg'); next.onclick=()=>openPiece(p);
    [...dots.children].forEach((d,k)=>d.classList.toggle('on',k===showI));
    cap.innerHTML=''; cap.append(el('span','hmKicker','From the wall'));
    const cr=el('div','credits'); p.credits.forEach((t,k)=>{ if(k) cr.append(el('span','arrow','→')); cr.append(tagEl(t)); }); cap.append(cr);
    cap.append(el('div','hmMeta',`${dioName(p.diorama)} · ${ago(p.created)}`));
    const acts=el('div','hmActs'); const v=el('button','btn','View'); v.onclick=()=>openPiece(p); const pp=el('button','btn primary','Paint on it'); pp.onclick=()=>paintOn(p);
    acts.append(propsBtn(p),v,pp); cap.append(acts);
  };
  const restart=()=>{ clearInterval(showT); if(list.length>1) showT=setInterval(()=>{ if(state.mode==='home'&&!document.querySelector('.modal')) go(showI+1); },7000); };
  go(0); restart();
}
// friends who started a session you can join
function renderFriendSessions(){
  const box=$('#hmFriends'); if(!box) return; box.innerHTML='';
  const list=(roomList||[]).filter(r=>r.vis==='friends'&&state.me&&r.host!==state.me.tag);
  box.classList.toggle('hidden',!list.length); if(!list.length) return;
  box.append(el('b',null,'Friends painting now'));
  for(const r of list){ const row=el('div','hmFriend'), info=el('div');
    info.append(el('span','hmFHost',r.host), el('small',null,`${Room.spotName(r.spot)} · ${r.players.length}/${r.max}`));
    const j=el('button','btn small primary',r.players.length>=r.max?'Full':'Join'); j.disabled=r.players.length>=r.max; j.onclick=()=>Room.join(r);
    row.append(info,j); box.append(row); }
}
async function startFriendsSession(spot){
  try{ const d=await api('/api/rooms',{json:{friends:true,spot}});
    toast(d.friends?`Session open — ${d.friends} friend${d.friends>1?'s':''} can join`:'Session open — nobody can join until you and a writer follow each other',4000);
    await Room.join({id:d.id,name:d.name,spot,max:4,pub:false,vis:'friends',host:state.me.tag,locked:false,players:[]});
  }catch(e){ toast(e.message,3500); }
}
