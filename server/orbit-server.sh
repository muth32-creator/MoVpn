#!/usr/bin/env bash
# =============================================================================
#  Orbit VPN - server installer and manager (WireGuard)
#
#  One file. Run it on a fresh Ubuntu 22.04 / 24.04 or Debian 11 / 12 server:
#
#    sudo bash orbit-server.sh install        set up this server (one time)
#
#  After that, manage it with the "orbit" command:
#
#    sudo orbit add phone                     add a device (shows a QR code)
#    sudo orbit add home-pc --home            a PC your phone can reach from anywhere
#    sudo orbit show phone                    show the QR code / config again
#    sudo orbit list                          devices, last seen, data used
#    sudo orbit remove phone                  revoke a device
#    sudo orbit speedtest                     test this server's own internet speed
#    sudo orbit status                        is the VPN running?
#    sudo orbit set name "Mumbai"             change name / country / endpoint / dns
#    sudo orbit uninstall                     remove Orbit VPN from this server
# =============================================================================
set -Eeuo pipefail

ORBIT_VERSION="1.0.0"

# ORBIT_ROOT and ORBIT_SKIP_SYSTEM exist only for automated testing.
ROOT="${ORBIT_ROOT:-}"
SKIP_SYSTEM="${ORBIT_SKIP_SYSTEM:-0}"

CONF_DIR="$ROOT/etc/orbit-vpn"
CLIENTS_DIR="$CONF_DIR/clients"
ENV_FILE="$CONF_DIR/server.env"
FW_SCRIPT="$CONF_DIR/firewall.sh"
WG_IF="orbit0"
WG_DIR="$ROOT/etc/wireguard"
WG_CONF="$WG_DIR/$WG_IF.conf"
SYSCTL_FILE="$ROOT/etc/sysctl.d/99-orbit-vpn.conf"
BIN_PATH="$ROOT/usr/local/bin/orbit"

# ---------------------------------------------------------------- output ----
if [[ -t 1 ]]; then
  C_B=$'\e[1m'; C_D=$'\e[2m'; C_G=$'\e[32m'; C_Y=$'\e[33m'; C_R=$'\e[31m'; C_C=$'\e[36m'; C_0=$'\e[0m'
else
  C_B=""; C_D=""; C_G=""; C_Y=""; C_R=""; C_C=""; C_0=""
fi
info() { printf '%s==>%s %s\n' "$C_C" "$C_0" "$*"; }
ok()   { printf '%s[ok]%s %s\n' "$C_G" "$C_0" "$*"; }
warn() { printf '%s[!]%s %s\n' "$C_Y" "$C_0" "$*" >&2; }
die()  { printf '%s[x] %s%s\n' "$C_R" "$*" "$C_0" >&2; exit 1; }
trap 'printf "%s[x] Unexpected error on line %s (exit code %s).%s\n" "$C_R" "$LINENO" "$?" "$C_0" >&2' ERR

need_root() {
  if [[ $SKIP_SYSTEM != 1 && $EUID -ne 0 ]]; then
    die "Please run with sudo, for example:  sudo orbit $*"
  fi
}

load_env() {
  [[ -f $ENV_FILE ]] || die "Orbit VPN is not installed on this server yet. Run:  sudo bash orbit-server.sh install"
  # shellcheck source=/dev/null
  . "$ENV_FILE"
  ORBIT_ALT_PORT="${ORBIT_ALT_PORT:-}"
  ORBIT_LOC="${ORBIT_LOC:-}"
}

save_env() {
  local tmp="$ENV_FILE.tmp"
  (
    umask 077
    {
      echo "# Orbit VPN server settings. Change them with: sudo orbit set ..."
      printf 'ORBIT_NAME=%q\n' "$ORBIT_NAME"
      printf 'ORBIT_COUNTRY=%q\n' "$ORBIT_COUNTRY"
      printf 'ORBIT_ENDPOINT=%q\n' "$ORBIT_ENDPOINT"
      printf 'ORBIT_PORT=%q\n' "$ORBIT_PORT"
      printf 'ORBIT_ALT_PORT=%q\n' "$ORBIT_ALT_PORT"
      printf 'ORBIT_DNS=%q\n' "$ORBIT_DNS"
      printf 'ORBIT_SUBNET4=%q\n' "$ORBIT_SUBNET4"
      printf 'ORBIT_SUBNET6=%q\n' "$ORBIT_SUBNET6"
      printf 'ORBIT_IPV6=%q\n' "$ORBIT_IPV6"
      printf 'ORBIT_LOC=%q\n' "$ORBIT_LOC"
    } > "$tmp"
  )
  mv "$tmp" "$ENV_FILE"
}

