"""
Orbit VPN for Windows.

A window around the official WireGuard for Windows engine (the fastest VPN engine on Windows),
with the same interface as the Orbit phone app.

Needs: Windows 10 or 11, WireGuard for Windows, Python 3.9+ and pywebview.
Easiest start: double-click "Start Orbit VPN.bat". It installs anything missing and asks for
administrator rights, because Windows only lets administrators start VPN tunnels.
"""
from __future__ import annotations

import functools
import http.server
import json
import os
import re
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

APP_VERSION = "1.0.0"
TUNNEL = "OrbitVPN"      # the browsing tunnel   -> Windows service WireGuardTunnel$OrbitVPN
HOME_TUNNEL = "OrbitHome"  # "let my phone reach this PC" -> WireGuardTunnel$OrbitHome
NO_WINDOW = 0x08000000 if os.name == "nt" else 0   # subprocess.CREATE_NO_WINDOW
USER_AGENT = "OrbitVPN/" + APP_VERSION
SSL_CONTEXT = ssl.create_default_context()


# --------------------------------------------------------------------------- paths --
def app_data_dir() -> Path:
    base = os.environ.get("APPDATA") or str(Path.home() / ".config")
    path = Path(base) / "OrbitVPN"
    path.mkdir(parents=True, exist_ok=True)
    return path


def tunnel_dir() -> Path:
    base = os.environ.get("ProgramData") or str(app_data_dir())
    path = Path(base) / "OrbitVPN" / "tunnels"
    path.mkdir(parents=True, exist_ok=True)
    return path


def find_www() -> Path:
    here = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    for candidate in (here / "www", here.parent / "ui" / "www", Path(__file__).resolve().parent.parent / "ui" / "www"):
        if (candidate / "index.html").is_file():
            return candidate
    raise SystemExit("Could not find the app's interface folder (ui/www). Keep the OrbitVPN folder together.")


# --------------------------------------------------------------------- WireGuard --
class WireGuard:
    """Talks to WireGuard for Windows through its documented command line."""

    def __init__(self) -> None:
        program_files = os.environ.get("ProgramFiles", r"C:\Program Files")
        self.dir = Path(os.environ.get("ORBIT_WIREGUARD_DIR", Path(program_files) / "WireGuard"))
        self.wireguard = self.dir / "wireguard.exe"
        self.wg = self.dir / "wg.exe"

    def installed(self) -> bool:
        return self.wireguard.is_file() and self.wg.is_file()

    def require(self) -> None:
        if not self.installed():
            raise RuntimeError("WireGuard for Windows is not installed. Get it from wireguard.com/install "
                               "(or run: winget install WireGuard.WireGuard), then try again.")

    @staticmethod
    def _run(args, timeout=30):
        return subprocess.run([str(a) for a in args], capture_output=True, text=True, timeout=timeout,
                              creationflags=NO_WINDOW)

    def service_exists(self, name: str) -> bool:
        r = self._run(["sc", "query", "WireGuardTunnel$" + name], timeout=10)
        return r.returncode == 0

    def dump(self, name: str):
        """Peer stats of a running tunnel, or None if it is not running."""
        if not self.installed():
            return None
        r = self._run([self.wg, "show", name, "dump"], timeout=10)
        if r.returncode != 0:
            return None
        peers = []
        for line in r.stdout.strip().splitlines()[1:]:
            f = line.split("\t")
            if len(f) >= 8:
                peers.append({"handshake": int(f[4] or 0), "rx": int(f[5] or 0), "tx": int(f[6] or 0)})
        return peers

    def start(self, name: str, config_path: Path) -> None:
        self.require()
        self.stop(name)
        r = self._run([self.wireguard, "/installtunnelservice", config_path], timeout=60)
        if r.returncode != 0:
            raise RuntimeError("WireGuard could not start the tunnel. " + (r.stderr or r.stdout or "").strip())
        for _ in range(60):          # wait up to 15 s for the network adapter
            if self.dump(name) is not None:
                return
            time.sleep(0.25)
        raise RuntimeError("The tunnel did not come up. Open the WireGuard app and check its Log tab.")

    def stop(self, name: str) -> None:
        if not self.installed() or not self.service_exists(name):
            return
        self._run([self.wireguard, "/uninstalltunnelservice", name], timeout=60)
        for _ in range(80):          # wait until Windows has really removed the service
            if not self.service_exists(name):
                return
            time.sleep(0.25)


