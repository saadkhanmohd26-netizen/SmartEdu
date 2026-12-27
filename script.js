const KEY='smartedu';
let db={students:[],teachers:[],principals:[],parents:[],fees:[],marks:[],timetable:[],notices:[],attendance:{},teacherAttendance:{}};
try{db={...db,...JSON.parse(localStorage.getItem(KEY))}}catch(e){}
['students','teachers'].forEach(k=>db[k].forEach(r=>delete r.pass));
try{localStorage.setItem(KEY,JSON.stringify(db))}catch(e){}
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const api=async(path,options={})=>{
 const response=await fetch(path,{credentials:'same-origin',headers:{'Content-Type':'application/json'},...options});
 const result=await response.json();
 if(!response.ok)throw new Error(result.error||'Something went wrong. Please try again.');
 return result;
};
let me=null,saveQueue=Promise.resolve();
const save=()=>{
 try{localStorage.setItem(KEY,JSON.stringify(db))}catch(e){console.error(e)}
 if(!me)return;
 saveQueue=saveQueue.then(()=>api('/api/data',{method:'PUT',body:JSON.stringify({data:db})}))
  .catch(error=>{alert('Could not sync school data with SQLite: '+error.message)});
};
const hasLocalSchoolData=data=>['students','teachers','fees','marks','timetable','notices'].some(k=>Array.isArray(data[k])&&data[k].length>0)||Object.keys(data.attendance||{}).length>0||Object.keys(data.teacherAttendance||{}).length>0;
const loadSharedData=async user=>{
 const localData=JSON.parse(JSON.stringify(db));
 let result=await api('/api/data');
 if(user.role==='admin'&&!result.has_shared_data&&hasLocalSchoolData(localData)){
  result=await api('/api/data/import',{method:'POST',body:JSON.stringify({data:localData})});
 }
 db={...db,...result.data};
 if(user.role==='admin'){
  db.attendance={};
  try{localStorage.setItem(KEY,JSON.stringify(db))}catch(e){console.error(e)}
 }
};
const today=()=>new Date().toLocaleDateString('en-CA');
const student=id=>db.students.find(s=>s.id===id);
const sname=r=>{const s=student(r.student);return s?`${s.name} (${s.cls}, roll ${s.roll})`:'Removed'};
const subjects=['Maths','Science','English','Social','Language'];
const total=r=>subjects.reduce((t,s)=>t+Number(r[s]),0);
const grade=r=>{if(subjects.some(s=>r[s]<35))return'Fail';const p=total(r)/5;return p>=90?'A+':p>=75?'A':p>=60?'B':p>=50?'C':'D'};
const academicReport=()=>{
 const studentsById=new Map(db.students.map(s=>[s.id,[]]));
 const results=db.marks.filter(record=>studentsById.has(record.student));
 results.forEach(record=>studentsById.get(record.student).push(record));
 const score=(record,subject)=>{
  const value=record[subject];
  if(value===undefined||value===null||value==='')return null;
  const numeric=Number(value);
  return Number.isFinite(numeric)?numeric:null;
 };
 const rows=db.students.map(s=>{
  const assessments=studentsById.get(s.id);
  const scores=assessments.flatMap(record=>subjects.map(subject=>score(record,subject)).filter(value=>value!==null));
  return {student:s,assessments,average:scores.length?scores.reduce((sum,value)=>sum+value,0)/scores.length:null,passed:assessments.filter(record=>grade(record)!=='Fail').length};
 });
 const subjectAverages=subjects.map(subject=>{
  const values=results.map(record=>score(record,subject)).filter(value=>value!==null);
  return {subject,average:values.length?values.reduce((sum,value)=>sum+value,0)/values.length:null,count:values.length};
 });
 const scores=results.flatMap(record=>subjects.map(subject=>score(record,subject)).filter(value=>value!==null));
 const assessed=rows.filter(row=>row.assessments.length>0);
 const topPerformer=assessed.filter(row=>row.average!==null).sort((a,b)=>b.average-a.average)[0]||null;
 return {rows,results,subjectAverages,assessed,topPerformer,average:scores.length?scores.reduce((sum,value)=>sum+value,0)/scores.length:null,passed:results.filter(record=>grade(record)!=='Fail').length};
};

