/* =========================================================================
   Polis — 3D front-end
   - one persistent Three.js town
   - scroll drives a cinematic camera through 5 "how it works" stages
   - "Launch" switches to live mode: replays the simulation, agents move,
     speech bubbles pop, click an agent to inspect its mind, inject events
   ========================================================================= */
(() => {
"use strict";

const API = ""; // same origin
const $ = (s) => document.querySelector(s);

// ---- world geometry (mirrors backend LOCATIONS) ---------------------------
const LOCATIONS = {
  plaza:  {x:0,  y:0,  label:"Central Plaza"},
  market: {x:6,  y:2,  label:"Market"},
  bakery: {x:-5, y:3,  label:"Bakery"},
  clinic: {x:5,  y:-4, label:"Clinic"},
  tavern: {x:-4, y:-5, label:"Tavern"},
  garden: {x:2,  y:6,  label:"Garden"},
  forge:  {x:-7, y:-1, label:"Forge"},
  harbor: {x:8,  y:-1, label:"Harbor"},
};

// =========================================================================
// THREE setup
// =========================================================================
const canvas = $("#bg-canvas");
const renderer = new THREE.WebGLRenderer({canvas, antialias:true, alpha:false});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05060a);
scene.fog = new THREE.FogExp2(0x05060a, 0.018);

const camera = new THREE.PerspectiveCamera(52, window.innerWidth/window.innerHeight, 0.1, 400);
camera.position.set(0, 34, 40);
const camTarget = new THREE.Vector3(0, 0, 0);

scene.add(new THREE.AmbientLight(0x30405f, 1.1));
const key = new THREE.DirectionalLight(0x9fc4ff, 1.1); key.position.set(20, 40, 15); scene.add(key);
const rim = new THREE.PointLight(0xc792ea, 1.2, 120); rim.position.set(-18, 16, -18); scene.add(rim);

// starfield
(() => {
  const g = new THREE.BufferGeometry(); const n = 1400; const p = new Float32Array(n*3);
  for(let i=0;i<n;i++){ const r=120+Math.random()*160, t=Math.random()*Math.PI*2, ph=Math.acos(2*Math.random()-1);
    p[i*3]=r*Math.sin(ph)*Math.cos(t); p[i*3+1]=Math.abs(r*Math.cos(ph))*0.6+10; p[i*3+2]=r*Math.sin(ph)*Math.sin(t); }
  g.setAttribute("position", new THREE.BufferAttribute(p,3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({color:0x8fa6d8, size:.6, transparent:true, opacity:.7})));
})();

// ground grid
const grid = new THREE.GridHelper(60, 60, 0x1b2740, 0x121a2c);
grid.position.y = 0; scene.add(grid);
const discMat = new THREE.MeshBasicMaterial({color:0x0a1020, transparent:true, opacity:.85});
const disc = new THREE.Mesh(new THREE.CircleGeometry(30, 64), discMat);
disc.rotation.x = -Math.PI/2; disc.position.y = -0.02; scene.add(disc);

// ---- label sprite helper (canvas texture) --------------------------------
function makeLabel(text, color="#8b93a7", size=42){
  const c=document.createElement("canvas"), ctx=c.getContext("2d");
  const font=`600 ${size}px 'JetBrains Mono', monospace`; ctx.font=font;
  const w=ctx.measureText(text).width; c.width=w+40; c.height=size+30;
  ctx.font=font; ctx.fillStyle=color; ctx.textBaseline="middle";
  ctx.shadowColor="#000"; ctx.shadowBlur=12; ctx.fillText(text,20,c.height/2);
  const tex=new THREE.CanvasTexture(c); tex.minFilter=THREE.LinearFilter;
  const spr=new THREE.Sprite(new THREE.SpriteMaterial({map:tex, transparent:true, depthTest:false}));
  spr.scale.set(c.width/70, c.height/70, 1); return spr;
}

// ---- build locations ------------------------------------------------------
const locGroup = new THREE.Group(); scene.add(locGroup);
Object.entries(LOCATIONS).forEach(([id, L]) => {
  const h = id==="plaza" ? 0.4 : 2.2 + Math.random()*1.4;
  const geo = new THREE.BoxGeometry(2.4, h, 2.4);
  const mat = new THREE.MeshStandardMaterial({color:0x16203a, emissive:0x0c1730,
    metalness:.3, roughness:.6, transparent:true, opacity:.9});
  const m = new THREE.Mesh(geo, mat); m.position.set(L.x, h/2, L.y); locGroup.add(m);
  // glowing footprint
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.6, 1.85, 40),
    new THREE.MeshBasicMaterial({color:0x2e4a7a, transparent:true, opacity:.6, side:THREE.DoubleSide}));
  ring.rotation.x=-Math.PI/2; ring.position.set(L.x, 0.02, L.y); locGroup.add(ring);
  const lab = makeLabel(L.label, "#6f86b8", 36); lab.position.set(L.x, h+1.1, L.y); locGroup.add(lab);
});

