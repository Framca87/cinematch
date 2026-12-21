# CineMatch — Recomendador Personalizado de Películas

Aplicación web full-stack en español para recomendar películas según tu historial de visionado, tu cuenta de **Letterboxd** y tus **plataformas de streaming contratadas**, con privacidad estricta por usuario.

## Características principales

1. **Usuarios, privacidad y autenticación segura**
   - Registro con correo normalizado (`LOWER(TRIM(email))`) e índice `UNIQUE` obligatorio en base de datos.
   - Contraseñas protegidas con `bcrypt` (cost 12 en desarrollo/producción).
   - Sesiones almacenadas mediante hash SHA-256 en base de datos y entregadas en cookies `HttpOnly`, `SameSite=Lax` y `Secure` (en producción).
   - Mensajes genéricos anti-enumeración en registro, inicio de sesión y recuperación de contraseña.
   - **No existe ningún endpoint público de listado de usuarios**: cada usuario solo accede y modifica sus propios datos.

2. **Conexión con Letterboxd e importación**
   - Sincronización mediante nombre de usuario público (feed RSS `/rss/`).
   - Alternativa fiable por subida de archivo **`.zip`** (exportación completa) o **`.csv`** (`watched.csv`, `ratings.csv`, `diary.csv`).
   - Conversión automática de la escala **0.5–5 estrellas** a **1–10** sin generar duplicados respecto al historial manual.

3. **Mis películas vistas**
   - Búsqueda, filtro por origen (`Letterboxd`, `Manual`, `Recomendación`) y ordenación por fecha, nota o título.
   - Alta manual buscando en el catálogo local (y en TMDb si se configura `TMDB_API_KEY`).
   - Edición de puntuación (1–10) y borrado inmediato con recálculo del perfil de gustos.

4. **Base de datos relacional PostgreSQL e ingesta desacoplada**
   - Tablas: `users`, `user_sessions`, `movies`, `streaming_platforms`, `movie_availability`, `user_watched_movies`, `user_platforms`, `recommendation_feedback`, `source_sync_cache`.
   - Conectores independientes con caché/TTL, rate limiting y circuit breaker:
     - **TMDb API (`es-ES`)**: fuente estructurada principal (metadatos, idiomas, reparto y `watch/providers`).
     - **IMDb (`es-es`)**: enriquecimiento y respaldo de puntuación/duración.
     - **JustWatch**: respaldo de disponibilidad regional.
   - Fallback silencioso: si IMDb o JustWatch fallan o bloquean peticiones, el flujo continúa con TMDb o el catálogo local.
   - Seed inicial incluido con **40+ películas realistas en 9 idiomas originales** (español, inglés, coreano, japonés, francés, italiano, alemán, danés, portugués y chino).

5. **Motor de recomendación y filtros avanzados**
   - Selección de plataformas contratadas (solo suscripción).
   - País/región (por defecto **España / ES**).
   - Toggle **«Solo películas no vistas aún»** (activado por defecto).
   - Idioma original multi-selección + audio en español (doblado o nativo) + exigencia de subtítulos en español.
   - Géneros (incluir y excluir), rango de año, duración máxima y nota mínima (TMDb / IMDb / media).
   - Ponderación personalizada por afinidad de género, director, reparto, década e idioma según tus notas 1–10.

6. **Flujo de feedback post-recomendación**
   - Pregunta directa **«¿Ya has visto esta película?»**:
     - **Sí**: selector/slider visual 1–10, guardado automático en `user_watched_movies` (`source='recommendation'`) y recálculo inmediato.
     - **No**: acciones **«La veré luego / Siguiente recomendación»** (`skipped`) o **«No me interesa»** (`not_interested`).

## Arquitectura del proyecto

```text
cinematch/
├── .env.example          # Variables de entorno documentadas
├── docker-compose.yml    # PostgreSQL 16 opcional para entorno local/producción
├── backend/              # API Node.js + TypeScript + Express + PostgreSQL / PGlite
│   └── src/
│       ├── db/           # Cliente dual (pg / PGlite), migraciones SQL y seed
│       ├── middleware/   # Auth por cookie HttpOnly y rate limiter
│       ├── ingestion/    # Conectores TMDb, IMDb, JustWatch, caché TTL y worker
│       ├── letterboxd/   # Parsers RSS/CSV/ZIP y servicio de deduplicación
│       ├── recommendations/ # Motor de scoring personalizado y caché de perfil
│       └── routes/       # auth, profile, movies, watched, recommendations, letterboxd
└── frontend/             # React 19 + TypeScript + Vite (modo oscuro mobile-first)
    └── src/
        ├── components/   # Navbar, MoviePoster (con fallback elegante), RatingSlider
        └── views/        # AuthView, RecommenderView, WatchedView, ProfileView
```

