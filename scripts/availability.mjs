// Availability study: short absences (rest / minor knocks) vs long ones, back-to-back effect, and whether a
// player's own early-season short-miss rate predicts his later one.
import fs from 'node:fs';
const R='data/';
const logs=JSON.parse(fs.readFileSync(R+'gamelogs-full.json')).players;
const live=JSON.parse(fs.readFileSync(R+'live-stats.json')).players;
const sched=JSON.parse(fs.readFileSync(R+'schedule.json'));
const MAP={GS:'GSW',SA:'SAS',NY:'NYK',NO:'NOP',UTAH:'UTA',WSH:'WAS'};
const last=Object.values(logs).reduce((m,r)=>r[0]&&r[0][0]>m?r[0][0]:m,'');
const addDays=(s,n)=>{const d=new Date(s+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
let tot={b2b:[0,0],norm:[0,0]};const per=[];let longRuns=0,shortMiss=0,sch=0;
for(const [name,rows] of Object.entries(logs)){
  const team=MAP[live[name]?.team]||live[name]?.team; const g=sched.teams[team]; if(!g)continue;
  const played=new Set(rows.filter(r=>r[1]>0).map(r=>r[0])); if(played.size<8)continue;
  const first=[...played].sort()[0];
  const games=g.filter(x=>x[0]>=first&&x[0]<=last).map(x=>x[0]);
  // played rows on dates not in this team's schedule => traded; skip those players
  if([...played].some(d=>!games.includes(d)))continue;
  // mark runs of misses
  const miss=games.map(d=>!played.has(d)); const isShort=new Array(games.length).fill(false);
  for(let i=0;i<games.length;){ if(!miss[i]){i++;continue;} let j=i; while(j<games.length&&miss[j])j++; const len=j-i; if(len<=3&&j<games.length) for(let k=i;k<j;k++)isShort[k]=true; else longRuns++; i=j; }
  const half=Math.floor(games.length/2); const a=[0,0],b=[0,0];
  games.forEach((d,i)=>{ const inLong=miss[i]&&!isShort[i]; if(inLong)return; const b2b=i>0&&games[i-1]===addDays(d,-1); const k=b2b?'b2b':'norm'; tot[k][1]++; if(miss[i])tot[k][0]++; const h=i<half?a:b; h[1]++; if(miss[i])h[0]++; sch++; if(miss[i])shortMiss++; });
  per.push({name,a,b,n:games.length});
}
console.log('players',per.length,'last date',last,'long absence runs',longRuns);
console.log('short-miss rate overall',(100*shortMiss/sch).toFixed(1)+'%');
for(const k of ['norm','b2b'])console.log(k,'miss',(100*tot[k][0]/tot[k][1]).toFixed(1)+'%','of',tot[k][1]);
// predictiveness: first-half rate vs second-half rate, shrunk estimate vs flat
const m=shortMiss/sch; let seFlat=0,seOwn=0,seShr={},n=0;
for(const A of [4,8,12,20,30])seShr[A]=0;
for(const p of per){ if(p.a[1]<6||p.b[1]<6)continue; const y=p.b[0]/p.b[1]; const own=p.a[0]/p.a[1]; seFlat+=(y-m)**2*p.b[1]; seOwn+=(y-own)**2*p.b[1]; for(const A of Object.keys(seShr)){const s=(p.a[0]+A*m)/(p.a[1]+ +A); seShr[A]+=(y-s)**2*p.b[1];} n+=p.b[1]; }
console.log('weighted MSE flat',(seFlat/n).toFixed(5),'own',(seOwn/n).toFixed(5),Object.entries(seShr).map(([A,v])=>`shrink${A} ${(v/n).toFixed(5)}`).join(' '));
