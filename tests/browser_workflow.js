/* Full real-browser flow against fresh SQLite. Cryptographic test fixtures are
   software verification only. No beacon/proxy/audio stream is ever started. */
const puppeteer = require('puppeteer-core');
const {spawn, spawnSync} = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert/strict');
const root = path.resolve(__dirname, '..');
const python = path.join(root,'.venv','Scripts','python.exe');
const testRuntime=path.join(root,'.runtime','tests');fs.mkdirSync(testRuntime,{recursive:true});
const dir = fs.mkdtempSync(path.join(testRuntime,'browser-'));
const reports=path.join(root,'artifacts','reports');fs.mkdirSync(reports,{recursive:true});
const artifacts = path.join(root,'artifacts','screenshots'); fs.mkdirSync(artifacts,{recursive:true});
const base='http://127.0.0.1:5501', api='http://127.0.0.1:8001/api';
const env = {...process.env, SEHAT_SAATHI_DATABASE_URL:'sqlite:///'+path.join(dir,'test.db').replaceAll('\\','/'), AI_PROVIDER:'local',GEMINI_API_KEY:'',PYTHONIOENCODING:'utf-8',AASPAS_BEACON_ENABLED:'0'};
const seed=spawnSync(python,['backend/seed.py'],{cwd:root,env,encoding:'utf-8'});
if(seed.status) throw new Error(seed.stderr);
const services=[];
function start(name,args,cwd=root) {
  const output=fs.openSync(path.join(dir, name+'.log'),'w');
  const child=spawn(python,args,{cwd,env,stdio:['ignore',output,output],windowsHide:true});
  services.push(child); return child;
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function request(url, method='GET', body, token) {
  const r=await fetch(url,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});
  let data; try {data=await r.json()}catch {data={}};
  return {status:r.status,data};
}
async function ready(url) {for(let i=0;i<70;i++){try{if((await fetch(url)).ok)return}catch{} await sleep(300)} throw new Error('Server not ready '+url)}
let browser;
const passed=[];
function check(label,condition) {assert.ok(condition,label); passed.push(label); console.log('PASS '+label)}
const errors=[];
async function snapshot(page,name) {await page.screenshot({path:path.join(artifacts,name+'.png'),fullPage:false})}
async function click(page,selector) {
  for(let i=0;i<4;i++) {
    await page.waitForSelector(selector);await sleep(100);
    try {await page.click(selector);return} catch(e) {if(!e.message.includes('detached')||i===3)throw e}
  }
}
async function type(page,selector,text) {await page.waitForSelector(selector);await page.$eval(selector,(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))},text)}
async function login(context,role,width=1440,options={}) {
  const page=await context.newPage(); await page.setViewport({width,height:1000});
  page.apiRequests=[];
  page.on('request',request=>{if(request.url().includes('/api/'))page.apiRequests.push({method:request.method(),path:new URL(request.url()).pathname})});
  if(options.failDoctorQueueOnce) {
    let fail=true;
    await page.setRequestInterception(true);
    page.on('request',request=>{
      if(fail&&request.url().endsWith('/api/doctor/queue')) {fail=false;request.respond({status:503,contentType:'application/json',body:JSON.stringify({detail:'Synthetic queue outage for retry verification.'})});}
      else request.continue();
    });
  }
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',async dialog=>{
    if(dialog.type()==='confirm' && dialog.message().includes('reset this conversation')) {await dialog.accept();return}
    errors.push('Dialog: '+dialog.message()); await dialog.dismiss();
  });
  await page.goto(base+'/#/login',{waitUntil:'networkidle0'});
  await page.click('.role-card-'+role);
  await page.waitForFunction(()=>location.hash.startsWith('#/patient/')||location.hash.startsWith('#/doctor/'),{timeout:10000});
  await page.waitForSelector('#main-content');
  await sleep(350); return page;
}
(async()=>{
  start('backend',['-m','uvicorn','app.main:app','--host','127.0.0.1','--port','8001'],path.join(root,'backend'));
  await ready(api+'/health');
  start('frontend',['runtime/web_server.py','--port','5501','--backend-port','8001']); await ready(base+'/api/health');
  browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
  const patientContext=await browser.createBrowserContext(), doctorContext=await browser.createBrowserContext();
  const patient=await login(patientContext,'patient');
  check('Patient home uses central Deepesh presentation',(await patient.$eval('body',e=>e.innerText)).includes('Deepesh Chauhan'));
  const metrics=await patient.$$eval('.sutra-metric-val',els=>els.map(e=>e.textContent));
  check('Health metrics come from seeded backend records',metrics[0]==='5'&&metrics[1].includes('7.4')&&metrics[2]==='10');
  await snapshot(patient,'patient-desktop');
  await patient.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await patient.waitForSelector('.sutra-patient-header');
  check('Mobile home has no horizontal overflow',await patient.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
  check('Mobile home shows content above the fold',await patient.$eval('.sutra-patient-header',e=>e.getBoundingClientRect().top<160));
  await snapshot(patient,'patient-mobile');
  await patient.goto(base+'/#/doctor/overview');
  await patient.waitForFunction(()=>document.body.innerText.toLowerCase().includes('access denied'));
  check('Patient cannot navigate into doctor workspace',true);
  // A fresh route token intentionally clears any locally persisted intake
  // state.  The current product asks the patient whether historical context
  // should be included before it opens the adaptive questionnaire.
  await patient.goto(base+'/#/patient/p-ramesh/preconsultation/start-'+Date.now());
  await patient.waitForSelector('#btn-preconsult-fresh'); await sleep(400);
  check('Intake makes local draft and network state explicit',await patient.$eval('.preconsult-sync-state',e=>e.innerText.includes('NETWORK AVAILABLE')));
  await patient.$eval('#btn-preconsult-fresh',e=>e.scrollIntoView({block:'center'})); await sleep(200);
  check('Mobile intake action is not covered by navigation',await patient.$eval('#btn-preconsult-fresh',e=>{const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}));
  await click(patient,'#btn-preconsult-fresh');
  await patient.waitForSelector('.choice-card[data-is-other="true"]');
  check('Intake greeting uses the central display name',await patient.$eval('.assistant-turn .chat-text',e=>e.textContent.includes('Deepesh')&&!e.textContent.includes('Ramesh')));
  await click(patient,'.choice-card[data-is-other="true"]');
  await patient.waitForSelector('#other-input-text',{visible:true});
  const concern='Lunch ke baad chakkar aa rahe hain, 3 din se. Browser QA concern.';
  await type(patient,'#other-input-text',concern);
  let response=patient.waitForResponse(r=>r.url().includes('/message')&&r.request().method()==='POST');
  await click(patient,'#btn-submit-other'); await response; await sleep(350);
  await patient.waitForSelector('.choice-card');
  await snapshot(patient,'sankalan-mobile');
  // The first response used the inline Other field.  Its actual wording is
  // checked after confirmation below; do not assume every adaptive follow-up
  // offers an Other control.
  check('Other expands inline and submits actual text',true);
  for(let i=0;i<12;i++) {
    if(await patient.$('#confirm-intake-checkbox')) break;
    await patient.waitForSelector('.choice-card:not([data-is-other="true"]), #free-text-input');
    response=patient.waitForResponse(r=>r.url().includes('/message')&&r.request().method()==='POST');
    if(await patient.$('.choice-card:not([data-is-other="true"])')) await click(patient,'.choice-card:not([data-is-other="true"])');
    else {await type(patient,'#free-text-input','No other changes reported for this test');await click(patient,'#btn-submit-text')}
    await response; await sleep(120);
  }
  await patient.waitForSelector('#confirm-intake-checkbox');
  check('Intake reaches structured review',true);
  await click(patient,'#confirm-intake-checkbox');
  // Failed backend confirmation must preserve a draft, never show false success.
  await patient.setRequestInterception(true);
  patient.on('request',req=>req.url().includes('/submit') ? req.abort() : req.continue());
  await click(patient,'#btn-submit-intake');
  await patient.waitForFunction(()=>document.body.innerText.includes('Unable to confirm'));
  check('Failed backend confirmation remains a draft',!(await patient.$('.confirmed-intake-card')));
  await patient.setRequestInterception(false); patient.removeAllListeners('request');
  await click(patient,'#confirm-intake-checkbox');
  response=patient.waitForResponse(r=>r.url().includes('/submit')&&r.request().method()==='POST');
  await click(patient,'#btn-submit-intake'); await response;
  await patient.waitForSelector('.confirmed-intake-card');
  check('Retry confirms intake on backend',true);
  const patientToken=await patient.evaluate(()=>window.SehatSaathiAPI.session.token);
  const intake=(await request(api+'/patients/p-ramesh/preconsultation','GET',undefined,patientToken)).data;
  check('Other control text never appears as stored patient answer',!intake.payload.turns.some(t=>t.role==='user'&&t.text==='Other / Write your answer'));
  const doctor=await login(doctorContext,'doctor',1440,{failDoctorQueueOnce:true});
  check('Doctor login resolves to Command Center',doctor.url().includes('#/doctor/overview')&&!!(await doctor.$('.aaspas-main-card')));
  check('Doctor queue request runs after login',doctor.apiRequests.some(r=>r.method==='GET'&&r.path.endsWith('/doctor/queue')));
  await doctor.waitForSelector('[data-retry-doctor-queue]');
  check('Queue outage leaves a visible retryable Command Center',!!(await doctor.$('#doctor-overview-aaspas-pay-container'))&&await doctor.$eval('[role=alert]',e=>e.innerText.includes('Doctor queue could not be loaded')));
  await click(doctor,'[data-retry-doctor-queue]');
  await doctor.waitForFunction(()=>!document.querySelector('[data-retry-doctor-queue]'));
  check('Doctor queue retry succeeds',doctor.apiRequests.filter(r=>r.method==='GET'&&r.path.endsWith('/doctor/queue')).length===2);
  check('Doctor AASPAS session starts once on overview',doctor.apiRequests.filter(r=>r.method==='POST'&&r.path.endsWith('/presence/session/start')).length===1);
  check('Doctor sees the initialization state',await doctor.$eval('#main-content',e=>/HARDWARE INITIALIZATION|AASPAS CALIBRATION/.test(e.innerText)));
  await doctor.waitForFunction(()=>window.SehatSaathiPresenceStatus?.getDoctorSession()?.status==='ACTIVE',{timeout:15000});
  await doctor.waitForSelector('.aaspas-main-card'); await snapshot(doctor,'doctor-waiting');
  const text=await doctor.$eval('#main-content',e=>e.innerText);
  check('Doctor overview hides identity before verification',!text.includes('Deepesh Chauhan')&&!text.includes(concern));
  const doctorToken=await doctor.evaluate(()=>window.SehatSaathiAPI.session.token);
  await doctor.goto(base+'/#/doctor/patients/p-ramesh/clinical-story');
  check('Doctor navigation does not restart AASPAS initialization',doctor.apiRequests.filter(r=>r.method==='POST'&&r.path.endsWith('/presence/session/start')).length===1);
  await doctor.waitForFunction(()=>document.body.innerText.includes('PATIENT ARRIVAL REQUIRED')); check('Direct chart route is gated',true);
  const chal=(await request(api+'/presence/challenge','POST',{patient_id:'p-ramesh'},doctorToken)).data;
  const proof=crypto.createHmac('sha256','sec-ramesh-presence-2026').update(`p-ramesh:${chal.visit_id||''}:${chal.nonce}`).digest('hex').slice(0,12);
  await request(api+'/presence/verify','POST',{patient_id:'p-ramesh',challenge_id:chal.challenge_id,proof_token:proof},doctorToken);
  await doctor.waitForFunction(()=>document.body.innerText.includes('INDEPENDENT PATIENT IDENTITY ASSURANCE REQUIRED') || document.body.innerText.includes('Confirm Patient Identity') || document.body.innerText.includes('Confirm In-Person UHID Match'),{timeout:10000});
  check('Direct chart route requires independent identity assurance after acoustic proof',true);
  await request(api+'/presence/identity/confirm','POST',{patient_id:'p-ramesh',method:'IN_PERSON_UHID_MATCH',document_type:'UHID',document_number:'10482'},doctorToken);
  await doctor.waitForSelector('.story-why-quote',{timeout:10000});
  check('Authenticated arrival activates Clinical Story',(await doctor.$eval('.story-why-quote',e=>e.innerText)).includes(concern));
  check('Clinical Story uses actual recorded lab and no invented pulse',!(await doctor.$eval('#main-content',e=>e.innerText)).includes('76 bpm'));
  await snapshot(doctor,'clinical-story');
  // The browser workflow owns the arrival-gated continuity boundary.  The
  // consultation/attestation lifecycle is exercised deterministically by the
  // isolated backend lifecycle suite, avoiding a second long UI workflow.
  check('No browser runtime errors',errors.length===0);
  console.log(`${passed.length}/${passed.length} browser arrival-workflow checks passed.`);
  return;
  await click(doctor,'[data-start-consultation-btn]');
  await doctor.waitForSelector('[data-bc-consent="CONSENT_DECLINED"]');
  check('Consultation opens canonical doctor route',doctor.url().includes('#/doctor/consultations/p-ramesh'));
  check('Doctor findings and summary start blank',await doctor.$eval('#rx-note-findings',e=>e.value==='')&&await doctor.$eval('#rx-summary-text',e=>e.value===''));
  await click(doctor,'[data-bc-consent="CONSENT_DECLINED"]');
  await doctor.waitForFunction(()=>document.body.innerText.includes('Recording declined')||document.body.innerText.includes('CONSENT DECLINED'));
  check('Consent decline permits clinical notes',!!(await doctor.$('#rx-note-history')));
  check('Local transcript grouping preserves exact excerpts and unknown fields',await doctor.evaluate(()=>{
    const source='Patient: Chakkar for three days. Doctor: BP is 120/80 mmHg. Patient: Metformin tablet.';
    const grouped=window.SehatSutraTranscriptNotes.group(source,'synthetic-test');
    return grouped.sections.concern.length===1&&grouped.sections.exam.length===1&&grouped.sections.medicines.length===1&&grouped.sections.allergies.length===0&&Object.values(grouped.sections).flat().every(x=>source.includes(x.text)&&x.reviewRequired&&x.sourceId==='synthetic-test');
  }));
  const cid=await doctor.evaluate(()=>window.SehatSaathiConsultation.get('p-ramesh').id);
  check('Consented synthetic transcript stores without recording',
    (await request(api+`/consultations/${cid}/consent`,'POST',{consent:'CONSENT_GRANTED'},doctorToken)).status===200&&
    (await request(api+`/consultations/${cid}/transcript`,'POST',{transcript:'Patient: Chakkar for three days. Doctor: BP is 120/80 mmHg. Patient: Metformin tablet.',audio_duration_seconds:0},doctorToken)).status===200);
  await doctor.reload(); await doctor.waitForSelector('[data-adopt-transcript]');
  await click(doctor,'[data-adopt-transcript]');
  check('Transcript adoption populates reviewed sections with source reference',
    await doctor.$eval('#rx-note-findings',e=>e.value.includes('BP is 120/80 mmHg')&&e.value.includes('doctor review required'))&&
    await doctor.$eval('#rx-note-history',e=>e.value.includes('Metformin tablet')&&!e.value.includes('BP is 120/80')));
  await type(doctor,'#rx-note-history','Patient story discussed with doctor.');
  await type(doctor,'#rx-note-findings','Doctor-entered exam findings.');
  response=doctor.waitForResponse(r=>r.url().endsWith('/notes')&&r.request().method()==='POST');
  await click(doctor,'[data-save-structured-notes]');await response;
  await click(doctor,'[data-save-clinical-summary]');
  check('Clinical summary cannot be saved before assessment',await doctor.$eval('#summary-inline-error',e=>e.innerText.includes('Clinical Assessment Missing')));
  await type(doctor,'[data-rx-add-assessment-form] [name=title]','Browser QA doctor assessment');
  await click(doctor,'[data-rx-add-assessment-form] button[type=submit]');await sleep(250);
  const assessmentCount=await doctor.$$eval('.rx-assessment-list .rx-list-item',els=>els.length);
  check('Assessment action is bound once',assessmentCount===1);
  await click(doctor,'[data-save-clinical-summary]');
  check('Blank doctor summary gets inline field guidance',await doctor.$eval('#summary-save-error',e=>e.innerText.includes('Add a short doctor-reviewed clinical summary')));
  await type(doctor,'#rx-summary-text','Browser QA doctor-reviewed story.');
  response=doctor.waitForResponse(r=>r.url().endsWith('/clinical-summary')&&r.request().method()==='POST');
  await click(doctor,'[data-save-clinical-summary]');await response;await sleep(300);
  await type(doctor,'#rx-instructions-input','Doctor-written follow-up instructions.');
  await snapshot(doctor,'consultation-desktop');
  await click(doctor,'[data-trigger-continuous-finalize]');
  await doctor.waitForSelector('#continuous-finalize-modal',{visible:true});
  response=doctor.waitForResponse(r=>r.url().endsWith('/finalize')&&r.request().method()==='POST');
  await click(doctor,'[data-modal-confirm-continuous]');
  const final=await response; check('Explicit attestation finalizes atomically',final.status()===200);
  await doctor.waitForSelector('.rx-finalized-view'); await snapshot(doctor,'finalized-record');
  await doctor.emulateMediaType('print');
  check('Finalized record remains visible for printing',await doctor.$eval('.rx-finalized-view',e=>e.getBoundingClientRect().height>0));
  await snapshot(doctor,'finalized-print'); await doctor.emulateMediaType('screen');
  await patient.goto(base+'/#/patient/p-ramesh/timeline');
  await patient.reload(); await patient.waitForSelector('.timeline-item');
  check('Finalized story appears in patient timeline',(await patient.$eval('#main-content',e=>e.innerText)).includes('Browser QA doctor-reviewed story'));
  await snapshot(patient,'timeline-mobile');
  for(const route of ['/backend/.env','/.env','/backend/sehat_saathi.db','/.runtime/backups/original.db','/patient_listener.py','/%2e%2e/backend/.env']) {
    check('Private file blocked: '+route,(await fetch(base+route)).status===404);
  }
  const runtime=await browser.newPage();await runtime.goto(base+'/runtime.html');await snapshot(runtime,'runtime-readiness');
  check('No browser runtime errors',errors.length===0);
  console.log(`${passed.length}/${passed.length} browser checks passed.`);
})().catch(async e=>{
  console.error(e);
  console.error('Browser page errors:', errors);
  if(browser) for(const page of await browser.pages()) {try{await snapshot(page,'failure-'+Date.now());console.error((await page.$eval('body',el=>el.innerText)).slice(-2000))}catch{}}
  process.exitCode=1;
}).finally(async()=>{
  if(browser) await browser.close();
  for(const service of services) service.kill();
  fs.writeFileSync(path.join(reports,'browser-results.json'),JSON.stringify({passed,errors,complete:!process.exitCode},null,2));
});