# --------------------------------------------------------------- helpers ----
clean_text() { # strip characters that would break config comments, max 40 chars
  printf '%s' "$1" | tr -d '\r\n#;=\\"' | cut -c1-40 | sed 's/^ *//; s/ *$//'
}

file_safe() { printf '%s' "$1" | tr -c 'A-Za-z0-9_-' '-' | sed 's/--*/-/g; s/^-//; s/-$//'; }

valid_device_name() { [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$ ]]; }

human_bytes() {
  awk -v b="${1:-0}" 'BEGIN {
    split("B KB MB GB TB", u, " "); i = 1
    while (b >= 1024 && i < 5) { b /= 1024; i++ }
    if (i == 1) printf "%d %s", b, u[i]; else printf "%.1f %s", b, u[i]
  }'
}

time_ago() {
  local ts=${1:-0}
  if [[ -z $ts || $ts == 0 ]]; then echo "never"; return 0; fi
  local d=$(( $(date +%s) - ts ))
  if   (( d < 120 ));   then echo "just now"
  elif (( d < 3600 ));  then echo "$(( d / 60 )) min ago"
  elif (( d < 86400 )); then echo "$(( d / 3600 )) h ago"
  else                       echo "$(( d / 86400 )) days ago"
  fi
}

wan_if4() { ip -4 route show default 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "dev") { print $(i + 1); exit }}'; }
wan_if6() { ip -6 route show default 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "dev") { print $(i + 1); exit }}'; }

fetch() { curl -fsS --max-time 6 "$@" 2>/dev/null | tr -d '[:space:]'; }

