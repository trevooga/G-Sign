const {test}=require('node:test');const assert=require('node:assert/strict');const charts=require('../internal/web/assets/charts.js');
test('exact 1h40 window and bounded zoom retain elapsed-time coordinates',()=>{assert.equal(charts.parseClock('01:40:00'),6000);assert.equal(charts.parseClock('01:75:00'),null);assert.deepEqual(charts.clampWindow(5900,6100,7200),[5900,6100]);assert.deepEqual(charts.clampWindow(-50,50,7200),[0,100]);assert.equal(charts.clock(6000),'01:40:00');});
test('downsampling preserves a one-second HR spike and recording gaps',()=>{const points=Array.from({length:7201},(_,x)=>({x,y:x===6000?190:130}));points.splice(3000,120);const sampled=charts.sample(points,0,7200,300,60);assert(sampled.some(p=>p?.x===6000&&p.y===190));assert(sampled.includes(null));assert(sampled.length<1400);const zoom=charts.sample(points,5990,6010,500,60).filter(Boolean);assert(zoom.some(p=>p.x===6000));assert.equal(charts.lower(points,6000),5880);});
test('different metrics keep their own native scales',()=>{const hr=[{x:0,y:100},{x:1,y:180}],alt=[{x:0,y:400},{x:1,y:500}];const a=charts.extent(hr,0,1),b=charts.extent(alt,0,1);assert(a[1]<b[0]);assert.equal(charts.extent([],0,1),null);});

test('one pointer inspects while two pointers zoom and pan',()=>{
 const globals=['document','window','ResizeObserver','requestAnimationFrame','cancelAnimationFrame'];
 const prior=new Map(globals.map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 const frames=[];
 class Element {
  constructor(tag){this.tagName=tag;this.children=[];this.handlers=new Map();this.attributes={};this.style={};this.dataset={};this.className='';this.isConnected=true;this.classList={toggle(){}};this.value='';}
  append(...items){this.children.push(...items);}
  replaceChildren(...items){this.children=items;}
  setAttribute(k,v){this.attributes[k]=v;}
  addEventListener(name,fn){this.handlers.set(name,fn);}
  getBoundingClientRect(){return {left:0,top:0,width:640,height:290};}
  setPointerCapture(){}
  getContext(){return new Proxy({},{get:()=>()=>{}});}
  dispatch(name,args={}){this.handlers.get(name)?.({preventDefault(){},...args});}
 }
 try {
  globalThis.document={createElement:tag=>new Element(tag),createTextNode:text=>({textContent:text}),activeElement:null};
  globalThis.window={devicePixelRatio:1};globalThis.ResizeObserver=class{observe(){}disconnect(){}};
  globalThis.requestAnimationFrame=fn=>{frames.push(fn);return frames.length;};globalThis.cancelAnimationFrame=()=>{};
  const flush=()=>{while(frames.length)frames.shift()();};
  const root=charts.create({kind:'activity',start:0,duration:7200,title:'Test',series:[{id:'heart_rate',name:'HR',unit:'bpm',color:'#f00',points:[{x:0,y:100},{x:7200,y:180}]}]},{key:'gesture-test'});
  const all=[];const walk=e=>{all.push(e);for(const c of e.children||[])walk(c);};walk(root);
  const canvas=all.find(e=>e.tagName==='canvas'),from=all.find(e=>e.attributes?.['aria-label']==='Начало участка, часы:минуты:секунды'),to=all.find(e=>e.attributes?.['aria-label']==='Конец участка, часы:минуты:секунды');
  const range=()=>[charts.parseClock(from.value),charts.parseClock(to.value)];
  const pointer=(type,id,x)=>canvas.dispatch(type,{pointerId:id,clientX:x,clientY:100});
  flush();const full=range();pointer('pointerdown',1,150);pointer('pointermove',1,450);pointer('pointerup',1,450);flush();assert.deepEqual(range(),full);
  all.find(e=>e.attributes?.['aria-label']==='Приблизить').dispatch('click');flush();const zoomed=range();assert.equal(zoomed[1]-zoomed[0],3600);
  pointer('pointerdown',1,180);pointer('pointermove',1,420);pointer('pointerup',1,420);flush();assert.deepEqual(range(),zoomed);
  pointer('pointerdown',1,200);pointer('pointerdown',2,400);pointer('pointermove',1,240);pointer('pointermove',2,440);flush();const panned=range();assert(panned[0]<zoomed[0]);assert(Math.abs(panned[1]-panned[0]-3600)<=1);
  pointer('pointermove',1,200);pointer('pointermove',2,480);flush();const pinched=range();assert(pinched[1]-pinched[0]<3600);
  pointer('pointercancel',2,480);pointer('pointermove',1,350);pointer('pointerup',1,350);flush();assert.deepEqual(range(),pinched);
  root.dispose();
 } finally {for(const [k,d]of prior){if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];}}
});

test('measured sleep gaps remain separated when downsampled',()=>{
 const points=[{x:0,y:1},{x:1200,y:1},{x:1200,y:0,break:true},{x:1800,y:3},{x:3600,y:3}];
 const result=charts.sample(points,0,3600,400);
 assert(result.includes(null));assert(!result.some(p=>p?.break));assert(charts.extent(points,0,3600)[0]>0);
});
