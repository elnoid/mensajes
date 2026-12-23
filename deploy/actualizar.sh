#!/usr/bin/env bash
# Instala la versión de la rama principal que un administrador pidió desde Claude (docs/mcp.md).
# Lo corre systemd (mensajes-actualizar.service) cuando aparece data/actualizacion/pedido; instalar.sh
# deja todo listo. No actualiza Ubuntu, Node ni Caddy: eso es de instalar.sh.
#
# Compila en una carpeta aparte con el bot andando; recién al final lo detiene, respalda la base, cambia
# los archivos y lo enciende. Si no levanta, vuelve a la versión anterior.
set -euo pipefail

# git cambia este mismo archivo mientras corre: se corre una copia.
if [ -z "${MENSAJES_COPIA:-}" ]; then
  copia="$(mktemp)"
  cp "$0" "$copia"
  MENSAJES_COPIA="$copia" exec bash "$copia" "$@"
fi

RAMA="${RAMA:?falta RAMA}"
DIR="${DIR:-$HOME/mensajes}"
TRABAJO="${TRABAJO:-$HOME/mensajes-actualizacion}"
URL_SALUD="${URL_SALUD:-http://127.0.0.1:3000/login}"
INTENTOS="${INTENTOS:-90}" # segundos para que levante
ESTABLE="${ESTABLE:-15}"   # segundos que debe seguir arriba
CARPETA="$DIR/data/actualizacion"
PEDIDO="$CARPETA/pedido"
RESPALDOS="$DIR/data/respaldos"
umask 077

A="" POR="" DE="" INICIO="$(date -u +%FT%TZ)" MOTIVO="Se interrumpió." CAMBIADO=0 LISTO=0 RESPALDO="" BASE_ANTES=""