// =========================================================================
// Agents (visual)
// =========================================================================
const agentGroup = new THREE.Group(); scene.add(agentGroup);
const agents = {}; // id -> {mesh, glow, trail, data, target}
let AGENT_META = [];

function spawnAgent(meta){
  const color = new THREE.Color(meta.color || "#7cc5ff");
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.55, 24, 24),
    new THREE.MeshStandardMaterial({color, emissive:color, emissiveIntensity:.55, roughness:.35}));
  const glow = new THREE.Mesh(new THREE.SphereGeometry(0.95, 20, 20),
    new THREE.MeshBasicMaterial({color, transparent:true, opacity:.16}));
  const g = new THREE.Group(); g.add(body); g.add(glow);
  const L = LOCATIONS[meta.home] || {x:0,y:0};
  g.position.set(L.x, 0.7, L.y);
  g.userData = {id:meta.id};
  agentGroup.add(g);
  agents[meta.id] = {group:g, body, glow, meta, target:new THREE.Vector3(L.x,0.7,L.y),
                     bob:Math.random()*6.28};
}

// =========================================================================
// Story-mode visual props (perception ring, memory orbit, pipeline)
// =========================================================================
const props = new THREE.Group(); scene.add(props);
let focusId = "mara";

// perception ring
const percRing = new THREE.Mesh(new THREE.RingGeometry(2.6, 2.9, 60),
  new THREE.MeshBasicMaterial({color:0x7cc5ff, transparent:true, opacity:0, side:THREE.DoubleSide}));
percRing.rotation.x=-Math.PI/2; props.add(percRing);

// memory orbit particles
const memCount = 26;
const memGroup = new THREE.Group(); props.add(memGroup);
const memNodes = [];
for(let i=0;i<memCount;i++){
  const m = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 10),
    new THREE.MeshBasicMaterial({color:0xc792ea, transparent:true, opacity:0}));
  memGroup.add(m); memNodes.push({m, a:Math.random()*6.28, r:2+Math.random()*2.4, y:Math.random()*3, s:.4+Math.random()});
}

// pipeline (5 stages floating)
const STAGES = ["PERCEIVE","REMEMBER","PLAN","ACT","REFLECT"];
const stageCols = [0x7cc5ff,0xc792ea,0xf6c453,0x8bd17c,0xff8a65];
const pipeGroup = new THREE.Group(); props.add(pipeGroup);
const pipeNodes = [];
STAGES.forEach((s,i)=>{
  const node = new THREE.Mesh(new THREE.OctahedronGeometry(0.6),
    new THREE.MeshStandardMaterial({color:stageCols[i], emissive:stageCols[i], emissiveIntensity:.6,
      transparent:true, opacity:0, roughness:.3}));
  node.position.set(-8 + i*4, 5, 0);
  pipeGroup.add(node);
  const lab = makeLabel(s, "#c7cede", 34); lab.position.set(-8+i*4, 6.4, 0);
  lab.material.opacity = 0; pipeGroup.add(lab);
  pipeNodes.push({node, lab, base:new THREE.Vector3(-8+i*4,5,0)});
  if(i>0){
    const g = new THREE.BufferGeometry().setFromPoints([pipeNodes[i-1].base, new THREE.Vector3(-8+i*4,5,0)]);
    const line = new THREE.Line(g, new THREE.LineBasicMaterial({color:0x3a4a72, transparent:true, opacity:0}));
    pipeGroup.add(line); pipeNodes[i].line = line;
  }
});

