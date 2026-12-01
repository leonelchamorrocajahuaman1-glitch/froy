# Berrywell en Oracle Cloud Always Free

Todo se instala solo con `cloud-init.sh`. Tú solo creas la cuenta y la máquina.

## Límites Always Free que respeta esta instalación

Según la documentación de Oracle (diciembre 2026):

- **Ampere A1** (`VM.Standard.A1.Flex`): 2 OCPU y 12 GB de memoria en total en la cuenta. Esta guía usa una sola instancia de 2 OCPU y 12 GB.
- **Almacenamiento**: 200 GB de volúmenes (boot + bloque) y 5 copias de volumen gratis. La instancia usa el disco de arranque por defecto (unos 47–50 GB).
- **Tráfico de salida**: 10 TB al mes.
- Las instancias Always Free **solo se crean en la región de inicio**, que no se puede cambiar.
- Oracle puede **recuperar instancias inactivas**: si durante 7 días el uso de CPU (percentil 95), red y memoria está por debajo del 20 %. Por eso conviene guardar copias fuera de la máquina (ver abajo).

## Lo que haces tú

1. **Crea la cuenta** en https://signup.cloud.oracle.com. Te pedirá un correo, un teléfono y una tarjeta para verificar tu identidad; no se cobra mientras no actualices la cuenta. Elige como **región de inicio** una cercana (por ejemplo *Brazil East (São Paulo)*, *Chile Central (Santiago)* o *US East (Ashburn)*). **No** actives "Pay As You Go".
2. **Crea la instancia**: Menú → Compute → Instances → **Create instance**.
   - Name: `berrywell`.
   - Image: **Canonical Ubuntu 24.04** (o 22.04).
   - Shape: **Ampere → VM.Standard.A1.Flex**, **2 OCPU** y **12 GB**. Debe aparecer la etiqueta *Always Free-eligible*.
   - Networking: deja la VCN y la subred pública que propone, con **Assign a public IPv4 address** activado.
   - SSH keys: *Generate a key pair* y descarga la clave privada (guárdala; sirve para emergencias).
   - Boot volume: deja el tamaño por defecto.
   - **Show advanced options → Management → Paste cloud-init script**: pega el contenido de `cloud-init.sh` **después de cambiar** tu correo y tu contraseña del panel. No compartas ese texto.
   - Pulsa **Create**. Si sale *Out of capacity*, prueba otro *availability domain* o inténtalo más tarde.
3. **Abre los puertos web**: en la instancia → *Subnet* → *Security Lists* → *Default Security List* → **Add Ingress Rules**:
   - Source CIDR `0.0.0.0/0`, protocolo TCP, puerto destino `80`.
   - Source CIDR `0.0.0.0/0`, protocolo TCP, puerto destino `443`.
4. Copia la **Public IP address** de la instancia.

Tras unos 5–10 minutos la tienda queda en `https://<IP-con-guiones>.sslip.io`. Por ejemplo, la IP `129.151.10.20` se convierte en `https://129-151-10-20.sslip.io`. El certificado HTTPS se obtiene solo y se reintenta cada 5 minutos hasta que los puertos estén abiertos.

## Qué instala el script

- Node.js 22, Nginx, SQLite y Certbot (Let's Encrypt).
- Código en `/opt/berrywell/app` (rama `claude/practical-lamport-afgcus`).
- Datos persistentes en `/var/lib/berrywell` (base de datos y fotos).
- Servicio `berrywell` de systemd que arranca con la máquina y se reinicia si falla.
- Variables en `/etc/berrywell/berrywell.env` (solo root). La contraseña inicial se borra de ahí en cuanto se crea el usuario del panel.
- Puertos 80 y 443 abiertos en el cortafuegos de Ubuntu.
- Copias diarias a las 04:15 en `/var/backups/berrywell` (14 días).

## Comandos útiles (por SSH o Cloud Shell)

```bash
sudo journalctl -u berrywell -f
```

```bash
sudo berrywell-backup
```

```bash
sudo berrywell-update
```

```bash
sudo tail -n 80 /var/log/berrywell-setup.log
```

## Copias fuera de la máquina

Las copias diarias viven en el mismo disco. Para protegerte si Oracle recupera la instancia:

- Crea de vez en cuando una **copia del volumen de arranque** (instancia → Boot volume → Boot volume backups → Create). Tienes 5 gratis; borra las antiguas para no pasar de 5. No asignes políticas de copia automáticas.
- O descarga la última copia a tu computadora:

```bash
scp -i tu-clave.key -r ubuntu@TU_IP:/var/backups/berrywell ./copias-berrywell
```

(La copia de `/var/backups` es de root; primero ejecuta `sudo cp -r /var/backups/berrywell /home/ubuntu/ && sudo chown -R ubuntu /home/ubuntu/berrywell`.)
