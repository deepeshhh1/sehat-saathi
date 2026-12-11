const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const dataSource = fs.readFileSync('frontend/assets/js/data.js', 'utf8');
const context = { window: {}, Date, Object, Set, Map, Array, Math };
vm.runInNewContext(dataSource, context, { filename: 'data.js' });
const D = context.window.SehatSaathiData;
const display = D.getDisplayPatient({ id: 'p-ramesh', name: 'Ramesh Kumar', dob: '1968-06-14', uhid: 'legacy' });
assert.deepStrictEqual(JSON.parse(JSON.stringify({ name: display.name, age: display.age, uhid: display.uhid, token: display.token })), {
  name: 'Deepesh Chauhan', age: 20, uhid: '10482', token: 'GM-18'
});
assert.strictEqual(D.getDisplayReportTitle({ reportId: 'r-ramesh-2026-renal', reportType: 'Renal Function Panel' }), 'Renal Function Panel');
assert.strictEqual(D.getDisplayVisitTitle({ id: 'v-ramesh-2026-06', reason: 'General Medicine follow-up' }), 'General Medicine follow-up');
const app = fs.readFileSync('frontend/assets/js/app.js', 'utf8');
assert(!app.includes('safe(r.reportType)} · ${safe(r.reportId)'), 'Reports table exposes technical report IDs');
assert(!app.includes('<h2>${safe(report.reportId)}</h2>'), 'Report detail exposes technical report IDs');
assert(app.includes('displayReportTitle(r)'), 'Reports table must use the display title helper');
assert(app.includes('visibleEmail: "deepesh@sehatsaathi.demo"'), 'Patient login needs a presentation-safe email');
const runtime = fs.readFileSync('frontend/assets/js/backend-runtime.js', 'utf8');
assert(!runtime.includes('"Deepesh Chauhan"'), 'Runtime must not duplicate the presentation identity mapping');
assert(runtime.includes('D.getDisplayPatient?D.getDisplayPatient'), 'Runtime must consume the centralized presentation mapping');
console.log('presentation identity regression checks passed');
