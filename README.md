# Berrywell — tienda virtual

Tienda en línea de smoothie bowls con:

- **Portada original**: la palabra dividida "BERRY / BOWL", los bowls que entran y salen, los colores pastel y el slider automático. Ahora muestra los productos marcados "en portada" desde la base de datos.
- **Tienda**: catálogo con buscador y filtros por categoría, ficha de cada producto, carrito, checkout, confirmación y seguimiento del pedido.
- **WhatsApp**: botón flotante en todas las páginas de la tienda (`https://wa.me/51951722824` con el mensaje de bienvenida) y envío del pedido con el mensaje ya escrito.
- **Panel de administración** en `/admin`: resumen de ventas con gráficos, pedidos, productos, categorías, clientes, configuración y usuarios.

No usa dependencias externas: es Node.js con su base de datos SQLite integrada (`node:sqlite`).

## Requisitos

- Node.js **22.13 o superior** (probado con 22.23).
- Un disco persistente para la carpeta `data/` (base de datos y fotos subidas).

## Ejecutar en local

```bash
ADMIN_EMAIL=tu@correo.com ADMIN_PASSWORD="UnaClaveSegura2026" npm start
```

Abre `http://localhost:3000` para la tienda y `http://localhost:3000/admin` para el panel.

- En el **primer arranque** se crea la base de datos con 6 productos y 2 categorías, y el usuario propietario.
- Si no defines `ADMIN_PASSWORD`, se genera una contraseña y se guarda en `data/ADMIN_CREDENTIALS.txt`. Cámbiala desde **Configuración → Tu contraseña** y borra ese archivo.
- Para crear otro usuario o restablecer una contraseña:

```bash
npm run create-admin -- --email tu@correo.com --password "OtraClaveSegura2026" --role owner
```

### Probar el panel con datos de ejemplo

```bash
npm run seed:demo -- --yes
```

Agrega 60 pedidos ficticios ("Cliente Demo …"). Úsalo solo en una copia de prueba, nunca en la tienda real.

## Variables de entorno

| Variable | Para qué sirve | Valor por defecto |
|---|---|---|
| `PORT` | Puerto HTTP | `3000` |
| `HOST` | Interfaz de red | `0.0.0.0` |
| `DATA_DIR` | Carpeta de la base de datos y las fotos | `./data` |
| `ADMIN_EMAIL` | Correo del primer propietario | `admin@berrywell.pe` |
| `ADMIN_PASSWORD` | Contraseña del primer propietario (mín. 10 caracteres, letras y números) | se genera |
| `TRUST_PROXY` | Pon `1` detrás de un proxy HTTPS (Render, Railway, Nginx) para cookies seguras y la IP real | vacío |

## Desplegar

Funciona en cualquier servicio que ejecute Node.js 22 con un disco persistente:

1. Comando de inicio: `npm start` (no hay paso de compilación ni `npm install` obligatorio).
2. Monta un volumen persistente y apunta `DATA_DIR` a él (por ejemplo `/data`).
3. Define `ADMIN_EMAIL`, `ADMIN_PASSWORD` y `TRUST_PROXY=1`.
4. Sirve el sitio con HTTPS (el proveedor suele darlo). Las cookies del panel se marcan `Secure` automáticamente.

Con Docker:

```bash
docker build -t berrywell .
```

```bash
docker run -d -p 3000:3000 -v berrywell-data:/data -e ADMIN_EMAIL=tu@correo.com -e ADMIN_PASSWORD="UnaClaveSegura2026" berrywell
```

**Copia de seguridad**: copia la carpeta `DATA_DIR` completa (`berrywell.db`, `berrywell.db-wal` y `uploads/`).

## Seguridad

- Contraseñas con hash **scrypt** y sal aleatoria; nunca se guardan en texto plano.
- Sesiones en cookie `HttpOnly`, `SameSite=Strict` y `Secure` con HTTPS, de 12 horas, guardadas como hash en la base de datos.
- Todas las rutas `/api/admin/*` y la página `/admin` exigen sesión; los cambios exigen además un token CSRF.
- Roles: **propietario** (todo) y **personal** (pedidos, clientes, resumen y stock; no puede cambiar precios, productos, configuración ni usuarios).
- Bloqueo tras 5 intentos de inicio de sesión fallidos en 15 minutos y límite de pedidos por conexión.
- El servidor valida todos los formularios y recalcula precios y stock; nunca confía en los totales que envía el navegador.
- Cabeceras de seguridad: CSP estricta, `X-Frame-Options`, `nosniff`, `Referrer-Policy` y HSTS con HTTPS.
- Las fotos subidas se validan por su contenido (JPG, PNG, WebP, AVIF; máx. 3 MB tras reducirlas en el navegador) y se guardan con nombre aleatorio.

## Cómo funciona un pedido

1. El cliente arma el carrito y completa nombre, teléfono, entrega y pago.
2. El servidor valida, descuenta stock, registra al cliente por su teléfono y crea el pedido con un código como `BW-7K3M9QXA`.
3. La confirmación muestra el botón **Enviar pedido por WhatsApp**, que abre WhatsApp con el mensaje listo. El cliente lo revisa y lo envía; nada se envía solo.
4. En el panel, el pedido aparece como **Pendiente**. Cambia su estado a confirmado, preparando, enviado, entregado o cancelado (cancelar devuelve el stock).
5. El cliente ve el estado en `/pedido/CÓDIGO`.

Ejemplo del mensaje:

```
Hola, quiero realizar el siguiente pedido:

Pedido: BW-7K3M9QXA
Cliente: Ana Torres

🥣 Berry Bowl Ruby x2 — S/29.90 (S/14.95 c/u)
🥭 Peach Bowl Mango x1 — S/15.90 (S/15.90 c/u)

Total: S/45.80

Entrega: Recojo en tienda
Pago: Efectivo

Por favor, confirmen mi pedido.
```

## Pruebas

```bash
npm test
```

13 pruebas de la API: rutas protegidas, CSRF, hash de contraseñas, mensaje de WhatsApp, validación, stock, estados, permisos por rol, configuración, estadísticas, lectura de archivos fuera de `public/` y bloqueo de inicio de sesión.

## Estructura

```
server.js            arranque del servidor
src/app.js           rutas de la API, páginas y archivos estáticos
src/db.js            esquema SQLite, datos iniciales y configuración
src/auth.js          contraseñas, sesiones y primer administrador
src/orders.js        códigos de pedido y mensaje de WhatsApp
src/validate.js      validación de formularios
src/http.js          utilidades HTTP, router y límites de peticiones
public/              tienda (index.html, css/, js/, assets/, fonts/)
public/admin/        panel de administración
scripts/             crear administradores y datos de prueba
test/                pruebas automáticas
```
