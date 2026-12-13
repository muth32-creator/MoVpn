# Orbit VPN

Your own fast VPN, built on WireGuard. You run the servers; the apps are yours too.

- **Orbit server** (`server/orbit-server.sh`): turns any Ubuntu cloud server into a WireGuard VPN server with one command. One server = one country.
- **Orbit for Android** (`android/`): one-tap connect, a chart of your servers around you, live speed, QR code import, a shortcut to your home PC.
- **Orbit for Windows** (`windows/`): the same interface on your PC. It can also let your phone reach this PC from anywhere.

---

## How fast can it be?

Orbit uses WireGuard, which is one of the fastest VPN protocols available. Its packet overhead costs only about 5% of your speed. What decides your real speed:

1. **Your own internet.** The VPN can't be faster than your Wi-Fi or mobile data.
2. **The server's bandwidth.** Most cloud servers have 1 Gbit/s or more. The exception is Oracle's free *AMD micro* server, which is capped at 50 Mbit/s, so use Oracle's free *Arm (A1)* server instead.
3. **Distance.** Every packet travels to the server and back. From India, a server in Mumbai, Hyderabad, Bangalore or Chennai adds very little delay. Singapore adds roughly 40 to 70 ms, Europe about 120 to 150 ms and the US about 200 to 250 ms.

**Rule of thumb:** with a server in your own region you will usually get close to your normal internet speed. Run `sudo orbit speedtest` on a server to see its own speed. The **Test speed** button in the apps measures what you actually get.

## How many countries?

As many as you have servers. The apps have no limit, and each server shows up on the chart with its flag.

| Option | Countries | Cost |
|---|---|---|
| Oracle Cloud Always Free | 1 (your "home region", chosen at sign-up) | Free forever. Needs a credit or debit card for verification. |
| Azure for Students | 1 or 2 (Microsoft limits students to a few regions) | $100 credit for 12 months, sign up with your college email, no card |
| Vultr, DigitalOcean, Hetzner, AWS Lightsail, Linode... | One per server. Vultr alone covers about 20 countries, including Mumbai, Delhi and Bangalore. | About $4 to $6 per month per country |

Tip: put your first server in the region closest to you for speed. Add other countries only when you need an IP address from that country.

---

## Step 1: Create a server

Create a virtual machine with **Ubuntu 24.04** (22.04 also works). Then make sure the cloud firewall allows **UDP 51820** and **UDP 443** from anywhere (`0.0.0.0/0`).

**Oracle Cloud Always Free:**
1. Create an instance: Image **Ubuntu 24.04**, Shape **VM.Standard.A1.Flex** (Ampere). Choose 1 to 4 OCPUs; more OCPUs also means more bandwidth.
2. Add your SSH key (or download the one Oracle generates).
3. Open the ports: Networking, then Virtual Cloud Networks, then your VCN, then Security Lists, then Default Security List. Click **Add Ingress Rules**: Source CIDR `0.0.0.0/0`, IP Protocol **UDP**, Destination Port **51820**. Add a second rule for port **443**.
4. If Oracle says "out of host capacity", try again later or pick another availability domain.

**Vultr, DigitalOcean, Hetzner and similar:** create an Ubuntu 24.04 server in the city you want. Their firewalls are off by default, so nothing else is needed.

## Step 2: Install Orbit on the server