# Los textos son fijos y sin comillas; la versión y el usuario se revisan antes de usarlos.
estado() { # estado motivo
  local fin=null
  [ "$1" = en_curso ] || fin="\"$(date -u +%FT%TZ)\""
  printf '{"estado":"%s","detalle":"%s","de":"%s","a":"%s","por":"%s","inicio":"%s","fin":%s}\n' \
    "$1" "$2" "$DE" "$A" "$POR" "$INICIO" "$fin" > "$CARPETA/estado.tmp"
  mv -f "$CARPETA/estado.tmp" "$CARPETA/estado.json"
  echo "==> $1: $2"
}
falla() { MOTIVO="$1"; exit 1; }
servicio() { sudo -n systemctl "$1" mensajes; }
proceso() { systemctl show -p MainPID --value mensajes; }
responde() { curl -fsS -m 5 -o /dev/null "$URL_SALUD" 2>/dev/null; }
salud() {
  local i pid
  for ((i = 0; i < INTENTOS; i++)); do
    if responde; then
      pid="$(proceso)"
      sleep "$ESTABLE"
      responde && [ "$(proceso)" = "$pid" ] && return 0
      return 1
    fi
    sleep 1
  done
  return 1
}
version_base() {
  (cd "$DIR" && node --input-type=commonjs -e '
    const D = require("better-sqlite3");
    console.log(new D("data/app.db", { fileMustExist: true }).pragma("user_version", { simple: true }));')
}

volver() {
  local x bien=1 ahora
  servicio stop || bien=0
  for x in node_modules dist; do
    if [ -e "$TRABAJO/anterior/$x" ]; then
      rm -rf "${DIR:?}/$x"
      mv "$TRABAJO/anterior/$x" "$DIR/$x" || bien=0
    fi
  done
  git -C "$DIR" reset -q --keep "$DE" || bien=0
  # La base solo se restaura si la versión nueva alcanzó a cambiar sus tablas.
  if [ -n "$RESPALDO" ]; then
    ahora="$(version_base)" || ahora=""
    if [ "$ahora" != "$BASE_ANTES" ]; then
      mkdir -p "$RESPALDO/fallida"
      mv "$DIR"/data/app.db* "$RESPALDO/fallida/"
      cp -p "$RESPALDO"/app.db* "$DIR/data/" || bien=0
    fi
  fi
  servicio start || bien=0
  salud || bien=0
  [ "$bien" = 1 ]
}

al_salir() {
  set +e
  trap - EXIT TERM INT
  if [ "$LISTO" = 0 ]; then
    if [ "$CAMBIADO" = 0 ]; then
      estado fallida "$MOTIVO Sigue corriendo la versión anterior."
    elif volver; then
      estado revertida "$MOTIVO Se volvió a la versión anterior."
    else
      estado fallida "$MOTIVO Tampoco se pudo volver a la versión anterior: hay que revisar el servidor."
    fi
  fi
  git -C "$DIR" worktree remove --force "$TRABAJO/nueva" 2>/dev/null
  # Si no se pudo volver, la versión anterior queda ahí para recuperarla a mano.
  if [ ! -e "$TRABAJO/anterior/dist" ] || [ "$LISTO" = 1 ]; then rm -rf "$TRABAJO"; fi
  rm -f "$MENSAJES_COPIA"
  [ "$LISTO" = 1 ]
  exit
}

mkdir -p "$CARPETA"
[ -f "$PEDIDO" ] || { echo "No hay ningún pedido."; exit 0; }
read -r A POR < "$PEDIDO" || true
rm -f "$PEDIDO" # lo primero: si quedara, systemd volvería a empezar
[[ "$A" =~ ^[0-9a-f]{40}$ ]] || { echo "Pedido no válido."; exit 1; }
[[ "$POR" =~ ^[a-z0-9._-]{1,64}$ ]] || POR=""
trap al_salir EXIT
trap 'exit 143' TERM INT

# El mismo candado de instalar.sh.
exec 9> "$HOME/.mensajes.lock"
flock -n 9 || falla "Ya hay otra instalación en marcha en el servidor."
DE="$(git -C "$DIR" rev-parse HEAD)"

estado en_curso "Descargando"
[ "$(git -C "$DIR" symbolic-ref --short -q HEAD)" = "$RAMA" ] || falla "El servidor no está en la rama principal."
[ -z "$(git -C "$DIR" status --porcelain --untracked-files=no)" ] || falla "Hay archivos del programa cambiados a mano en el servidor."
git -C "$DIR" fetch -q origin "+refs/heads/$RAMA:refs/remotes/origin/$RAMA" || falla "No se pudo descargar desde GitHub."
git -C "$DIR" merge-base --is-ancestor "$A" "refs/remotes/origin/$RAMA" 2>/dev/null || falla "Esa versión no está en la rama principal."
git -C "$DIR" merge-base --is-ancestor "$DE" "$A" || falla "Esa versión es más antigua que la instalada."
[ "$DE" != "$A" ] || falla "Esa versión ya estaba instalada."

estado en_curso "Compilando"
rm -rf "$TRABAJO"
git -C "$DIR" worktree prune
mkdir -p "$TRABAJO/anterior"
git -C "$DIR" worktree add -q --detach "$TRABAJO/nueva" "$A" || falla "No se pudo preparar la versión nueva."
(cd "$TRABAJO/nueva" && npm ci --no-audit --no-fund) || falla "No se pudieron instalar las dependencias."
(cd "$TRABAJO/nueva" && npm run build) || falla "La versión nueva no compila."

estado en_curso "Respaldando la base y reiniciando"
BASE_ANTES="$(version_base)" || falla "No se pudo leer la base."
CAMBIADO=1
MOTIVO="No se pudo cambiar de versión."
servicio stop
respaldo="$RESPALDOS/$(date -u +%Y%m%d-%H%M%S)-${DE:0:7}"
mkdir -p "$respaldo"
cp -p "$DIR"/data/app.db* "$respaldo/"
RESPALDO="$respaldo"
for x in node_modules dist; do
  mv "$DIR/$x" "$TRABAJO/anterior/$x"
  mv "$TRABAJO/nueva/$x" "$DIR/$x"
done
git -C "$DIR" merge -q --ff-only "$A"
MOTIVO="La versión nueva no levantó."
servicio start
salud

LISTO=1
estado lista "Actualizado."
# Quedan los 3 respaldos más nuevos.
find "$RESPALDOS" -mindepth 1 -maxdepth 1 -type d | sort -r | tail -n +4 | while read -r viejo; do rm -rf "$viejo"; done
