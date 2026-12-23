#!/usr/bin/env bash
# Instala (o actualiza) mensajes en un VPS Ubuntu (probado para OVH VPS-1, Ubuntu 26.04 LTS).
#
# Uso, en el servidor, con el usuario normal (ubuntu):
#   bash instalar.sh
#
# Hace todo lo del servidor: sistema, hora de Chile, swap de 2 GB, firewall, Node 22, Caddy (HTTPS),
# baja el proyecto de GitHub (con una deploy key de solo lectura), lo compila, pone los datos de
# ~/datos.tgz (sin la sesión de WhatsApp), crea el .env, el servicio de systemd y el HTTPS.
# Correrlo de nuevo actualiza: baja los cambios, compila y reinicia (no toca los datos ni el .env).
#
# Variables opcionales: DOMINIO=panel.midominio.cl (si no, usa <ip-con-guiones>.sslip.io).
set -euo pipefail

# Al actualizar, git cambia este mismo archivo mientras corre: se corre una copia.
if [ -z "${MENSAJES_COPIA:-}" ]; then
  copia="$(mktemp)"
  cp "$0" "$copia"
  MENSAJES_COPIA=1 exec bash "$copia" "$@"
fi

RAMA="${RAMA:-claude/amazing-brown-oqi3u5}"
REPO="git@github.com:elnoid/mensajes.git"
DIR="$HOME/mensajes"
USUARIO="$(id -un)"
DATOS="$HOME/datos.tgz"

paso() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
ojo() { printf '\033[1;33m%s\033[0m\n' "$*"; }
falla() { printf '\n\033[1;31m%s\033[0m\n' "$*"; exit 1; }

[ "$(id -u)" -ne 0 ] || falla "Córrelo con tu usuario normal (ubuntu), no como root: bash instalar.sh"
sudo -v || falla "Este usuario necesita poder usar sudo."
# Para no cruzarse con una actualización pedida desde Claude (actualizar.sh).
exec 9> "$HOME/.mensajes.lock"
flock -n 9 || falla "Hay otra instalación en marcha. Espera a que termine y vuelve a correr esto."

paso "1/9 Actualizando el sistema (puede tardar unos minutos)"
sudo apt-get update -q
sudo DEBIAN_FRONTEND=noninteractive apt-get upgrade -y -q
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q git build-essential curl ca-certificates ufw caddy
sudo timedatectl set-timezone America/Santiago

paso "2/9 Memoria de respaldo (swap de 2 GB)"
if grep -q '^/swapfile ' /proc/swaps; then
  echo "Ya estaba."
else
  [ -f /swapfile ] || sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile >/dev/null
  sudo swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

paso "3/9 Firewall: solo SSH y web"
sudo ufw allow OpenSSH >/dev/null
sudo ufw allow 80/tcp >/dev/null
sudo ufw allow 443/tcp >/dev/null
sudo ufw --force enable >/dev/null
sudo ufw status | head -n 1

paso "4/9 Node 22"
node_ok() { command -v node >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ]; }
if ! node_ok; then
  if curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource.sh && sudo -E bash /tmp/nodesource.sh; then
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q nodejs
  else
    ojo "NodeSource no respondió para esta versión de Ubuntu; pruebo con el Node de Ubuntu."
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q nodejs npm
  fi
fi
node_ok || falla "No se pudo instalar Node 22 o más nuevo (quedó $(node -v 2>/dev/null || echo 'sin Node')). Copia este mensaje y mándalo."
echo "Node $(node -v), npm $(npm -v)"

paso "5/9 Acceso de solo lectura al repositorio en GitHub"
mkdir -p "$HOME/.ssh" && chmod 700 "$HOME/.ssh"
[ -f "$HOME/.ssh/id_ed25519" ] || ssh-keygen -q -t ed25519 -N "" -C "servidor-mensajes" -f "$HOME/.ssh/id_ed25519"
grep -q '^github.com ' "$HOME/.ssh/known_hosts" 2>/dev/null || ssh-keyscan -t ed25519 github.com 2>/dev/null >> "$HOME/.ssh/known_hosts"
github_ok() {
  local salida
  salida="$(ssh -T -o BatchMode=yes git@github.com 2>&1 || true)"
  [[ "$salida" == *"successfully authenticated"* ]]
}
until github_ok; do
  echo
  ojo "Falta darle permiso a este servidor en GitHub. Copia esta línea completa:"
  echo
  cat "$HOME/.ssh/id_ed25519.pub"
  echo
  echo "En GitHub: repositorio elnoid/mensajes → Settings → Deploy keys → Add deploy key."
  echo "Título: servidor OVH. Pega la línea en «Key». NO marques «Allow write access». Guarda."
  read -r -p "Cuando la hayas guardado, presiona Enter aquí... " _
done
echo "GitHub OK."

paso "6/9 Bajando y compilando el proyecto"
if [ -d "$DIR/.git" ]; then
  git -C "$DIR" fetch -q origin "$RAMA"
  git -C "$DIR" checkout -q "$RAMA"
  git -C "$DIR" merge -q --ff-only FETCH_HEAD
else
  git clone -q -b "$RAMA" "$REPO" "$DIR"
fi
if ! cmp -s "$0" "$DIR/deploy/instalar.sh"; then
  echo "El instalador también cambió: sigo con el nuevo."
  MENSAJES_COPIA='' RAMA="$RAMA" exec bash "$DIR/deploy/instalar.sh"
fi
cd "$DIR"
npm ci --no-audit --no-fund
npm run build