def write_secret(path: Path, text: str) -> None:
    """Write a tunnel config (it holds your private key) that only administrators and SYSTEM can read."""
    if os.name == "nt":
        # Lock the folder first, so the file is never readable by other users, even briefly.
        subprocess.run(["icacls", str(path.parent), "/inheritance:r", "/grant:r",
                        "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F"],
                       capture_output=True, creationflags=NO_WINDOW)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


# --------------------------------------------------------------------------- store --
class Store:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.lock = threading.Lock()
        try:
            self.data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.data = {}

    def get(self, key):
        with self.lock:
            return self.data.get(key)

    def set(self, key, value) -> None:
        with self.lock:
            self.data[key] = value
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.data, indent=1), encoding="utf-8")
            os.replace(tmp, self.path)


# ----------------------------------------------------------------------- networking --
def http_get(url: str, timeout=8) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout, context=SSL_CONTEXT) as resp:
        return resp.read()


def tcp_time(host: str, port: int, timeout=2.0):
    """Milliseconds to open a TCP connection, or None."""
    start = time.perf_counter()
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return (time.perf_counter() - start) * 1000
    except OSError:
        return None


def icmp_ping(host: str):
    try:
        r = subprocess.run(["ping", "-n", "1", "-w", "1500", host], capture_output=True, text=True,
                           timeout=5, creationflags=NO_WINDOW)
    except (OSError, subprocess.TimeoutExpired):
        return None
    m = re.search(r"[=<]\s*(\d+)\s*ms", r.stdout)
    return float(m.group(1)) if (r.returncode == 0 and m) else None


def windows_dark_mode() -> bool:
    if os.name != "nt":
        return False
    try:
        import winreg
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
        return winreg.QueryValueEx(key, "AppsUseLightTheme")[0] == 0
    except OSError:
        return False


# ------------------------------------------------------------------------------ API --
def safe(fn):
    """Return {"error": "..."} to the interface instead of crashing."""
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except Exception as e:  # noqa: BLE001 - every error becomes a readable message
            return {"error": str(e) or e.__class__.__name__}
    return wrapper