/* field: [key, label, input type or list of options] */
const mods={
students:{title:'Students',f:[['name','Name'],['roll','Roll no','number'],['cls','Class (e.g. 8A)'],['parent','Parent name'],['phone','Phone','tel'],['user','Login ID'],['pass','Password','password']],check:(r,id)=>taken(r,id)},
teachers:{title:'Teachers',f:[['name','Name'],['subject','Subject'],['qual','Qualification'],['phone','Phone','tel'],['user','Login ID'],['pass','Password','password']],check:(r,id)=>taken(r,id)},
principals:{title:'Principals',f:[['name','Name'],['qual','Qualification'],['phone','Phone','tel'],['user','Login ID'],['pass','Password','password']],check:(r,id)=>taken(r,id)},
fees:{title:'Fees',f:[['student','Student','student'],['total','Total fee (₹)','number'],['paid','Paid (₹)','number']],
 extra:[['Pending (₹)',r=>r.total-r.paid],['Status',r=>r.total-r.paid>0?'<span class="tag no">Pending</span>':'<span class="tag">Paid</span>']],
 check:r=>+r.paid>+r.total&&'Paid amount is more than the total fee.'},
marks:{title:'Examinations',f:[['student','Student','student'],['exam','Exam',['Unit test','Half-yearly','Annual']],...subjects.map(s=>[s,s+' /100','number'])],
 extra:[['Total /500',total],['%',r=>(total(r)/5).toFixed(1)],['Grade',r=>`<span class="tag ${grade(r)==='Fail'?'no':''}">${grade(r)}</span>`]],
 check:r=>subjects.some(s=>r[s]>100)&&'Marks cannot exceed 100.'},
timetable:{title:'Timetable',f:[['cls','Class'],['day','Day',['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']],['period','Period',['1','2','3','4','5','6','7','8']],['subject','Subject'],['teacher','Teacher','teacher']],
 check:(r,id)=>db.timetable.some(x=>x.id!==id&&x.day===r.day&&x.period===r.period&&(x.cls.toLowerCase()===r.cls.toLowerCase()||x.teacher===r.teacher))&&'That class or teacher is already booked for this period.'},
notices:{title:'Notice board',f:[['date','Date','date'],['title','Title'],['message','Message']]}
};
const pages={dashboard:'Dashboard',students:'Students',teachers:'Teachers',principals:'Principals',attendance:'Attendance',teacherAttendance:'Teacher Attendance',fees:'Fees',marks:'Examinations',academicPerformance:'Academic Performance',timetable:'Timetable',notices:'Notice board'};
const portals={
 admin:{label:'ADMIN MODULES',eyebrow:'ADMINISTRATION',title:'School overview',intro:'Manage your school operations and keep everything running smoothly.'},
 teacher:{label:'TEACHER MODULES',eyebrow:'TEACHING SPACE',title:'Your teaching dashboard',intro:'Your classes, attendance, assessments and teaching schedule in one place.'},
 student:{label:'STUDENT MODULES',eyebrow:'STUDENT SPACE',title:'Your learning dashboard',intro:'Your classes, attendance, results and school updates at a glance.'},
 principal:{label:'PRINCIPAL MODULES',eyebrow:'SCHOOL LEADERSHIP',title:'School-wide overview',intro:'Review school activity, attendance and academic progress.'},
 parent:{label:'PARENT MODULES',eyebrow:'FAMILY PORTAL',title:'Student progress',intro:'View this student’s attendance, fees, results and school updates.'}
};
const moduleDetails={
 students:['ST','Student records','View student profiles and class details.'],
 teachers:['TC','Teacher directory','Browse teacher profiles and subjects.'],
 principals:['PR','Principal accounts','Manage school leadership accounts.'],
 attendance:['AT','Attendance','Review daily student attendance.'],
 teacherAttendance:['TA','Teacher attendance','Review daily staff attendance.'],
 fees:['FE','Fee records','View fee totals and payment status.'],
 marks:['EX','Examinations','Review assessment marks and grades.'],
 academicPerformance:['AP','Academic performance','Review student averages and subject results.'],
 timetable:['TT','Timetable','See class periods and teaching schedule.'],
 notices:['NO','Notice board','Read the latest school announcements.']
};
let page='dashboard',editing=null,date=today();

