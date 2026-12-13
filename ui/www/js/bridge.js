/* Orbit VPN - one small API for the phone app, the Windows app and a browser demo.
 *
 * Android:  window.OrbitAndroid.call(method, argsJson, id)  -> window.__orbitNative.resolve(id, json, error)
 * Windows:  window.pywebview.api[method](...args)            -> Promise
 * Browser:  a built-in demo, so the interface can be tried without any VPN.
 */
(function (root) {
  'use strict';

  const host = new URLSearchParams(location.search).get('host') ||
    (root.OrbitAndroid ? 'android' : 'demo');

  let seq = 0;
  const pending = new Map();

  root.__orbitNative = {
    resolve(id, json, error) {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (error) p.reject(new Error(error));
      else {
        try { p.resolve(json == null || json === '' ? null : JSON.parse(json)); }
        catch (e) { p.reject(e); }
      }
    }
  };

  const ready = new Promise(resolve => {
    if (host !== 'windows') return resolve();
    if (root.pywebview && root.pywebview.api && Object.keys(root.pywebview.api).length) return resolve();
    root.addEventListener('pywebviewready', () => resolve(), { once: true });
  });

  async function call(method, ...args) {
    await ready;
    if (host === 'android') {
      return new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        root.OrbitAndroid.call(method, JSON.stringify(args), id);
      });
    }
    if (host === 'windows') {
      const fn = root.pywebview.api[method];
      if (typeof fn !== 'function') throw new Error('This version of the app cannot do "' + method + '".');
      const result = await fn(...args);
      if (result && typeof result === 'object' && result.error) throw new Error(result.error);
      return result;
    }
    const fn = Demo[method];
    if (!fn) throw new Error('Not available in the demo.');
    return fn(...args);
  }

  // ------------------------------------------------------------------ demo --
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const demoKey = (seed) => {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let s = '';
    for (let i = 0; i < 42; i++) s += chars[(seed * 31 + i * 17) % 64];
    return s + 'A=';
  };
  const demoConf = (n, name, cc, ip, loc, extra) =>
    `# orbit: name=${name}; cc=${cc}; role=full; dev=phone; alt=443; loc=${loc}${extra || ''}\n` +
    `[Interface]\nPrivateKey = ${demoKey(n)}\nAddress = 10.77.0.2/32\nDNS = 1.1.1.1, 1.0.0.1\n\n` +
    `[Peer]\nPublicKey = ${demoKey(n + 7)}\nEndpoint = ${ip}:51820\nAllowedIPs = 0.0.0.0/0, ::/0\n`;

  const demoStore = {};
  const demo = { state: 'down', rx: 0, tx: 0, since: 0, server: null, home: false };
  const demoPing = { '198.51.100.10': 21, '198.51.100.20': 58, '198.51.100.30': 141, '198.51.100.40': 236 };
  const demoPlace = {
    '198.51.100.10': ['IN', 'Mumbai', '19.08,72.88'], '198.51.100.20': ['SG', 'Singapore', '1.35,103.82'],
    '198.51.100.30': ['DE', 'Frankfurt', '50.11,8.68'], '198.51.100.40': ['US', 'Ashburn', '39.04,-77.49']
  };

  const Demo = {
    platform: () => ({ os: 'demo', appVersion: '1.0.0', features: { scan: false, file: false, homeAccess: true, vpnSettings: false } }),
    load: (key) => {
      if (key in demoStore) return demoStore[key];
      if (key === 'servers') {
        return JSON.stringify([
          ['Mumbai', 'IN', '198.51.100.10', '19.08,72.88', '; home=home-pc@10.77.0.4'],
          ['Singapore', 'SG', '198.51.100.20', '1.35,103.82', ''],
          ['Frankfurt', 'DE', '198.51.100.30', '50.11,8.68', ''],
          ['Ashburn', 'US', '198.51.100.40', '39.04,-77.49', '']
        ].map((s, i) => ({ id: 'demo' + i, config: demoConf(i + 1, s[0], s[1], s[2], s[3], s[4]), addedAt: Date.now() - i })));
      }
      return null;
    },
    save: (key, value) => { demoStore[key] = value; return true; },
    connect: async (config) => {
      const ep = (config.match(/Endpoint\s*=\s*([^:\s]+)/) || [])[1];
      await wait(1100);
      Object.assign(demo, { state: 'up', since: Date.now(), server: ep, rx: 0, tx: 0 });
      return { ok: true };
    },
    disconnect: async () => { await wait(300); demo.state = 'down'; demo.server = null; return { ok: true }; },
    status: () => {
      if (demo.state === 'up') {
        const t = Date.now() / 1000;
        demo.rx += Math.max(0, 2.6e6 + 2.2e6 * Math.sin(t / 3) + Math.random() * 1.4e6);
        demo.tx += Math.max(0, 3.1e5 + 2.4e5 * Math.sin(t / 5) + Math.random() * 1.6e5);
      }
      return { state: demo.state, rx: Math.round(demo.rx), tx: Math.round(demo.tx) };
    },
    ping: async (host) => { await wait(150 + Math.random() * 300); const b = demoPing[host]; return { ms: b ? Math.round(b + Math.random() * 6) : null }; },
    tcpCheck: async () => { await wait(400); return { reachable: demo.state === 'up' }; },
    ipinfo: async () => {
      await wait(250);
      if (demo.state === 'up' && demoPlace[demo.server]) {
        const p = demoPlace[demo.server];
        return { ip: '140.238.' + (10 + p[1].length) + '.77', country: p[0], city: p[1], loc: p[2] };
      }
      return { ip: '49.37.152.18', country: 'IN', city: 'Bengaluru', loc: '12.97,77.59' };
    },
    speedtest: async () => { await wait(2500); return { down: demo.state === 'up' ? 84.2 : 96.5, up: demo.state === 'up' ? 31.7 : 38.1, ping: demo.state === 'up' ? 24 : 9 }; },
    pickFile: async () => ({ cancelled: true }),
    scanQr: async () => ({ cancelled: true }),
    openUrl: (url) => { root.open(url, '_blank'); return true; },
    copy: async (text) => { try { await navigator.clipboard.writeText(text); } catch (e) { /* demo only */ } return true; },
    homeAccess: async (config) => { await wait(700); demo.home = !!config; return { on: demo.home }; },
    homeStatus: () => ({ on: demo.home }),
    vpnSettings: () => true
  };

  root.Native = { host, call, ready };
})(window);
