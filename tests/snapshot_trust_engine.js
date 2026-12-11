const puppeteer = require('puppeteer-core');
const {spawn, spawnSync} = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const root = path.resolve(__dirname, '..');
const python = path.join(root, '.venv', 'Scripts', 'python.exe');
const testRuntime = path.join(root, '.runtime', 'tests');
fs.mkdirSync(testRuntime, {recursive: true});
const dir = fs.mkdtempSync(path.join(testRuntime, 'trust-engine-'));
const artifacts = path.join(root, 'artifacts', 'screenshots');
fs.mkdirSync(artifacts, {recursive: true});
const base = 'http://127.0.0.1:5502', api = 'http://127.0.0.1:8002/api';
const env = {
  ...process.env,
  SEHAT_SAATHI_DATABASE_URL: 'sqlite:///' + path.join(dir, 'test.db').replaceAll('\\', '/'),
  AI_PROVIDER: 'local',
  GEMINI_API_KEY: '',
  SEHAT_SAATHI_TESTING: '1',
  PYTHONIOENCODING: 'utf-8',
  AASPAS_BEACON_ENABLED: '0'
};

const seed = spawnSync(python, ['backend/seed.py'], {cwd: root, env, encoding: 'utf-8'});
if (seed.status) throw new Error(seed.stderr);

const services = [];
function start(name, args, cwd = root) {
  const output = fs.openSync(path.join(dir, name + '.log'), 'w');
  const child = spawn(python, args, {cwd, env, stdio: ['ignore', output, output], windowsHide: true});
  services.push(child);
  return child;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function ready(url) {
  for (let i = 0; i < 70; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await sleep(300);
  }
  throw new Error('Server not ready ' + url);
}

async function request(url, method = 'GET', body, token) {
  const r = await fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? {Authorization: 'Bearer ' + token} : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let data;
  try { data = await r.json(); } catch { data = {}; }
  return {status: r.status, data};
}

(async () => {
  try {
    start('backend', ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8002'], path.join(root, 'backend'));
    await ready(api + '/health');
    start('frontend', ['runtime/web_server.py', '--port', '5502', '--backend-port', '8002']);
    await ready(base + '/api/health');

    const browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true
    });
    const page = await browser.newPage();
    await page.setViewport({width: 1440, height: 1080});

    // Login as doctor
    await page.goto(base + '/#/login', {waitUntil: 'networkidle0'});
    await page.click('.role-card-doctor');
    await page.waitForFunction(() => location.hash.startsWith('#/doctor/'));
    await page.waitForSelector('#main-content');
    await sleep(600);

    // Capture Doctor Command Center in scanning state (before arrival)
    await page.waitForSelector('.aaspas-trust-engine-card');
    await sleep(500);
    await page.screenshot({path: path.join(artifacts, 'doctor-command-center-trust-engine-scanning.png')});
    console.log('PASS: Captured doctor-command-center-trust-engine-scanning.png');

    // Wait for session activation
    await page.waitForFunction(() => window.SehatSaathiPresenceStatus?.getDoctorSession()?.status === 'ACTIVE', {timeout: 15000});

    // Trigger authenticated arrival
    const doctorToken = await page.evaluate(() => window.SehatSaathiAPI.session.token);
    const chalResp = await request(api + '/presence/challenge', 'POST', {patient_id: 'p-ramesh'}, doctorToken);
    console.log('CHAL STATUS:', chalResp.status, chalResp.data);
    const chal = chalResp.data;
    const proof = crypto.createHmac('sha256', 'sec-ramesh-presence-2026').update(`p-ramesh:${chal.visit_id || ''}:${chal.nonce}`).digest('hex').slice(0, 12);
    const vResp = await request(api + '/presence/verify', 'POST', {
      patient_id: 'p-ramesh',
      challenge_id: chal.challenge_id,
      proof_token: proof,
      acoustic_evidence: {
        observed_frequency_hz: 19200.0,
        snr_db: 18.5,
        signal_rms: 0.05,
        noise_rms: 0.005,
        confirmation_frames: 5,
        captured_at: new Date().toISOString(),
        source: 'PHONE_MICROPHONE'
      }
    }, doctorToken);
    console.log('VERIFY STATUS:', vResp.status, vResp.data);

    // Wait for the presence poller to update the UI
    await page.waitForSelector('.aaspas-verified-panel', {timeout: 10000});
    await sleep(800);

    // Capture Doctor Command Center with verified arrival and Trust-State panel
    await page.screenshot({path: path.join(artifacts, 'doctor-command-center-trust-engine-verified.png')});
    console.log('PASS: Captured doctor-command-center-trust-engine-verified.png');

    await browser.close();
    for (const s of services) s.kill();
    console.log('SUCCESS: All trust engine visual snapshots captured successfully.');
    process.exit(0);
  } catch (err) {
    console.error('ERROR in snapshot_trust_engine:', err);
    for (const s of services) s.kill();
    process.exit(1);
  }
})();