## Variables de entorno (`.env`)

Copia `.env.example` a `.env` en la raíz del proyecto (o en `backend/.env`):

```env
PORT=4000
NODE_ENV=development
FRONTEND_ORIGIN=http://localhost:5173
COOKIE_SECURE=false

# PostgreSQL embebido local (sin instalar Docker ni Postgres):
DATABASE_URL=pglite://./data/cinematch-pg
# O usa PostgreSQL real (ej. con docker-compose up -d):
# DATABASE_URL=postgresql://cinematch:cinematch_dev@localhost:5432/cinematch

# Opcional: activa búsquedas e ingesta en vivo desde TMDb en español
TMDB_API_KEY=
TMDB_ACCESS_TOKEN=

ENABLE_BACKGROUND_JOBS=true
```

## Puesta en marcha en local

### 1. Instalar dependencias
```bash
cd backend && npm install
cd ../frontend && npm install
```

### 2. (Opcional) Levantar PostgreSQL con Docker
Si prefieres usar PostgreSQL en contenedor en lugar de PGlite embebido:
```bash
docker-compose up -d
```
Y configura `DATABASE_URL=postgresql://cinematch:cinematch_dev@localhost:5432/cinematch` en `.env`.

### 3. Migraciones y seed inicial
El backend aplica migraciones y carga el seed automáticamente al arrancar si la base está vacía, pero también puedes ejecutarlos manualmente:
```bash
cd backend
npm run db:migrate
npm run db:seed
```

### 4. Arrancar en desarrollo
En dos terminales:
```bash
# Terminal 1 (API en http://localhost:4000)
cd backend
npm run dev

# Terminal 2 (UI en http://localhost:5173)
cd frontend
npm run dev
```

## Tests y build

```bash
# Pruebas automatizadas de backend (auth, privacidad, filtros, feedback, Letterboxd, fallbacks)
cd backend
npm test
npm run build

# Build de producción del frontend
cd ../frontend
npm run build
```

## Acceso desde cualquier red y despliegue

El backend detecta automáticamente `frontend/dist` y sirve la interfaz React + la API desde **un único puerto (`4000`)**, respetando `X-Forwarded-Proto: https` para que las cookies de sesión funcionen con seguridad detrás de cualquier proxy o túnel HTTPS.

### Opción A: Túnel HTTPS rápido (sin desplegar servidor)
Con el frontend compilado (`cd frontend && npm run build`) y el backend corriendo en `http://127.0.0.1:4000`:
```bash
npx -y cloudflared tunnel --url http://127.0.0.1:4000
```
Cloudflare imprimirá una URL pública `https://<subdominio>.trycloudflare.com` accesible desde 4G/5G o cualquier Wi-Fi mientras este equipo y el túnel estén encendidos.

### Opción B: Despliegue automático 24/7 en Render (Blueprint desde GitHub)
El repositorio incluye [render.yaml](render.yaml) y [Dockerfile](Dockerfile) listos para desplegar la web + PostgreSQL gestionado:

1. Crea un repositorio vacío en GitHub (`https://github.com/new`, por ejemplo `cinematch`).
2. Sube este proyecto desde `C:\Users\franc\.gemini\antigravity\scratch\cinematch`:
   ```powershell
   git remote add origin https://github.com/<TU_USUARIO>/cinematch.git
   git push -u origin main
   ```
3. En Render (`https://dashboard.render.com`), pulsa **New + → Blueprint**, selecciona el repositorio `cinematch` y pulsa **Apply**.
4. *(Opcional)* Introduce tu `TMDB_API_KEY` en el prompt de variables de entorno.

> En `render.yaml` se usa `plan: free` para que puedas probarlo sin coste. Para disponibilidad **24/7 sin reposo ni caducidad de base de datos**, cambia `plan: starter` en el servicio y la base de datos (o conecta una base de datos PostgreSQL gratuita permanente como Neon).

### Opción C: Despliegue manual con Docker
El proyecto incluye un `Dockerfile` multi-stage en la raíz listo para Railway, Fly.io o Google Cloud Run:
```bash
docker build -t cinematch .
docker run -p 4000:4000 -e DATABASE_URL="postgresql://..." cinematch
```
Configura `DATABASE_URL` con tu PostgreSQL gestionado y, si quieres búsqueda/ingesta en vivo, `TMDB_API_KEY` (o `TMDB_ACCESS_TOKEN`).
