"""Tests for the Windows app's logic, using a fake WireGuard (runs on any OS).
Run:  python windows/tests/test_orbit_vpn.py
"""
import json, os, socket, stat, sys, tempfile, textwrap, threading, time, urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

tmp = Path(tempfile.mkdtemp())
fake = tmp / "WireGuard"; fake.mkdir()
state = tmp / "state.json"
os.environ.update({"ORBIT_WIREGUARD_DIR": str(fake), "APPDATA": str(tmp / "appdata"), "ProgramData": str(tmp / "programdata"),
                   "FAKE_WG_STATE": str(state), "PATH": str(fake) + os.pathsep + os.environ["PATH"]})

PRELUDE = textwrap.dedent('''\
    #!%s
    import json, os, sys, time
    S = os.environ["FAKE_WG_STATE"]
    def load():
        try: return json.load(open(S))
        except Exception: return {}
    def save(d): json.dump(d, open(S, "w"))
    ''' % sys.executable)
scripts = {
    "wireguard.exe": PRELUDE + textwrap.dedent('''\
        d = load(); cmd, arg = sys.argv[1], sys.argv[2]
        if cmd == "/installtunnelservice":
            name = os.path.basename(arg)[:-5]
            if name in d: print("Tunnel already installed and running"); sys.exit(1)
            d[name] = {"since": time.time(), "conf": open(arg).read()}
        elif cmd == "/uninstalltunnelservice":
            d.pop(arg, None)
        save(d)
        '''),
    "wg.exe": PRELUDE + textwrap.dedent('''\
        d = load(); name = sys.argv[2]
        if name not in d: print("Unable to access interface: No such file or directory", file=sys.stderr); sys.exit(1)
        t = time.time() - d[name]["since"]
        print("privkey\\tpubkey\\t51820\\toff")
        print("peerpub\\t(none)\\t203.0.113.5:51820\\t0.0.0.0/0\\t%d\\t%d\\t%d\\toff" % (int(time.time()), int(t * 1e6), int(t * 2e5)))
        '''),
    "sc": PRELUDE + textwrap.dedent('''\
        d = load(); svc = sys.argv[2].split("$", 1)[1]
        sys.exit(0 if svc in d else 1060)
        '''),
}
for name, body in scripts.items():
    p = fake / name; p.write_text(body); p.chmod(p.stat().st_mode | stat.S_IEXEC)

import orbit_vpn as ov  # noqa: E402

api = ov.Api()
ok = lambda cond, msg: print(("PASS " if cond else "FAIL ") + msg) or (cond or sys.exit(1))

p = api.platform()
ok(p["os"] == "windows" and p["wireguard"] is True and p["features"]["homeAccess"], "platform() reports WireGuard + features")
ok(api.save("servers", '[{"id":"a"}]') is True and api.load("servers") == '[{"id":"a"}]', "save()/load() round trip")
ok(json.loads((tmp / "appdata" / "OrbitVPN" / "store.json").read_text())["servers"] == '[{"id":"a"}]', "store is written to disk")
ok(api.status()["state"] == "down", "status() is down before connecting")

conf1 = "[Interface]\nPrivateKey = x\n[Peer]\nEndpoint = 203.0.113.5:51820\n"
ok(api.connect(conf1, "srv1", "Mumbai") == {"ok": True}, "connect() starts the tunnel")
time.sleep(0.3)
st = api.status()
ok(st["state"] == "up" and st["serverId"] == "srv1" and st["rx"] > 0, "status() up with server id and counters: %s" % st)
cfg_file = tmp / "programdata" / "OrbitVPN" / "tunnels" / "OrbitVPN.conf"
ok(cfg_file.read_text() == conf1, "tunnel config written to ProgramData")

conf2 = conf1.replace("203.0.113.5", "198.51.100.7")
ok(api.connect(conf2, "srv2", "Singapore") == {"ok": True}, "connect() again switches servers (old tunnel removed first)")
ok(json.load(open(state))["OrbitVPN"]["conf"] == conf2 and api.status()["serverId"] == "srv2", "new server is active")

ok(api.homeAccess(conf1) == {"on": True} and api.homeStatus() == {"on": True}, "homeAccess() turns remote access on")
ok(api.status()["state"] == "up", "browsing tunnel unaffected by home tunnel")
ok(api.homeAccess(None) == {"on": False} and api.homeStatus() == {"on": False}, "homeAccess(None) turns it off")
ok(api.disconnect() == {"ok": True} and api.status()["state"] == "down", "disconnect() stops the tunnel")
ok(api.disconnect() == {"ok": True}, "disconnect() when already down is harmless")

srv = socket.socket(); srv.bind(("127.0.0.1", 0)); srv.listen(); port = srv.getsockname()[1]
ok(api.tcpCheck("127.0.0.1", [port])["reachable"] is True, "tcpCheck() finds an open port")
closed = socket.socket(); closed.bind(("127.0.0.1", 0)); cport = closed.getsockname()[1]; closed.close()
ok(api.tcpCheck("127.0.0.1", [cport])["reachable"] is True, "tcpCheck() counts 'connection refused' as reachable")
ok(api.openUrl("file:///etc/passwd").get("error"), "openUrl() refuses non-web links")

# Missing WireGuard gives a clear message
api2 = ov.Api(wireguard=ov.WireGuard(), store=ov.Store(tmp / "s2.json"))
api2._wg.wireguard = tmp / "nope.exe"
err = api2.connect(conf1, "x").get("error", "")
ok("WireGuard for Windows is not installed" in err, "clear error when WireGuard is missing")

# Local web server serves the interface with the right content types
www = ov.find_www(); port = ov.serve(www)
def head(path):
    with urllib.request.urlopen("http://127.0.0.1:%d/%s" % (port, path)) as r:
        return r.headers.get("Content-Type"), r.read()
for path, ctype in [("index.html?host=windows", "text/html"), ("js/app.js", "text/javascript"), ("css/app.css", "text/css"),
                    ("fonts/archivo-latin-standard-normal.woff2", "font/woff2"), ("flags/in.png", "image/png")]:
    t, body = head(path)
    ok(t.startswith(ctype) and len(body) > 100, "serves %s as %s" % (path.split("?")[0], t))
print("windows app: all tests passed")