const access={admin:Object.keys(pages).filter(k=>k!=='attendance'),teacher:['dashboard','students','attendance','marks','academicPerformance','timetable','notices'],student:['dashboard','attendance','fees','marks','academicPerformance','timetable','notices'],principal:['dashboard','students','teachers','attendance','teacherAttendance','fees','marks','academicPerformance','timetable','notices'],parent:['dashboard','students','attendance','fees','marks','academicPerformance','timetable','notices']};
let authMode='login',authError='';
let authRole='admin';
const loginPortals={
 admin:{title:'Administrator sign in',description:'Manage your school and staff.'},
 teacher:{title:'Teacher sign in',description:'Open your teaching workspace.'},
 student:{title:'Student sign in',description:'Continue to your learning space.'},
 principal:{title:'Principal sign in',description:'Review your school-wide overview.'},
 parent:{title:'Parent sign in',description:'Use the student’s login ID and password for a read-only view.'}
};
const hydrateUser=u=>{
 if(!u||u.role==='admin')return;
 const records=db[u.role+'s'];
 if(!records.some(r=>r.id===u.id)){
  const record={...u,id:u.id,user:u.user};
  delete record.role;
  records.push(record);
 }
};
const setMe=u=>{me=u;authError='';page='dashboard';editing=null;hydrateUser(u);render()};
const taken=(r,id)=>{const u=r.user.toLowerCase();return(u==='admin'||[...db.students,...db.teachers,...db.principals,...db.parents].some(x=>x.id!==id&&(x.user||'').toLowerCase()===u))&&'That login ID is already in use.'};
const canEdit=()=>me.role==='admin'||(me.role==='teacher'&&page==='marks')||(me.role==='teacher'&&page==='attendance');
const visible=k=>me.role!=='student'?db[k]:k==='fees'||k==='marks'?db[k].filter(r=>r.student===me.id):k==='timetable'?db[k].filter(r=>r.cls.toLowerCase()===student(me.id).cls.toLowerCase()):db[k];

const table=(heads,rows)=>`<div class="wrap"><table><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr>${rows.join('')||`<tr><td colspan="${heads.length}">No records yet.</td></tr>`}</table></div>`;

function field([k,l,t='text'],v='',optionalPassword=false){
 let opts=Array.isArray(t)?t.map(o=>[o,o]):t==='student'?db.students.map(s=>[s.id,sname({student:s.id})]):t==='teacher'?db.teachers.map(x=>[x.name,x.name]):null;
 const required=t==='password'&&optionalPassword?'':'required';
 const autocomplete=t==='password'?(me||authMode==='register'?'new-password':'current-password'):'';
 const placeholder=t==='password'&&optionalPassword?'placeholder="Leave blank to keep current"':'';
 return `<label>${l}${opts?`<select name="${k}" required><option value="">Choose</option>${opts.map(([a,b])=>`<option value="${esc(a)}" ${a===v?'selected':''}>${esc(b)}</option>`).join('')}</select>`:`<input name="${k}" type="${t}" value="${t==='password'?'':esc(v)}" ${t==='number'?'min="0"':''} ${required} ${t==='password'?'minlength="8"':''} ${autocomplete?`autocomplete="${autocomplete}"`:''} ${placeholder}>`}</label>`;
}

