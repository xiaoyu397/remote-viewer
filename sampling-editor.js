// Independent selection state; does not change the reconstructed GS or existing metrics.
export function samplingState(cameras) {
  let context=cameras.map((c,i)=>({c,i})).filter(({c})=>c.role==='context'||c.role==='future')
    .sort((a,b)=>(a.c.order??a.i)-(b.c.order??b.i)).map(({i})=>i);
  let target=cameras.map((c,i)=>({c,i})).filter(({c})=>c.role==='target')
    .sort((a,b)=>(a.c.order??a.i)-(b.c.order??b.i)).map(({i})=>i);
  let edited=false;
  return {
    assign(i,role) {
      if(!Number.isInteger(i)||i<0||i>=cameras.length) return;
      if(role==='context'&&context.includes(i)||role==='target'&&target.includes(i)) return;
      context=context.filter(x=>x!==i); target=target.filter(x=>x!==i);
      if(role==='context') context.push(i);
      if(role==='target') target.push(i);
      edited=true;
    },
    move(i,delta) {
      const from=context.indexOf(i), to=from+delta;
      if(from<0||to<0||to>=context.length) return;
      [context[from],context[to]]=[context[to],context[from]];
      edited=true;
    },
    clear() { context=[]; target=[]; edited=true; },
    roles() { return edited?cameras.map((_,i)=>context.includes(i)?1:target.includes(i)?2:0):undefined; },
    indices() { return {context_indices:context.map(i=>cameras[i].frame),target_indices:target.map(i=>cameras[i].frame)}; }
  };
}

export function createSamplingEditor(manifest,el,onSelect) {
  const {cameras,trajectory,overlap}=manifest, state=samplingState(cameras);
  const panel=el('sampling-panel'), message=el('sampling-message'), reference=el('overlap-reference');
  panel.hidden=false;
  let selected=0, compared=Math.min(1,cameras.length-1);
  const pct=v=>v==null?'—':(100*v).toFixed(1)+'%';
  function refresh() {
    const indices=state.indices();
    el('sampling-order').textContent='Context ('+indices.context_indices.length+'): '+indices.context_indices.join(' → ')+
      '\nTarget ('+indices.target_indices.length+'): '+indices.target_indices.join(', ');
    el('export-sampling').disabled=!trajectory||!indices.context_indices.length||!indices.target_indices.length;
    if(overlap) {
      const a=overlap.directed[selected][compared], b=overlap.directed[compared][selected];
      const p=cameras[selected], q=cameras[compared];
      const x=p.camera_to_world, y=q.camera_to_world;
      const baseline=Math.hypot(...[0,1,2].map(k=>x[k][3]-y[k][3]));
      const trace=[0,1,2].reduce((sum,i)=>sum+[0,1,2].reduce((v,j)=>v+x[j][i]*y[j][i],0),0);
      const angle=Math.acos(Math.max(-1,Math.min(1,(trace-1)/2)))*180/Math.PI;
      el('overlap-label').textContent='源帧 '+p.frame+' → 目标帧 '+q.frame+': '+pct(a)+
        '\n反向: '+pct(b)+'\n双向均值: '+pct(a==null||b==null?null:(a+b)/2)+
        '\n相机基线: '+baseline.toFixed(3)+' m\n相对旋转: '+angle.toFixed(1)+'°'+
        '\n热图：行=源帧，列=目标帧；灰=缺失，蓝越亮重叠越高。';
    }
  }
  function change(role) {state.assign(selected,role);refresh();message.textContent='采样已修改；当前 GS 和原实验指标不变。';}
  el('choose-context').onclick=()=>change('context');
  el('choose-target').onclick=()=>change('target');
  el('choose-none').onclick=()=>change('none');
  el('move-context-up').onclick=()=>{state.move(selected,-1);refresh();};
  el('move-context-down').onclick=()=>{state.move(selected,1);refresh();};
  el('clear-sampling').onclick=()=>{state.clear();refresh();message.textContent='已清空选帧；当前 GS 不变。';};
  el('export-sampling').onclick=()=>{
    if(el('export-sampling').disabled) return;
    const data={format:'streaming-sharp-sampling-v1',trajectory,...state.indices()};
    const blob=new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'});
    const url=URL.createObjectURL(blob), link=document.createElement('a');
    link.href=url;link.download='sampling-plan.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    message.textContent='已生成采样 JSON，用 --sampling-plan 回放。';
  };
  el('overlap-tools').hidden=!overlap;
  if(overlap) {
    cameras.forEach((c,i)=>reference.add(new Option(c.id,String(i))));
    reference.value=String(compared);
    reference.onchange=()=>{compared=Number(reference.value);refresh();};
    const canvas=el('overlap-heatmap'), n=cameras.length;
    canvas.width=n;canvas.height=n;
    const ctx=canvas.getContext('2d');
    for(let i=0;i<n;i++) for(let j=0;j<n;j++) {
      const value=overlap.directed[i][j];
      ctx.fillStyle=value==null?'#666':`rgb(${Math.round(12+72*value)},${Math.round(25+160*value)},${Math.round(45+210*value)})`;
      ctx.fillRect(j,i,1,1);
    }
    const cell=e=>{
      const r=canvas.getBoundingClientRect();
      return [Math.min(n-1,Math.max(0,Math.floor((e.clientY-r.top)*n/r.height))),
        Math.min(n-1,Math.max(0,Math.floor((e.clientX-r.left)*n/r.width)))];
    };
    canvas.onclick=e=>{const [i,j]=cell(e);compared=j;reference.value=String(j);onSelect(i);refresh();};
    canvas.onpointermove=e=>{const [i,j]=cell(e);canvas.title=cameras[i].frame+' → '+cameras[j].frame+': '+pct(overlap.directed[i][j]);};
  } else {
    message.textContent='此清单没有 GT 重叠矩阵；请使用完整轨迹导出。';
  }
  if(!trajectory) message.textContent+=' 此旧版清单没有轨迹 ID，不能导出可回放计划。';
  refresh();
  return {select(i){selected=i;refresh();},roles:state.roles};
}