detect_public_ipv4() {
  local ip url
  for url in https://api.ipify.org https://ipv4.icanhazip.com https://checkip.amazonaws.com https://ifconfig.me/ip; do
    ip=$(fetch -4 "$url" || true)
    if [[ $ip =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then echo "$ip"; return 0; fi
  done
  return 1
}

detect_public_ipv6() {
  local ip
  ip=$(fetch -6 https://api64.ipify.org || true)
  if [[ $ip == *:* ]]; then echo "$ip"; return 0; fi
  return 1
}

detect_country() {
  local cc
  cc=$(fetch https://ipinfo.io/country || true)
  [[ $cc =~ ^[A-Za-z]{2}$ ]] || cc=$(fetch https://ifconfig.co/country-iso || true)
  [[ $cc =~ ^[A-Za-z]{2}$ ]] && { echo "${cc^^}"; return 0; }
  return 1
}

detect_loc() { # "lat,lon" rounded to 2 decimals (only used to place the server on the app's chart)
  local loc
  loc=$(fetch https://ipinfo.io/loc || true)
  if [[ $loc =~ ^-?[0-9]+(\.[0-9]+)?,-?[0-9]+(\.[0-9]+)?$ ]]; then
    awk -F, '{ printf "%.2f,%.2f\n", $1, $2 }' <<<"$loc"
    return 0
  fi
  return 1
}

detect_city() {
  local city
  city=$(curl -fsS --max-time 6 https://ipinfo.io/city 2>/dev/null | head -n1 || true)
  city=$(clean_text "$city")
  [[ -n $city ]] && { echo "$city"; return 0; }
  return 1
}

# --------------------------------------------------------------- configs ----
server_peer_block() { # $1 = client dir
  local dir=$1 n ip allowed
  n=$(basename "$dir")
  ip=$(<"$dir/ip")
  allowed="${ORBIT_SUBNET4}.${ip}/32"
  if [[ $ORBIT_IPV6 == 1 ]]; then allowed+=", ${ORBIT_SUBNET6}${ip}/128"; fi
  echo
  echo "# device: $n ($(<"$dir/role"))"
  echo "[Peer]"
  echo "PublicKey = $(<"$dir/public.key")"
  echo "PresharedKey = $(<"$dir/psk.key")"
  echo "AllowedIPs = $allowed"
}

render_server_conf() {
  local addr="${ORBIT_SUBNET4}.1/24" dir
  if [[ $ORBIT_IPV6 == 1 ]]; then addr+=", ${ORBIT_SUBNET6}1/64"; fi
  mkdir -p "$WG_DIR"
  (
    umask 077
    {
      echo "# Managed by Orbit VPN. Use the 'orbit' command instead of editing this file."
      echo "[Interface]"
      echo "Address = $addr"
      echo "ListenPort = $ORBIT_PORT"
      echo "PrivateKey = $(<"$CONF_DIR/server.key")"
      echo "PostUp = $FW_SCRIPT up"
      echo "PostDown = $FW_SCRIPT down"
      for dir in "$CLIENTS_DIR"/*/; do
        [[ -d $dir ]] || continue
        server_peer_block "${dir%/}"
      done
    } > "$WG_CONF.tmp"
  )
  mv "$WG_CONF.tmp" "$WG_CONF"
}

apply_server_conf() {
  [[ $SKIP_SYSTEM == 1 ]] && return 0
  if ip link show "$WG_IF" >/dev/null 2>&1; then
    # Live reload: other connected devices are not disturbed.
    wg syncconf "$WG_IF" <(wg-quick strip "$WG_IF")
  else
    systemctl restart "wg-quick@$WG_IF"
  fi
}

client_conf() { # $1 = device name
  local n=$1 dir="$CLIENTS_DIR/$1" ip role addr allowed host meta d hn
  ip=$(<"$dir/ip")
  role=$(<"$dir/role")
  addr="${ORBIT_SUBNET4}.${ip}/32"
  if [[ $ORBIT_IPV6 == 1 ]]; then addr+=", ${ORBIT_SUBNET6}${ip}/128"; fi

  if [[ $role == home ]]; then
    # Only VPN-internal traffic goes through the tunnel: the PC keeps its
    # normal internet, but your phone can always reach it.
    allowed="${ORBIT_SUBNET4}.0/24"
    if [[ $ORBIT_IPV6 == 1 ]]; then allowed+=", ${ORBIT_SUBNET6}/64"; fi
  else
    allowed="0.0.0.0/0, ::/0"
  fi

  host=$ORBIT_ENDPOINT
  if [[ $host == *:* ]]; then host="[$host]"; fi

  # One compact comment line keeps the QR code small. WireGuard ignores it;
  # the Orbit apps read it to show the flag, name and home PC.
  meta="# orbit: name=$ORBIT_NAME; cc=$ORBIT_COUNTRY; role=$role; dev=$n"
  if [[ -n $ORBIT_ALT_PORT ]]; then meta+="; alt=$ORBIT_ALT_PORT"; fi
  if [[ -n $ORBIT_LOC ]]; then meta+="; loc=$ORBIT_LOC"; fi
  if [[ $role != home ]]; then
    for d in "$CLIENTS_DIR"/*/; do
      [[ -d $d ]] || continue
      hn=$(basename "$d")
      if [[ $hn != "$n" && $(<"$d/role") == home ]]; then
        meta+="; home=$hn@${ORBIT_SUBNET4}.$(<"$d/ip")"
      fi
    done
  fi

  echo "$meta"
  echo "[Interface]"
  echo "PrivateKey = $(<"$dir/private.key")"
  echo "Address = $addr"
  if [[ $role != home ]]; then echo "DNS = $ORBIT_DNS"; fi
  echo
  echo "[Peer]"
  echo "PublicKey = $(<"$CONF_DIR/server.pub")"
  echo "PresharedKey = $(<"$dir/psk.key")"
  echo "Endpoint = $host:$ORBIT_PORT"
  echo "AllowedIPs = $allowed"
  if [[ $role == home ]]; then echo "PersistentKeepalive = 25"; fi
}

export_dir() {
  local user="${SUDO_USER:-root}" home
  if [[ $SKIP_SYSTEM == 1 ]]; then echo "$ROOT/export"; return 0; fi
  home=$(getent passwd "$user" | cut -d: -f6)
  [[ -n $home ]] || home=/root
  echo "$home/orbit-configs"
}

write_export() { # $1 = device, $2 = config text -> prints file path
  local n=$1 conf=$2 dir base user="${SUDO_USER:-root}"
  dir=$(export_dir)
  mkdir -p "$dir"
  base="$dir/$(file_safe "$ORBIT_NAME")-$n"
  ( umask 077; printf '%s\n' "$conf" > "$base.conf" )
  if command -v qrencode >/dev/null 2>&1; then
    printf '%s\n' "$conf" | qrencode -l L -s 8 -m 4 -o "$base.png" || true
  fi
  if [[ $SKIP_SYSTEM != 1 && $user != root ]]; then
    chown -R "$user": "$dir" 2>/dev/null || true
  fi
  echo "$base.conf"
}

# -------------------------------------------------------------- firewall ----
write_firewall_script() {
  mkdir -p "$CONF_DIR"
  cat > "$FW_SCRIPT" <<'FIREWALL'
#!/usr/bin/env bash
# Orbit VPN firewall rules. wg-quick runs this with "up" / "down".
set -u
ACTION=${1:-up}
# shellcheck source=/dev/null
. "$(dirname "$(readlink -f "$0")")/server.env"
WG_IF=orbit0
WAN4=$(ip -4 route show default 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "dev") { print $(i + 1); exit }}')
WAN6=$(ip -6 route show default 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "dev") { print $(i + 1); exit }}')
WAN4=${WAN4:-eth0}
WAN6=${WAN6:-$WAN4}

rule() { # rule <iptables|ip6tables> <table> <chain> <match...>
  local bin=$1 table=$2 chain=$3
  shift 3
  if [[ $ACTION == up ]]; then
    "$bin" -w -t "$table" -C "$chain" "$@" 2>/dev/null || "$bin" -w -t "$table" -I "$chain" 1 "$@"
  else
    while "$bin" -w -t "$table" -D "$chain" "$@" 2>/dev/null; do :; done
  fi
}

# Let VPN traffic in, forward it to the internet, and allow device <-> device
# traffic (so your phone can reach your home PC).
rule iptables filter INPUT   -p udp --dport "$ORBIT_PORT" -j ACCEPT
rule iptables filter FORWARD -i "$WG_IF" -j ACCEPT
rule iptables filter FORWARD -o "$WG_IF" -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
rule iptables nat    POSTROUTING -s "${ORBIT_SUBNET4}.0/24" -o "$WAN4" -j MASQUERADE
# Speed + reliability: clamp TCP packet size to the tunnel's MTU, so pages never
# stall on mobile networks with smaller packets.
rule iptables mangle FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu
# Second door on UDP 443 for strict Wi-Fi networks that block other ports.
if [[ -n ${ORBIT_ALT_PORT:-} ]]; then
  rule iptables nat PREROUTING -i "$WAN4" -p udp --dport "$ORBIT_ALT_PORT" -j REDIRECT --to-ports "$ORBIT_PORT"
fi

if [[ ${ORBIT_IPV6:-0} == 1 ]] && command -v ip6tables >/dev/null 2>&1; then
  rule ip6tables filter INPUT   -p udp --dport "$ORBIT_PORT" -j ACCEPT
  rule ip6tables filter FORWARD -i "$WG_IF" -j ACCEPT
  rule ip6tables filter FORWARD -o "$WG_IF" -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
  rule ip6tables nat    POSTROUTING -s "${ORBIT_SUBNET6}/64" -o "$WAN6" -j MASQUERADE
  rule ip6tables mangle FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu
  if [[ -n ${ORBIT_ALT_PORT:-} ]]; then
    rule ip6tables nat PREROUTING -i "$WAN6" -p udp --dport "$ORBIT_ALT_PORT" -j REDIRECT --to-ports "$ORBIT_PORT"
  fi
fi
exit 0
FIREWALL
  chmod 700 "$FW_SCRIPT"
}

write_sysctl() {
  local wan6
  mkdir -p "$(dirname "$SYSCTL_FILE")"
  {
    echo "# Orbit VPN: let this server forward VPN traffic."
    echo "net.ipv4.ip_forward = 1"
    if [[ $ORBIT_IPV6 == 1 ]]; then
      echo "net.ipv6.conf.all.forwarding = 1"
      # Keep accepting router advertisements, otherwise some clouds drop the
      # server's own IPv6 route once forwarding is on.
      echo "net.ipv6.conf.all.accept_ra = 2"
      echo "net.ipv6.conf.default.accept_ra = 2"
      wan6=$(wan_if6 || true)
      if [[ -n $wan6 ]]; then echo "net.ipv6.conf.${wan6}.accept_ra = 2"; fi
    fi
  } > "$SYSCTL_FILE"
  if [[ $SKIP_SYSTEM != 1 ]]; then sysctl -q -p "$SYSCTL_FILE" >/dev/null; fi
}

# -------------------------------------------------------------- commands ----
cmd_install() {
  local name="" country="" endpoint="" loc="" port=51820 alt=443 dns="1.1.1.1, 1.0.0.1" subnet="10.77.0" devices=1
  while (( $# )); do
    case $1 in
      --name)       name=${2:-}; shift 2 ;;
      --country)    country=${2:-}; shift 2 ;;
      --endpoint)   endpoint=${2:-}; shift 2 ;;
      --loc)        loc=${2:-}; shift 2 ;;
      --port)       port=${2:-}; shift 2 ;;
      --dns)        dns=${2:-}; shift 2 ;;
      --subnet)     subnet=${2:-}; shift 2 ;;
      --no-443)     alt=""; shift ;;
      --no-devices) devices=0; shift ;;
      *) die "Unknown option for install: $1 (see: orbit help)" ;;
    esac
  done
  need_root install
  [[ $port =~ ^[0-9]+$ ]] && (( port >= 1 && port <= 65535 )) || die "Port must be a number from 1 to 65535."
  [[ $subnet =~ ^10\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || die "Subnet must look like 10.77.0"
  if [[ $port == "$alt" ]]; then alt=""; fi

  echo
  printf '%s  Orbit VPN server installer v%s%s\n\n' "$C_B" "$ORBIT_VERSION" "$C_0"

  if [[ $SKIP_SYSTEM != 1 ]]; then
    # shellcheck source=/dev/null
    . /etc/os-release
    if [[ ${ID:-} != ubuntu && ${ID:-} != debian && ${ID_LIKE:-} != *debian* ]]; then
      die "This installer supports Ubuntu and Debian. Please create the server with an Ubuntu 24.04 or 22.04 image."
    fi
    info "Installing WireGuard and tools (takes about a minute)..."
    export DEBIAN_FRONTEND=noninteractive
    # Fresh cloud servers often run automatic updates at first boot: wait for them instead of failing.
    apt-get -o DPkg::Lock::Timeout=300 update -qq
    apt-get -o DPkg::Lock::Timeout=300 install -y -qq wireguard-tools qrencode iptables iproute2 curl >/dev/null
    ok "Packages installed"

    if ! ip link add orbit-probe type wireguard 2>/dev/null; then
      modprobe wireguard 2>/dev/null || true
      ip link add orbit-probe type wireguard 2>/dev/null ||
        die "This server's kernel has no WireGuard support. That happens on cheap container (OpenVZ/LXC) servers. Use a normal KVM cloud server: Oracle Cloud, Vultr, DigitalOcean, Hetzner, AWS Lightsail, Azure..."
    fi
    ip link del orbit-probe 2>/dev/null || true
    ok "Kernel WireGuard available (fastest mode)"
  fi

  mkdir -p "$CONF_DIR" "$CLIENTS_DIR"
  chmod 700 "$CONF_DIR" "$CLIENTS_DIR"

  local reinstall=0
  if [[ -f $ENV_FILE ]]; then
    reinstall=1
    # shellcheck source=/dev/null
    . "$ENV_FILE"
    warn "Orbit VPN is already installed here. Keeping its keys and devices, refreshing everything else."
    [[ -n $name ]] || name=$ORBIT_NAME
    [[ -n $country ]] || country=$ORBIT_COUNTRY
    [[ -n $endpoint ]] || endpoint=$ORBIT_ENDPOINT
    [[ -n $loc ]] || loc=${ORBIT_LOC:-}
    port=$ORBIT_PORT
    subnet=$ORBIT_SUBNET4
  fi

  info "Detecting this server's public address and location..."
  if [[ -z $endpoint ]]; then
    endpoint=$(detect_public_ipv4 || detect_public_ipv6 || true)
    [[ -n $endpoint ]] || die "Could not detect this server's public IP. Re-run with:  --endpoint YOUR.SERVER.IP"
  fi
  if [[ -z $country ]]; then
    country=$(detect_country || true)
    if [[ -z $country ]]; then
      country="XX"
      warn "Could not detect the country. Set it later with:  sudo orbit set country IN  (use the 2-letter code)"
    fi
  fi
  if [[ -z $name ]]; then name=$(detect_city || echo "My server"); fi
  if [[ -z $loc ]]; then loc=$(detect_loc || true); fi

  ORBIT_NAME=$(clean_text "$name")
  ORBIT_COUNTRY=$(printf '%s' "$country" | tr '[:lower:]' '[:upper:]')
  [[ $ORBIT_COUNTRY =~ ^[A-Z]{2}$ ]] || die "Country must be a 2-letter code like IN, SG, US, DE."
  ORBIT_ENDPOINT=$(clean_text "$endpoint")
  ORBIT_LOC=""
  if [[ $loc =~ ^-?[0-9]+(\.[0-9]+)?,-?[0-9]+(\.[0-9]+)?$ ]]; then ORBIT_LOC=$loc; fi
  ORBIT_PORT=$port
  ORBIT_ALT_PORT=$alt
  ORBIT_DNS=$(clean_text "$dns")
  ORBIT_SUBNET4=$subnet
  # Private IPv6 range derived from the IPv4 one, e.g. 10.77.0 -> fd4d:0::
  ORBIT_SUBNET6="fd$(printf '%02x' "$(cut -d. -f2 <<<"$subnet")"):$(printf '%x' "$(cut -d. -f3 <<<"$subnet")")::"
  ORBIT_IPV6=0
  if [[ $SKIP_SYSTEM != 1 ]] && ip -6 route show default 2>/dev/null | grep -q . && ip -6 addr show scope global 2>/dev/null | grep -q inet6; then
    ORBIT_IPV6=1
  fi
  ok "Server: $ORBIT_NAME ($ORBIT_COUNTRY) at $ORBIT_ENDPOINT, UDP port $ORBIT_PORT${ORBIT_ALT_PORT:+ (+ $ORBIT_ALT_PORT)}, IPv6 $([[ $ORBIT_IPV6 == 1 ]] && echo on || echo off)"

  if [[ ! -f $CONF_DIR/server.key ]]; then
    ( umask 077; wg genkey > "$CONF_DIR/server.key" )
  fi
  wg pubkey < "$CONF_DIR/server.key" > "$CONF_DIR/server.pub"
  save_env
  write_firewall_script
  write_sysctl
  render_server_conf

  # Install this script as the "orbit" command.
  local self
  self=$(readlink -f "${BASH_SOURCE[0]}" 2>/dev/null || true)
  if [[ -f $self && $self != "$(readlink -f "$BIN_PATH" 2>/dev/null || true)" ]]; then
    mkdir -p "$(dirname "$BIN_PATH")"
    install -m 0755 "$self" "$BIN_PATH"
  elif [[ ! -f $BIN_PATH ]]; then
    warn "Could not install the 'orbit' command (download orbit-server.sh as a file, then run it)."
  fi

  if [[ $SKIP_SYSTEM != 1 ]]; then
    info "Starting the VPN..."
    systemctl enable "wg-quick@$WG_IF" >/dev/null 2>&1
    systemctl restart "wg-quick@$WG_IF"
    ip link show "$WG_IF" >/dev/null 2>&1 || die "The VPN did not start. Check:  journalctl -u wg-quick@$WG_IF"
    ok "VPN is running and will start automatically after reboots"
  fi

  if (( devices == 1 && reinstall == 0 )); then
    add_device phone full >/dev/null
    add_device pc full >/dev/null
    write_export phone "$(client_conf phone)" >/dev/null
    write_export pc "$(client_conf pc)" >/dev/null
    ok "Created devices: phone, pc"
  fi

  echo
  printf '%s  Done! Your server "%s" is ready.%s\n\n' "$C_B$C_G" "$ORBIT_NAME" "$C_0"
  cat <<EOF
  ${C_B}IMPORTANT - open the VPN port in your cloud firewall:${C_0}
    allow incoming ${C_B}UDP $ORBIT_PORT${C_0}${ORBIT_ALT_PORT:+ and ${C_B}UDP $ORBIT_ALT_PORT${C_0}} from anywhere (0.0.0.0/0).
    Oracle Cloud: Networking > Virtual Cloud Networks > your VCN > Security Lists > Add Ingress Rules.
    Vultr / DigitalOcean / Hetzner: only needed if you turned on their firewall.

  ${C_B}Next steps${C_0}
    1. Phone:  open Orbit VPN > Add server > Scan QR    ->  ${C_C}sudo orbit show phone${C_0}
    2. PC:     copy ${C_C}$(export_dir)/$(file_safe "$ORBIT_NAME")-pc.conf${C_0} to your PC
               and open it in Orbit VPN for Windows       ->  ${C_C}sudo orbit show pc --text${C_0}
    3. Home PC you want to reach from anywhere (optional):  ${C_C}sudo orbit add home-pc --home${C_0}
    4. Test this server's speed:                             ${C_C}sudo orbit speedtest${C_0}

EOF
  if [[ -d $CLIENTS_DIR/phone ]] && command -v qrencode >/dev/null 2>&1; then
    echo "  ${C_B}Your phone's QR code (scan it in the Orbit VPN app):${C_0}"
    client_conf phone | qrencode -t ansiutf8 -l L -m 2
  fi
}

add_device() { # $1 = name, $2 = full|home   (prints the device dir)
  local n=$1 role=$2 dir used i ip=""
  dir="$CLIENTS_DIR/$n"
  [[ ! -e $dir ]] || die "A device named '$n' already exists. Pick another name or run: sudo orbit show $n"
  used=" $(cat "$CLIENTS_DIR"/*/ip 2>/dev/null | tr '\n' ' ' || true) "
  for (( i = 2; i <= 254; i++ )); do
    if [[ $used != *" $i "* ]]; then ip=$i; break; fi
  done
  [[ -n $ip ]] || die "This server already has the maximum of 253 devices."
  mkdir -p "$dir"
  chmod 700 "$dir"
  (
    umask 077
    wg genkey > "$dir/private.key"
    wg pubkey < "$dir/private.key" > "$dir/public.key"
    wg genpsk > "$dir/psk.key"
    echo "$ip" > "$dir/ip"
    echo "$role" > "$dir/role"
  )
  render_server_conf
  apply_server_conf
  echo "$dir"
}

cmd_add() {
  local n="" role=full
  while (( $# )); do
    case $1 in
      --home) role=home; shift ;;
      --full) role=full; shift ;;
      -*) die "Unknown option for add: $1" ;;
      *) [[ -z $n ]] || die "Only one device name, please."; n=$1; shift ;;
    esac
  done
  [[ -n $n ]] || die "Give the device a name, e.g.:  sudo orbit add phone"
  valid_device_name "$n" || die "Device names: letters, numbers, - and _ only (max 24), e.g. phone, laptop, home-pc"
  need_root add
  load_env
  add_device "$n" "$role" >/dev/null
  if [[ $role == home ]]; then
    ok "Added home PC '$n'"
    echo "   This PC will be reachable from your other devices at ${C_B}${ORBIT_SUBNET4}.$(<"$CLIENTS_DIR/$n/ip")${C_0}"
    echo "   (while they are connected to this server). Its normal internet is not changed."
  else
    ok "Added device '$n' (full VPN: all its internet goes through this server)"
  fi
  cmd_show "$n"
}

