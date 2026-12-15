/* A route is a schematic of phases, not a geographical map. */
(function(scope){
 'use strict';
 const names={warmup:'Разминка',active:'Работа',interval:'Интервал',recovery:'Восстановление',rest:'Отдых',cooldown:'Заминка',repeat:'Повторение'};
 const times=n=>`${n} ${n%10===1&&n%100!==11?'раз':n%10>=2&&n%10<=4&&(n%100<12||n%100>14)?'раза':'раз'}`;
 const E=(t,c,text)=>{const e=document.createElement(t);if(c)e.className=c;if(text!==undefined)e.textContent=text;return e};
 function create(workout,options={}){
  const root=E('section','workout-route'),head=E('div','route-heading'),track=E('div','route-track'),info=E('div','route-info');
  head.append(E('strong','','Ваш маршрут тренировки'),E('span','muted','Нажмите на участок'));
  root.append(head,E('p','note','Цвет — тип этапа. Схема показывает порядок, а не географическую дистанцию.'));
  track.append(E('span','route-runner',workout.sport==='training'?'🏋️':workout.sport==='cycling'?'🚴':workout.sport==='swimming'?'🏊':'🏃'));
  const buttons=[];
  const detail=s=>s.kind==='repeat'?`Повторить: ${options.durationText(s.repeat)}`:`${options.durationText(s.duration)} · ${options.targetText(s.target)}`;
  function select(s){for(const [model,b]of buttons)b.setAttribute('aria-pressed',String(s===model));info.replaceChildren(E('strong','',s.name||names[s.kind]),E('p','',detail(s)));if(s.notes)info.append(E('p','note',s.notes));if(options.onSelect)options.onSelect(s);}
  function segment(s,parent){
   if(s.kind==='repeat'){
    const group=E('div','route-repeat'),b=E('button','route-repeat-title',`↻ ${s.repeat.type==='count'?times(s.repeat.value):'по условию'}`);b.type='button';b.addEventListener('click',()=>select(s));group.append(b);buttons.push([s,b]);const children=E('div','route-repeat-steps');for(const child of s.steps||[])segment(child,children);group.append(children);parent.append(group);return;
   }
   const b=E('button','route-segment');b.type='button';b.dataset.kind=s.kind;b.setAttribute('aria-label',(s.name||names[s.kind])+': '+detail(s));
   b.append(E('strong','',s.name||names[s.kind]),E('small','',options.durationText(s.duration)));b.addEventListener('click',()=>select(s));buttons.push([s,b]);parent.append(b);
  }
  for(const s of workout.steps||[])segment(s,track);track.append(E('span','route-finish','🏁'));root.append(track,info);
  if(buttons.length){const first=options.selected||buttons[0][0];for(const [s,b]of buttons)b.setAttribute('aria-pressed',String(s===first));info.append(E('strong','',first.name||names[first.kind]),E('p','',detail(first)));}
  const legend=E('div','route-legend');for(const kind of ['warmup','active','interval','recovery','rest','cooldown']){const chip=E('span','route-chip',names[kind]);chip.dataset.kind=kind;legend.append(chip)}root.append(legend);return root;
 }
 scope.GSignRoute={create};
})(window);
