#!/usr/bin/env bash
# Berrywell — instalación en Oracle Cloud (Always Free, Ampere A1, Ubuntu 22.04/24.04).
# Idempotente: se puede volver a ejecutar sin perder datos.
#
# Variables (se leen del entorno o de /etc/berrywell/install.env):
#   ADMIN_EMAIL        correo del propietario del panel (obligatorio en la primera instalación)
#   ADMIN_PASSWORD     contraseña inicial (mín. 10 caracteres, letras y números)
#   LETSENCRYPT_EMAIL  correo para el certificado HTTPS (por defecto ADMIN_EMAIL)
#   DOMAIN             dominio propio; si está vacío se usa <ip>.sslip.io
#   REPO_URL, BRANCH   origen del código
set -euo pipefail

log() { printf '\n\033[1;35m[berrywell]\033[0m %s\n' "$*"; }
die() { printf '\n\033[1;31m[berrywell] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Ejecuta este script como root (sudo)."

INSTALL_ENV=/etc/berrywell/install.env
# shellcheck disable=SC1090
[ -f "$INSTALL_ENV" ] && . "$INSTALL_ENV"

# La contraseña de ejemplo de cloud-init.sh es pública (está en el repositorio): se descarta y la
# tienda genera una segura en /var/lib/berrywell/ADMIN_CREDENTIALS.txt, legible solo por root.
if [ "${ADMIN_PASSWORD:-}" = "CambiaEstaClave2026" ]; then
  printf '\n[berrywell] AVISO: se ignoró la contraseña de ejemplo; se generará una segura.\n'
  ADMIN_PASSWORD=
fi

REPO_URL="${REPO_URL:-https://github.com/leonelchamorrocajahuaman1-glitch/froy.git}"
BRANCH="${BRANCH:-claude/practical-lamport-afgcus}"
APP_USER=berrywell
APP_DIR=/opt/berrywell/app
DATA_DIR=/var/lib/berrywell
BACKUP_DIR=/var/backups/berrywell
ENV_FILE=/etc/berrywell/berrywell.env
PORT=3000

export DEBIAN_FRONTEND=noninteractive

# ---------- 1. paquetes del sistema ----------
log "Instalando paquetes del sistema"
apt-get update -y
apt-get install -y ca-certificates curl git nginx sqlite3 certbot python3-certbot-nginx \
  iptables-persistent unattended-upgrades

# ---------- 2. Node.js 22 ----------
need_node=1
if command -v node >/dev/null 2>&1; then
  v=$(node -p 'process.versions.node')
  major=${v%%.*}; minor=$(echo "$v" | cut -d. -f2)
  if [ "$major" -gt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -ge 13 ]; }; then need_node=0; fi
fi
if [ "$need_node" -eq 1 ]; then
  log "Instalando Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh
  bash /tmp/nodesource_setup.sh
  apt-get install -y nodejs
fi
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if(!(a>22||(a===22&&b>=13))){console.error("Node "+process.versions.node+" es demasiado antiguo");process.exit(1)}'
log "Node.js $(node -v)"

# ---------- 3. usuario, carpetas y código ----------
id "$APP_USER" >/dev/null 2>&1 || useradd --system --home /opt/berrywell --shell /usr/sbin/nologin "$APP_USER"
mkdir -p /opt/berrywell "$DATA_DIR/uploads" "$BACKUP_DIR" /etc/berrywell
chown -R "$APP_USER:$APP_USER" "$DATA_DIR"
chmod 750 "$DATA_DIR"
chmod 700 "$BACKUP_DIR"

if [ -d "$APP_DIR/.git" ]; then
  log "Actualizando el código ($BRANCH)"
  git -C "$APP_DIR" fetch --depth 1 origin "$BRANCH"
  git -C "$APP_DIR" reset --hard FETCH_HEAD
else
  log "Clonando $REPO_URL ($BRANCH)"
  git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
fi
chown -R root:root "$APP_DIR"
chmod -R a+rX "$APP_DIR"
# Si alguien dejó una carpeta data/ dentro del código, no se usa: los datos viven en $DATA_DIR.

# ---------- 4. variables de entorno ----------
if [ ! -f "$ENV_FILE" ]; then
  log "Creando $ENV_FILE"
  [ -n "${ADMIN_EMAIL:-}" ] || die "Falta ADMIN_EMAIL para crear el usuario del panel."
  umask 077
  cat > "$ENV_FILE" <<EOF