function render(){
 if(me&&me.role!=='admin'&&!db[me.role+'s'].some(x=>x.id===me.id))me=null;
 if(me&&!access[me.role].includes(page))page='dashboard';
 document.body.className=me?'':'out';
 if(!me){
  $('#nav').innerHTML='';
  const portalChoices=[['admin','AD','Admin'],['teacher','TE','Teacher'],['student','ST','Student'],['principal','PR','Principal'],['parent','PA','Parent']].map(([role,icon,label])=>`<button type="button" class="role-option ${authRole===role?'selected':''}" data-auth-role="${role}" aria-pressed="${authRole===role}"><span class="role-icon">${icon}</span><span>${label}</span></button>`).join('');
  const isStudent=authRole==='student';
  const canRegister=isStudent;
  const subtitle=authMode==='register'?'Join your school community and keep your learning in one place.':loginPortals[authRole].description;
  $('#main').innerHTML=`<section class="auth-shell"><aside class="auth-aside"><a class="brand" href="#" aria-label="SmartEdu home"><span class="brand-mark">S</span><span>SmartEdu<small>LEARNING, ORGANIZED.</small></span></a><div class="auth-message"><span class="eyebrow">YOUR SCHOOL. IN SYNC.</span><h1>A smarter way<br>to move forward.</h1><p>One calm, connected place for your school day—learning, progress and the people who make it happen.</p><div class="auth-note"><span class="note-icon">✦</span><span>Made for the people who make education matter.</span></div></div><div class="aside-foot">SMARTER SCHOOLS START HERE <span>© 2026 SmartEdu</span></div></aside><section class="auth-content"><div class="auth-card"><div class="mobile-brand"><span class="brand-mark">S</span> SmartEdu</div><span class="eyebrow">CHOOSE YOUR PORTAL</span><div class="role-picker" aria-label="Choose your login portal">${portalChoices}</div><span class="eyebrow">${authMode==='login'?'WELCOME BACK':'GET STARTED'}</span><h2>${authMode==='login'?loginPortals[authRole].title:'Create your student account'}</h2><p class="auth-subtitle">${subtitle}</p>${authError?`<div class="auth-error" role="alert">${esc(authError)}</div>`:''}<form class="login" data-auth-form>${authMode==='register'?`${field(['name','Full name'])}${field(['cls','Class or grade'])}`:''}${field(['user','Login ID'])}${field(['password','Password','password'])}${authMode==='register'?'<p class="password-hint">Use at least 8 characters.</p>':''}<button class="auth-submit">${authMode==='login'?'Sign in':'Create account'}<span aria-hidden="true">→</span></button></form>${canRegister?`<p class="auth-switch">${authMode==='login'?'New to SmartEdu?':'Already have an account?'} <button type="button" class="link-button" data-auth-mode="${authMode==='login'?'register':'login'}">${authMode==='login'?'Create an account':'Sign in'}</button></p>`:`<p class="auth-switch">Need access? Contact your school administrator.</p>`}<p class="auth-security"><span>◈</span> Your account is protected with secure sign-in.</p></div><div class="mobile-foot">SMARTER SCHOOLS START HERE · © 2026 SMARTEDU</div></section></section>`;
  return
 }
 const portal=portals[me.role];
 $('#nav').innerHTML='<a class="nav-brand" href="#" data-page="dashboard"><span class="brand-mark">S</span><span>SmartEdu<small>SCHOOL PORTAL</small></span></a><span class="nav-label">'+portal.label+'</span>'+access[me.role].map(k=>[k,pages[k]]).map(([k,v])=>`<button class="${k===page?'on':''}" data-page="${k}"><span class="nav-dot"></span>${v}</button>`).join('')+`<div class="nav-profile"><span class="avatar">${esc((me.name||'U').slice(0,1).toUpperCase())}</span><span>${esc(me.name||'User')}<small>${esc(me.role)}</small></span></div><button class="logout-button" data-logout><span aria-hidden="true">↪</span> Sign out</button>`;
 let h=`<h2>${pages[page]}</h2>`;
 if(page==='dashboard'){
  const profile=me.role==='admin'?null:db[me.role+'s'].find(x=>x.id===me.id);
  let stats=[];
  if(me.role==='admin'){
   const classes=new Set(db.students.map(s=>s.cls.toUpperCase())).size;
   const sum=k=>db.fees.reduce((t,r)=>t+Number(r[k]),0);
   const teacherAtt=Object.values(db.teacherAttendance[today()]||{});
   stats=[['Students',db.students.length],['Teachers',db.teachers.length],['Classes',classes],['Teachers present',teacherAtt.filter(a=>a==='Present').length+' / '+db.teachers.length],['Fees collected','₹'+sum('paid')],['Fees pending','₹'+(sum('total')-sum('paid'))]];
  }else if(me.role==='teacher'){
   const classes=new Set(db.students.map(s=>s.cls.toUpperCase())).size;
   const att=Object.values(db.attendance[today()]||{});
   stats=[['Students',db.students.length],['Classes',classes],['Assessments',db.marks.length],['Present today',att.filter(a=>a==='Present').length+' / '+att.length]];
  }else if(me.role==='principal'){
   const att=Object.values(db.attendance[today()]||{}),staff=Object.values(db.teacherAttendance[today()]||{});
   stats=[['Students',db.students.length],['Teachers',db.teachers.length],['Present students',att.filter(a=>a==='Present').length+' / '+att.length],['Present teachers',staff.filter(a=>a==='Present').length+' / '+db.teachers.length],['Assessments',db.marks.length],['Classes',new Set(db.students.map(s=>s.cls.toUpperCase())).size]];
  }else if(me.role==='parent'){
   const ids=new Set(db.students.map(s=>s.id)),att=Object.values(db.attendance).flatMap(day=>Object.entries(day||{}).filter(([id])=>ids.has(id)).map(([,status])=>status));
   const present=att.filter(status=>status==='Present').length;
   const balance=db.fees.reduce((sum,record)=>sum+Number(record.total)-Number(record.paid),0);
   stats=[['Student profile',db.students.length],['Attendance',att.length?Math.round(present/att.length*100)+'%':'—'],['Assessments',db.marks.length],['Fee balance','₹'+balance]];
  }else{
   const attendance=Object.values(db.attendance).map(day=>day[me.id]).filter(Boolean);
   const present=attendance.filter(status=>status==='Present').length;
   const fees=db.fees.filter(record=>record.student===me.id);
   const balance=fees.reduce((sum,record)=>sum+Number(record.total)-Number(record.paid),0);
   const marks=db.marks.filter(record=>record.student===me.id).length;
   stats=[['Your class',profile.cls||'—'],['Attendance',attendance.length?Math.round(present/attendance.length*100)+'%':'—'],['Assessments',marks],['Fee balance','₹'+balance]];
  }
  const cards=access[me.role].filter(k=>k!=='dashboard').map(k=>{
   const [icon,title,description]=moduleDetails[k];
   return `<button class="module-card" data-page="${k}"><span class="module-icon">${icon}</span><span class="module-copy"><strong>${title}</strong><small>${description}</small></span><span class="module-arrow" aria-hidden="true">→</span></button>`;
  }).join('');
  const latest=[...db.notices].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,5).map(n=>`<tr><td>${esc(n.date)}</td><td>${esc(n.title)}</td><td>${esc(n.message)}</td></tr>`);
  h=`<section class="dashboard-head"><span class="eyebrow">${portal.eyebrow}</span><h2>${portal.title}${profile?`, ${esc(profile.name.split(' ')[0])}`:''}</h2><p>${portal.intro}</p></section><div class="stats">${stats.map(([label,value])=>`<div>${label}<b>${esc(value)}</b></div>`).join('')}</div><section class="module-section"><div class="section-heading"><div><span class="eyebrow">${portal.label}</span><h2>Quick access</h2></div></div><div class="module-grid">${cards}</div></section><section class="notice-section"><h2>Latest notices</h2>${table(['Date','Title','Message'],latest)}</section>`;
 }else if(page==='academicPerformance'){
  const report=academicReport();
  const percentage=value=>value===null?'—':`${value.toFixed(1)}%`;
  const passRate=report.results.length?`${(report.passed/report.results.length*100).toFixed(1)}%`:'—';
  const top=report.topPerformer?`${report.topPerformer.student.name} (${percentage(report.topPerformer.average)})`:'—';
  const ranked=[...report.rows].sort((a,b)=>(b.average??-1)-(a.average??-1));
  const studentRows=ranked.map(row=>`<tr><td>${esc(row.student.name)}</td><td>${esc(row.student.cls||'')}</td><td>${row.assessments.length}</td><td>${row.passed} / ${row.assessments.length}</td><td>${percentage(row.average)}</td></tr>`);
  const subjectRows=report.subjectAverages.map(item=>{
   const width=item.average===null?0:Number(Math.min(100,Math.max(0,item.average)).toFixed(1));
   const bar=item.average===null?'—':`<progress class="performance-track" aria-label="${item.subject} average" aria-valuetext="${percentage(item.average)}" value="${width}" max="100">${percentage(item.average)}</progress>`;
   return `<tr><td>${item.subject}</td><td>${percentage(item.average)}</td><td>${bar}</td><td>${item.count}</td></tr>`;
  });
  h+=`<div class="stats"><div>Students with results<b>${report.assessed.length}</b></div><div>Assessments recorded<b>${report.results.length}</b></div><div>Overall average<b>${percentage(report.average)}</b></div><div>Pass rate<b>${passRate}</b></div><div>Top performer<b>${esc(top)}</b></div></div><section class="module-section"><div class="section-heading"><div><span class="eyebrow">RESULTS SUMMARY</span><h2>Performance by student</h2></div></div>${table(['Student','Class','Assessments','Passed','Average'],studentRows)}</section><section class="module-section"><div class="section-heading"><div><span class="eyebrow">SUBJECT INSIGHTS</span><h2>Subject averages</h2></div></div>${table(['Subject','Average /100','Score level','Marks counted'],subjectRows)}</section><p class="performance-note">Averages and pass rates are calculated from the examination marks available in your portal.</p>`;
 }else if(page==='attendance'&&me.role==='student'){
  h+=table(['Date','Status'],Object.keys(db.attendance).sort().reverse().filter(d=>db.attendance[d][me.id]).map(d=>`<tr><td>${d}</td><td>${esc(db.attendance[d][me.id])}</td></tr>`));
 }else if(page==='attendance'&&me.role==='parent'){
  h+=table(['Date','Student','Class','Status'],Object.keys(db.attendance).sort().reverse().flatMap(day=>db.students.filter(s=>db.attendance[day][s.id]).map(s=>`<tr><td>${day}</td><td>${esc(s.name)}</td><td>${esc(s.cls||'')}</td><td>${esc(db.attendance[day][s.id])}</td></tr>`)));
 }else if(page==='teacherAttendance'){
  const day=db.teacherAttendance[date]||{};
  h+=`<div class="bar"><label>Date<input type="date" id="date" value="${date}" max="${today()}"></label>${me.role==='admin'?'<button data-teacher-all>Mark all teachers present</button>':''}</div>`+
  table(['Teacher','Subject','Status'],db.teachers.map(t=>`<tr><td>${esc(t.name)}</td><td>${esc(t.subject||'')}</td><td>${me.role==='admin'?`<select data-teacher-att="${t.id}">${['Not marked','Present','Absent','Late'].map(o=>`<option ${day[t.id]===o?'selected':''}>${o}</option>`).join('')}</select>`:esc(day[t.id]||'Not marked')}</td></tr>`));
 }else if(page==='dashboard'){
  const classes=new Set(db.students.map(s=>s.cls.toUpperCase())).size;
  const sum=k=>db.fees.reduce((t,r)=>t+Number(r[k]),0);
  const att=Object.values(db.attendance[today()]||{});
  h+=`<div class="stats">${[['Students',db.students.length],['Teachers',db.teachers.length],['Classes',classes],['Present today',att.filter(a=>a==='Present').length+' / '+att.length],['Fees collected','₹'+sum('paid')],['Fees pending','₹'+(sum('total')-sum('paid'))]].map(([l,v])=>`<div>${l}<b>${v}</b></div>`).join('')}</div><h2>Latest notices</h2>`+
  table(['Date','Title','Message'],[...db.notices].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,5).map(n=>`<tr><td>${esc(n.date)}</td><td>${esc(n.title)}</td><td>${esc(n.message)}</td></tr>`));
 }else if(page==='attendance'){
  const day=db.attendance[date]||{};
  h+=`<div class="bar"><label>Date<input type="date" id="date" value="${date}" max="${today()}"></label>${me.role==='teacher'?'<button data-all>Mark all present</button>':''}</div>`+
  table(['Roll','Name','Class','Status'],db.students.map(s=>`<tr><td>${esc(s.roll||'')}</td><td>${esc(s.name)}</td><td>${esc(s.cls||'')}</td><td>${me.role==='teacher'?`<select data-att="${s.id}">${['Not marked','Present','Absent','Late'].map(o=>`<option ${day[s.id]===o?'selected':''}>${o}</option>`).join('')}</select>`:esc(day[s.id]||'Not marked')}</td></tr>`));
 }else{
  const m=mods[page],cols=m.f.filter(f=>f[0]!=='user'&&f[0]!=='pass'||me.role==='admin'&&f[0]==='user'),old=db[page].find(r=>r.id===editing)||{},extra=m.extra||[];
  h+=(canEdit()?`<form>${m.f.map(f=>field(f,old[f[0]]??(f[2]==='date'?today():''),!!editing&&/^[a-f0-9]{24}$/.test(editing)&&f[2]==='password')).join('')}<button>${editing?'Save changes':'Add record'}</button>${editing?'<button type="button" class="alt" data-cancel>Cancel</button>':''}</form>`:'')+`<div class="bar"><input id="search" placeholder="Search records"></div>`+
  table([...cols.map(f=>f[1]),...extra.map(x=>x[0]),...(canEdit()?['Actions']:[])],visible(page).map(r=>`<tr class="row">${cols.map(([k,,t])=>`<td>${esc(t==='student'?sname(r):t==='children'?(r.children||[]).map(id=>student(id)?.name||'Removed').join(', '):r[k]??'')}</td>`).join('')}${extra.map(x=>`<td>${x[1](r)}</td>`).join('')}${canEdit()?`<td><button class="alt" data-edit="${r.id}">Edit</button> <button class="del" data-del="${r.id}">Delete</button></td>`:''}</tr>`));
 }
 $('#main').innerHTML=h;
}

