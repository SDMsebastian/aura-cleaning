# A&C Aura Cleaning — Plan del proyecto

## 1. Información de la empresa (del documento)

| Dato | Valor |
|---|---|
| Nombre comercial | A&C Aura Cleaning |
| Lema (logo) | Cleaning with Excellence |
| Antigüedad | Empresa nueva (no inventar trayectoria) |
| Dirección | C. Gaspar Polanco 111, Santo Domingo (Plus Code F23X+Q5) |
| Zona de servicio | Todo Santo Domingo |
| Teléfono / WhatsApp | +1 829 989 5998 |
| Correo | Probandosdm@gmail.com |
| Facebook | https://www.facebook.com/sebastian.de.jesus.montero |
| Instagram | https://www.instagram.com/sebastiansdm/ |
| Colores | Azul marino (#0E2A52 aprox.) y dorado (#C9A961 aprox.), fondo blanco |
| Servicios | Residencial, Airbnb, oficinas, áreas públicas, comercios, limpieza profunda, ventanas, interiores de nevera, aire acondicionado, mantenimiento, impermeabilización, limpieza de infraestructura |
| Precios | No visibles: cotización por WhatsApp; varían por tamaño, habitaciones y baños |
| Paquetes / descuentos | Propuestos por nosotros; el dueño decide precios después |
| Datos de reserva | Nombre, WhatsApp, correo, dirección exacta, tipo de inmueble, habitaciones, baños, servicio, día y horario |
| Disponibilidad | Según personal activo; un horario ocupado se deshabilita |
| Confirmación | Automática si hay disponibilidad |
| Cancelar / modificar | Por WhatsApp |
| Administración | Dueño + 2 encargados; 8 empleados sin acceso propio |
| Estados | pendiente, confirmado, en proceso, completado (+ cancelado) |
| Notificaciones | Aviso de nueva reserva al admin, confirmación por correo, recordatorio, enlace de reseña Google al completar, botón WhatsApp |
| Testimonios | Reseñas de Google con más de 3,5 estrellas (cuando existan) |
| Idiomas | Español e inglés |
| Fotos | Ilustrativas de internet hasta tener propias |
| Referencia | auralimpieza.com solo para contenido, no diseño |

## 2. Tecnologías y arquitectura

- **Node.js 26** (ya instalado) + **Express** (rutas y estáticos) + **nodemailer** (correo SMTP).
- **Base de datos: SQLite** con `node:sqlite` incluido en Node — un solo archivo `data/aura.db`, sin servidor extra.
- **Frontend:** HTML/CSS/JS estático con el kit de diseño `design-taste-frontend` (tipo *service*), ES/EN con diccionario en `public/i18n.js`.
- **WhatsApp:** botón flotante `wa.me`; mensajes automáticos con la API de WhatsApp Cloud (Meta) si hay token en `.env`, si no, el panel genera enlaces `wa.me` con el mensaje listo.
- **Reseñas Google:** enlace configurable (`GOOGLE_REVIEW_URL`); testimonios vía Google Places API (`GOOGLE_PLACES_KEY`, `GOOGLE_PLACE_ID`) filtrando ≥ 4 estrellas; la sección se oculta si no hay reseñas.
- **Seguridad:** contraseñas con `scrypt`, sesión en cookie firmada HttpOnly/SameSite, cabeceras de seguridad (CSP, etc.), límite de peticiones, validación en servidor, consultas parametrizadas.

```
server.js            API + estáticos
db.js                esquema SQLite y consultas
notify.js            correo, WhatsApp, reseñas
security.js          sesiones, hash, rate limit, cabeceras
public/              web pública (index.html, privacy.html, assets/)
public/admin/        panel de administración
data/                base de datos (no se publica)
test/                pruebas (node --test)
```

### Reglas de disponibilidad
- Horarios fijos por día: 08:00, 11:00, 14:00 (lun–sáb; domingo cerrado).
- Capacidad de cada horario = número de empleados **activos** (el admin activa/desactiva).
- Cuando un horario llega a su capacidad, aparece deshabilitado en el formulario; el servidor lo revalida dentro de una transacción para que dos clientes no tomen el último cupo.
- Al marcar un servicio como **completado**, el empleado queda libre y se envía el enlace de reseña.
