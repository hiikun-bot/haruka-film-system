// public/js/office.js
// 🏝 ハルカ島オフィス（ADR 065）。#page-office に描く。入口は loadOfficePage()（showPage('office') から）。
//   - 上映会: 毎週決まった時刻に、時計だけで全員の画面を同じ作品にそろえる（OfficeUtils.lineupAt）
//   - 拍手は作品へのリアクション、花束は作品への 💬 ひとことに保存（既存の API）
//   - 島にいる人は POST /office/presence の返事だけを描く。見本の人は置かない（案内係のハルだけ）
// 依存（haruka.html のグローバル）: apiFetch / showToast / showPage / pfIsVideo / pfResolvePlaybackUrl / pfOpenByCreativeId / NameDisplay
(function(){
'use strict';
const U=window.OfficeUtils, OFFICE='/api/haruka/office', LOOK_KEY='hfs_office_look';
const calm=matchMedia('(prefers-reduced-motion:reduce)').matches;
const W=U.WORLD.w,H=U.WORLD.h,CELL=20,TAU=Math.PI*2;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const short=u=>u.nickname||u.full_name||'メンバー';
const FC=['#ff9dbb','#ffc93c','#fffdf6','#a7b2ff','#ee7b45'];
const WORDS=['テンポが気持ちいい','色づかいが好き','音の入り方がいい','細かい気づかいに感謝','心が動いた'];
const CHEER={clap:'ナイス！',heart:'好き',surprised:'すごい…！'};
const PLACE={theater:{x:750,y:330,label:'シアターに入る',hit:[580,115,340,130]},board:{x:415,y:290,label:'つぶやきを読む',hit:[325,135,180,105]},garden:{x:1165,y:772,label:'花壇を見る',hit:[1060,660,215,95]},shop:{x:385,y:915,label:'きがえる',hit:[285,740,200,140]},guide:{x:600,y:712,label:'ハルと話す',hit:[500,612,80,112]}};
const SOLID=[[230,80,1040,175],[1010,255,200,75],[635,400,95,28],[770,400,95,28],[300,470,130,50],[490,470,130,50],[880,470,130,50],[1070,470,130,50],[718,870,64,42],[290,800,190,68],[1070,690,195,50],[525,686,30,14]];
const SEATS=[[640,475],[708,475],[780,475],[850,475],[590,365],[910,365],[560,420],[940,420],[640,560],[720,560],[800,560],[880,560]];
const HARU={kind:'ペンギン',fur:'#3d5a80',wear:'#e8557f',hat:'麦わら帽子'};
let root,cv,g,flowers=[],me=null,screening=null,clock=0,lineup=[],lineupFor='',people=new Map(),near=null,show=null,busy=false;
let running=false,last=0,T=0,cam={x:0,y:0,z:1,d:1},conf=[],cheerOut=null,pollTimer=null,entered=false;
const P={x:620,y:720,dir:1,ph:0,path:[],then:null},keys={},pops=[];
let look=null;
const now=()=>Date.now()+clock, $=i=>root.querySelector('#of-'+i), dlg=()=>$('dlg');
const jst=(iso,o)=>new Date(iso).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo',...o});
const when=iso=>jst(iso,{month:'numeric',day:'numeric',weekday:'short'})+' '+jst(iso,{hour:'2-digit',minute:'2-digit'});

/* ---- 移動 ---- */
const inside=(x,y)=>{const dx=Math.max(0,Math.abs(x-750)-500)/180,dy=Math.max(0,Math.abs(y-590)-280)/170;return dx*dx+dy*dy<1};
const free=(x,y)=>inside(x,y)&&((x-1150)/150)**2+((y-860)/82)**2>1&&!SOLID.some(([a,b,w,h])=>x>a-16&&x<a+w+16&&y>b-4&&y<b+h+14);
const GW=W/CELL,GH=H/CELL,grid=new Uint8Array(GW*GH);
for(let j=0;j<GH;j++)for(let i=0;i<GW;i++)grid[j*GW+i]=free(i*CELL+10,j*CELL+10)?1:0;
const cellOf=(x,y)=>{let bi=0,bd=1e9;const ci=x/CELL-.5,cj=y/CELL-.5;for(let k=0;k<grid.length;k++)if(grid[k]){const d=((k%GW)-ci)**2+((k/GW|0)-cj)**2;if(d<bd){bd=d;bi=k}}return bi};
function route(ax,ay,bx,by){
 const s=cellOf(ax,ay),e=cellOf(bx,by),from=new Int32Array(grid.length).fill(-1),q=[s];from[s]=s;
 for(let h=0;h<q.length&&from[e]<0;h++){const c=q[h],x=c%GW;for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]){const n=c+dx+dy*GW;if(x+dx<0||x+dx>=GW||n<0||n>=grid.length||!grid[n]||from[n]>=0||(dx&&dy&&(!grid[c+dx]||!grid[c+dy*GW])))continue;from[n]=c;q.push(n)}}
 if(from[e]<0)return[];const cells=[];for(let c=e;c!==s;c=from[c])cells.push({x:c%GW*CELL+10,y:(c/GW|0)*CELL+10});cells.reverse();
 const out=[];let cur={x:ax,y:ay},i=0;const see=(a,b)=>{const n=Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/8);for(let k=0;k<=n;k++)if(!free(a.x+(b.x-a.x)*k/n,a.y+(b.y-a.y)*k/n))return false;return true};
 while(i<cells.length){let j=cells.length-1;while(j>i&&!see(cur,cells[j]))j--;out.push(cur=cells[j]);i=j+1}
 return out}
