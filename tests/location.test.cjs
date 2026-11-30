const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function harness() {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { hidden: false, textContent: '', innerHTML: '',
      className: '', classList: { add() {}, remove() {}, toggle() {} } });
    return elements.get(id);
  };
  const context = vm.createContext({ console: { error() {} }, clearTimeout, setTimeout,
    document: { getElementById: element, body: element('body') } });
  const source = fs.readFileSync(require('node:path').join(__dirname, '../app.js'), 'utf8');
  vm.runInContext(source.slice(0, source.indexOf('(async function init()')), context);
  vm.runInContext(`
    const requests = [], roofs = [];
    fetchClimate = () => new Promise((resolve, reject) => requests.push({ resolve, reject }));
    detectRoofAt = () => new Promise((resolve, reject) => roofs.push({ resolve, reject }));
    let rendered = null, roof = null;
    recompute = () => { if (state.climate) rendered = state.climate; };
    showRoofResult = result => { roof = result; state.roofSize = result.area; };
  `, context);
  return code => vm.runInContext(code, context);
}
const loc = name => `({name:'${name}', lat:47, lon:-1, country:'France', addressLevel:true})`;

test('out-of-order climate success and failure cannot replace current results or status', async () => {
  const run = harness();
  const a = run(`applyLocation(${loc('A')})`);
  const b = run(`applyLocation(${loc('B')})`);
  run(`requests[1].resolve({place:'B'})`); await b;
  run(`requests[0].resolve({place:'A'})`); await a;
  assert.equal(run('state.climate.place'), 'B');
  assert.equal(run('rendered.place'), 'B');
  const c = run(`applyLocation(${loc('C')})`);
  const d = run(`applyLocation(${loc('D')})`);
  run(`requests[2].reject(new Error('late failure'))`); await c;
  assert.match(run("$('climateStatusText').textContent"), /Loading.*D/);
  run(`requests[3].resolve({place:'D'})`); await d;
  assert.equal(run("$('climateStatus').hidden"), true);
});

test('failure clears climate, exposes retry and preserves user settings', async () => {
  const run = harness();
  const a = run(`applyLocation(${loc('A')})`);
  run(`requests[0].resolve({place:'A'})`); await a;
  const b = run(`applyLocation(${loc('B')})`);
  assert.equal(run('state.climate'), null);
  run(`state.gardenSize = 125; state.tankSize = 15000; requests[1].reject(new Error('offline'))`);
  await b;
  assert.equal(run("$('retryClimate').hidden"), false);
  assert.match(run("$('climateStatusText').textContent"), /could not be loaded/);
  const retry = run('applyLocation(state.location, locationOptions)');
  run(`requests[2].resolve({place:'B'})`); await retry;
  assert.equal(run('state.gardenSize'), 125);
  assert.equal(run('state.tankSize'), 15000);
  assert.equal(run('state.climate.place'), 'B');
});

test('late roof detection cannot change the current roof or user input', async () => {
  const run = harness();
  const a = run(`applyLocation(${loc('A')}, {detectRoof:true})`);
  run(`requests[0].resolve({place:'A'})`); await Promise.resolve();
  const b = run(`applyLocation(${loc('B')}, {detectRoof:true})`);
  run(`requests[1].resolve({place:'B'})`); await Promise.resolve();
  run('roofs[1].resolve({area:150})'); await b;
  run('roofs[0].resolve({area:300})'); await a;
  assert.equal(run('state.roofSize'), 150);
  const c = run(`applyLocation(${loc('C')}, {detectRoof:true})`);
  run(`requests[2].resolve({place:'C'})`); await Promise.resolve();
  run('++roofGeneration; state.roofSize = 75; roofs[2].resolve({area:400})'); await c;
  assert.equal(run('state.roofSize'), 75);
});

