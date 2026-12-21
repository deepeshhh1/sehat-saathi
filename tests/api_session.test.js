// Offline tests. No server, patient records or real credentials are used.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "../frontend/assets/js/api.js"), "utf8");
const reply = (status, body) => ({status, ok: status >= 200 && status < 300, json: async () => body});

function client() {
  const values = new Map();
  const pending = [];
  const location = {protocol: "https:", hash: "#/home"};
  const window = {location};
  vm.runInNewContext(source, {
    window, location, document: {querySelector: () => null},
    sessionStorage: {
      getItem: key => values.get(key),
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key)
    },
    fetch: (url, options) => new Promise(resolve => pending.push({url, options, resolve}))
  });
  const api = window.SehatSaathiAPI;
  async function signIn(id) {
    const task = api.login(id, "fixture");
    const login = pending.shift();
    assert.equal(login.options.headers.Authorization, undefined);
    login.resolve(reply(200, {access_token: id}));
    await new Promise(setImmediate);
    const me = pending.shift();
    assert.equal(me.options.headers.Authorization, "Bearer " + id);
    me.resolve(reply(200, {id}));
    return task;
  }
  return {api, signIn, pending, values, location};
}

test("failed profile check never persists the temporary token", async () => {
  const {api, values, pending} = client();
  const task = api.login("a", "fixture");
  pending.shift().resolve(reply(200, {access_token: "a"}));
  await new Promise(setImmediate);
  assert.equal(values.size, 0);
  pending.shift().resolve(reply(503, {detail: "offline"}));
  await assert.rejects(task, {status: 503});
  assert.equal(api.session, null);
  assert.equal(values.size, 0);
});

test("logout cancels pending sign-in", async () => {
  const {api, pending} = client();
  const task = api.login("a", "fixture");
  await api.logout();
  pending.shift().resolve(reply(200, {access_token: "a"}));
  await assert.rejects(task, /cancelled/);
  assert.equal(api.session, null);
});

for (const status of [200, 401]) {
  test("late " + status + " cannot replace or clear another account", async () => {
    const {api, signIn, pending, location} = client();
    await signIn("a");
    const task = api.me();
    const old = pending.shift();
    await signIn("b");
    old.resolve(reply(status, {id: "a"}));
    await assert.rejects(task);
    assert.equal(api.session.user.id, "b");
    assert.equal(location.hash, "#/home");
  });
}

test("401 on the current session still redirects to login", async () => {
  const {api, signIn, pending, location} = client();
  await signIn("a");
  const task = api.me();
  pending.shift().resolve(reply(401, null));
  await assert.rejects(task, {status: 401});
  assert.equal(api.session, null);
  assert.equal(location.hash, "#/login");
});

test("non-JSON success is rejected and a 204 is allowed", async () => {
  const {api, pending} = client();
  const malformed = api.request("/demo");
  pending.shift().resolve({status: 200, ok: true, json: async () => { throw new Error(); }});
  await assert.rejects(malformed, /Unexpected server response/);
  const empty = api.request("/demo");
  pending.shift().resolve(reply(204, null));
  assert.equal(await empty, null);
});
