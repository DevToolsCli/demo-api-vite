# Plan y Decisiones de Arquitectura — `demo-api-vite`

> Documento vivo de Fase 1 (planeación / contemplación). Paquete independiente y agnóstico a Nx, bajo la organización npm `@dev_tools_cli/*` (`/home/tsure/Proyectos/Laboratorio/devtools/demo-api-vite`).

## Objetivo general
Conectar un proyecto Vite (`dev` o `preview` / `demo`) con el servidor de **ApiHub** (en red Tailscale) mediante un solo plugin liviano, eliminando `spec.mjs`, `demo.mjs`, `config/proxy.ts`, `config/settings.ts` y la gestión manual de `apihub up/down`.

> **Límite explícito:** `demo-api-vite` **NO** genera clientes OpenAPI (`auto-openapi`), **NO** sirve mocks (`vite-mock-api`) y **NO** depende de Nx ni de `lit-nx-devlayer`.

---

## Decisiones registradas

### Decisión 1 — Modelo wake-on-request en el servidor ApiHub
- **Decisión:** El servidor de ApiHub (accesible vía Tailscale) despertará automáticamente cada API durante X minutos al recibir la primera petición HTTP y la dormirá por inactividad.
- **Porqué:** Elimina por completo la necesidad de disparar `apihub up` / `apihub down` desde el frontend, evita listas manuales (`APIHUB_APIS`) por módulo y previene sesiones colgadas si una terminal se cierra abruptamente.

### Decisión 2 — Plugin de Vite activado por modo (`--mode`)
- **Decisión:** `demo-api-vite` es un plugin de Vite que actúa en el modo configurado (ej. `--mode demo`, funcionando tanto en `vite` como en `vite preview --host` en un solo puerto listo para túnel). En otros modos (`development`, `mock`, `production`) no interfiere.
- **Porqué:** Permite compilar `dist/` una sola vez y levantarlo indistintamente con `vite-mock-api` o `demo-api-vite` sin recompilar, y evita CORS al pasar todo por un solo puerto.

### Decisión 3 — Parámetros, configuración y metadatos HTTP hacia el servidor
- **Propiedades obligatorias** (deben existir al resolver la configuración final):
  1. **`target`**: IP / URL / hostname Tailscale del servidor ApiHub.
  2. **`org`**: nombre de la organización (para que el servidor sepa de qué organización despertar el servicio).
  3. **`prefix`**: nombre del prefijo de proxy intermedio que usa el frontend (ej. `"/proxy"`, `"/org"`), alineado con el prefijo configurado en `auto-openapi`.
- **Todas las demás propiedades son opcionales** y tienen valores por defecto.
- **Fuentes de configuración (precedencia ascendente):**
  1. Defaults internos del plugin.
  2. Sección `"demoApiVite"` en `package.json` (clave personalizable con `packageJsonKey`).
  3. Archivo de configuración propio opcional (`demo-api-vite.config.{ts,mts,mjs,js}`, `demo-api-vite.{jsonc,json}` o ruta vía `configFile`).
  4. Opciones pasadas directamente a `demoApiVite({ ... })` en `vite.config.ts`.
  *(No se usarán variables de entorno por ahora).*
- **Comunicación de metadatos vía headers HTTP (configurables):**
  - En cada petición reenviada al servidor ApiHub se adjuntan los headers configurados en `headers`:
    - `headers.org` (default: `"X-ApiHub-Org"`) -> valor de `org`.
    - `headers.prefix` (default: `"X-ApiHub-Prefix"`) -> valor de `prefix`.
    - `headers.ping` (default: `"X-ApiHub-Ping"`) -> enviado únicamente en peticiones de ping con valor `"true"` (configurable con `ping.headerValue`).
  - Si no se define `headers` en ninguna fuente, se aplican estos defaults automáticamente.
- **Manejo del prefijo en la ruta reenviada (`stripPrefix`):**
  - Opción booleana configurable para alternar entre conservar el prefijo (`stripPrefix: false`, por defecto: `/proxy/users` -> `<target>/proxy/users`) o recortarlo (`stripPrefix: true`: `/proxy/users` -> `<target>/users`).
- **Porqué:** Una única regla de proxy por prefijo cubre todas las APIs sin enumerarlas, mantiene desacoplado al servidor respecto al prefijo del frontend y no depende de archivos de configuración ocultos en la máquina.

### Decisión 4 — Alcance estricto y manejo de arranque en frío (ping cada 10s)
- **Alcance:** Este repositorio contiene únicamente el plugin de Vite (`@dev_tools_cli/demo-api-vite`). No incluye CLI ni comandos de `apihub`, ni modifica el servidor ApiHub; únicamente realiza reenvío HTTP mediante `fetch`.
- **Modo de activación:** Opera únicamente en modo `demo` (`vite --mode demo` y `vite preview --mode demo`).
- **Arranque en frío (wake-on-request con ping):**
  - Cuando la API aún no ha respondido (primer request) o una petición falla por error de red / status de arranque (`502`, `503`, `504`), el plugin ejecuta un ciclo de **ping cada 10 segundos** (`ping.interval: 10000`) usando `fetch` con el header de ping (`X-ApiHub-Ping: true`) + `X-ApiHub-Org` + `X-ApiHub-Prefix`.
  - Si el ping devuelve error (red, timeout o status distinto a `200`), espera 10 segundos y reintenta; cuando responde **`200`**, reenvía la petición original intacta (evitando duplicar `POST`/`PUT`/`DELETE`).
  - Peticiones concurrentes mientras despierta comparten un único ciclo de ping (*single-flight*), y una vez despierta, las peticiones siguientes pasan directo al `fetch` real hasta que vuelva a dormirse.

---

## Estado de planeación
- [x] Alcance, modo de activación (`demo`), propiedades obligatorias (`target`, `org`, `prefix`) y opcionales.
- [x] Fuentes de configuración (`package.json` clave `"demoApiVite"`, archivo propio opcional y opciones en `vite.config.ts`) sin variables de entorno.
- [x] Headers por defecto (`X-ApiHub-Org`, `X-ApiHub-Prefix`, `X-ApiHub-Ping`) y opción `stripPrefix`.
- [x] Estrategia de ping cada 10s hasta recibir `200`.