On your Windows PC, open **PowerShell** in this folder and run (use your server's IP; the user name is `ubuntu` on Oracle and usually `root` elsewhere):

```
scp server\orbit-server.sh ubuntu@YOUR.SERVER.IP:
ssh ubuntu@YOUR.SERVER.IP
sudo bash orbit-server.sh
```

The installer takes about a minute. It:
- installs WireGuard (the fast in-kernel version),
- finds the server's address, city and country by itself,
- sets up the firewall, NAT and a fix for packet size on mobile networks,
- opens a second door on UDP 443 for strict Wi-Fi networks,
- creates two devices, `phone` and `pc`, and shows the phone's QR code.

Useful commands afterwards:

| Command | What it does |
|---|---|
| `sudo orbit show phone` | Show the phone's QR code again |
| `sudo orbit show pc --text` | Show the PC's config as text, to paste into the Windows app |
| `sudo orbit add laptop` | Add another device |
| `sudo orbit add home-pc --home` | Add a PC that your phone can reach from anywhere |
| `sudo orbit list` | Devices, when they were last seen, data used |
| `sudo orbit remove laptop` | Lock a device out |
| `sudo orbit speedtest` | This server's own internet speed |
| `sudo orbit status` | Is the VPN running? |
| `sudo orbit set name "Mumbai 2"` | Change name, country, endpoint or DNS |

Configs are also saved in `~/orbit-configs/` on the server, including a `.png` QR code you can open on your PC.

## Step 3: The phone app

**Build the APK.** Choose one:
- **Android Studio:** File, then Open, then pick the `android` folder. Wait for the sync to finish, plug in your phone (with USB debugging on) and press Run. Or use Build, then Build APK(s).
- **GitHub (no Android Studio needed):** put this folder in a GitHub repository. GitHub builds the app automatically; open the **Actions** tab, then the latest run, and download **OrbitVPN-android**.

**Use it:**
1. Install the APK. Android will ask you to allow installs from this source once.
2. Open Orbit and tap **Add server**, then **Scan QR code**. Scan the code from `sudo orbit show phone`.
3. Tap **Connect** and allow the VPN request.

Good to know:
- **Block internet when the VPN is off:** Settings in Orbit, then **Block internet without VPN**. Turn on *Always-on VPN* and *Block connections without VPN* for Orbit. With Always-on, Orbit reconnects to your last server by itself after a reboot.
- **Strict Wi-Fi mode** (in Settings) connects through port 443, for college or office Wi-Fi that blocks VPNs.
- If some websites never finish loading on mobile data, set **Packet size** to 1280.

## Step 4: The Windows app

1. Copy this whole folder to your PC.
2. Double-click `windows\Start Orbit VPN.bat`. The first time, it installs Python, WireGuard for Windows and the app window component if they are missing. Windows then asks for administrator rights, because only administrators can start VPN tunnels.
3. In Orbit, click **Add server**, then **Paste config**. Paste the text from `sudo orbit show pc --text`. You can also copy the `.conf` file from `~/orbit-configs/` with `scp` and use **Open config file**.
4. Click **Connect**.

To get a normal `.exe` with no console windows, run `windows\Build EXE.bat` once. It creates `windows\dist\Orbit VPN\Orbit VPN.exe`. The GitHub build also produces it as **OrbitVPN-windows**.

When a Windows tunnel routes all your traffic, WireGuard blocks internet outside the VPN while it is connected, so there are no leaks.

## Step 5 (optional): Reach your home PC from anywhere

1. On the server: `sudo orbit add home-pc --home`
2. On the home PC, in Orbit for Windows: **Add server**, then paste the `home-pc` config. Turn on **Let my phone reach this PC**. This link keeps running even when the app is closed, and the PC's normal internet does not change.
3. On the phone: scan `sudo orbit show phone` again, so the app learns the PC's address. Connect to that server. The **Home PC** card shows the address (like `10.77.0.4`); tap **Check**.
4. Use that address in any app: Remote Desktop (Windows Pro), shared folders (`\\10.77.0.4`), RustDesk, or any web app running on your PC (`http://10.77.0.4:PORT`). If Windows asks whether to allow an app on the network, allow **private networks**.

The phone reaches the home PC while it is connected to the same server as the PC.

## Add more countries

Repeat steps 1 and 2 on a new server in another country. Then scan its `phone` QR code in the phone app and paste its `pc` config in the Windows app. It appears on the chart at its real direction and distance from you. Pick it and connect.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| "Mumbai isn't answering" right after connecting | The cloud firewall is blocking UDP 51820. On Oracle, add the Security List rules from Step 1. Or turn on Strict Wi-Fi mode, which uses port 443 (that port must be open too). |
| Connected, but nothing loads | On the server, run `sudo orbit status` and `sudo journalctl -u wg-quick@orbit0`. Try Packet size 1280. |
| Very slow | Run `sudo orbit speedtest` on the server. On Oracle, avoid the free AMD micro server (50 Mbit/s cap). Pick a closer region. |
| "WireGuard for Windows is not installed" | Install it from wireguard.com/install, or run `winget install WireGuard.WireGuard` |
| QR code looks broken in the terminal | Make the terminal window wider, or open the `.png` from `~/orbit-configs/` |
| APK won't install over an older one | APKs built on different computers have different signatures. Uninstall the old app first, then add your servers again. |
| Installer says the kernel has no WireGuard | The server is a container (OpenVZ/LXC). Use a normal KVM cloud server. |

## Keep it safe

- Each config contains a private key. Treat it like a password and don't post it anywhere. Revoke a lost device with `sudo orbit remove <name>`.
- You are your own VPN provider now: your traffic leaves the internet from your server, and the cloud company can see that traffic just as any VPN company could. Websites you visit see the server's IP, not yours.
- Update the server now and then: `sudo apt update && sudo apt upgrade -y`

## What's in this folder

```
server/orbit-server.sh        one-file server installer and manager
ui/www/                       the shared app interface (open index.html in a browser for a demo)
android/                      Android app (Kotlin): WebView interface + official WireGuard engine
windows/                      Windows app (Python + pywebview) on top of WireGuard for Windows
tests/                        tests for the config reader
.github/workflows/build.yml   builds the APK and the Windows app on GitHub
```

Built with: WireGuard (wireguard.com), the WireGuard Android tunnel library (Apache 2.0), Google code scanner, pywebview (BSD), Archivo typeface (SIL Open Font License), flag-icons (MIT), country positions from the world-countries dataset (ODbL).