document.addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b)return;const d=b.dataset;
 if(d.authRole){authRole=d.authRole;authMode='login';authError='';render()}
 else if('authMode' in d){authMode=d.authMode;authError='';render()}
 else if('logout' in d){api('/api/logout',{method:'POST',body:'{}'}).catch(error=>console.error(error));me=null;page='dashboard';render()}
 else if(d.page){page=d.page;editing=null;render()}
 else if(d.edit){editing=d.edit;render();scrollTo(0,0)}
 else if('cancel' in d){editing=null;render()}
 else if('all' in d){db.attendance[date]=Object.fromEntries(db.students.map(s=>[s.id,'Present']));save();render()}
 else if('teacherAll' in d){db.teacherAttendance[date]=Object.fromEntries(db.teachers.map(t=>[t.id,'Present']));save();render()}
 else if(d.del){
  if(!d.sure){d.sure=1;b.textContent='Confirm delete';return}
  if(['students','teachers','principals'].includes(page)&&/^[a-f0-9]{24}$/.test(d.del)){
   try{await api(`/api/accounts/${d.del}`,{method:'DELETE'})}catch(error){alert(error.message);return}
  }
  db[page]=db[page].filter(r=>r.id!==d.del);
  if(page==='students'){
   ['fees','marks'].forEach(k=>db[k]=db[k].filter(r=>r.student!==d.del));
   Object.values(db.attendance).forEach(a=>delete a[d.del]);
   db.parents.forEach(parent=>{parent.children=(parent.children||[]).filter(id=>id!==d.del)});
  }else if(page==='teachers'){
   Object.values(db.teacherAttendance).forEach(a=>delete a[d.del]);
  }
  editing=null;save();render();
 }
});
document.addEventListener('submit',async e=>{
 e.preventDefault();
 const formData=new FormData(e.target);
 const r=Object.fromEntries(formData);
 for(const k in r)if(typeof r[k]==='string'&&k!=='password'&&k!=='pass')r[k]=r[k].trim();
 if(!me){
  const form=e.target;
  const button=form.querySelector('button[type="submit"],button:not([type])');
  if(button)button.disabled=true;
  try{
   const result=authMode==='login'
    ?await api('/api/login',{method:'POST',body:JSON.stringify({role:authRole,user:r.user,password:r.password})})
    :await api('/api/register',{method:'POST',body:JSON.stringify({name:r.name,cls:r.cls,user:r.user,password:r.password})});
   await loadSharedData(result.user);
   authMode='login';
   setMe(result.user);
  }catch(error){authError=error.message;render()}
  finally{if(button)button.disabled=false}
  return;
 }
 const err=mods[page].check?.(r,editing);if(err)return alert(err);
 let recordId=editing;
 const accountRoles={students:'student',teachers:'teacher',principals:'principal'};
 if(Object.prototype.hasOwnProperty.call(accountRoles,page)){
  try{
   if(editing&&/^[a-f0-9]{24}$/.test(editing)){
    const result=await api(`/api/accounts/${editing}`,{method:'PUT',body:JSON.stringify(r)});
    recordId=result.user.id;
   }else{
    const result=await api('/api/accounts',{method:'POST',body:JSON.stringify({...r,role:accountRoles[page]})});
    recordId=result.user.id;
   }
  }catch(error){alert(error.message);return}
 }
 const record={...r,id:recordId||Date.now().toString(36)};
 delete record.pass;
 if(editing&&page==='students'&&record.id!==editing){
  ['fees','marks'].forEach(k=>db[k].forEach(item=>{if(item.student===editing)item.student=record.id}));
  Object.values(db.attendance).forEach(day=>{
   if(Object.prototype.hasOwnProperty.call(day,editing)){
    day[record.id]=day[editing];
    delete day[editing];
   }
  });
 }
 if(editing)db[page]=db[page].map(x=>x.id===editing?record:x);
 else db[page].push(record);
 editing=null;save();render();
});
document.addEventListener('change',e=>{
 if(e.target.id==='date'){date=e.target.value||today();render()}
 const id=e.target.dataset.att;
 if(id){(db.attendance[date]??={})[id]=e.target.value;save()}
 const teacherId=e.target.dataset.teacherAtt;
 if(teacherId){(db.teacherAttendance[date]??={})[teacherId]=e.target.value;save()}
});
document.addEventListener('input',e=>{
 if(e.target.id==='search')document.querySelectorAll('.row').forEach(tr=>tr.hidden=!tr.textContent.toLowerCase().includes(e.target.value.toLowerCase()));
});
api('/api/me').then(async result=>{
 if(!result.user){render();return}
 await loadSharedData(result.user);
 setMe(result.user);
}).catch(error=>{
 console.error(error);
 authError='Could not load school data. Check the server connection and refresh.';
 render();
});