// =========================================================================
// Scroll controller
// =========================================================================
// camera keyframes for each story stage
const KEYS = [
  {pos:[0,34,40],  tgt:[0,0,0]},      // 0 hero wide
  {pos:[-3,6,10],  tgt:[-5,0.7,3]},   // 1 perceive (near mara @ bakery -5,3)
  {pos:[-5,4,8],   tgt:[-5,1.5,3]},   // 2 remember (orbit)
  {pos:[0,7,14],   tgt:[0,5,0]},      // 3 plan/act pipeline
  {pos:[0,6,11],   tgt:[0,5,0]},      // 4 reflect
  {pos:[0,30,36],  tgt:[0,0,0]},      // 5 pull back
];
let scrollT = 0;        // 0..(sections-1)
let stageProg = {};     // per-stage 0..1 reveal
const SECTIONS = 6;

function onScroll(){
  const max = document.body.scrollHeight - window.innerHeight;
  const f = max>0 ? window.scrollY / max : 0;      // 0..1
  scrollT = f * (SECTIONS - 1);                    // 0..5
  $("#scroll-hint").style.opacity = f>0.02 ? 0 : 0.8;
}
window.addEventListener("scroll", onScroll, {passive:true});

function lerp(a,b,t){return a+(b-a)*t;}
function lerpArr(a,b,t){return a.map((v,i)=>lerp(v,b[i],t));}
function smooth(t){return t*t*(3-2*t);}

function updateStoryCamera(){
  const i = Math.min(SECTIONS-2, Math.floor(scrollT));
  const t = smooth(scrollT - i);
  const p = lerpArr(KEYS[i].pos, KEYS[i+1].pos, t);
  const g = lerpArr(KEYS[i].tgt || KEYS[i].tgt, KEYS[i+1].tgt, t);
  camera.position.lerp(new THREE.Vector3(p[0],p[1],p[2]), 0.08);
  camTarget.lerp(new THREE.Vector3(g[0],g[1],g[2]), 0.08);

  // stage reveals based on which section we're centered on
  const near = (s)=> Math.max(0, 1 - Math.abs(scrollT - s)*1.4);
  // perception ring around focus (mara @ bakery)
  const fa = agents[focusId];
  if(fa){ percRing.position.set(fa.group.position.x, 0.05, fa.group.position.z); }
  percRing.material.opacity = near(1) * 0.7;
  const rs = 1 + (1-near(1))*0.4; percRing.scale.set(rs,rs,rs);

  // memory orbit
  const memOn = near(2);
  memGroup.position.copy(fa ? fa.group.position : new THREE.Vector3());
  memNodes.forEach(n=> n.m.material.opacity = memOn*0.9);

  // pipeline reveal staged across section 3
  pipeNodes.forEach((pn,idx)=>{
    const reveal = Math.max(0, Math.min(1, (near(3)*5) - idx));
    pn.node.material.opacity = reveal;
    pn.lab.material.opacity = reveal;
    if(pn.line) pn.line.material.opacity = reveal*0.7;
  });
  // reflect: pulse last node
  const rOn = near(4);
  pipeNodes[4].node.material.emissiveIntensity = 0.6 + rOn*Math.abs(Math.sin(performance.now()*0.004))*1.5;
}

// =========================================================================
// LIVE mode
// =========================================================================
let MODE = "story";
let demo = null;           // {meta, snapshots, final_agents}
let frame = 0;             // current snapshot index
let playing = true;
let stepMs = 900;
let lastStep = 0;
let interp = 0;            // 0..1 between snapshots
const labelsEl = $("#labels");
const bubbles = {};        // id -> {el, ttl}
let selected = null;
let live_llm = false;
let localTick = 0;         // for injected events after demo end