function step(a,v,dt){if(!a.path.length){a.mv=0;return false}const t=a.path[0],d=Math.hypot(t.x-a.x,t.y-a.y),m=v*dt;if(d<=m){a.x=t.x;a.y=t.y;a.path.shift()}else{a.x+=(t.x-a.x)/d*m;a.y+=(t.y-a.y)/d*m}if(Math.abs(t.x-a.x)>3)a.dir=Math.sign(t.x-a.x);a.back=t.y<a.y-20&&Math.abs(t.x-a.x)<Math.abs(t.y-a.y);a.mv=1;a.ph+=dt*10;return true}

/* ---- 絵 ---- */
const el=(c,x,y,rx,ry,f)=>{c.fillStyle=f;c.beginPath();c.ellipse(x,y,rx,ry,0,0,TAU);c.fill()};
const rr=(c,x,y,w,h,r,f)=>{c.fillStyle=f;c.beginPath();c.roundRect(x,y,w,h,r);c.fill()};
const poly=(c,p,f)=>{c.fillStyle=f;c.beginPath();p.forEach(([x,y],i)=>i?c.lineTo(x,y):c.moveTo(x,y));c.closePath();c.fill()};
function chara(c,x,y,a,o={}){
 const s=o.s||1,bob=o.mv&&!calm?Math.abs(Math.sin(o.ph))*4:0,leg=o.mv?Math.sin(o.ph)*4:0,k=a.kind,f=a.fur,dark='#00000022',inner=k==='うさぎ'?'#f5b5c0':'#ffe3cf';
 c.save();c.translate(x,y);c.scale(s*(o.dir||1),s);el(c,0,1,21,7,'#0c454233');
 el(c,-8,-3+Math.min(0,leg),7,5,'#6b4a3a');el(c,8,-3-Math.max(0,leg),7,5,'#6b4a3a');
 c.translate(0,-bob);
 if(['きつね','ねこ','いぬ'].includes(k)){el(c,-19,-16,k==='きつね'?11:6,k==='きつね'?8:5,f);if(k==='きつね')el(c,-26,-18,5,5,'#fff6ea')}
 el(c,-16,-21+leg/2,5,8,f);el(c,16,-21-leg/2,5,8,f);
 c.fillStyle=a.wear;c.beginPath();c.moveTo(-11,-34);c.quadraticCurveTo(-19,-8,-15,-5);c.quadraticCurveTo(0,0,15,-5);c.quadraticCurveTo(19,-8,11,-34);c.fill();
 c.save();c.clip();el(c,17,-14,12,26,dark);c.restore();
 const ear=(d)=>{if(k==='うさぎ'){el(c,d*10,-78,7,20,f);el(c,d*10,-77,3.5,14,inner)}
  else if(k==='くま'){el(c,d*18,-68,9,9,f);el(c,d*18,-67,5,5,inner)}
  else if(k==='きつね'||k==='ねこ'){poly(c,[[d*6,-66],[d*21,-84],[d*25,-56]],f);poly(c,[[d*12,-67],[d*20,-77],[d*21,-61]],inner)}
  else if(k==='かえる'){el(c,d*13,-70,9,9,f)}};
 ear(-1);ear(1);
 el(c,0,-50,27,23,f);c.save();c.beginPath();c.ellipse(0,-50,27,23,0,0,TAU);c.clip();el(c,20,-36,18,26,dark);el(c,-14,-66,16,8,'#ffffff44');
 if(k==='ペンギン'&&!o.back)el(c,2,-44,20,18,'#fffaf0');if(k==='きつね'&&!o.back)el(c,3,-34,20,13,'#fff6ea');c.restore();
 if(k==='いぬ'){el(c,-24,-50,7,15,'#a9744f');el(c,24,-50,7,15,'#a9744f')}
 if(!o.back){
  const e='#2b2430';if(o.sleep||(T%4<.12&&!calm)){c.strokeStyle=e;c.lineWidth=2.5;c.lineCap='round';for(const d of[-7,13]){c.beginPath();c.arc(d,-52,4,.3,2.8);c.stroke()}}
  else for(const [d,ey] of k==='かえる'?[[-13,-71],[13,-71]]:[[-7,-51],[13,-51]]){if(k==='かえる')el(c,d,ey,6,6,'#fff');el(c,d,ey,3.4,4.6,e);el(c,d+1,ey-1.8,1.3,1.3,'#fff')}
  el(c,-13,-43,4.5,3,'#ff7f9566');el(c,19,-43,4.5,3,'#ff7f9566');
  if(k==='ペンギン')poly(c,[[-2,-45],[8,-45],[3,-38]],'#ffb02e');else{if(k==='くま'||k==='いぬ')el(c,3,-41,8.5,6.5,'#fff1de');if(k!=='かえる')el(c,3,-44,3,2.2,e);c.strokeStyle=e;c.lineWidth=1.8;c.beginPath();c.arc(3,-42,k==='かえる'?8:4,.4,2.7);c.stroke()}}
 if(a.hat==='ベレー帽'){el(c,-4,-71,23,9,'#b8324f');el(c,-8,-74,16,6,'#d64a68');rr(c,-7,-84,4,7,2,'#b8324f')}
 if(a.hat==='ヘッドホン'){c.strokeStyle='#17403e';c.lineWidth=5;c.beginPath();c.arc(0,-52,27,Math.PI*1.05,Math.PI*1.95);c.stroke();rr(c,-32,-60,10,18,5,'#e8557f');rr(c,22,-60,10,18,5,'#c43d64')}
 if(a.hat==='麦わら帽子'){el(c,0,-68,33,8,'#e0b45a');el(c,0,-74,18,12,'#f3cf7c');rr(c,-18,-73,36,5,2,'#e8557f')}
 c.restore()}