paso "7/9 Datos (base, cuentas, flujos, banco y media)"
if [ -f "$DIR/data/app.db" ]; then
  echo "Ya hay datos en el servidor: no se tocan."
elif [ -f "$DATOS" ]; then
  # Nunca la sesión de WhatsApp del computador: en el servidor se escanea un QR nuevo.
  tar -xzf "$DATOS" -C "$DIR" --exclude='data/auth_state' --exclude='data/auth_state/*'
  [ -f "$DIR/data/app.db" ] || falla "En $DATOS no venía data/app.db. Revisa que lo hayas creado en la carpeta del proyecto."
  echo "Datos puestos."
else
  falla "No encontré $DATOS. Súbelo desde tu computador (scp datos.tgz ubuntu@TU_IP:~/) y vuelve a correr: bash instalar.sh"
fi
chmod -R go-rwx "$DIR/data"

if [ ! -f "$DIR/.env" ]; then
  echo
  read -r -s -p "Pega tu clave de Anthropic, solo para administradores (no se verá al pegarla) y presiona Enter. Vacía = sin IA: " CLAVE
  echo
  (
    umask 077
    {
      echo "LOG_LEVEL=info"
      echo "DATA_DIR=./data"
      if [ -n "$CLAVE" ]; then echo "ANTHROPIC_API_KEY=$CLAVE"; fi
      echo "PANEL_PUERTO=3000"
      echo "PANEL_HOST=127.0.0.1"
      echo "PANEL_HTTPS=1"
    } > "$DIR/.env"
  )
  unset CLAVE
  echo ".env creado."
else
  echo ".env ya existía: no se toca."
fi

paso "8/9 Servicio (arranca solo y se reinicia si se cae)"
sudo tee /etc/systemd/system/mensajes.service >/dev/null <<EOF
[Unit]
Description=mensajes (bot de WhatsApp y panel)
After=network-online.target
Wants=network-online.target

[Service]
User=$USUARIO
WorkingDirectory=$DIR
Environment=ACTUALIZADOR_RAMA=$RAMA
ExecStart=$(command -v node) dist/index.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
# Actualizar desde Claude: el panel solo deja un pedido en data/ y este servicio aparte lo instala.
sudo tee /etc/systemd/system/mensajes-actualizar.service >/dev/null <<EOF
[Unit]
Description=Actualiza mensajes a lo pedido desde Claude

[Service]
Type=oneshot
User=$USUARIO
WorkingDirectory=$HOME
Environment=RAMA=$RAMA DIR=$DIR
ExecStart=/bin/bash $DIR/deploy/actualizar.sh
Nice=10
TimeoutStartSec=40min
TimeoutStopSec=5min
EOF
sudo tee /etc/systemd/system/mensajes-actualizar.path >/dev/null <<EOF
[Unit]
Description=Espera pedidos de actualización de mensajes

[Path]
PathExists=$DIR/data/actualizacion/pedido

[Install]
WantedBy=multi-user.target
EOF
SYSTEMCTL="$(command -v systemctl)"
permiso="$(mktemp)"
echo "$USUARIO ALL=(root) NOPASSWD: $SYSTEMCTL stop mensajes, $SYSTEMCTL start mensajes" > "$permiso"
sudo visudo -cqf "$permiso" || falla "No se pudo preparar el permiso para reiniciar el bot."
sudo install -m 440 -o root -g root "$permiso" /etc/sudoers.d/mensajes-actualizar
rm -f "$permiso"
sudo systemctl daemon-reload
sudo systemctl enable -q mensajes
sudo systemctl enable -q --now mensajes-actualizar.path
sudo systemctl restart mensajes
for _ in $(seq 1 30); do
  curl -fsS -o /dev/null http://127.0.0.1:3000/login 2>/dev/null && break
  sleep 1
done
curl -fsS -o /dev/null http://127.0.0.1:3000/login \
  || falla "El bot no levantó el panel. Manda lo que muestre: sudo journalctl -u mensajes -n 50 --no-pager"
echo "Bot corriendo."

paso "9/9 HTTPS del panel"
if [ -z "${DOMINIO:-}" ]; then
  IP="$(curl -4 -fsS https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')"
  DOMINIO="${IP//./-}.sslip.io"
fi
printf '%s {\n\treverse_proxy 127.0.0.1:3000\n}\n' "$DOMINIO" | sudo tee /etc/caddy/Caddyfile >/dev/null
sudo systemctl restart caddy
ok=0
for _ in $(seq 1 45); do
  if curl -fsS -o /dev/null "https://$DOMINIO/login" 2>/dev/null; then ok=1; break; fi
  sleep 2
done
[ "$ok" = 1 ] || ojo "El certificado HTTPS aún no está listo; espera un par de minutos y abre la dirección igual."

printf '\n\033[1;32mListo. Panel: https://%s\033[0m\n' "$DOMINIO"
echo "1. Entra con tu usuario y clave de siempre."
echo "2. En «Flujos», revisa que el interruptor de Costura esté ROJO antes de conectar el número."
echo "3. Números por QR: entra al número y escanea el QR desde WhatsApp → Dispositivos vinculados;"
echo "   en esa lista, cierra la sesión vieja del computador."
echo "4. Números por la API oficial: Cuentas → «Conexión con Meta» (una sola vez; ahí está la dirección"
echo "   del webhook: https://$DOMINIO/meta/webhook) y luego Números → «API oficial de WhatsApp»."
echo "   Guía completa: docs/guia-api-oficial.md"
echo "Para actualizar más adelante: pídeselo a Claude (docs/mcp.md) o corre bash ~/mensajes/deploy/instalar.sh"
