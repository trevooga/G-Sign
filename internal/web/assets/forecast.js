(function(scope){
 'use strict';
 const E=(t,c,text)=>{const e=document.createElement(t);if(c)e.className=c;if(text!==undefined)e.textContent=text;return e;};
 function mount(root,o){
  const card=E('div','forecast-card');root.append(card);let timer=null,version=0;
  const minutes=(v,upper=false)=>Math.max(1,upper?Math.ceil(v/60):Math.floor(v/60));
  function render(r){card.replaceChildren();if(!r.available){card.append(E('p','note',r.source));return;}
   card.append(E('span','eyebrow','Ориентир для предстоящей тренировки'),E('strong','forecast-duration',`${minutes(r.min_seconds)}${minutes(r.max_seconds,true)!==minutes(r.min_seconds)?'–'+minutes(r.max_seconds,true):''} мин`));
   if(r.finish_min&&r.finish_max){const f=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',day:'2-digit',month:'2-digit',timeZone:o.timezone});card.append(E('p','',`Примерный финиш: ${f.format(new Date(Math.floor(Date.parse(r.finish_min)/60000)*60000))}–${f.format(new Date(Math.ceil(Date.parse(r.finish_max)/60000)*60000))}`));}else card.append(E('p','note','Укажите время старта, чтобы увидеть примерное время финиша.'));
   card.append(E('p','note',r.source+(r.samples?' · записей: '+r.samples:'')));
   if(r.battery!=null)card.append(E('p','',`Body Battery сейчас: ${Math.round(r.battery)} / 100`));
   card.append(E('p','note',r.battery_note));for(const n of r.notes||[])card.append(E('p','note',n));
  }
  function refresh(p){clearTimeout(timer);const request=++version;if(p.workout?.sport==='training'||p.completed||p.date<o.today){card.replaceChildren();card.hidden=true;return;}card.hidden=false;card.replaceChildren(E('p','note','Пересчитываем по вашей истории…'));
   timer=setTimeout(async()=>{try{const r=await o.api('plans/forecast','POST',p);if(request!==version||!card.isConnected)return;render(r);}catch(e){if(request===version&&card.isConnected){card.replaceChildren(E('p','note','Заполните условия отрезков для расчёта. '+e.message));}}},550);
  }
  card.dispose=()=>{clearTimeout(timer);version++};return{refresh,element:card};
 }
 scope.GSignForecast={mount};
})(window);