const bg=document.createElement('canvas');
function ground(){const k=1.6;bg.width=W*k;bg.height=H*k;const c=bg.getContext('2d');c.scale(k,k);
 const isl=(p,f)=>rr(c,70-p,140-p,1360+2*p,900+2*p,190+p,f);
 isl(34,'#8fdcdb');isl(16,'#f6e3b0');c.save();c.translate(0,10);isl(0,'#6fb56a');c.restore();isl(0,'#9ad68a');
 let sd=7;const rnd=()=>(sd=sd*16807%2147483647)/2147483647;
 for(let i=0;i<34;i++){const x=120+rnd()*1260,y=680+rnd()*330;if(inside(x,y))el(c,x,y,22+rnd()*40,8+rnd()*12,'#8bcb7c')}
 c.strokeStyle='#f3deb0';c.lineCap='round';c.lineWidth=54;c.beginPath();c.moveTo(620,650);c.quadraticCurveTo(620,790,390,925);c.moveTo(620,700);c.quadraticCurveTo(640,900,750,965);c.quadraticCurveTo(900,1010,980,900);c.quadraticCurveTo(1010,740,1010,650);c.stroke();
 for(let i=0;i<60;i++){const x=110+rnd()*1280,y=670+rnd()*340;if(free(x,y)){const col=['#fff','#ff9dbb','#ffd84a'][i%3];el(c,x-3,y,3,3,col);el(c,x+3,y,3,3,col);el(c,x,y-3,3,3,col);el(c,x,y+3,3,3,col);el(c,x,y,2,2,'#e8a33a')}}
 el(c,1150,864,152,84,'#d9c48d');el(c,1150,862,140,75,'#4fb6c2');el(c,1130,850,108,50,'#74cdd4');for(const[x,y]of[[1080,880],[1210,850],[1180,900]]){el(c,x,y,17,8,'#5fae5a');el(c,x+3,y-4,5,4,'#ff9dbb')}
 rr(c,230,250,1040,408,14,'#a96f45');rr(c,230,240,1040,402,14,'#e2b27c');c.fillStyle='#d39f68';for(let y=280;y<640;y+=40){c.fillRect(230,y,1040,2.5);for(let x=300+(y%80)*1.6;x<1260;x+=210)c.fillRect(x,y,2.5,40)}
 el(c,750,420,190,62,'#7cc9c3');el(c,750,420,174,53,'#a8dfd9');
 rr(c,222,96,1056,156,16,'#17645f');rr(c,230,104,1040,136,10,'#f7f3e4');c.fillStyle='#d8ebe2';c.fillRect(230,206,1040,34);c.fillStyle='#17645f22';c.fillRect(230,240,1040,12);
 for(const x of[250,530,940,1215]){rr(c,x,128,x===250||x===1215?42:34,66,17,'#fffdf6');rr(c,x+4,132,x===250||x===1215?34:26,58,13,'#8edbe6')}
 rr(c,325,135,180,86,8,'#8a5a38');rr(c,333,143,164,70,4,'#d9a267');[['#fff0b8',345,152],['#fbd3de',387,150],['#d8f0ea',430,155],['#fffdf6',362,182],['#fff0b8',410,184],['#fbd3de',455,178]].forEach(([f,x,y])=>{rr(c,x,y,32,25,2,f);el(c,x+16,y+3,2.5,2.5,'#e8557f')});
 c.textAlign='center';c.fillStyle='#17645f';c.font='900 25px "Noto Sans JP",sans-serif';c.fillText('HARUKA FILM',1095,160);c.font='700 15px "Noto Sans JP",sans-serif';c.fillText('カフェ・ひとやすみ',1095,184)}
const things=[
 {y:330,d(c){rr(c,1010,262,200,68,10,'#8a5a38');rr(c,1004,250,212,24,10,'#fffdf6');rr(c,1030,214,46,42,7,'#17645f');rr(c,1038,222,30,10,3,'#a8dfd9');for(const x of[1100,1125,1150]){rr(c,x,240,15,15,4,'#e8557f');el(c,x+7,240,7,2.5,'#6b4a3a')}el(c,1185,246,16,5,'#d8ebe2');el(c,1185,240,11,8,'#ffc93c')}},
 ...[[635,400],[770,400]].map(([x,y])=>({y:y+28,d(c){rr(c,x+6,y+14,10,18,3,'#6b4a3a');rr(c,x+79,y+14,10,18,3,'#6b4a3a');rr(c,x,y,95,20,9,'#1b7f7a');rr(c,x,y-3,95,14,8,'#2ea49d')}})),
 ...[300,490,880,1070].map((x,i)=>({y:520,d(c){el(c,x+65,524,74,9,'#7a4a2a33');rr(c,x+8,480,12,42,3,'#8a5a38');rr(c,x+110,480,12,42,3,'#8a5a38');rr(c,x,466,130,24,8,i?'#fffdf6':'#ffd98a');rr(c,x,484,130,10,4,i?'#d8ebe2':'#e8b75c');rr(c,x+38,426,56,38,6,'#17403e');rr(c,x+42,430,48,30,3,['#ff9dbb','#74cdd4','#ffc93c','#a7b2ff'][i]);rr(c,x+61,464,10,8,1,'#17403e');
}})),
 {y:868,d(c){el(c,385,872,108,12,'#0c454226');rr(c,292,790,186,78,8,'#fff3d4');rr(c,310,812,60,56,6,'#17645f');rr(c,390,806,74,40,6,'#8edbe6');el(c,427,822,14,9,'#d64a68');for(let i=0;i<8;i++)rr(c,280+i*26.5,748,27,52,[4,4,13,13],i%2?'#fffdf6':'#e8557f');c.textAlign='center';c.fillStyle='#17403e';c.font='900 16px "Noto Sans JP",sans-serif';c.fillText('きがえ屋',427,863)}},
 {y:910,d(c){el(c,750,908,86,18,'#0c454233');c.fillStyle='#8a5a38';c.beginPath();c.moveTo(724,910);c.quadraticCurveTo(742,850,728,800);c.lineTo(772,800);c.quadraticCurveTo(760,850,778,910);c.fill();const p=.6,L=[[690,790,50,40],[810,790,50,40],[750,800,62,42],[710,745,54,44],[790,745,54,44],[750,715,58,42]];
  L.forEach(([x,y,a,b])=>el(c,x,y+7,a,b,p>=1?'#e88aa8':'#5fa85f'));L.forEach(([x,y,a,b])=>el(c,x,y,a,b,p>=1?'#ffb9cc':'#7cc26f'));L.forEach(([x,y,a,b])=>el(c,x-a*.25,y-b*.35,a*.5,b*.35,p>=1?'#ffd6e1':'#97d486'));
  let sd=11;const r=()=>(sd=sd*16807%2147483647)/2147483647;for(let i=0;i<Math.round(p*110);i++){const q=L[i%6],an=i*2.4+r(),m=Math.sqrt((i*.618)%1)*.88;const x=q[0]+Math.cos(an)*q[2]*m,y=q[1]+Math.sin(an)*q[3]*m;el(c,x,y,5,5,i%3?'#ff9dbb':'#fff');el(c,x,y,1.8,1.8,'#e8557f')}}},
 {y:740,d(c){rr(c,1066,694,203,52,14,'#8a5a38');rr(c,1072,690,191,46,12,'#6b4a3a');flowers.slice(0,14).forEach((f,i)=>{const x=1090+i%7*26,y=712+(i/7|0)*20;rr(c,x-1.5,y-16,3,20,1,'#79c267');for(let k=0;k<5;k++)el(c,x+6*Math.cos(k*1.257),y-20+6*Math.sin(k*1.257),5,5,FC[i%5]);el(c,x,y-20,3.5,3.5,'#e8a33a')})}},
 ...[[150,560],[1350,560],[190,760],[1330,900],[560,1000]].map(([x,y])=>({y,d(c){el(c,x,y,40,9,'#0c454226');el(c,x-16,y-16,24,20,'#5fa85f');el(c,x+16,y-14,24,18,'#5fa85f');el(c,x,y-26,28,22,'#79bf6c');el(c,x-8,y-34,12,8,'#97d486')}}))];
