#!/bin/bash
# Pega este script en Oracle Cloud al crear la instancia:
#   Crear instancia → Mostrar opciones avanzadas → Gestión → "Pegar script cloud-init".
# Antes de pegarlo, cambia SOLO las dos líneas marcadas con <-- . No compartas este texto con nadie.

mkdir -p /etc/berrywell
umask 077
cat > /etc/berrywell/install.env <<'EOF'
ADMIN_EMAIL=tu-correo@ejemplo.com          # <-- tu correo (usuario del panel y avisos del certificado HTTPS)
ADMIN_PASSWORD=CambiaEstaClave2026         # <-- contraseña del panel: mínimo 10 caracteres, con letras y números
DOMAIN=
EOF
umask 022

curl -fsSL https://raw.githubusercontent.com/leonelchamorrocajahuaman1-glitch/froy/claude/practical-lamport-afgcus/deploy/oracle/setup.sh -o /root/berrywell-setup.sh
bash /root/berrywell-setup.sh > /var/log/berrywell-setup.log 2>&1