function climate(start = '2024-01-01', end = '2025-02-01') {
  const time = [];
  for (let t = Date.parse(start); t <= Date.parse(end); t += 86400e3) time.push(new Date(t).toISOString().slice(0, 10));
  return {daily: {time, precipitation_sum: time.map(() => 0), et0_fao_evapotranspiration: time.map(() => 0)}};
}
function parse(data) {
  const run = harness();
  return run(`parseClimate(${JSON.stringify(data)}, 47)`);
}
test('zero measurements are valid and leap-year completeness uses calendar dates', () => {
  const c = parse(climate());
  assert.equal(c.years[0].rain.length, 366);
  assert.equal(c.annualRain, 0);
  assert.equal(c.partial.rain.length, 32);
  const leap = parse(climate('2023-01-01', '2024-12-30'));
  assert.equal(leap.years.length, 1);
  assert.equal(leap.partial.year, 2024);
});
test('reject missing, negative, nonnumeric and nonfinite measurements', () => {
  for (const value of [null, -1, '0']) {
    for (const key of ['precipitation_sum', 'et0_fao_evapotranspiration']) {
      const data = climate(); data.daily[key][30] = value;
      assert.throws(() => parse(data), /missing or invalid/);
    }
  }
  const run = harness();
  assert.throws(() => run(`parseClimate({daily:{time:['2024-01-01'],precipitation_sum:[Infinity],et0_fao_evapotranspiration:[0]}},47)`), /missing or invalid/);
  const data = climate(); data.daily.precipitation_sum.pop();
  assert.throws(() => parse(data), /missing daily/);
  assert.throws(() => parse({}), /missing daily/);
});
test('reject invalid, duplicated, missing or unordered dates and no complete year', () => {
  for (const day of ['2024-02-30', '2024-01-01', '2024-01-03', null]) {
    const data = climate(); data.daily.time[1] = day;
    assert.throws(() => parse(data), /dates/);
  }
  assert.throws(() => parse(climate('2024-01-02')), /dates/);
  assert.throws(() => parse(climate('2024-01-01', '2024-12-30')), /complete calendar year/);
});

test('late climate success cannot clear a newer error', async () => {
  const run = harness();
  const a = run(`applyLocation(${loc('A')})`);
  const b = run(`applyLocation(${loc('B')})`);
  run(`requests[1].reject(new Error('offline'))`); await b;
  run(`requests[0].resolve({place:'A'})`); await a;
  assert.equal(run('state.climate'), null);
  assert.equal(run("$('retryClimate').hidden"), false);
});

test('late map building responses cannot populate a replacement map', async () => {
  const run = harness();
  run(`
    roofMap.svg = {};
    roofMap.container = {getBoundingClientRect: () => ({width:400, height:300})};
    let finish;
    fetch = () => new Promise(resolve => { finish = resolve; });
  `);
  const pending = run('fetchRoofMapBuildings()');
  run(`roofMap.svg = {}; finish({ok:true,json:async () => ({features:[{properties:{cleabs:'old'},geometry:{type:'Polygon',coordinates:[]}}]})})`);
  await pending;
  assert.equal(run('roofMap.buildings.size'), 0);
  assert.equal(run('roofMap.loadedBbox'), null);
});

function cacheHarness({ storage, responses }) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { hidden: false, textContent: '', innerHTML: '',
      className: '', classList: { add() {}, remove() {}, toggle() {} } });
    return elements.get(id);
  };
  const calls = [];
  const fetch = async url => { calls.push(url); return responses.shift()(); };
  const context = vm.createContext({ console: { error() {} }, clearTimeout, setTimeout, fetch,
    ...(storage ? { localStorage: storage } : {}),
    document: { getElementById: element, body: element('body') } });
  const source = fs.readFileSync(require('node:path').join(__dirname, '../app.js'), 'utf8');
  vm.runInContext(source.slice(0, source.indexOf('(async function init()')), context);
  vm.runInContext('recompute = () => {}; detectRoofAt = async () => null;', context);
  return { run: code => vm.runInContext(code, context), calls, element };
}
function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return { get length() { return data.size; }, key: i => [...data.keys()][i] ?? null,
    getItem: k => data.has(k) ? data.get(k) : null, setItem: (k, v) => data.set(k, String(v)),
    removeItem: k => data.delete(k), data };
}
// A successful answer covering whatever range the harness was last asked for.
const okFor = h => () => {
  const q = new URL(h.calls[h.calls.length - 1]).searchParams;
  return { ok: true, json: async () => climate(q.get('start_date'), q.get('end_date')) };
};
const failing = (status, retryAfter) => () => ({ ok: false, status,
  headers: { get: name => name === 'Retry-After' && retryAfter ? String(retryAfter) : null } });

test('a saved answer serves later requests and places are keyed by 0.01 degree', async () => {
  const storage = memoryStorage();
  const responses = [];
  const h = cacheHarness({ storage, responses });
  responses.push(okFor(h));
  const first = await h.run('fetchClimate(47.2184, -1.5536)');
  assert.ok(first.years.length >= 9);
  assert.match(h.calls[0], /latitude=47\.22&longitude=-1\.55&/);
  await h.run('fetchClimate(47.2184, -1.5536)');
  await h.run('fetchClimate(47.2199, -1.5501)');          // same 0.01 degree
  assert.equal(h.calls.length, 1);
  assert.equal(storage.data.size, 1);
});