function size(){const r=cv.getBoundingClientRect();cam.w=r.width;cam.h=r.height;cam.d=Math.min(devicePixelRatio||1,2);cv.width=r.width*cam.d;cv.height=r.height*cam.d;cam.z=Math.max(.78,Math.min(1.5,Math.max(r.width/1250,r.height/860)))}
const active=()=>document.getElementById('page-office').classList.contains('active');
function frame(t){
 if(!active()){running=false;leaveIsland();return}
 const dt=Math.min(.05,(t-last)/1000||0);last=t;T+=dt;update(dt);
 // 上映中は、スクリーンの下とパネルの上のあいだに舞台と席がおさまる倍率にする
 const box=show&&cv.getBoundingClientRect(),top0=show&&$('screen').getBoundingClientRect().bottom-box.top,gap=show&&$('panel').getBoundingClientRect().top-box.top-top0;
 const z=show?Math.max(.45,Math.min(cam.z,gap/300)):cam.z,vw=cam.w/z,vh=cam.h/z,fit=(p,v,m)=>v>=m+80?(m-v)/2:Math.max(-40,Math.min(m+40-v,p-v/2));
 if(show){cam.x=750-vw/2;cam.y=212-top0/z}
 else{cam.x=fit(P.x,vw,W);cam.y=fit(P.y-20,vh,H)}
 g.setTransform(cam.d,0,0,cam.d,0,0);g.fillStyle='#5fc4c6';g.fillRect(0,0,cam.w,cam.h);g.scale(z,z);g.translate(-cam.x,-cam.y);
 for(let i=0;i<26;i++){const x=(i*271)%1900-200,y=(i*173)%1400-120+(calm?0:Math.sin(T+i)*4);rr(g,x,y,36+i%3*14,4,2,'#8fdcdb')}
 g.drawImage(bg,0,0,W,H);
 rr(g,582,112,336,122,10,'#17403e');g.save();g.beginPath();g.roundRect(590,120,320,106,5);g.clip();g.fillStyle='#f7b5c8';g.fillRect(590,120,320,106);el(g,680,162,26,26,'#fff1d6');el(g,690,240,170,52,'#e8557f');el(g,870,246,120,46,'#c43d64');g.restore();
 if(show)poly(g,[[590,226],[910,226],[1010,600],[490,600]],'#fff6c926');
 const L=[...things,{y:700,d:c=>chara(c,540,700,HARU,{dir:P.x<540?-1:1})},...[...people.values()].map(p=>({y:p.y,d:c=>chara(c,p.x,p.y,p.look,p)})),{y:P.y,d:c=>chara(c,P.x,P.y,look,P)}];
 const st=show&&show.stage;if(st)L.push(...st.map((u,i)=>({y:300,d:c=>chara(c,750+(i-(st.length-1)/2)*74,300,u.look,{})})));
 L.sort((a,b)=>a.y-b.y).forEach(o=>o.d(g));
 if(P.path.length&&!show){const q=P.path[P.path.length-1];g.strokeStyle='#fffdf6';g.lineWidth=4;g.beginPath();g.ellipse(q.x,q.y,16,7,0,0,TAU);g.stroke()}
 conf=conf.filter(f=>(f.y+=f.v*dt)<cam.h+20);
 const h=+jst(now(),{hour:'numeric',hourCycle:'h23'}).replace(/\D/g,'');if(h>=18||h<5){g.fillStyle='#14235a30';g.fillRect(cam.x,cam.y,vw,vh)}else if(h>=16){g.fillStyle='#ff9a3c26';g.fillRect(cam.x,cam.y,vw,vh)}
 g.setTransform(cam.d,0,0,cam.d,0,0);g.textAlign='center';const sx=x=>(x-cam.x)*z,sy=y=>(y-cam.y)*z;
 const tag=(x,y,s,f,ink)=>{g.font='700 13px "Noto Sans JP",sans-serif';const w=g.measureText(s).width+16;rr(g,x-w/2,y-11,w,22,11,f);g.fillStyle=ink;g.fillText(s,x,y+5)};
 people.forEach(p=>{tag(sx(p.x),sy(p.y)+16,short(p),'#fffdf6e6','#17403e');if(p.watching&&!show)tag(sx(p.x),sy(p.y-104),'鑑賞中','#17403e','#fff')});
 tag(sx(540),sy(700)+16,'案内係のハル','#e8557f','#fff');tag(sx(P.x),sy(P.y)+16,'あなた','#17645f','#fff');
 if(st)st.forEach((u,i)=>tag(sx(750+(i-(st.length-1)/2)*74),sy(300)+16,short(u),'#e8557f','#fff'));
 if(!show){tag(sx(750),sy(258),'シアター','#fffdf6e6','#17403e');tag(sx(415),sy(236),'つぶやき掲示板','#fffdf6e6','#17403e')}
 tag(sx(1165),sy(757),'ありがとう花壇','#fffdf6e6','#17403e');
 for(let i=pops.length-1;i>=0;i--){const p=pops[i];if((p.t+=dt)>1.6){pops.splice(i,1);continue}tag(sx(p.a.x+p.dx),sy(p.a.y-96-p.t*50),p.s,'#e8557f','#fff')}
 conf.forEach(f=>el(g,f.x+Math.sin(f.y/40+f.p)*18,f.y,5,3.5,f.c));
 requestAnimationFrame(frame)}