async function boot(){
  try{
    const h = await fetch(API+"/api/health").then(r=>r.json());
    live_llm = h.live_llm;
    $("#mode-label").textContent = live_llm ? "LIVE ENGINE · OpenAI" : "MOCK ENGINE · replay";
    $("#live-dot").style.background = live_llm ? "#8bd17c" : "#f6c453";
    $("#live-dot").style.boxShadow = "0 0 12px "+($("#live-dot").style.background);
  }catch(e){ /* static preview */ }

  try{
    demo = await fetch(API+"/api/demo").then(r=>r.json());
  }catch(e){ demo = FALLBACK_DEMO(); }

  AGENT_META = demo.meta.personas;
  AGENT_META.forEach(spawnAgent);
  // position from first snapshot
  applySnapshot(demo.snapshots[0], demo.snapshots[0], 0);
  onScroll();
}

// build a tiny fallback if API/demo missing so page never looks broken
function FALLBACK_DEMO(){
  const personas = [
    {id:"mara",name:"Mara",role:"baker",traits:"warm",color:"#f6c453"},
    {id:"theo",name:"Theo",role:"blacksmith",traits:"gruff",color:"#e6704b"},
    {id:"ines",name:"Ines",role:"merchant",traits:"sharp",color:"#6ec6ff"},
    {id:"caleb",name:"Caleb",role:"medic",traits:"calm",color:"#8bd17c"},
  ];
  const snaps=[]; for(let t=1;t<=20;t++){ snaps.push({tick:t, events:[], agents:personas.map(p=>{
    const L=Object.values(LOCATIONS)[Math.floor(Math.random()*8)];
    return {id:p.id,name:p.name,role:p.role,color:p.color,x:L.x+(Math.random()-.5)*3,y:L.y+(Math.random()-.5)*3,
      mood:"neutral",location:"plaza",memory_count:t,relationships:{},recent_memories:[]};
  })}); }
  return {meta:{personas, locations:LOCATIONS, live:false}, snapshots:snaps, final_agents:snaps[snaps.length-1].agents};
}

function agentStateAt(snap, id){ return snap.agents.find(a=>a.id===id); }

function applySnapshot(prev, next, t){
  next.agents.forEach(a=>{
    const A = agents[a.id]; if(!A) return;
    const p = agentStateAt(prev, a.id) || a;
    const x = lerp(p.x, a.x, t), z = lerp(p.y, a.y, t);
    A.target.set(x, 0.7, z);
    A.data = a;
  });
}

function fireEvents(snap){
  snap.events.forEach(ev=>{
    if(ev.type==="dialogue"){ showBubble(ev.agent, ev.text, false); }
    else if(ev.type==="reflection"){ showBubble(ev.agent, ev.text, true); }
    else if(ev.type==="world_event"){ toast("🌍 "+ev.text); flashWorld(); }
  });
  if(selected) renderInspector(selected);
}

function showBubble(id, text, reflect){
  let b = bubbles[id];
  if(!b){ const el=document.createElement("div"); el.className="bubble"; labelsEl.appendChild(el); b={el}; bubbles[id]=b; }
  b.el.className = "bubble"+(reflect?" reflect":"");
  const nm = agents[id]?.meta?.name || id;
  b.el.innerHTML = `<div class="who">${reflect?"reflects":nm}</div>${text}`;
  b.el.style.opacity = 1; b.ttl = performance.now() + (reflect?4200:3200);
}

function toast(msg){ const t=$("#toast"); t.textContent=msg; t.classList.add("on");
  clearTimeout(toast._t); toast._t=setTimeout(()=>t.classList.remove("on"), 3200); }

let worldFlash = 0;
function flashWorld(){ worldFlash = 1; }

// project 3D -> screen for html labels
const _v = new THREE.Vector3();
function project(pos){
  _v.copy(pos).project(camera);
  return {x:(_v.x*0.5+0.5)*window.innerWidth, y:(-_v.y*0.5+0.5)*window.innerHeight, vis:_v.z<1};
}

function updateLabels(){
  Object.entries(bubbles).forEach(([id,b])=>{
    const A = agents[id]; if(!A) return;
    const s = project(A.group.position.clone().add(new THREE.Vector3(0,1.4,0)));
    b.el.style.left=s.x+"px"; b.el.style.top=s.y+"px";
    if(performance.now()>b.ttl) b.el.style.opacity=0;
  });
}