test('identical requests in flight share one fetch', async () => {
  const responses = [];
  const h = cacheHarness({ storage: memoryStorage(), responses });
  responses.push(okFor(h));
  const [a, b] = await Promise.all([h.run('fetchClimate(10, 20)'), h.run('fetchClimate(10.001, 20.002)')]);
  assert.equal(h.calls.length, 1);
  assert.equal(a, b);
});

test('old-range or corrupted entries are refetched; fallbacks must be under 7 days old', async () => {
  const key = 'rainwater:v1:climate:10.00,20.00';
  const storage = memoryStorage({ [key]: '{not json' });
  const responses = [];
  const h = cacheHarness({ storage, responses });
  assert.equal(h.run('savedClimate(10, 20)'), null);
  responses.push(okFor(h));
  await h.run('fetchClimate(10, 20)');
  assert.ok(h.run('savedClimate(10, 20)'));
  const entry = JSON.parse(storage.getItem(key));
  storage.setItem(key, JSON.stringify({ ...entry, end: '2000-01-01' }));
  responses.push(okFor(h));
  await h.run('fetchClimate(10, 20)');
  assert.equal(h.calls.length, 2);
  storage.setItem(key, JSON.stringify({ ...entry, savedAt: Date.now() - 8 * 86400e3 }));
  assert.equal(h.run('savedClimate(10, 20)'), null);
});

test('at most 8 places are kept, oldest first', async () => {
  const storage = memoryStorage();
  const responses = [];
  const h = cacheHarness({ storage, responses });
  for (let i = 0; i < 10; i++) {
    responses.push(okFor(h));
    await h.run(`fetchClimate(${i}, 5)`);
    const k = `rainwater:v1:climate:${i}.00,5.00`;
    storage.setItem(k, JSON.stringify({ ...JSON.parse(storage.getItem(k)), savedAt: 1000 + i }));
  }
  assert.equal(storage.data.size, 8);
  assert.ok(!storage.data.has('rainwater:v1:climate:0.00,5.00'));
  assert.ok(storage.data.has('rainwater:v1:climate:9.00,5.00'));
});

test('missing or throwing storage never breaks fetching', async () => {
  const broken = { get length() { throw new Error('denied'); }, getItem() { throw new Error('denied'); },
    setItem() { throw new Error('full'); }, removeItem() {}, key() { return null; } };
  for (const storage of [undefined, broken]) {
    const responses = [];
    const h = cacheHarness({ storage, responses });
    responses.push(okFor(h));
    assert.ok((await h.run('fetchClimate(10, 20)')).years.length >= 1);
    assert.equal(h.run('savedClimate(10, 20)'), null);
  }
});

test('a failed request falls back to a saved answer, else says what happened', async () => {
  const storage = memoryStorage();
  const responses = [];
  const h = cacheHarness({ storage, responses });
  const text = id => h.element(id);
  const loc = `({name:'A', lat:10, lon:20})`;
  responses.push(failing(429, 1800));
  await h.run(`applyLocation(${loc})`);
  assert.match(text('climateStatusText').textContent, /hourly limit/);
  assert.match(text('climateStatusText').textContent, /in about 30 minutes/);
  assert.equal(text('retryClimate').hidden, false);
  assert.equal(h.run('state.climate'), null);

  responses.push(failing(429, 0));
  await h.run(`applyLocation(${loc})`);
  assert.match(text('climateStatusText').textContent, /within the hour/);

  responses.push(okFor(h));
  await h.run(`applyLocation(${loc})`);
  assert.equal(text('climateStatus').hidden, true);
  const key = 'rainwater:v1:climate:10.00,20.00';
  storage.setItem(key, JSON.stringify({ ...JSON.parse(storage.getItem(key)), end: '2000-01-01' }));
  responses.push(failing(429, 60));
  await h.run(`applyLocation(${loc})`);
  assert.ok(h.run('state.climate'));
  assert.match(text('climateStatusText').textContent, /^Showing saved climate data from/);
  assert.equal(text('retryClimate').hidden, false);

  responses.push(failing(500));
  await h.run(`applyLocation({name:'B', lat:-30, lon:20})`);
  assert.match(text('climateStatusText').textContent, /could not be loaded/);
});