const rain=()=>{if(!calm)for(let i=0;i<60;i++)conf.push({x:Math.random()*cam.w,y:-Math.random()*300,v:90+Math.random()*90,p:i,c:FC[i%3]})};
const pop=(a,type)=>pops.push({a,s:CHEER[type],t:0,dx:Math.random()*40-20});

function update(dt){
 const dx=(keys.ArrowRight||keys.d?1:0)-(keys.ArrowLeft||keys.a?1:0),dy=(keys.ArrowDown||keys.s?1:0)-(keys.ArrowUp||keys.w?1:0),lock=show||dlg().open;
 if((dx||dy)&&!lock){P.path=[];P.then=null;const l=Math.hypot(dx,dy),m=210*dt/l;if(free(P.x+dx*m,P.y))P.x+=dx*m;if(free(P.x,P.y+dy*m))P.y+=dy*m;if(dx)P.dir=dx;P.back=dy<0&&!dx;P.mv=1;P.ph+=dt*10}
 else if(!dlg().open){step(P,240,dt);if(!P.path.length){if(show)P.back=true;const f=P.then;P.then=null;if(f){P.back=false;f()}}}else P.mv=0;
 people.forEach(p=>{if(!step(p,200,dt)&&p.watching)p.back=true});
 near=null;if(!lock)for(const k in PLACE)if(Math.hypot(PLACE[k].x-P.x,PLACE[k].y-P.y)<70)near=k;
 const b=$('act');if(b.dataset.k!==(near||'')){b.dataset.k=near||'';b.hidden=!near;b.textContent=near?PLACE[near].label:''}
 if(show)tickShow();else tickClock()}
const open=k=>({theater,garden:()=>garden(),shop,guide,board:()=>showPage('tweets',document.querySelector('.nav-btn[data-page="tweets"]'))})[k]();
function go(x,y,f){if(show)return;P.path=route(P.x,P.y,x,y);P.then=f||null}
const goTo=k=>go(PLACE[k].x,PLACE[k].y,()=>open(k));

/* ---- いま島にいる人 ---- */
async function poll(){
 clearTimeout(pollTimer);if(!running)return;
 try{if(!document.hidden){const cheer=cheerOut;cheerOut=null;
  const end=dest(P);
  const r=await apiFetch(OFFICE+'/presence',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({x:end.x,y:end.y,look,cheer,watching:!!show})});
  if(r.status===403||r.status===401)return deny(r);
  if(r.ok){entered=true;const j=await r.json(),seen=new Set();
   for(const q of j.people){seen.add(q.id);let p=people.get(q.id);
    if(!p)people.set(q.id,p={...q,path:[],dir:1,ph:0,ca:q.cheer?.at});
    else{const e=dest(p);Object.assign(p,{look:q.look,watching:q.watching,nickname:q.nickname,full_name:q.full_name});if(Math.hypot(e.x-q.x,e.y-q.y)>25){p.path=route(p.x,p.y,q.x,q.y);p.back=false}}
    if(q.cheer&&q.cheer.at!==p.ca){p.ca=q.cheer.at;if(show)pop(p,q.cheer.type)}}
   for(const id of people.keys())if(!seen.has(id))people.delete(id);
   // 同時に席について重なったときは、id の大きいほうが別の席へ移る
   if(show&&[...people.values()].some(p=>p.watching&&p.id<me.id&&Math.hypot(dest(p).x-dest(P).x,dest(p).y-dest(P).y)<30))takeSeat();
   $('count').textContent=people.size?`いま ${people.size+1}人 が島にいます`:'いまは あなただけ です'}}
 }catch(e){console.warn('[office] presence',e)}
 clearTimeout(pollTimer);pollTimer=setTimeout(poll,show?3000:5000)}
function leaveIsland(){clearTimeout(pollTimer);endShow(true);if(dlg().open)dlg().close();people.clear();if(entered){entered=false;apiFetch(OFFICE+'/leave',{method:'POST'}).catch(()=>{})}}
async function deny(r){const j=await r.json().catch(()=>({}));running=false;endShow(true);root.innerHTML=`<p class="of-msg">${esc(j.error||'島に入れませんでした')}</p>`;root=null}

