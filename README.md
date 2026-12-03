# A&C Aura Cleaning — web, reservas y panel

Web bilingüe (ES/EN) con reservas en línea, base de datos SQLite y panel de administración.
El inventario del documento y la arquitectura están en [PLAN.md](PLAN.md).

## Arrancar

Necesita Node.js 22.5 o superior (usa `node:sqlite`, que viene incluido).

```powershell
npm install
copy .env.example .env   # y rellena SESSION_SECRET, ADMIN_USER y ADMIN_PASSWORD (10+ caracteres)
npm start                # http://localhost:3000  ·  panel: http://localhost:3000/admin/
npm test                 # 14 pruebas: reservas, cupos, panel, seguridad, recordatorios
```

Encargados de reservas (el dueño ya se crea desde `.env`):

```powershell
npm run add-admin -- encargado1 "una-contraseña-larga"
```

## Cómo funciona

- **Equipo inicial:** al arrancar por primera vez se crean 8 empleados («Empleado 1…8», cámbialo con `STAFF_COUNT` en `.env`); en el panel, pestaña Equipo, se les cambia el nombre con un clic.
- **Reservas:** lunes a sábado, 08:00, 11:00 y 14:00, desde mañana hasta 60 días. Cada empleado **activo** es un cupo por horario; cuando se llenan, la hora sale deshabilitada. El servidor lo vuelve a comprobar en una transacción, así que dos clientes no pueden tomar el último cupo.
- **Confirmación automática:** si hay cupo, queda `confirmado` y se envía correo + WhatsApp al cliente, y aviso al dueño.
- **Panel (`/admin/`):** filtrar por día/estado, asignar empleado (no deja asignar al mismo empleado dos veces a la misma hora), cambiar estado, botón de WhatsApp con el mensaje listo, alta, baja y cambio de nombre de empleados, historial de mensajes.
- **Completado:** libera el cupo y envía el enlace de reseña de Google.
- **Recordatorio:** cada hora se envían los de las citas de mañana (una sola vez).
- **Reseñas en la web:** con `GOOGLE_PLACES_KEY` y `GOOGLE_PLACE_ID`, se muestran las reseñas de más de 3,5 estrellas; sin ellas la sección no aparece.
- **Cambios y cancelaciones:** por WhatsApp, como pidió el cliente; el encargado cambia el estado en el panel.

## Activar notificaciones (en `.env`)

| Canal | Variables | Sin configurar |
|---|---|---|
| Correo | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `ADMIN_EMAIL` | se registra como `skipped` |
| WhatsApp | `WA_TOKEN`, `WA_PHONE_ID` (WhatsApp Cloud API de Meta), `ADMIN_WHATSAPP` | el panel ofrece el enlace `wa.me` |
| Reseña Google | `GOOGLE_REVIEW_URL` (Perfil de Empresa → "Pedir reseñas") | el mensaje sale sin enlace |

Nota: Meta solo permite texto libre dentro de las 24 h siguientes a un mensaje del cliente; para confirmaciones y recordatorios en frío hay que aprobar **plantillas** en Meta y cambiar `sendWhatsApp` en `notify.js` para usarlas.

## Seguridad

Contraseñas con `scrypt`; sesión firmada en cookie `HttpOnly` + `SameSite=Strict` (+ `Secure` en producción) de 8 h; cambios del panel solo en JSON (anti-CSRF); límite de intentos (login 10/15 min, reservas 10/h por IP); validación de todo en el servidor; consultas parametrizadas; CSP sin scripts en línea, `X-Frame-Options`, HSTS en producción; el panel pinta los datos con `textContent` (sin XSS); la base de datos y `.env` no se sirven. Cada reserva guarda su propio contacto, así que una reserva posterior con el mismo correo no redirige mensajes de otra.

En producción: `NODE_ENV=production`, HTTPS delante (Nginx, Caddy o el hosting), `TRUST_PROXY=1` si hay proxy, y copia de seguridad periódica de `data/aura.db`.

## Pendiente del cliente

- Fotos reales (las actuales son ilustrativas de Wikimedia Commons, con créditos en `credits.html`).
- Credenciales SMTP, WhatsApp Cloud API y Google; dominio y hosting.
- Precios y descuentos de los paquetes (hoy se cotizan por WhatsApp).
