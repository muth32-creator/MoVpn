/* Orbit VPN - read, check and adjust WireGuard config files.
 * Works in the browser (window.WGConf) and in Node (for tests). */
(function (root) {
  'use strict';

  // A WireGuard key is 32 bytes in base64: 43 characters + "=".
  const KEY_RE = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$/;

  function fail(message) {
    const e = new Error(message);
    e.userMessage = message;
    throw e;
  }

  /** "name=Mumbai; cc=IN; role=full; home=pc@10.77.0.4; loc=19.07,72.88" -> object */
  function parseMeta(text) {
    const meta = { homes: [] };
    for (const part of text.split(';')) {
      const i = part.indexOf('=');
      if (i < 1) continue;
      const key = part.slice(0, i).trim().toLowerCase();
      const value = part.slice(i + 1).trim();
      if (!value) continue;
      if (key === 'home') {
        const at = value.lastIndexOf('@');
        if (at > 0) meta.homes.push({ name: value.slice(0, at), ip: value.slice(at + 1) });
      } else if (key === 'loc') {
        const ll = value.split(',').map(Number);
        if (ll.length === 2 && ll.every(isFinite)) meta.loc = ll;
      } else if (key === 'alt') {
        const port = parseInt(value, 10);
        if (port > 0 && port < 65536) meta.alt = port;
      } else {
        meta[key] = value;
      }
    }
    return meta;
  }

  /** "1.2.3.4:51820" | "[2001:db8::1]:51820" | "vpn.example.com:51820" -> {host, port} */
  function splitEndpoint(value) {
    const v = (value || '').trim();
    let m = v.match(/^\[([0-9A-Fa-f:.]+)\]:(\d{1,5})$/);
    if (!m) m = v.match(/^([^\s:[\]]+):(\d{1,5})$/);
    if (!m) return null;
    const port = parseInt(m[2], 10);
    if (port < 1 || port > 65535) return null;
    return { host: m[1], port };
  }

  function joinEndpoint(host, port) {
    return (host.includes(':') ? '[' + host + ']' : host) + ':' + port;
  }

  /** Parse a config. Throws an Error with a plain-language message if it is not usable. */
  function parse(text) {
    if (typeof text !== 'string' || !text.trim()) fail('The config is empty.');
    const lines = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
    const meta = { homes: [] };
    const sections = [];
    let current = null;

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith('#')) {
        const m = line.match(/^#\s*orbit:\s*(.*)$/i);
        if (m) {
          const found = parseMeta(m[1]);
          meta.homes = meta.homes.concat(found.homes);
          delete found.homes;
          Object.assign(meta, found);
        }
        continue;
      }
      const section = line.match(/^\[\s*([A-Za-z]+)\s*\]$/);
      if (section) {
        current = { name: section[1].toLowerCase(), entries: [] };
        sections.push(current);
        continue;
      }
      const kv = line.match(/^([A-Za-z]+)\s*=\s*([^#]*?)\s*(#.*)?$/);
      if (!kv || !current) fail('This does not look like a WireGuard config. Check that you copied all of it.');
      current.entries.push({ key: kv[1], value: kv[2] });
    }

    const iface = sections.find(s => s.name === 'interface');
    const peers = sections.filter(s => s.name === 'peer');
    if (!iface) fail('The config has no [Interface] part. Copy the whole config, from the first line to the last.');
    if (peers.length === 0) fail('The config has no [Peer] part. Copy the whole config, from the first line to the last.');

    const get = (s, k) => {
      const e = s.entries.find(x => x.key.toLowerCase() === k);
      return e ? e.value : '';
    };
    if (!KEY_RE.test(get(iface, 'privatekey'))) fail('The PrivateKey in this config is missing or damaged.');
    if (!get(iface, 'address')) fail('The config has no Address line.');
    const peer = peers[0];
    if (!KEY_RE.test(get(peer, 'publickey'))) fail('The server PublicKey in this config is missing or damaged.');
    const endpoint = splitEndpoint(get(peer, 'endpoint'));
    if (!endpoint) fail('The config has no valid Endpoint (server address and port).');

    const allowed = get(peer, 'allowedips').split(',').map(s => s.trim()).filter(Boolean);
    const fullTunnel = allowed.includes('0.0.0.0/0');
    const role = meta.role === 'home' ? 'home' : (fullTunnel ? 'full' : 'split');

    return {
      meta, sections, endpoint, allowed, role, fullTunnel,
      privateKey: get(iface, 'privatekey'),
      publicKey: get(peer, 'publickey'),
      address: get(iface, 'address'),
      dns: get(iface, 'dns'),
      mtu: parseInt(get(iface, 'mtu'), 10) || null
    };
  }

  function setEntry(section, key, value) {
    const e = section.entries.find(x => x.key.toLowerCase() === key.toLowerCase());
    if (value === null || value === undefined || value === '') {
      if (e) section.entries.splice(section.entries.indexOf(e), 1);
    } else if (e) {
      e.value = String(value);
    } else {
      section.entries.push({ key, value: String(value) });
    }
  }

  function serialize(sections) {
    const keyName = { privatekey: 'PrivateKey', publickey: 'PublicKey', presharedkey: 'PresharedKey', allowedips: 'AllowedIPs',
      listenport: 'ListenPort', persistentkeepalive: 'PersistentKeepalive', dns: 'DNS', mtu: 'MTU',
      address: 'Address', endpoint: 'Endpoint', excludedapplications: 'ExcludedApplications',
      includedapplications: 'IncludedApplications' };
    return sections.map(s => {
      const head = s.name === 'interface' ? '[Interface]' : s.name === 'peer' ? '[Peer]' : '[' + s.name + ']';
      return [head].concat(s.entries.map(e => (keyName[e.key.toLowerCase()] || e.key) + ' = ' + e.value)).join('\n');
    }).join('\n\n') + '\n';
  }

  /**
   * Build the config that is actually used to connect, with the app's settings applied.
   * opts.dns      - "1.1.1.1, 1.0.0.1" to replace DNS (only on full-tunnel configs), falsy = keep
   * opts.mtu      - number to set MTU, falsy = keep
   * opts.port     - number to replace the endpoint port (e.g. 443 for strict Wi-Fi), falsy = keep
   * opts.allowed  - string to replace AllowedIPs, falsy = keep
   */
  function build(text, opts) {
    opts = opts || {};
    const parsed = parse(text);
    const sections = parsed.sections.map(s => ({ name: s.name, entries: s.entries.map(e => ({ key: e.key, value: e.value })) }));
    const iface = sections.find(s => s.name === 'interface');
    const peer = sections.find(s => s.name === 'peer');
    if (opts.dns && parsed.fullTunnel) setEntry(iface, 'DNS', opts.dns);
    if (opts.mtu) setEntry(iface, 'MTU', opts.mtu);
    if (opts.port) setEntry(peer, 'Endpoint', joinEndpoint(parsed.endpoint.host, opts.port));
    if (opts.allowed) setEntry(peer, 'AllowedIPs', opts.allowed);
    return serialize(sections);
  }

  /** The VPN subnet this config belongs to (from metadata or the Address line). */
  function subnetOf(parsed) {
    if (parsed.meta.subnet) return parsed.meta.subnet;
    const m = (parsed.address || '').match(/(\d+\.\d+\.\d+)\.\d+/);
    return m ? m[1] + '.0/24' : null;
  }

  const api = { parse, build, parseMeta, splitEndpoint, joinEndpoint, subnetOf, KEY_RE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.WGConf = api;
})(typeof window !== 'undefined' ? window : globalThis);