/* ---- 読み込み ---- */
async function refresh(){const r=await apiFetch(OFFICE);if(r.status===403||r.status===401){await deny(r);return false}const j=await r.json();if(!r.ok)throw new Error(j.error);flowers=j.flowers;me=j.me;screening=j.screening;clock=Date.parse(j.now)-Date.now();return true}
// 上映の順番は「開始時刻」ごとに 1 度だけ決める（途中で納品が増えても順番が動かない）
async function loadLineup(startIso){if(lineupFor===startIso)return lineup;const r=await apiFetch('/api/haruka/showcase?days=15');const j=await r.json();if(!r.ok)throw new Error(j.error);lineup=U.buildLineup(j.items,startIso);lineupFor=startIso;return lineup}
let lastSec=0,rolling=false;
function tickClock(){const s=Math.floor(now()/1000);if(s===lastSec||!screening)return;lastSec=s;
 if(now()>=Date.parse(screening.next)){if(!rolling){rolling=true;refresh().then(ok=>ok&&loadLineup(screening.last)).catch(()=>{}).finally(()=>setTimeout(()=>{rolling=false},5000))}return}
 const live=liveNow(),d=Date.parse(screening.next)-now(),m=Math.ceil(d/60000);
 $('next').textContent=live?'いま上映会をひらいています':m<=60?`上映会まで あと${m}分`:`次の上映会 ${when(screening.next)}`;$('join').hidden=!live}
const liveNow=()=>screening&&lineupFor===screening.last?U.lineupAt(lineup.length,Date.parse(screening.last),now()):null;

/* ---- シアターと上映会 ---- */
function sheet(html){if(!dlg().open)dlg().showModal();const b=$('body');b.innerHTML=html+'<div class="of-end"><button type="button" class="of-sub" data-x>とじる</button></div>';b.querySelector('[data-x]').onclick=()=>dlg().close();dlg().scrollTop=0;return b}
const thumb=c=>`<img src="/api/haruka/portfolio/thumbnail/${esc(c.file_id)}" alt="" loading="lazy">`;
const makers=c=>(c.creators||[]).map(U.callName).join('・')||'制作チーム';
const isMine=c=>(c.creators||[]).some(u=>u.id===me.id);
async function theater(){
 try{await loadLineup(screening.last)}catch(e){return void sheet(`<h2>シアター</h2><p>作品を読み込めませんでした。少し待ってからもう一度お試しください。</p>`)}
 const live=liveNow();
 const b=sheet(`<h2>シアター</h2><p>${live?'<b>いま上映会をひらいています。</b>島にいるみんなと、同じ作品を同時に見られます。':`次の上映会は <b>${esc(when(screening.next))}</b> です。それまでの1週間に納品された作品を、みんなで見ます。`}</p>
 ${live?'<button type="button" data-live>席につく</button>':lineup.length?'<button type="button" data-solo>前回の上映を見る</button>':''}
 <h3>${live?'今回':'前回'}の作品</h3>${lineup.length?lineup.map((c,i)=>`<div class="of-work">${thumb(c)}<div><b>${esc(c.project_name)}${c.more?`（ほか${c.more}本）`:''}</b><span>${esc(makers(c))}</span><button type="button" class="of-sub" data-w="${i}">${isMine(c)?'届いた花を見る':'ことばの花束を贈る'}</button></div></div>`).join(''):'<p>この週に納品された作品はありませんでした。</p>'}`);
 b.querySelector('[data-live]')?.addEventListener('click',()=>startShow(true));b.querySelector('[data-solo]')?.addEventListener('click',()=>startShow(false));
 b.querySelectorAll('[data-w]').forEach(x=>x.onclick=()=>{const c=lineup[+x.dataset.w];isMine(c)?garden('',true):bouquet(c)})}
async function startShow(live){
 if(show)return;try{await loadLineup(screening.last)}catch(e){return showToast('作品を読み込めませんでした','error')}
 if(live&&!liveNow()||!lineup.length)return showToast('上映は終わりました','info');
 dlg().close();show={live,start:live?Date.parse(screening.last):now(),list:lineup,i:-1,stage:null};
 takeSeat();$('show').hidden=false;$('dock').hidden=true;$('top').hidden=true;tickShow();poll()}
const dest=p=>p.path.length?p.path[p.path.length-1]:p;
function takeSeat(){const taken=[...people.values()].filter(p=>p.watching).map(dest),seat=SEATS.find(([x,y])=>!taken.some(p=>Math.hypot(p.x-x,p.y-y)<30))||SEATS[Math.random()*SEATS.length|0];P.back=false;P.path=route(P.x,P.y,...seat);P.then=null}
function tickShow(){const at=U.lineupAt(show.list.length,show.start,now());if(!at)return endShow();
 $('bar').style.width=at.offsetMs/U.WORK_MS*100+'%';if(at.index===show.i)return;show.i=at.index;const c=show.c=show.list[at.index];
 show.stage=(c.creators||[]).slice(0,4).map(u=>({...u,look:u.id===me.id?look:people.get(u.id)?.look||U.defaultLook(u.id)}));
 $('cue').textContent=`${at.index+1} / ${show.list.length}　${c.project_name}`;$('by').textContent=isMine(c)?'あなたの作品です。おめでとうございます！':`つくった人: ${makers(c)}`;
 $('cheers').hidden=isMine(c);if(isMine(c))rain();play(c)}
async function play(c){const s=$('screen'),mine=show,still=()=>show===mine&&mine.c===c;s.innerHTML=thumb(c);
 const stream=`/api/haruka/files/${encodeURIComponent(c.drive_file_id)}/stream`;
 if(!pfIsVideo(c)){const im=new Image();im.alt=c.project_name;im.onload=()=>still()&&s.replaceChildren(im);im.src=stream;return}
 const src=await pfResolvePlaybackUrl(c);if(!still())return;const v=document.createElement('video');v.playsInline=true;v.controls=true;v.preload='auto';v.loop=true;
 v.onloadedmetadata=()=>{if(!still())return;const o=(now()-mine.start-mine.i*U.WORK_MS)/1000;if(o>2&&v.duration>0&&isFinite(v.duration))v.currentTime=o%v.duration;v.play().catch(()=>{v.muted=true;v.play().catch(()=>{})})};
 let retry=false;v.onerror=()=>{if(!still())return;if(!retry&&v.getAttribute('src')!==stream){retry=true;v.src=stream}else s.innerHTML=thumb(c)};v.src=src||stream;s.replaceChildren(v)}
