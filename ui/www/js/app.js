/* Orbit VPN - the app itself. Shared by the Android app, the Windows app and the browser demo. */
(function () {
  'use strict';

  const $ = (sel, el) => (el || document).querySelector(sel);
  const $$ = (sel, el) => Array.from((el || document).querySelectorAll(sel));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const DNS = {
    cloudflare: '1.1.1.1, 1.0.0.1',
    google: '8.8.8.8, 8.8.4.4',
    quad9: '9.9.9.9, 149.112.112.112',
    adguard: '94.140.14.14, 94.140.15.15'
  };
  const DEFAULTS = { theme: 'system', dns: 'server', mtu: 'auto', strict: false, autoConnect: false, selected: null };
  const HISTORY = 60;          // seconds of speed history in the sparklines
  const NO_REPLY_AFTER = 9000; // ms without any answer from the server before we warn

  const S = {
    platform: { os: Native.host, features: {} },
    servers: [],
    settings: Object.assign({}, DEFAULTS),
    homeConfig: null,
    homeOn: false,
    conn: { state: 'down', serverId: null, since: 0, error: '', noReply: false },
    counters: null,
    totals: { rx: 0, tx: 0 },
    rate: { down: 0, up: 0 },
    hist: { down: [], up: [] },
    me: null,
    vpnIp: null,
    speed: null,
    homeChecks: {},
    token: 0,
    lastPing: 0,
    sheet: null,
    editing: null,
    pendingAdd: null
  };

  // ------------------------------------------------------------- helpers --
  const newId = () => 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  function fmtRate(bps) {
    const m = (bps || 0) / 1e6;
    if (m < 0.1) return Math.round((bps || 0) / 1e3) + ' kb/s';
    if (m < 10) return m.toFixed(1) + ' Mb/s';
    return Math.round(m) + ' Mb/s';
  }
  function fmtBytes(n) {
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    n = n || 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i ? n.toFixed(n < 10 ? 1 : 0) : n) + ' ' + u[i];
  }
  function fmtClock(ms) {
    const t = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    const pad = (x) => String(x).padStart(2, '0');
    return h ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
  }
  function fmtKm(km) {
    if (km < 60) return 'nearby';
    return Math.round(km).toLocaleString('en-US') + ' km away';
  }
  function place(info) {
    if (!info) return '';
    const country = info.cc ? Geo.countryName(info.cc) : '';
    return [info.city, country].filter(Boolean).join(', ');
  }
  function friendly(err) {
    const msg = (err && (err.userMessage || err.message)) || String(err);
    if (/permission|denied|consent/i.test(msg)) return 'VPN permission was not given. Tap Connect and choose OK.';
    if (/wireguard.*(not found|missing|install)/i.test(msg)) return msg;
    return msg;
  }

  let toastTimer = 0;
  function toast(text) {
    const el = $('#toast');
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3400);
  }

  async function loadJSON(key, fallback) {
    try {
      const v = await Native.call('load', key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) { return fallback; }
  }
  function saveJSON(key, value) {
    return Native.call('save', key, JSON.stringify(value)).catch(() => toast('Could not save. Your last change may be lost.'));
  }
  const saveSettings = () => saveJSON('settings', S.settings);
  const saveServers = () => saveJSON('servers', S.servers.map((s) => ({ id: s.id, config: s.config, name: s.userName, cc: s.userCc, addedAt: s.addedAt })));

  // ------------------------------------------------------------- servers --
  function hydrate(raw) {
    const p = WGConf.parse(raw.config);
    const cc = String(raw.cc || p.meta.cc || '').toUpperCase();
    return {
      id: raw.id || newId(),
      config: raw.config,
      addedAt: raw.addedAt || Date.now(),
      userName: raw.name || null,
      userCc: raw.cc || null,
      name: raw.name || p.meta.name || p.endpoint.host,
      cc: /^[A-Z]{2}$/.test(cc) ? cc : '',
      role: p.role,
      device: p.meta.dev || '',
      alt: p.meta.alt || null,
      loc: p.meta.loc || null,
      homes: p.meta.homes || [],
      host: p.endpoint.host,
      port: p.endpoint.port,
      subnet: WGConf.subnetOf(p),
      address: (p.address.split(',')[0] || '').trim().replace(/\/\d+$/, ''),
      privateKey: p.privateKey,
      publicKey: p.publicKey,
      ping: undefined
    };
  }

  const selected = () => S.servers.find((s) => s.id === S.settings.selected) || S.servers[0] || null;
  const active = () => S.servers.find((s) => s.id === S.conn.serverId) || null;
  const shown = () => (S.conn.state === 'up' || S.conn.state === 'connecting' ? active() : null) || selected();

  function center() {
    if (S.me && S.me.loc) return S.me.loc;
    const sel = selected();
    return (sel && Geo.locate(sel)) || [20.6, 78.9];
  }
  function distanceTo(s) {
    const p = Geo.locate(s);
    return p ? Geo.distanceKm(center(), p) : null;
  }

  function buildConfig(server) {
    const o = {};
    if (S.settings.dns !== 'server' && DNS[S.settings.dns]) o.dns = DNS[S.settings.dns];
    if (S.settings.mtu !== 'auto') o.mtu = parseInt(S.settings.mtu, 10);
    if (S.settings.strict && server.alt) o.port = server.alt;
    return WGConf.build(server.config, o);
  }

  // ----------------------------------------------------------- rendering --
  function renderAll() {
    renderStatus();
    renderChart();
    renderReadouts();
    renderLists();
    renderHome();
    renderSpeed();
  }

  function renderStatus() {
    const st = S.conn.state;
    const srv = shown();
    const status = $('.status');
    status.dataset.state = st;
    let title;
    let facts = [];
    if (!S.servers.length) {
      title = 'Add your first server';
      facts = [['Step 1', 'Run orbit-server.sh on a cloud server'], ['Step 2', 'Add its config here']];
    } else if (st === 'up') {
      title = 'Protected via ' + srv.name;
      facts = [['Connected for', fmtClock(Date.now() - S.conn.since)], ['New IP', S.vpnIp ? S.vpnIp.ip : 'Checking'], ['Data used', fmtBytes(S.totals.rx + S.totals.tx)]];
    } else if (st === 'connecting') {
      title = 'Connecting to ' + srv.name;
      facts = [['Server', srv.host], ['Port', String(S.settings.strict && srv.alt ? srv.alt : srv.port)]];
    } else if (st === 'error') {
      title = 'Couldn’t connect to ' + (srv ? srv.name : 'the server');
      facts = [['Your IP', S.me ? S.me.ip : 'Checking'], ['Location', S.me ? place(S.me) : 'Checking']];
    } else {
      title = 'Not connected';
      facts = [['Your IP', S.me ? S.me.ip : 'Checking'], ['Location', S.me ? place(S.me) || 'Unknown' : 'Checking']];
    }
    $('#status-title').textContent = title;
    $('#facts').innerHTML = facts.map(([k, v]) => '<div><dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd></div>').join('');

    const btn = $('#btn-connect');
    btn.dataset.state = S.servers.length ? st : 'empty';
    const label = !S.servers.length ? 'Add server' : st === 'up' ? 'Disconnect' : st === 'connecting' ? 'Cancel' : 'Connect';
    $('#connect-label').textContent = label;
    btn.setAttribute('aria-label', S.servers.length && st !== 'up' && st !== 'connecting' ? 'Connect to ' + srv.name : label);
    renderNote();
  }

  function renderNote() {
    const note = $('#conn-note');
    const srv = shown();
    let text = '';
    let bad = false;
    if (S.conn.state === 'error') {
      text = S.conn.error;
      bad = true;
    } else if (S.conn.state === 'up' && S.conn.noReply && srv) {
      const port = S.settings.strict && srv.alt ? srv.alt : srv.port;
      text = srv.name + ' isn’t answering. Check that UDP ' + port + ' is open in the server’s cloud firewall' +
        (srv.alt && !S.settings.strict ? ', or turn on Strict Wi-Fi mode in Settings.' : '.');
    }
    note.hidden = !text;
    note.textContent = text;
    note.classList.toggle('bad', bad);
  }

  // The chart: you in the middle, every server at its real compass direction.
  // Distance from the centre grows with the square root of the real distance.
  const C = 180, R = 160, R0 = 62;
  const radiusFor = (km) => R0 + (R - R0) * Math.sqrt(Math.min(km, 20000) / 20000);
  const polar = (deg, r) => [C + r * Math.sin(deg * Math.PI / 180), C - r * Math.cos(deg * Math.PI / 180)];
  const f1 = (n) => n.toFixed(1);

  function renderChart() {
    const svg = $('#chart');
    const me = center();
    const cur = shown();
    let out = '<circle class="ring edge" cx="' + C + '" cy="' + C + '" r="' + R + '"/>';
    for (const km of [1000, 4000, 10000]) {
      const r = radiusFor(km);
      const [x, y] = polar(166, r);
      out += '<circle class="ring" cx="' + C + '" cy="' + C + '" r="' + f1(r) + '"/>' +
        '<text class="ring-label" x="' + f1(x + 4) + '" y="' + f1(y - 4) + '">' + km.toLocaleString('en-US') + ' km</text>';
    }
    for (let d = 0; d < 360; d += 30) {
      const [x1, y1] = polar(d, R);
      const [x2, y2] = polar(d, R + (d % 90 ? 4 : 8));
      out += '<line class="tick" x1="' + f1(x1) + '" y1="' + f1(y1) + '" x2="' + f1(x2) + '" y2="' + f1(y2) + '"/>';
    }
    out += '<text class="north" x="' + C + '" y="' + (C - R - 12) + '" text-anchor="middle">N</text>';

    // Place markers
    const items = [];
    for (const s of S.servers) {
      const p = Geo.locate(s);
      if (!p) continue;
      const km = Geo.distanceKm(me, p);
      const deg = Geo.bearingDeg(me, p);
      let r = km < 60 ? R0 + 9 : radiusFor(km);
      let [x, y] = polar(deg, r);
      // Two servers in the same place: nudge sideways so both stay clickable.
      let k = 0;
      while (items.some((o) => Math.hypot(o.x - x, o.y - y) < 12) && k++ < 6) { [x, y] = polar(deg + 7 * k, r); }
      items.push({ s, km, deg, x, y, r });
    }

    const routeTo = cur && items.find((i) => i.s.id === cur.id);
    if (routeTo) {
      const [x1, y1] = polar(routeTo.deg, R0 - 2);
      const end = Math.max(R0 - 1, routeTo.r - 9);
      const [x2, y2] = polar(routeTo.deg, end);
      const cls = S.conn.state === 'up' ? 'up' : S.conn.state === 'connecting' ? 'connecting' : 'idle';
      const coords = ' x1="' + f1(x1) + '" y1="' + f1(y1) + '" x2="' + f1(x2) + '" y2="' + f1(y2) + '"';
      if (cls === 'up') out += '<line class="route-base"' + coords + '/>';
      out += '<line class="route ' + cls + '"' + coords + '/>';
    }

    const boxes = [];
    for (const i of items) {
      const isSel = cur && i.s.id === cur.id;
      const w = i.s.name.length * 6.7 + 6;
      let right = i.x >= C;
      // Keep labels inside the chart: flip sides near the left/right edge.
      if (right && i.x + 10 + w > 2 * C + 6) right = false;
      if (!right && i.x - 10 - w < -6) right = true;
      let lx = i.x + (right ? 10 : -10);
      let ly = i.y + 4;
      let box = { x: right ? lx : lx - w, y: ly - 11, w, h: 14 };
      let tries = 0;
      while (boxes.some((b) => box.x < b.x + b.w && b.x < box.x + box.w && box.y < b.y + b.h && b.y < box.y + box.h) && tries++ < 5) {
        ly += 14; box = { x: box.x, y: ly - 11, w, h: 14 };
      }
      boxes.push(box);
      out += '<g class="marker' + (isSel ? ' sel' : '') + '" data-id="' + esc(i.s.id) + '">' +
        '<title>' + esc(i.s.name + ', ' + Geo.countryName(i.s.cc) + ', ' + fmtKm(i.km)) + '</title>' +
        '<circle class="hit" cx="' + f1(i.x) + '" cy="' + f1(i.y) + '" r="16"/>' +
        (isSel ? '<circle class="halo" cx="' + f1(i.x) + '" cy="' + f1(i.y) + '" r="10"/>' : '') +
        '<circle class="dot" cx="' + f1(i.x) + '" cy="' + f1(i.y) + '" r="5.5"/>' +
        '<text x="' + f1(lx) + '" y="' + f1(ly) + '" text-anchor="' + (right ? 'start' : 'end') + '">' + esc(i.s.name) + '</text></g>';
    }
    svg.innerHTML = out;
    setFlow();
  }

  function setFlow() {
    const mbps = (S.rate.down + S.rate.up) / 1e6;
    const secs = Math.max(0.35, 2.2 - Math.log10(mbps + 1) * 0.9);
    $('#chart').style.setProperty('--flow', secs.toFixed(2) + 's');
  }

  function renderReadouts() {
    $('#v-down').textContent = fmtRate(S.conn.state === 'up' ? S.rate.down : 0);
    $('#v-up').textContent = fmtRate(S.conn.state === 'up' ? S.rate.up : 0);
    spark($('#spark-down'), S.hist.down);
    spark($('#spark-up'), S.hist.up);
  }

  function sparkGeometry(svg, data) {
    const W = Math.max(60, Math.round(svg.getBoundingClientRect().width) || 160);
    const H = 36;
    const max = Math.max(2e5, ...data);
    const step = W / (HISTORY - 1);
    const offset = HISTORY - data.length;
    const pts = data.map((v, i) => [(offset + i) * step, H - 3 - (H - 8) * (v / max)]);
    return { W, H, pts, max };
  }

  function spark(svg, data) {
    const g = sparkGeometry(svg, data);
    svg.setAttribute('viewBox', '0 0 ' + g.W + ' ' + g.H);
    const base = '<line class="base" x1="0" y1="' + (g.H - 3) + '" x2="' + g.W + '" y2="' + (g.H - 3) + '"/>';
    if (g.pts.length < 2) { svg.innerHTML = base; return; }
    const d = 'M' + g.pts.map((p) => f1(p[0]) + ',' + f1(p[1])).join('L');
    const last = g.pts[g.pts.length - 1];
    svg.innerHTML = base + '<path class="area" d="' + d + 'L' + f1(last[0]) + ',' + g.H + 'L' + f1(g.pts[0][0]) + ',' + g.H + 'Z"/>' +
      '<path class="line" d="' + d + '"/>' +
      '<circle class="now" cx="' + f1(last[0]) + '" cy="' + f1(last[1]) + '" r="3.5"/>';
  }

  function sparkHover(tile, clientX) {
    const series = tile.dataset.series;
    const svg = $('.spark', tile);
    const tip = $('.spark-tip', tile);
    const data = S.hist[series];
    if (data.length < 2) return;
    const rect = svg.getBoundingClientRect();
    const g = sparkGeometry(svg, data);
    const x = clientX - rect.left;
    let idx = Math.round(x / (g.W / (HISTORY - 1))) - (HISTORY - data.length);
    idx = Math.max(0, Math.min(data.length - 1, idx));
    const p = g.pts[idx];
    spark(svg, data);
    svg.insertAdjacentHTML('beforeend', '<line class="cross" x1="' + f1(p[0]) + '" y1="0" x2="' + f1(p[0]) + '" y2="' + g.H + '"/>');
    const ago = data.length - 1 - idx;
    tip.textContent = fmtRate(data[idx]) + (ago ? ', ' + ago + ' s ago' : ', now');
    tip.style.left = (rect.left - tile.getBoundingClientRect().left + p[0]) + 'px';
    tip.hidden = false;
  }

  function flagImg(cc, cls) {
    const code = /^[A-Z]{2}$/.test(cc || '') ? cc.toLowerCase() : 'xx';
    return '<img class="flag' + (cls ? ' ' + cls : '') + '" src="flags/' + code + '.png" alt="" loading="lazy" onerror="this.src=\'flags/xx.png\'">';
  }

  function pingHtml(s) {
    if (s.ping === undefined) return '<span class="ping"></span>';
    if (s.ping === null) return '<span class="ping">No reply</span>';
    const cls = s.ping < 80 ? 'good' : s.ping < 180 ? 'ok' : 'slow';
    return '<span class="ping ' + cls + '">' + s.ping + ' ms</span>';
  }

  function countryLine(s) {
    const km = distanceTo(s);
    return (s.cc ? Geo.countryName(s.cc) : 'Country not set') + (km != null ? ', ' + fmtKm(km) : '');
  }

  function serverRow(s, curId) {
    return '<li class="srv" data-id="' + esc(s.id) + '" aria-current="' + (s.id === curId) + '">' +
      '<button class="srv-main" type="button" data-act="pick">' + flagImg(s.cc) +
      '<span class="srv-text"><span class="srv-name">' + esc(s.name) + '</span><span class="srv-country">' + esc(countryLine(s)) + '</span></span>' +
      pingHtml(s) + '</button>' +
      '<button class="icon-btn srv-more" type="button" data-act="edit" aria-label="Edit ' + esc(s.name) + '">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg></button></li>';
  }

  function sortedServers() {
    return S.servers.slice().sort((a, b) => {
      const pa = a.ping == null ? 1e9 : a.ping, pb = b.ping == null ? 1e9 : b.ping;
      if (pa !== pb) return pa - pb;
      return a.name.localeCompare(b.name);
    });
  }

  function renderLists() {
    const cur = shown();
    const curId = cur ? cur.id : null;
    const html = S.servers.length
      ? sortedServers().map((s) => serverRow(s, curId)).join('')
      : '<li class="empty">No servers yet. Run <code>sudo orbit show phone</code> on your server, then tap Add server.</li>';
    $('#list-inline').innerHTML = html;
    $('#list-sheet').innerHTML = html;

    const btn = $('#btn-current');
    if (!cur) {
      btn.innerHTML = flagImg('') + '<span class="srv-text"><span class="srv-name">No server yet</span><span class="srv-country">Tap to add one</span></span><span class="change">Add</span>';
    } else {
      btn.innerHTML = flagImg(cur.cc) +
        '<span class="srv-text"><span class="srv-name">' + esc(cur.name) + '</span><span class="srv-country">' + esc(countryLine(cur)) + '</span></span>' +
        '<span class="ping-and-change">' + pingHtml(cur) + ' <span class="change">Change</span></span>';
    }
    btn.setAttribute('aria-label', cur ? 'Server: ' + cur.name + '. Change server' : 'Add a server');
  }

  function renderHome() {
    const panel = $('#home-panel');
    const body = $('#home-body');
    if (S.platform.features.homeAccess && S.platform.os !== 'demo') {
      // Windows: this PC is the home PC.
      $('#home-title').textContent = 'Remote access';
      panel.hidden = false;
      if (!S.homeConfig) {
        body.innerHTML = '<p class="hint">Reach this PC from your phone, from anywhere. On your server run <code>sudo orbit add home-pc --home</code>, then add that config here.</p>' +
          '<button class="ghost-btn small" type="button" data-open="add">Add home config</button>';
        return;
      }
      let info = null;
      try { info = WGConf.parse(S.homeConfig); } catch (e) { /* shown below */ }
      const addr = info ? info.address.split(',')[0].trim().replace(/\/\d+$/, '') : '?';
      const via = info && info.meta.name ? info.meta.name : (info ? info.endpoint.host : '');
      body.innerHTML =
        '<label class="setting toggle"><span class="setting-name">Let my phone reach this PC<small>Keeps a small link to ' + esc(via) +
        ' open, even when this app is closed. Your normal internet is not changed.</small></span>' +
        '<input type="checkbox" id="home-toggle"' + (S.homeOn ? ' checked' : '') + '></label>' +
        '<p class="hint">Your phone reaches this PC at <strong>' + esc(addr) + '</strong> while it is connected to ' + esc(via) + '.</p>';
      return;
    }
    // Phone: show the home PCs listed in the server's config.
    $('#home-title').textContent = 'Home PC';
    const srv = shown();
    const homes = srv ? srv.homes : [];
    panel.hidden = homes.length === 0;
    if (!homes.length) return;
    const up = S.conn.state === 'up' && active() && active().id === srv.id;
    body.innerHTML = homes.map((h) => {
      const check = S.homeChecks[h.ip];
      let state = up ? 'Ready. Tap Check to test it.' : 'Connect to ' + srv.name + ' to reach it.';
      let cls = '';
      if (up && check === 'checking') state = 'Checking...';
      if (up && check === 'yes') { state = 'Reachable'; cls = 'good'; }
      if (up && check === 'no') { state = 'No answer. Is the PC on, with remote access turned on?'; cls = 'bad'; }
      return '<div class="home-row" data-ip="' + esc(h.ip) + '">' +
        '<span><span class="home-name">' + esc(h.name) + '</span> <span class="home-ip">' + esc(h.ip) + '</span></span>' +
        '<span class="home-actions"><button class="ghost-btn small" type="button" data-act="copy">Copy</button>' +
        (up ? '<button class="ghost-btn small" type="button" data-act="check">Check</button>' : '') + '</span>' +
        '<span class="home-state ' + cls + '">' + esc(state) + '</span></div>';
    }).join('');
  }

  function renderSpeed() {
    const r = S.speed;
    const el = $('#speed-result');
    if (!r) { el.textContent = 'Measures download, upload and ping with Cloudflare.'; return; }
    if (r.error) { el.textContent = r.error; return; }
    el.innerHTML = '<strong>' + Math.round(r.down) + ' Mb/s</strong> down, <strong>' + Math.round(r.up) + ' Mb/s</strong> up, <strong>' +
      Math.round(r.ping) + ' ms</strong> ping, ' + esc(r.via ? 'through ' + r.via : 'without VPN');
  }

  // ------------------------------------------------------------ actions --
  async function connect(server) {
    if (!server) return;
    const token = ++S.token;
    S.conn = { state: 'connecting', serverId: server.id, since: 0, error: '', noReply: false };
    S.settings.selected = server.id;
    saveSettings();
    S.vpnIp = null;
    S.counters = null;
    S.rate = { down: 0, up: 0 };
    S.hist = { down: [], up: [] };
    S.totals = { rx: 0, tx: 0 };
    S.homeChecks = {};
    renderAll();
    let config;
    try {
      config = buildConfig(server);
      await Native.call('connect', config, server.id, server.name);
    } catch (e) {
      if (token !== S.token) return;
      S.conn = { state: 'error', serverId: server.id, since: 0, error: friendly(e), noReply: false };
      renderAll();
      return;
    }
    if (token !== S.token) {
      // Cancelled while connecting: make sure the tunnel really is down.
      if (S.conn.state === 'down') Native.call('disconnect').catch(() => {});
      return;
    }
    S.conn.state = 'up';
    S.conn.since = Date.now();
    renderAll();
    watchReply(token);
    setTimeout(() => refreshVpnIp(token), 1500);
  }

  async function disconnect() {
    S.token++;
    S.conn = { state: 'down', serverId: null, since: 0, error: '', noReply: false };
    S.rate = { down: 0, up: 0 };
    S.vpnIp = null;
    renderAll();
    try { await Native.call('disconnect'); } catch (e) { toast('Could not stop the VPN: ' + e.message); }
    setTimeout(refreshMe, 600);
  }

  function watchReply(token) {
    const started = Date.now();
    const check = () => {
      if (token !== S.token || S.conn.state !== 'up') return;
      if (S.totals.rx > 0) {
        if (S.conn.noReply) { S.conn.noReply = false; renderNote(); }
        return;
      }
      if (Date.now() - started > NO_REPLY_AFTER && !S.conn.noReply) { S.conn.noReply = true; renderNote(); }
      setTimeout(check, 1000);
    };
    setTimeout(check, 1000);
  }

  async function refreshVpnIp(token) {
    if (token !== S.token || S.conn.state !== 'up') return;
    try {
      const r = await Native.call('ipinfo');
      if (token !== S.token) return;
      S.vpnIp = { ip: r.ip, cc: r.country, city: r.city };
    } catch (e) {
      S.vpnIp = { ip: 'Unknown' };
      setTimeout(() => refreshVpnIp(token), 5000);
    }
    renderStatus();
  }

  async function refreshMe() {
    if (S.conn.state === 'up' || S.conn.state === 'connecting') return;
    try {
      const r = await Native.call('ipinfo');
      if (S.conn.state === 'up' || S.conn.state === 'connecting') return;
      const ll = String(r.loc || '').split(',').map(Number);
      S.me = { ip: r.ip, cc: r.country, city: r.city, loc: ll.length === 2 && ll.every(isFinite) ? ll : null };
      saveJSON('me', S.me);
    } catch (e) {
      if (!S.me) S.me = { ip: 'Offline', city: '', cc: '' };
    }
    renderStatus();
    renderChart();
    renderLists();
  }

  async function pingAll(force) {
    if (S.conn.state === 'up' || S.conn.state === 'connecting' || !S.servers.length) return;
    if (!force && Date.now() - S.lastPing < 60000) return;
    S.lastPing = Date.now();
    const queue = S.servers.slice();
    const worker = async () => {
      while (queue.length) {
        const s = queue.shift();
        try {
          const r = await Native.call('ping', s.host);
          s.ping = r && typeof r.ms === 'number' ? Math.round(r.ms) : null;
        } catch (e) { s.ping = null; }
        renderLists();
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }

  async function tick() {
    if (document.hidden) return;
    let st;
    try { st = await Native.call('status'); } catch (e) { return; }
    if (!st) return;
    const now = Date.now();
    if (st.state === 'up') {
      if (S.conn.state === 'down' || S.conn.state === 'error') {
        // The VPN was already running (started earlier, or after a reboot): show it.
        const known = S.servers.find((s) => s.id === st.serverId);
        S.conn = { state: 'up', serverId: known ? known.id : (selected() && selected().id), since: st.since || now, error: '', noReply: false };
        S.token++;
        renderAll();
        refreshVpnIp(S.token);
      }
      if (S.conn.state === 'up') {
        if (S.counters && st.rx >= S.counters.rx && st.tx >= S.counters.tx) {
          const dt = (now - S.counters.t) / 1000;
          if (dt > 0.3) {
            S.rate.down = ((st.rx - S.counters.rx) * 8) / dt;
            S.rate.up = ((st.tx - S.counters.tx) * 8) / dt;
            S.hist.down.push(S.rate.down);
            S.hist.up.push(S.rate.up);
            if (S.hist.down.length > HISTORY) S.hist.down.shift();
            if (S.hist.up.length > HISTORY) S.hist.up.shift();
          }
        }
        S.counters = { rx: st.rx, tx: st.tx, t: now };
        S.totals = { rx: st.rx, tx: st.tx };
        renderReadouts();
        renderStatus();
        setFlow();
      }
    } else if (S.conn.state === 'up') {
      S.token++;
      S.conn = { state: 'down', serverId: null, since: 0, error: '', noReply: false };
      toast('The VPN was turned off outside the app.');
      renderAll();
      refreshMe();
    }
  }

  async function speedTest() {
    const btn = $('#btn-speed');
    btn.disabled = true;
    btn.textContent = 'Testing...';
    $('#speed-result').textContent = 'Sending test data for about 15 seconds.';
    const via = S.conn.state === 'up' && active() ? active().name : null;
    try {
      const r = await Native.call('speedtest');
      S.speed = { down: r.down, up: r.up, ping: r.ping, via };
    } catch (e) {
      S.speed = { error: 'The speed test did not finish: ' + e.message };
    }
    btn.disabled = false;
    btn.textContent = 'Test speed';
    renderSpeed();
  }

  async function checkHome(ip) {
    S.homeChecks[ip] = 'checking';
    renderHome();
    try {
      const r = await Native.call('tcpCheck', ip, [445, 3389, 22, 80, 5900, 8080, 8888]);
      S.homeChecks[ip] = r && r.reachable ? 'yes' : 'no';
    } catch (e) { S.homeChecks[ip] = 'no'; }
    renderHome();
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); }
    catch (e) { await Native.call('copy', text).catch(() => {}); }
    toast('Copied ' + text);
  }

  function pick(id) {
    const s = S.servers.find((x) => x.id === id);
    if (!s) return;
    closeSheets();
    if (S.conn.state === 'up' || S.conn.state === 'connecting') {
      if (s.id !== S.conn.serverId) connect(s);
      return;
    }
    S.settings.selected = s.id;
    saveSettings();
    renderAll();
  }

  // --------------------------------------------------------- add / edit --
  function fillCountries(select, cc) {
    const codes = Geo.countryCodes();
    select.innerHTML = '<option value="">Choose country</option>' +
      codes.map((c) => '<option value="' + c + '"' + (c === cc ? ' selected' : '') + '>' + esc(Geo.countryName(c)) + '</option>').join('');
  }

  function addStep(step) {
    $('#add-step-pick').hidden = step !== 'pick';
    $('#add-step-paste').hidden = step !== 'paste';
    $('#add-step-confirm').hidden = step !== 'confirm';
    if (step === 'paste') setTimeout(() => $('#paste-text').focus(), 50);
    if (step === 'confirm') setTimeout(() => $('#new-name').focus(), 50);
  }

  function addError(message) {
    if (!$('#add-step-paste').hidden) {
      const el = $('#paste-error');
      el.textContent = message;
      el.hidden = false;
    } else {
      toast(message);
    }
  }

  function receiveConfig(text) {
    let parsed;
    try { parsed = WGConf.parse(text); } catch (e) { addError(e.userMessage || e.message); return; }
    if (parsed.role === 'home') {
      if (S.platform.features.homeAccess && S.platform.os !== 'demo') {
        S.homeConfig = text;
        saveJSON('homeConfig', text);
        closeSheets();
        renderHome();
        toast('Home config added. Turn on "Let my phone reach this PC".');
      } else {
        addError('This config is for a home PC. Open it in Orbit VPN for Windows on that PC.');
      }
      return;
    }
    if (S.servers.some((s) => s.privateKey === parsed.privateKey && s.publicKey === parsed.publicKey)) {
      addError('This server is already in your list.');
      return;
    }
    S.pendingAdd = { text, parsed };
    $('#new-name').value = parsed.meta.name || parsed.endpoint.host;
    fillCountries($('#new-cc'), String(parsed.meta.cc || '').toUpperCase());
    $('#new-info').textContent = 'Address ' + WGConf.joinEndpoint(parsed.endpoint.host, parsed.endpoint.port) +
      (parsed.meta.dev ? ', made for "' + parsed.meta.dev + '"' : '') + (parsed.fullTunnel ? '. All your internet will go through it.' : '. Only some traffic goes through it.');
    addStep('confirm');
  }

  function saveNew() {
    const p = S.pendingAdd;
    if (!p) return;
    const name = $('#new-name').value.trim() || p.parsed.meta.name || p.parsed.endpoint.host;
    const cc = $('#new-cc').value;
    const s = hydrate({ id: newId(), config: p.text, name: name !== p.parsed.meta.name ? name : null, cc: cc && cc !== p.parsed.meta.cc ? cc : null, addedAt: Date.now() });
    if (!s.cc && cc) s.cc = cc;
    S.servers.push(s);
    if (!S.settings.selected || S.servers.length === 1) S.settings.selected = s.id;
    S.pendingAdd = null;
    saveServers();
    saveSettings();
    closeSheets();
    renderAll();
    toast('Added ' + s.name);
    S.lastPing = 0;
    pingAll(true);
  }

  function openEdit(id) {
    const s = S.servers.find((x) => x.id === id);
    if (!s) return;
    S.editing = s;
    $('#edit-name').value = s.name;
    fillCountries($('#edit-cc'), s.cc);
    const added = new Date(s.addedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    $('#edit-info').textContent = 'Address ' + WGConf.joinEndpoint(s.host, s.port) + (s.device ? '. Made for "' + s.device + '"' : '') +
      '. Your VPN address ' + (s.address || 'unknown') + '. Added ' + added + '.';
    const del = $('#edit-delete');
    del.textContent = 'Delete server';
    del.dataset.armed = '';
    openSheet('edit');
  }

  function saveEdit() {
    const s = S.editing;
    if (!s) return;
    const name = $('#edit-name').value.trim();
    const cc = $('#edit-cc').value;
    if (name) { s.name = name; s.userName = name; }
    if (cc) { s.cc = cc; s.userCc = cc; }
    saveServers();
    closeSheets();
    renderAll();
    toast('Saved');
  }

  async function deleteEdit() {
    const s = S.editing;
    const del = $('#edit-delete');
    if (!s) return;
    if (!del.dataset.armed) {
      del.dataset.armed = '1';
      del.textContent = 'Tap again to delete';
      setTimeout(() => { if (del.dataset.armed) { del.dataset.armed = ''; del.textContent = 'Delete server'; } }, 4000);
      return;
    }
    if (S.conn.serverId === s.id && S.conn.state !== 'down') await disconnect();
    S.servers = S.servers.filter((x) => x.id !== s.id);
    if (S.settings.selected === s.id) S.settings.selected = S.servers[0] ? S.servers[0].id : null;
    saveServers();
    saveSettings();
    closeSheets();
    renderAll();
    toast('Deleted ' + s.name);
  }

  // ------------------------------------------------------------- sheets --
  function openSheet(name) {
    closeSheets();
    const el = $('#sheet-' + name);
    if (!el) return;
    if (name === 'add') {
      S.pendingAdd = null;
      $('#paste-text').value = '';
      $('#paste-error').hidden = true;
      addStep('pick');
    }
    if (name === 'settings') syncSettingsForm();
    if (name === 'servers') pingAll(false);
    el.hidden = false;
    $('#scrim').hidden = false;
    S.sheet = name;
    const focusable = el.querySelector('button, input, select, textarea');
    if (focusable) focusable.focus({ preventScroll: true });
  }

  function closeSheets() {
    $$('.sheet').forEach((s) => { s.hidden = true; });
    $('#scrim').hidden = true;
    S.sheet = null;
  }

  // Android back button: close an open sheet first.
  window.orbitBack = () => {
    if (S.sheet) { closeSheets(); return true; }
    return false;
  };

  // ----------------------------------------------------------- settings --
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  function applyTheme() {
    const t = S.settings.theme;
    const dark = t === 'night' || (t === 'system' && (darkQuery.matches || !!S.platform.dark));
    document.documentElement.dataset.theme = dark ? 'night' : 'day';
    Native.call('theme', dark ? 'night' : 'day').catch(() => {});
  }

  function syncSettingsForm() {
    $$('#set-theme button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.value === S.settings.theme)));
    $('#set-dns').value = S.settings.dns;
    $('#set-mtu').value = String(S.settings.mtu);
    $('#set-strict').checked = !!S.settings.strict;
    $('#set-auto').checked = !!S.settings.autoConnect;
    $('#about').textContent = 'Orbit VPN ' + (S.platform.appVersion || '1.0.0') + ', built on WireGuard. ' +
      S.servers.length + (S.servers.length === 1 ? ' server.' : ' servers.');
  }

  function changeSetting(key, value, affectsTunnel) {
    S.settings[key] = value;
    saveSettings();
    if (key === 'theme') applyTheme();
    syncSettingsForm();
    if (affectsTunnel && S.conn.state === 'up' && active()) {
      toast('Reconnecting to use the new setting');
      connect(active());
    }
  }

  // ---------------------------------------------------------------- init --
  function bind() {
    $('#btn-connect').addEventListener('click', () => {
      if (!S.servers.length) return openSheet('add');
      if (S.conn.state === 'up' || S.conn.state === 'connecting') return disconnect();
      connect(selected());
    });
    $('#btn-settings').addEventListener('click', () => openSheet('settings'));
    $('#btn-current').addEventListener('click', () => openSheet(S.servers.length ? 'servers' : 'add'));
    $('#btn-speed').addEventListener('click', speedTest);
    $('#scrim').addEventListener('click', closeSheets);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.sheet) closeSheets(); });

    document.addEventListener('click', (e) => {
      const opener = e.target.closest('[data-open]');
      if (opener) { openSheet(opener.dataset.open); return; }
      if (e.target.closest('[data-close]')) { closeSheets(); return; }
      const act = e.target.closest('[data-act]');
      if (!act) return;
      const row = act.closest('.srv');
      if (row && act.dataset.act === 'pick') pick(row.dataset.id);
      if (row && act.dataset.act === 'edit') openEdit(row.dataset.id);
      const home = act.closest('.home-row');
      if (home && act.dataset.act === 'copy') copyText(home.dataset.ip);
      if (home && act.dataset.act === 'check') checkHome(home.dataset.ip);
    });

    $('#chart').addEventListener('click', (e) => {
      const m = e.target.closest('.marker');
      if (m) pick(m.dataset.id);
    });

    $$('.tile').forEach((tile) => {
      tile.addEventListener('pointermove', (e) => sparkHover(tile, e.clientX));
      tile.addEventListener('pointerleave', () => { $('.spark-tip', tile).hidden = true; spark($('.spark', tile), S.hist[tile.dataset.series]); });
    });

    $('#add-scan').addEventListener('click', async () => {
      try {
        const r = await Native.call('scanQr');
        if (r && r.text) receiveConfig(r.text);
      } catch (e) { toast('Could not scan: ' + e.message); }
    });
    $('#add-file').addEventListener('click', async () => {
      try {
        const r = await Native.call('pickFile');
        if (r && r.text) receiveConfig(r.text);
      } catch (e) { toast('Could not open the file: ' + e.message); }
    });
    $('#add-paste').addEventListener('click', () => addStep('paste'));
    $('#paste-continue').addEventListener('click', () => { $('#paste-error').hidden = true; receiveConfig($('#paste-text').value); });
    $('#new-save').addEventListener('click', saveNew);
    $('#edit-save').addEventListener('click', saveEdit);
    $('#edit-delete').addEventListener('click', deleteEdit);

    $$('#set-theme button').forEach((b) => b.addEventListener('click', () => changeSetting('theme', b.dataset.value, false)));
    $('#set-dns').addEventListener('change', (e) => changeSetting('dns', e.target.value, true));
    $('#set-mtu').addEventListener('change', (e) => changeSetting('mtu', e.target.value, true));
    $('#set-strict').addEventListener('change', (e) => changeSetting('strict', e.target.checked, true));
    $('#set-auto').addEventListener('change', (e) => changeSetting('autoConnect', e.target.checked, false));
    $('#set-killswitch').addEventListener('click', () => Native.call('vpnSettings').catch((e) => toast(e.message)));

    $('#home-body').addEventListener('change', async (e) => {
      if (e.target.id !== 'home-toggle') return;
      const on = e.target.checked;
      e.target.disabled = true;
      try {
        const r = await Native.call('homeAccess', on ? S.homeConfig : null);
        S.homeOn = !!(r && r.on);
        toast(S.homeOn ? 'Your phone can now reach this PC' : 'Remote access is off');
      } catch (err) {
        toast(err.message);
      }
      renderHome();
    });

    if (darkQuery.addEventListener) darkQuery.addEventListener('change', applyTheme);
    window.addEventListener('resize', () => renderReadouts());
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) { tick(); pingAll(false); }
    });
  }

  async function init() {
    bind();
    try { S.platform = Object.assign(S.platform, await Native.call('platform')); } catch (e) { /* keep defaults */ }
    S.platform.features = S.platform.features || {};
    document.body.dataset.os = S.platform.os;
    S.settings = Object.assign({}, DEFAULTS, await loadJSON('settings', {}));
    applyTheme();

    const raws = await loadJSON('servers', []);
    S.servers = (Array.isArray(raws) ? raws : []).map((r) => {
      try { return hydrate(r); } catch (e) { return null; }
    }).filter(Boolean);
    S.homeConfig = await loadJSON('homeConfig', null);
    S.me = await loadJSON('me', null);

    $('#add-scan').hidden = !S.platform.features.scan;
    $('#add-file').hidden = !S.platform.features.file;
    $('#set-killswitch-row').hidden = !S.platform.features.vpnSettings;

    renderAll();
    await tick();
    if (S.platform.features.homeAccess && S.platform.os !== 'demo') {
      try { S.homeOn = !!(await Native.call('homeStatus')).on; } catch (e) { /* ignore */ }
      renderHome();
    }
    if (S.conn.state !== 'up') {
      refreshMe();
      pingAll(true);
      if (S.settings.autoConnect && selected()) connect(selected());
    }
    setInterval(tick, 1000);
  }

  init();
})();