NODE_ENV=production
HOST=127.0.0.1
PORT=$PORT
DATA_DIR=$DATA_DIR
TRUST_PROXY=1
ADMIN_EMAIL=$ADMIN_EMAIL
ADMIN_PASSWORD=${ADMIN_PASSWORD:-}
EOF
  umask 022
fi
chown root:"$APP_USER" "$ENV_FILE"
chmod 640 "$ENV_FILE"

# ---------- 5. servicio systemd ----------
log "Configurando el servicio berrywell"
cat > /etc/systemd/system/berrywell.service <<EOF
[Unit]
Description=Berrywell tienda virtual
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
Group=$APP_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA_DIR
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable berrywell >/dev/null
systemctl restart berrywell

log "Esperando a que la tienda responda"
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PORT/api/store" >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
[ "${ok:-0}" -eq 1 ] || { journalctl -u berrywell -n 50 --no-pager; die "La aplicación no arrancó."; }

# La contraseña inicial solo se necesita para crear al propietario: se borra del archivo.
if grep -q '^ADMIN_PASSWORD=.\+' "$ENV_FILE"; then
  if sqlite3 "$DATA_DIR/berrywell.db" 'SELECT COUNT(*) FROM admins' | grep -qv '^0$'; then
    sed -i 's/^ADMIN_PASSWORD=.*/ADMIN_PASSWORD=/' "$ENV_FILE"
    log "Contraseña inicial eliminada de $ENV_FILE (ya está guardada como hash en la base de datos)."
  fi
fi
[ -f "$INSTALL_ENV" ] && sed -i 's/^ADMIN_PASSWORD=.*/ADMIN_PASSWORD=/' "$INSTALL_ENV" && chmod 600 "$INSTALL_ENV"

# ---------- 6. cortafuegos del sistema (las imágenes de Oracle bloquean 80/443) ----------
log "Abriendo los puertos 80 y 443 en iptables"
for p in 80 443; do
  iptables -C INPUT -p tcp --dport "$p" -m conntrack --ctstate NEW -j ACCEPT 2>/dev/null \
    || iptables -I INPUT 1 -p tcp --dport "$p" -m conntrack --ctstate NEW -j ACCEPT
done
netfilter-persistent save >/dev/null 2>&1 || iptables-save > /etc/iptables/rules.v4

# ---------- 7. dominio y Nginx ----------
if [ -z "${DOMAIN:-}" ]; then
  IP=$(curl -fsS --max-time 10 https://api.ipify.org || curl -fsS --max-time 10 https://ifconfig.me || true)
  [ -n "$IP" ] || die "No se pudo averiguar la IP pública. Define DOMAIN y vuelve a ejecutar."
  DOMAIN="$(echo "$IP" | tr . -).sslip.io"
fi
echo "$DOMAIN" > /etc/berrywell/domain
log "Dominio: $DOMAIN"

LISTEN6=""
[ -s /proc/net/if_inet6 ] && LISTEN6="listen [::]:80;"
cat > /etc/nginx/sites-available/berrywell <<EOF
server {
    listen 80;
    $LISTEN6
    server_name $DOMAIN;

    client_max_body_size 8m;
    gzip on;
    gzip_types text/css application/javascript text/javascript application/json image/svg+xml;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 30s;
    }
}
EOF
ln -sf /etc/nginx/sites-available/berrywell /etc/nginx/sites-enabled/berrywell
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable nginx >/dev/null
systemctl reload nginx || systemctl restart nginx

# ---------- 8. HTTPS con Let's Encrypt (reintenta hasta que el puerto 80 esté abierto en Oracle) ----------
# Si el certbot de apt no arranca (bibliotecas de Python incompatibles), se usa el paquete snap oficial.
if ! certbot --version >/dev/null 2>&1 && command -v snap >/dev/null 2>&1; then
  log "Instalando certbot desde snap"
  apt-get remove -y certbot python3-certbot-nginx || true
  snap install --classic certbot
  ln -sf /snap/bin/certbot /usr/bin/certbot