function endShow(quiet){if(!show)return;const s=show;show=null;P.back=false;$('screen').replaceChildren();$('show').hidden=true;$('dock').hidden=false;$('top').hidden=false;
 if(!quiet){rain();theater()}}
async function cheer(type){if(!show)return;const c=show.c;pop(P,type);cheerOut=type;
 // 1 作品に各 1 回だけ保存する。API はトグルなので、押し済みのときに送ると消えてしまう
 if((c.my_reactions||[]).includes(type))return;c.my_reactions=[...(c.my_reactions||[]),type];
 try{const r=await apiFetch(`/api/haruka/portfolio/${c.creative_id}/reactions`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reaction_type:type})});if(!r.ok)throw 0;
  const j=await r.json();if(j.added===false)await apiFetch(`/api/haruka/portfolio/${c.creative_id}/reactions`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reaction_type:type})})}
 catch(_){c.my_reactions=c.my_reactions.filter(x=>x!==type);showToast('拍手を届けられませんでした','error')}}

/* ---- 花束と花壇 ---- */
function bouquet(c){const b=sheet(`<h2>ことばの花束</h2><div class="of-work">${thumb(c)}<div><b>${esc(c.project_name)}</b><span>${esc(makers(c))}へ</span></div></div><p>どこがよかったか、ひとつでも伝えてみませんか。つくった人に届き、花壇に花が咲きます。</p>
 <div class="of-row">${WORDS.map(w=>`<button type="button" class="of-sub" data-word="${w}" aria-pressed="false">${w}</button>`).join('')}</div>
 <form><input id="of-thanks" maxlength="200" autocomplete="off" aria-label="ひとこと添える" placeholder="ひとこと添える（なくても大丈夫）"><button>贈る</button></form><p class="of-small">作品ページの「💬 ひとこと」にも載り、メンバー全員が読めます。</p>`);
 const ws=[...b.querySelectorAll('[data-word]')];ws.forEach(x=>x.onclick=()=>x.setAttribute('aria-pressed',x.getAttribute('aria-pressed')!=='true'));
 b.querySelector('form').onsubmit=async e=>{e.preventDefault();if(busy)return;const t=$('thanks'),body=[...ws.filter(x=>x.getAttribute('aria-pressed')==='true').map(x=>x.dataset.word),t.value.trim()].filter(Boolean).join('。');if(!body)return t.focus();
  const go=b.querySelector('form button');busy=true;go.disabled=true;let sent=false;
  try{const r=await apiFetch(`/api/haruka/portfolio/${c.creative_id}/comments`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({body})});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error);sent=true}
  catch(err){showToast('花束を贈れませんでした。もう一度お試しください','error');go.disabled=false}finally{busy=false}
  if(sent){try{await refresh()}catch(_){}rain();if(root&&go.isConnected)garden('花束が届きました')}}}
const flower=f=>`<svg viewBox="0 0 44 44" aria-hidden="true"><path d="M22 42V20" stroke="#4f9e58" stroke-width="4"/>${[0,1,2,3,4].map(k=>`<circle cx="${22+8*Math.cos(k*1.257)}" cy="${16+8*Math.sin(k*1.257)}" r="7" fill="${FC[flowers.indexOf(f)%5]}" stroke="#17403e22"/>`).join('')}<circle cx="22" cy="16" r="5" fill="#e8a33a"/></svg>`;
function garden(h,mine){const list=mine?flowers.filter(f=>f.to.some(u=>u.id===me.id)):flowers;
 const b=sheet(`<h2>${esc(h||'ありがとう花壇')}</h2><p>作品に贈られたことばが、花になって咲いています。</p><div class="of-row"><button type="button" class="of-sub" data-m="" aria-pressed="${!mine}">みんなの花</button><button type="button" class="of-sub" data-m="1" aria-pressed="${!!mine}">わたしに届いた花</button></div>
 ${list.length?list.slice(0,60).map(f=>`<div class="of-fl">${flower(f)}<div><p>${esc(f.body)}</p><b>${esc(f.to.map(U.callName).join('・'))}へ</b><span>${esc(f.from?U.callName(f.from):'メンバー')}より ／ ${esc(jst(f.created_at,{month:'numeric',day:'numeric'}))}</span><button type="button" class="of-link" data-c="${esc(f.creative_id)}">「${esc(f.work)}」を見る</button></div></div>`).join(''):`<p class="of-none">${mine?'まだ花はありません。作品が納品されると、ここにことばが届きます。':'最初の花を咲かせてみませんか。シアターの作品に、ことばを贈れます。'}</p>`}`);
 b.querySelectorAll('[data-m]').forEach(x=>x.onclick=()=>garden('',!!x.dataset.m));b.querySelectorAll('[data-c]').forEach(x=>x.onclick=()=>{dlg().close();pfOpenByCreativeId(x.dataset.c)})}