class Api:
    """Everything the interface can ask for. Method names match ui/www/js/bridge.js."""

    def __init__(self, wireguard: WireGuard | None = None, store: Store | None = None) -> None:
        self._wg = wireguard or WireGuard()
        self._store = store or Store(app_data_dir() / "store.json")
        self._window = None
        self._busy = threading.Lock()

    # -- basics
    @safe
    def platform(self):
        return {"os": "windows", "appVersion": APP_VERSION, "dark": windows_dark_mode(),
                "wireguard": self._wg.installed(),
                "features": {"scan": False, "file": True, "homeAccess": True, "vpnSettings": False}}

    @safe
    def load(self, key):
        return self._store.get(str(key))

    @safe
    def save(self, key, value):
        self._store.set(str(key), value)
        return True

    @safe
    def theme(self, name):
        return True

    # -- the VPN
    @safe
    def connect(self, config, server_id=None, name=None):
        with self._busy:
            path = tunnel_dir() / (TUNNEL + ".conf")
            write_secret(path, config)
            self._wg.start(TUNNEL, path)
            self._store.set("_tunnel", json.dumps({"serverId": server_id, "since": int(time.time() * 1000)}))
        return {"ok": True}

    @safe
    def disconnect(self):
        with self._busy:
            self._wg.stop(TUNNEL)
        return {"ok": True}

    @safe
    def status(self):
        peers = self._wg.dump(TUNNEL)
        if peers is None:
            return {"state": "down", "rx": 0, "tx": 0}
        info = {}
        try:
            info = json.loads(self._store.get("_tunnel") or "{}")
        except ValueError:
            pass
        return {"state": "up", "rx": sum(p["rx"] for p in peers), "tx": sum(p["tx"] for p in peers),
                "handshake": max((p["handshake"] for p in peers), default=0),
                "serverId": info.get("serverId"), "since": info.get("since")}

    # -- remote access to this PC
    @safe
    def homeAccess(self, config=None):  # noqa: N802 - name used by the interface
        with self._busy:
            if not config:
                self._wg.stop(HOME_TUNNEL)
                return {"on": False}
            path = tunnel_dir() / (HOME_TUNNEL + ".conf")
            write_secret(path, config)
            self._wg.start(HOME_TUNNEL, path)
        threading.Thread(target=self._mark_private, daemon=True).start()
        return {"on": True}

    @safe
    def homeStatus(self):  # noqa: N802
        return {"on": self._wg.dump(HOME_TUNNEL) is not None}

    @staticmethod
    def _mark_private():
        """Treat the home tunnel as a private network, so Windows lets your own devices in."""
        if os.name != "nt":
            return
        for _ in range(10):
            r = subprocess.run(["powershell", "-NoProfile", "-Command",
                                "Set-NetConnectionProfile -InterfaceAlias '%s' -NetworkCategory Private" % HOME_TUNNEL],
                               capture_output=True, creationflags=NO_WINDOW)
            if r.returncode == 0:
                return
            time.sleep(2)

    # -- measurements
    @safe
    def ping(self, host):
        ms = tcp_time(host, 22, 2.0)
        if ms is None:
            ms = icmp_ping(host)
        return {"ms": round(ms) if ms is not None else None}

    @safe
    def tcpCheck(self, host, ports):  # noqa: N802
        def probe(port):
            try:
                with socket.create_connection((host, int(port)), timeout=1.5):
                    return True
            except ConnectionRefusedError:
                return True       # the PC answered "closed": it is reachable
            except OSError:
                return False
        with ThreadPoolExecutor(max_workers=8) as pool:
            return {"reachable": any(pool.map(probe, ports or [445, 3389]))}

    @safe
    def ipinfo(self):
        try:
            data = json.loads(http_get("https://ipinfo.io/json", 6))
            return {"ip": data.get("ip"), "country": data.get("country"), "city": data.get("city"), "loc": data.get("loc")}
        except Exception:  # noqa: BLE001
            data = json.loads(http_get("https://api.ipify.org?format=json", 6))
            return {"ip": data.get("ip")}

    @safe
    def speedtest(self):
        host = "speed.cloudflare.com"
        pings = [p for p in (tcp_time(host, 443, 3) for _ in range(3)) if p is not None]
        if not pings:
            raise RuntimeError("Could not reach the speed test server.")

        def download(seconds=8.0):
            req = urllib.request.Request("https://%s/__down?bytes=100000000" % host, headers={"User-Agent": USER_AGENT})
            got, start = 0, time.perf_counter()
            with urllib.request.urlopen(req, timeout=15, context=SSL_CONTEXT) as resp:
                while time.perf_counter() - start < seconds:
                    chunk = resp.read(256 * 1024)
                    if not chunk:
                        break
                    got += len(chunk)
            return got, time.perf_counter() - start

        with ThreadPoolExecutor(max_workers=3) as pool:   # 3 streams, like real browsers do
            results = list(pool.map(lambda _: download(), range(3)))
        down = sum(b for b, _ in results) * 8 / max(t for _, t in results) / 1e6

        up = 0.0
        for size in (2_000_000, 8_000_000, 25_000_000):
            req = urllib.request.Request("https://%s/__up" % host, data=b"0" * size, method="POST",
                                         headers={"User-Agent": USER_AGENT, "Content-Type": "application/octet-stream"})
            start = time.perf_counter()
            with urllib.request.urlopen(req, timeout=30, context=SSL_CONTEXT) as resp:
                resp.read()
            took = time.perf_counter() - start
            up = size * 8 / took / 1e6
            if took > 4:
                break
        return {"down": round(down, 1), "up": round(up, 1), "ping": round(min(pings))}

    # -- little helpers
    @safe
    def pickFile(self):  # noqa: N802
        import webview
        kind = getattr(getattr(webview, "FileDialog", None), "OPEN", None)
        if kind is None:
            kind = webview.OPEN_DIALOG
        paths = self._window.create_file_dialog(kind, file_types=("WireGuard config (*.conf)", "All files (*.*)"))
        if not paths:
            return {"cancelled": True}
        path = Path(paths[0] if isinstance(paths, (list, tuple)) else paths)
        if path.stat().st_size > 64 * 1024:
            raise RuntimeError("That file is too big to be a WireGuard config.")
        return {"name": path.name, "text": path.read_text(encoding="utf-8-sig", errors="replace")}

    @safe
    def openUrl(self, url):  # noqa: N802
        if not str(url).startswith(("https://", "http://")):
            raise RuntimeError("Only web links can be opened.")
        import webbrowser
        webbrowser.open(url)
        return True

    @safe
    def copy(self, text):
        subprocess.run(["clip"], input=str(text).encode("utf-16-le"), creationflags=NO_WINDOW, check=False)
        return True