// =========================================================================
// Inspector
// =========================================================================
function renderInspector(id){
  const A = agents[id]; if(!A||!A.data) return;
  const d = A.data;
  const rel = Object.entries(d.relationships||{}).sort((a,b)=>b[1]-a[1]);
  const relHtml = rel.length ? rel.map(([oid,v])=>{
    const nm = agents[oid]?.meta?.name || oid; const pct=Math.abs(v)*100;
    const col = v>=0? "#8bd17c":"#e6704b"; const side = v>=0? "left:50%":"right:50%";
    return `<div class="rel"><span>${nm}</span><span class="bar"><i style="${side};width:${pct/2}%;background:${col}"></i></span><span style="color:${col};font-family:var(--mono);font-size:11px">${v>0?"+":""}${v.toFixed(2)}</span></div>`;
  }).join("") : `<div class="field v" style="color:var(--muted)">No bonds yet.</div>`;
  const mems = (d.recent_memories||[]).slice().reverse().map(m=>
    `<div class="mem ${m.kind}"><div class="meta">${m.kind} · t${m.tick} · importance ${m.importance}</div>${m.text}</div>`).join("");
  $("#insp-body").innerHTML = `
    <h3 style="color:${A.meta.color}">${d.name}</h3>
    <div class="role">${d.role} · age ${A.meta.age||""} · ${d.mood}</div>
    <div class="field"><div class="k">Personality</div><div class="v">${A.meta.traits}</div></div>
    <div class="field"><div class="k">Now</div><div class="v">at the ${d.location} · ${d.memory_count} memories</div></div>
    <div class="field"><div class="k">Relationships</div>${relHtml}</div>
    <div class="field"><div class="k">Recent mind</div>${mems||'<div class="v" style="color:var(--muted)">…</div>'}</div>`;
  $("#inspector").classList.add("on");
}
$("#insp-close").onclick = ()=>{ $("#inspector").classList.remove("on"); selected=null; };

// raycast click
const ray = new THREE.Raycaster(); const mouse = new THREE.Vector2();
canvas.addEventListener("click", (e)=>{
  if(MODE!=="live") return;
  mouse.x=(e.clientX/window.innerWidth)*2-1; mouse.y=-(e.clientY/window.innerHeight)*2+1;
  ray.setFromCamera(mouse, camera);
  const hits = ray.intersectObjects(agentGroup.children, true);
  if(hits.length){ let o=hits[0].object; while(o && !o.userData.id) o=o.parent;
    if(o){ selected=o.userData.id; renderInspector(selected); } }
});

// =========================================================================
// Mode switching
// =========================================================================
function enterLive(){
  MODE="live"; document.body.style.overflow="hidden";
  $("#story").style.display="none"; $("#scroll-hint").style.display="none";
  $("#live").classList.add("on"); $("#controls").style.display="flex";
  $("#backbtn").classList.add("on"); $("#statbar").classList.add("on");
  props.visible=false; frame=0; interp=0; playing=true; lastStep=performance.now();
  toast("Click any agent to read its mind.");
}
function exitLive(){
  MODE="story"; document.body.style.overflow="auto";
  $("#story").style.display="block"; $("#live").classList.remove("on");
  $("#controls").style.display="none"; $("#backbtn").classList.remove("on");
  $("#statbar").classList.remove("on"); $("#inspector").classList.remove("on");
  props.visible=true; Object.values(bubbles).forEach(b=>b.el.style.opacity=0);
  window.scrollTo({top:document.body.scrollHeight, behavior:"instant"});
}
$("#enter-btn").onclick = enterLive;
$("#enter-btn2").onclick = ()=> window.open("https://github.com/","_blank"); // README link swapped at deploy
$("#backbtn").onclick = exitLive;
$("#play").onclick = ()=>{ playing=!playing; $("#play").textContent = playing?"⏸ Pause":"▶ Play"; lastStep=performance.now(); };
$("#restart").onclick = ()=>{ frame=0; interp=0; };
$("#speed").onchange = (e)=>{ stepMs=+e.target.value; };

