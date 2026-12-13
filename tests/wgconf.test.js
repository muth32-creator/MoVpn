// Run: node ui/tests/wgconf.test.js
const assert = require('assert');
const W = require('../ui/www/js/wgconf.js');

// A config exactly as orbit-server.sh prints it (throwaway test keys).
const phone = "# orbit: name=Mumbai; cc=IN; role=full; dev=phone; alt=443; loc=19.07,72.88\n[Interface]\nPrivateKey = sH6QTItwU72AtYOUUPRQ/eZGRxk92hu87MAjwhEwGX4=\nAddress = 10.77.0.2/32\nDNS = 1.1.1.1, 1.0.0.1\n\n[Peer]\nPublicKey = /ESLvh+idas9uFLsRy0g0uoyXb3h14DwCWjWAA1Ip3w=\nPresharedKey = vqIkOMzrZhVfH6g3d+G2J8ITzyA4KEvBaQjfzTg9MJ4=\nEndpoint = 203.0.113.55:51820\nAllowedIPs = 0.0.0.0/0, ::/0\n";

// 1. Server-generated config parses, metadata is read
const p = W.parse(phone);
assert.strictEqual(p.meta.name, 'Mumbai');
assert.strictEqual(p.meta.cc, 'IN');
assert.strictEqual(p.meta.role, 'full');
assert.strictEqual(p.meta.alt, 443);
assert.deepStrictEqual(p.meta.loc, [19.07, 72.88]);
assert.strictEqual(p.endpoint.host, '203.0.113.55');
assert.strictEqual(p.endpoint.port, 51820);
assert.strictEqual(p.role, 'full');
assert.ok(p.fullTunnel);

// 2. build() applies overrides and keeps everything else
const built = W.build(phone, { dns: '9.9.9.9', mtu: 1280, port: 443 });
assert.ok(/^DNS = 9\.9\.9\.9$/m.test(built));
assert.ok(/^MTU = 1280$/m.test(built));
assert.ok(/^Endpoint = 203\.0\.113\.55:443$/m.test(built));
assert.ok(!/orbit:/.test(built), 'metadata comment is dropped from the connect config');
const again = W.parse(built);
assert.strictEqual(again.endpoint.port, 443);
assert.strictEqual(again.sections[0].entries.find(e => e.key === 'PrivateKey').value, p.sections[0].entries.find(e => e.key === 'PrivateKey').value);

// 3. Home-only routing override
const home = W.build(phone, { allowed: '10.77.0.0/24' });
assert.ok(/^AllowedIPs = 10\.77\.0\.0\/24$/m.test(home));
assert.strictEqual(W.subnetOf(p), '10.77.0.0/24');

// 4. Foreign config (no metadata, IPv6 endpoint, CRLF, trailing comments)
const foreign = '[Interface]\r\nPrivateKey = MJrojMz0Rfo2MKg33J4+Z4M7Fm2YU7vXfS50k1qToEQ= # my key\r\nAddress = 10.2.0.2/32\r\n\r\n[Peer]\r\nPublicKey = o9j/yYm3jKZXWGl/GzCPcVckKciIcw7g+ZE601engTA=\r\nEndpoint = [2001:db8::5]:51820\r\nAllowedIPs = 10.2.0.0/24\r\n';
const f = W.parse(foreign);
assert.strictEqual(f.endpoint.host, '2001:db8::5');
assert.strictEqual(f.role, 'split');
assert.ok(/Endpoint = \[2001:db8::5\]:443/.test(W.build(foreign, { port: 443 })));
assert.ok(!/DNS/.test(W.build(foreign, { dns: '1.1.1.1' })), 'DNS is only forced on full-tunnel configs');

// 5. Metadata with several home PCs
const m = W.parseMeta('name=X; home=a@10.0.0.2; home=b-pc@10.0.0.3; loc=bad');
assert.deepStrictEqual(m.homes, [{ name: 'a', ip: '10.0.0.2' }, { name: 'b-pc', ip: '10.0.0.3' }]);
assert.strictEqual(m.loc, undefined);

// 6. Clear errors for broken input
const errs = [
  ['', /empty/],
  ['hello world', /does not look like/],
  ['[Interface]\nPrivateKey = abc\nAddress = 1.2.3.4/32\n[Peer]\nPublicKey = o9j/yYm3jKZXWGl/GzCPcVckKciIcw7g+ZE601engTA=\nEndpoint = 1.2.3.4:5', /PrivateKey/],
  [phone.replace(/^Endpoint.*$/m, ''), /Endpoint/],
  [phone.replace(/\[Peer\][\s\S]*/, ''), /\[Peer\]/],
];
for (const [text, re] of errs) assert.throws(() => W.parse(text), re);

console.log('wgconf: all tests passed');