# ------------------------------------------------------------------------- startup --
def is_admin() -> bool:
    if os.name != "nt":
        return os.geteuid() == 0 if hasattr(os, "geteuid") else True
    import ctypes
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except OSError:
        return False


def relaunch_as_admin() -> None:
    import ctypes
    if getattr(sys, "frozen", False):
        exe, params = sys.executable, ""
    else:
        exe = sys.executable.replace("python.exe", "pythonw.exe")
        params = '"%s"' % os.path.abspath(__file__)
    # Shows the Windows "Do you want to allow this app to make changes" prompt.
    ctypes.windll.shell32.ShellExecuteW(None, "runas", exe, params, None, 1)


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".css": "text/css", ".html": "text/html",
                      ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json"}

    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def serve(www: Path) -> int:
    handler = functools.partial(QuietHandler, directory=str(www))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_address[1]


def main() -> None:
    if os.name != "nt":
        raise SystemExit("Orbit VPN for Windows runs on Windows. On other systems open ui/www/index.html to see the demo.")
    if not is_admin():
        relaunch_as_admin()
        return
    import webview

    www = find_www()
    port = serve(www)
    api = Api()
    dark = windows_dark_mode()
    window = webview.create_window(
        "Orbit VPN", "http://127.0.0.1:%d/index.html?host=windows" % port, js_api=api,
        width=1140, height=800, min_size=(880, 620), text_select=True,
        background_color="#16222A" if dark else "#EEF1EC")
    api._window = window
    webview.start(storage_path=str(app_data_dir() / "webview"), private_mode=False)


def run() -> None:
    """Start the app; if anything goes wrong, show a readable message instead of failing silently."""
    try:
        main()
    except SystemExit:
        raise
    except Exception:  # noqa: BLE001
        import traceback
        log = app_data_dir() / "orbit-error.log"
        log.write_text(traceback.format_exc(), encoding="utf-8")
        message = "Orbit VPN could not start:\n\n%s\n\nDetails were saved to:\n%s" % (sys.exc_info()[1], log)
        if os.name == "nt":
            import ctypes
            ctypes.windll.user32.MessageBoxW(None, message, "Orbit VPN", 0x10)
        else:
            print(message, file=sys.stderr)


if __name__ == "__main__":
    run()