// inject event: try live API, else locally splice into stream
$("#event-send").onclick = injectEvent;
$("#event-input").addEventListener("keydown", e=>{ if(e.key==="Enter") injectEvent(); });
async function injectEvent(){
  const txt = $("#event-input").value.trim(); if(!txt) return;
  $("#event-input").value="";
  toast("🌍 "+txt); flashWorld();
  try{
    await fetch(API+"/api/event",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({text:txt})});
    const r = await fetch(API+"/api/step",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ticks:3})}).then(r=>r.json());
    if(r.snapshots && r.snapshots.length){
      demo.snapshots.push(...r.snapshots);
      toast("The town responds…");
    }
  }catch(e){
    // offline: broadcast as a reflection-style bubble to a few agents
    Object.keys(agents).slice(0,3).forEach(id=> showBubble(id, "Did you hear? "+txt, true));
  }
}

// =========================================================================
// Render loop
// =========================================================================
function tickPlayback(now){
  if(!demo) return;
  if(playing && now-lastStep > stepMs){
    lastStep = now;
    if(frame < demo.snapshots.length-1){ frame++; interp=0;
      fireEvents(demo.snapshots[frame]);
    }
  }
  interp = Math.min(1, interp + (16/stepMs));
  const prev = demo.snapshots[Math.max(0,frame-1)];
  const cur = demo.snapshots[frame];
  if(prev && cur) applySnapshot(prev, cur, smooth(interp));
  $("#tickinfo").textContent = "tick "+(cur?cur.tick:0)+" / "+demo.snapshots[demo.snapshots.length-1].tick;
  const b = cur?.budget;
  $("#statbar").innerHTML = `<span>agents <b>${AGENT_META.length}</b></span>
    <span>tick <b>${cur?cur.tick:0}</b></span>
    <span>memories <b>${cur?cur.agents.reduce((s,a)=>s+a.memory_count,0):0}</b></span>
    <span>engine <b>${live_llm?"OpenAI":"mock"}</b></span>
    ${b?`<span>spend <b>$${b.spent_usd.toFixed(3)}</b>/${b.budget_usd.toFixed(2)}</span>`:""}`;
}

function animate(now){
  requestAnimationFrame(animate);

  if(MODE==="story"){ updateStoryCamera(); }
  else { tickPlayback(now);
    // live camera slow orbit unless inspecting
    const a = now*0.00007;
    camera.position.lerp(new THREE.Vector3(Math.sin(a)*30, 24, Math.cos(a)*30), 0.02);
    camTarget.lerp(new THREE.Vector3(0,0.5,0), 0.05);
  }

  // agent motion + bob
  Object.values(agents).forEach(A=>{
    A.group.position.lerp(A.target, 0.12);
    A.bob += 0.03; A.group.position.y = 0.7 + Math.sin(A.bob)*0.08;
    const on = (MODE==="live");
    A.glow.material.opacity = on ? 0.18+0.06*Math.sin(A.bob*2) : 0.12;
    A.glow.scale.setScalar(selected===A.meta.id ? 1.5 : 1);
    A.body.material.emissiveIntensity = selected===A.meta.id ? 1.1 : 0.55;
  });

  // memory orbit anim
  memNodes.forEach(n=>{ n.a += 0.01*n.s;
    n.m.position.set(Math.cos(n.a)*n.r, 1+n.y*0.6, Math.sin(n.a)*n.r); });

  // world flash decay
  if(worldFlash>0){ worldFlash*=0.94; rim.intensity = 1.2 + worldFlash*6;
    scene.fog.color.setRGB(0.02+worldFlash*0.15, 0.024, 0.04); }
  else { scene.fog.color.setHex(0x05060a); rim.intensity=1.2; }

  camera.lookAt(camTarget);
  updateLabels();
  renderer.render(scene, camera);
}

window.addEventListener("resize", ()=>{
  camera.aspect = window.innerWidth/window.innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

boot().then(()=> requestAnimationFrame(animate));
})();