/* ---- きがえ・案内 ---- */
function shop(){const top=dlg().open?dlg().scrollTop:0,row=(k,list,sw)=>`<div class="of-row">${list.map((v,i)=>`<button type="button" class="${sw?'of-sw':'of-sub'}" ${sw?`style="background:${v}" aria-label="${sw}${i+1}"`:''} data-k="${k}" data-v="${v}" aria-pressed="${look[k]===v}">${sw?'':v}</button>`).join('')}</div>`;
 const b=sheet(`<h2>きがえ屋</h2><canvas id="of-pre" width="300" height="300" role="img" aria-label="いまの姿"></canvas><h3>どうぶつ</h3>${row('kind',U.KINDS)}<h3>毛の色</h3>${row('fur',U.FURS,'毛の色')}<h3>服の色</h3>${row('wear',U.WEARS,'服の色')}<h3>ぼうし</h3>${row('hat',U.HATS)}<p class="of-small">選んだ姿は、この端末に保存されます。</p>`);
 chara($('pre').getContext('2d'),150,250,look,{s:2.35});dlg().scrollTop=top;
 b.querySelectorAll('[data-k]').forEach(x=>x.onclick=()=>{const{k,v}=x.dataset;look={...look,[k]:v};if(k==='kind')look.fur=U.KIND_FUR[v];try{localStorage.setItem(LOOK_KEY,JSON.stringify(look))}catch(_){}shop();$('body').querySelector(`[data-k="${k}"][data-v="${v}"]`)?.focus()})}
function guide(){const b=sheet(`<h2>ようこそ、ハルカ島へ</h2><p>案内係のハルです。ここは、作品を届けてくれた人に「ありがとう」を伝える場所です。</p><ul><li><b>シアター</b>　毎週の上映会で、納品された作品をみんなで見ます。</li><li><b>ありがとう花壇</b>　贈ったことばが花になって咲きます。</li><li><b>きがえ屋</b>　あなたの姿を変えられます。</li></ul><p>島に入れるのは HARUKA FILM のメンバーだけです。島を開いているあいだは、ほかのメンバーにもあなたの姿が見えます。</p>`);return b}

/* ---- 組み立て ---- */
function build(){root=document.getElementById('office-root');
 root.innerHTML=`<canvas id="of-game" tabindex="0" aria-label="ハルカ島オフィスの地図。矢印キーで歩き、Enter で近くの場所に入ります"></canvas>
 <div id="of-top"><div class="of-card"><h1>ハルカ島オフィス</h1><span id="of-count">島に入っています</span></div><div class="of-card"><span id="of-next"></span><button type="button" id="of-join" hidden>席につく</button></div></div>
 <nav id="of-dock" aria-label="行き先"><button type="button" id="of-act" hidden></button><button type="button" class="of-sub" data-go="theater">シアター</button><button type="button" class="of-sub" data-go="garden">花壇</button><button type="button" class="of-sub" data-go="board">つぶやき</button><button type="button" class="of-sub" data-go="shop">きがえ</button></nav>
 <section id="of-show" hidden aria-label="上映会"><div id="of-screen"></div><div id="of-panel"><div class="of-bar"><i id="of-bar"></i></div><b id="of-cue" role="status"></b><span id="of-by"></span><div class="of-row"><span class="of-row" id="of-cheers">${Object.entries(CHEER).map(([k,v])=>`<button type="button" data-cheer="${k}">${v}</button>`).join('')}</span><button type="button" class="of-sub" id="of-leave">席を立つ</button></div><span class="of-small">ことばの花束は、上映のあとに贈れます</span></div></section>
 <dialog id="of-dlg"><div id="of-body"></div></dialog>`;
 cv=$('game');g=cv.getContext('2d');
 cv.onpointerdown=e=>{cv.focus({preventScroll:true});if(show)return;const r=cv.getBoundingClientRect(),x=(e.clientX-r.left)/cam.z+cam.x,y=(e.clientY-r.top)/cam.z+cam.y;for(const k in PLACE){const[a,b,w,h]=PLACE[k].hit;if(x>a&&x<a+w&&y>b&&y<b+h)return goTo(k)}go(x,y)};
 const key=e=>e.key.length===1?e.key.toLowerCase():e.key;
 cv.onkeydown=e=>{if(e.ctrlKey||e.metaKey||e.altKey)return;const k=key(e);if(k==='Enter'||k===' '){e.preventDefault();if(near&&!e.repeat&&!show)open(near);return}if(/^(Arrow|[wasd]$)/.test(k)){e.preventDefault();keys[k]=1}};
 cv.onkeyup=e=>{delete keys[key(e)]};cv.onblur=()=>{for(const k in keys)delete keys[k]};
 $('act').onclick=()=>near&&open(near);root.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>goTo(b.dataset.go));$('join').onclick=()=>startShow(true);
 root.querySelectorAll('[data-cheer]').forEach(b=>b.onclick=()=>cheer(b.dataset.cheer));$('leave').onclick=()=>endShow(true);
 dlg().onclick=e=>{if(e.target===dlg())dlg().close()};
 new ResizeObserver(()=>{if(root&&cv.isConnected&&cv.clientWidth)size()}).observe(cv);ground()}

window.loadOfficePage=async function(){
 if(running)return;running=true;
 try{if(!root)build();
  if(!await refresh())return;
  if(!look){let v=null;try{v=JSON.parse(localStorage.getItem(LOOK_KEY))}catch(_){}look=U.cleanLook(v,me.id)}
  if(!active()){running=false;return}
  // 来た人どうしが重ならないよう、入口のまわりに散らす
  if(!entered&&!P.placed){P.placed=true;for(let i=0;i<20;i++){const x=600+Math.random()*420,y=560+Math.random()*90;if(free(x,y)){P.x=x;P.y=y;break}}}
  size();lastSec=0;requestAnimationFrame(t=>{last=t;frame(t)});poll();
  loadLineup(screening.last).catch(e=>console.warn('[office] lineup',e));
 }catch(e){running=false;console.error('[office]',e);const box=document.getElementById('office-root');box.innerHTML='<p class="of-msg">島を読み込めませんでした。<button type="button">もう一度読み込む</button></p>';root=null;box.querySelector('button').onclick=()=>window.loadOfficePage()}
};
})();
