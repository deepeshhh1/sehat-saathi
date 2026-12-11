/* Browser smoke against an already running local demo stack. No synthetic
   arrival, beacon playback, or payment authorization is performed. */
const puppeteer = require('puppeteer-core');
const assert = require('node:assert/strict');

const base = process.env.DEMO_BASE || 'http://127.0.0.1:5500';
const api = process.env.DEMO_API || 'http://127.0.0.1:8000/api';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true
  });
  try {
    const page = await browser.newPage();
    const requests = [];
    const errors = [];
    page.on('request', req => {
      if (req.url().includes('/api/')) requests.push({ method: req.method(), url: req.url() });
    });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${base}/#/login`, { waitUntil: 'networkidle0' });
    await page.click('.role-card-doctor');
    await page.waitForFunction(() => location.hash === '#/doctor/overview', { timeout: 15000 });
    await page.waitForSelector('#main-content');

    const token = await page.evaluate(() => window.SehatSaathiAPI.session.token);
    await page.waitForFunction(
      () => window.SehatSaathiPresenceStatus?.getDoctorSession()?.status === 'INITIALIZING',
      { timeout: 8000 }
    );
    const initialState = await page.evaluate(() =>
      window.SehatSaathiPresenceStatus.getDoctorSession()
    );
    const challengeDuringInit = await page.evaluate(async ({ api, token }) => {
      const response = await fetch(`${api}/presence/challenge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ patient_id: 'p-ramesh' })
      });
      return { status: response.status, body: await response.json() };
    }, { api, token });

    const hash = await page.evaluate(() => location.hash);
    assert.equal(hash, '#/doctor/overview');
    assert(requests.some(item => item.method === 'GET' && new URL(item.url).pathname.endsWith('/doctor/queue')),
      'doctor queue request should occur after login');
    assert.equal(challengeDuringInit.status, 503, 'challenge must remain blocked while initializing');
    assert.match(JSON.stringify(challengeDuringInit.body), /initializ/i);
    await page.waitForFunction(
      () => window.SehatSaathiPresenceStatus?.getDoctorSession()?.status === 'ACTIVE',
      { timeout: 15000 }
    );
    const starts = requests.filter(item => item.method === 'POST' && new URL(item.url).pathname.endsWith('/presence/session/start'));
    assert.equal(starts.length, 1, 'doctor overview should start one AASPAS session');
    const activeText = await page.$eval('#main-content', el => el.innerText);
    assert(activeText.includes('AASPAS') && !activeText.includes('HARDWARE INITIALIZATION'));
    assert.deepEqual(errors, [], 'browser should have no uncaught runtime errors');

    console.log(`PASS actual demo login and Command Center route (${hash})`);
    console.log('PASS doctor queue loaded and AASPAS session started once');
    console.log(`PASS initialization gate returned 503 (${initialState.initialization_remaining_seconds}s remaining)`);
    console.log('PASS AASPAS became ACTIVE and overview left initialization state');
    console.log('PASS no uncaught browser runtime errors');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