cmd_show() {
  local n="" mode=both
  while (( $# )); do
    case $1 in
      --qr) mode=qr; shift ;;
      --text) mode=text; shift ;;
      -*) die "Unknown option for show: $1" ;;
      *) n=$1; shift ;;
    esac
  done
  [[ -n $n ]] || die "Which device? e.g.:  sudo orbit show phone"
  need_root show
  load_env
  [[ -d $CLIENTS_DIR/$n ]] || die "No device named '$n'. See: sudo orbit list"
  local conf file
  conf=$(client_conf "$n")
  file=$(write_export "$n" "$conf")
  echo
  if [[ $mode != text ]]; then
    if command -v qrencode >/dev/null 2>&1; then
      printf '%s\n' "$conf" | qrencode -t ansiutf8 -l L -m 2
      echo "  Scan this with: Orbit VPN app > Add server > Scan QR  (the official WireGuard app works too)"
      echo "  If the code looks broken, make the terminal window wider or zoom out."
    else
      warn "qrencode is not installed, showing text only."
      mode=text
    fi
  fi
  if [[ $mode != qr ]]; then
    echo
    echo "${C_D}----- $n.conf -----${C_0}"
    printf '%s\n' "$conf"
    echo "${C_D}-------------------${C_0}"
  fi
  echo
  echo "  Saved: $file  (+ .png QR image)"
  echo "  Copy to your PC:  scp ${SUDO_USER:-root}@$ORBIT_ENDPOINT:$file ."
}