fi
LE_EMAIL="${LETSENCRYPT_EMAIL:-${ADMIN_EMAIL:-}}"
# Let's Encrypt rechaza los correos de dominios de ejemplo: en ese caso se registra sin correo.
case "$LE_EMAIL" in *@ejemplo.com|*@example.com) LE_EMAIL= ;; esac
if [ -n "$LE_EMAIL" ]; then CERT_ACCOUNT="-m $LE_EMAIL"; else CERT_ACCOUNT="--register-unsafely-without-email"; fi
cat > /usr/local/sbin/berrywell-https <<EOF
#!/usr/bin/env bash
set -e
DOMAIN=\$(cat /etc/berrywell/domain)
if [ -d "/etc/letsencrypt/live/\$DOMAIN" ]; then
  systemctl disable --now berrywell-https.timer >/dev/null 2>&1 || true
  exit 0
fi
certbot --nginx -d "\$DOMAIN" --non-interactive --agree-tos $CERT_ACCOUNT --redirect
systemctl disable --now berrywell-https.timer >/dev/null 2>&1 || true
EOF
chmod 755 /usr/local/sbin/berrywell-https
cat > /etc/systemd/system/berrywell-https.service <<'EOF'
[Unit]
Description=Obtener el certificado HTTPS de Berrywell
After=network-online.target nginx.service

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/berrywell-https
EOF
cat > /etc/systemd/system/berrywell-https.timer <<'EOF'
[Unit]
Description=Reintenta el certificado HTTPS de Berrywell cada 5 minutos

[Timer]
OnBootSec=1min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
if /usr/local/sbin/berrywell-https; then
  log "HTTPS activo: https://$DOMAIN"
else
  log "Aún no se pudo obtener el certificado (¿puertos 80/443 abiertos en la lista de seguridad de Oracle?). Se reintentará cada 5 minutos."
  systemctl enable --now berrywell-https.timer >/dev/null
fi

# ---------- 9. copias de seguridad diarias ----------
log "Configurando copias de seguridad diarias"
cat > /usr/local/sbin/berrywell-backup <<EOF
#!/usr/bin/env bash
# Copia consistente de la base de datos y de las fotos. Conserva 14 días.
set -euo pipefail
STAMP=\$(date +%Y%m%d-%H%M%S)
DEST=$BACKUP_DIR/\$STAMP
mkdir -p "\$DEST"
sqlite3 "$DATA_DIR/berrywell.db" ".backup '\$DEST/berrywell.db'"
tar -C "$DATA_DIR" -czf "\$DEST/uploads.tar.gz" uploads
cp /etc/berrywell/berrywell.env "\$DEST/berrywell.env"
chmod -R go-rwx "\$DEST"
find $BACKUP_DIR -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +
echo "Copia creada en \$DEST"
EOF
chmod 750 /usr/local/sbin/berrywell-backup
cat > /etc/systemd/system/berrywell-backup.service <<'EOF'
[Unit]
Description=Copia de seguridad de Berrywell

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/berrywell-backup
EOF
cat > /etc/systemd/system/berrywell-backup.timer <<'EOF'
[Unit]
Description=Copia de seguridad diaria de Berrywell

[Timer]
OnCalendar=*-*-* 04:15:00
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now berrywell-backup.timer >/dev/null
/usr/local/sbin/berrywell-backup

# ---------- 10. actualización con un comando ----------
cat > /usr/local/sbin/berrywell-update <<EOF
#!/usr/bin/env bash
# Hace una copia, descarga la última versión de la rama y reinicia la tienda.
set -euo pipefail
/usr/local/sbin/berrywell-backup
git -C $APP_DIR fetch --depth 1 origin $BRANCH
git -C $APP_DIR reset --hard FETCH_HEAD
systemctl restart berrywell
sleep 2
curl -fsS http://127.0.0.1:$PORT/api/store >/dev/null && echo "Berrywell actualizado y funcionando."
EOF
chmod 750 /usr/local/sbin/berrywell-update

# ---------- 11. resumen ----------
SCHEME=http
[ -d "/etc/letsencrypt/live/$DOMAIN" ] && SCHEME=https
cat <<EOF

============================================================
 Berrywell instalado
   Tienda:  $SCHEME://$DOMAIN
   Panel:   $SCHEME://$DOMAIN/admin
   Datos:   $DATA_DIR  (base de datos y fotos)
   Copias:  $BACKUP_DIR (diarias, 14 días)
   Logs:    journalctl -u berrywell -f
   Actualizar: sudo berrywell-update
============================================================
EOF