cmd_list() {
  need_root list
  load_env
  local dump="" dir n role ip pub line hs rx tx
  if [[ $SKIP_SYSTEM != 1 ]] && ip link show "$WG_IF" >/dev/null 2>&1; then
    dump=$(wg show "$WG_IF" dump | tail -n +2)
  fi
  printf '%s%-18s %-5s %-14s %-12s %11s %11s%s\n' "$C_B" "DEVICE" "ROLE" "VPN IP" "LAST SEEN" "DOWNLOADED" "UPLOADED" "$C_0"
  for dir in "$CLIENTS_DIR"/*/; do
    [[ -d $dir ]] || continue
    dir=${dir%/}
    n=$(basename "$dir"); role=$(<"$dir/role"); ip=$(<"$dir/ip"); pub=$(<"$dir/public.key")
    line=$(grep -F -- "$pub" <<<"$dump" || true)
    hs=$(awk '{print $5}' <<<"$line"); rx=$(awk '{print $6}' <<<"$line"); tx=$(awk '{print $7}' <<<"$line")
    printf '%-18s %-5s %-14s %-12s %11s %11s\n' "$n" "$role" "${ORBIT_SUBNET4}.$ip" "$(time_ago "${hs:-0}")" "$(human_bytes "${tx:-0}")" "$(human_bytes "${rx:-0}")"
  done
}

cmd_remove() {
  local n=${1:-}
  [[ -n $n ]] || die "Which device? e.g.:  sudo orbit remove phone"
  valid_device_name "$n" || die "Invalid device name."
  need_root remove
  load_env
  [[ -d $CLIENTS_DIR/$n ]] || die "No device named '$n'."
  rm -rf -- "${CLIENTS_DIR:?}/$n"
  render_server_conf
  apply_server_conf
  rm -f -- "$(export_dir)/$(file_safe "$ORBIT_NAME")-$n".{conf,png} 2>/dev/null || true
  ok "Removed '$n'. It can no longer connect."
}

cmd_status() {
  need_root status
  load_env
  echo "${C_B}Orbit VPN server v$ORBIT_VERSION${C_0}"
  echo "  Name:      $ORBIT_NAME ($ORBIT_COUNTRY)"
  echo "  Address:   $ORBIT_ENDPOINT   UDP $ORBIT_PORT${ORBIT_ALT_PORT:+ and $ORBIT_ALT_PORT}"
  echo "  DNS:       $ORBIT_DNS"
  echo "  Devices:   $(find "$CLIENTS_DIR" -mindepth 1 -maxdepth 1 -type d | wc -l)"
  if [[ $SKIP_SYSTEM != 1 ]]; then
    if ip link show "$WG_IF" >/dev/null 2>&1; then
      echo "  VPN:       ${C_G}running${C_0}"
    else
      echo "  VPN:       ${C_R}stopped${C_0}  (start it: sudo systemctl restart wg-quick@$WG_IF)"
    fi
  fi
}

cmd_set() {
  local key=${1:-} val=${2:-}
  [[ -n $key && -n $val ]] || die "Usage: sudo orbit set name|country|endpoint|dns VALUE"
  need_root set
  load_env
  case $key in
    name) ORBIT_NAME=$(clean_text "$val") ;;
    country)
      val=$(printf '%s' "$val" | tr '[:lower:]' '[:upper:]')
      [[ $val =~ ^[A-Z]{2}$ ]] || die "Country must be a 2-letter code like IN, SG, US."
      ORBIT_COUNTRY=$val ;;
    endpoint) ORBIT_ENDPOINT=$(clean_text "$val") ;;
    dns) ORBIT_DNS=$(clean_text "$val") ;;
    *) die "You can set: name, country, endpoint, dns" ;;
  esac
  save_env
  ok "Saved. Devices need the updated config: run  sudo orbit show <device>  and re-import it."
}

cmd_speedtest() {
  need_root speedtest
  info "Testing this server's own internet speed with Cloudflare (about 20 seconds)..."
  local down up
  down=$(curl -s -o /dev/null --max-time 15 -w '%{speed_download}' 'https://speed.cloudflare.com/__down?bytes=200000000' || true)
  up=$(head -c 50000000 /dev/zero | curl -s -o /dev/null --max-time 15 -w '%{speed_upload}' -X POST --data-binary @- 'https://speed.cloudflare.com/__up' || true)
  awk -v d="${down:-0}" -v u="${up:-0}" 'BEGIN {
    printf "  Download: %.0f Mbit/s\n  Upload:   %.0f Mbit/s\n", d * 8 / 1000000, u * 8 / 1000000 }'
  echo "  Your VPN speed is the LOWER of this and your own internet speed."
}

cmd_uninstall() {
  need_root uninstall
  local answer=""
  read -r -p "This removes Orbit VPN and all device keys from this server. Type YES to continue: " answer
  [[ $answer == YES ]] || die "Cancelled."
  if [[ $SKIP_SYSTEM != 1 ]]; then
    systemctl disable --now "wg-quick@$WG_IF" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$CONF_DIR" "$WG_CONF" "$SYSCTL_FILE"
  rm -f -- "$BIN_PATH"
  ok "Orbit VPN removed. (Exported files in ~/orbit-configs were left in place.)"
}

cmd_help() {
  sed -n '3,22p' "${BASH_SOURCE[0]}" 2>/dev/null | sed 's/^# \{0,1\}//' || true
  echo "  Install options: --name \"Mumbai\" --country IN --endpoint vpn.example.com"
  echo "                   --port 51820 --dns \"1.1.1.1, 1.0.0.1\" --no-443 --no-devices"
}

main() {
  local cmd=${1:-}
  shift || true
  if [[ -z $cmd ]]; then
    # "sudo bash orbit-server.sh" on a fresh server simply installs.
    if [[ -f $ENV_FILE ]]; then cmd=help; else cmd=install; fi
  fi
  case $cmd in
    install)          cmd_install "$@" ;;
    add)              cmd_add "$@" ;;
    show|qr)          cmd_show "$@" ;;
    list|ls)          cmd_list ;;
    remove|rm|del)    cmd_remove "$@" ;;
    status)           cmd_status ;;
    set)              cmd_set "$@" ;;
    speedtest|speed)  cmd_speedtest ;;
    uninstall)        cmd_uninstall ;;
    version|-v|--version) echo "orbit $ORBIT_VERSION" ;;
    help|-h|--help)   cmd_help ;;
    *) die "Unknown command '$cmd'. Try: orbit help" ;;
  esac
}

main "$@"
