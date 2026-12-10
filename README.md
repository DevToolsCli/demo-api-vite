# @dev_tools_cli/demo-api-vite

> Parte de [**DevToolsCli**](https://github.com/DevToolsCli) · [Documentación](https://devtoolscli.github.io/demo-api-vite/) · [Catálogo de herramientas](https://devtoolscli.github.io/.github/)

Conecta tu frontend en Vite (`dev` y `preview`) con un servidor **ApiHub** (*wake-on-request* en red Tailscale) mediante un solo plugin liviano, sin scripts de arranque, sin comandos manuales de `apihub`, sin listas de APIs por módulo y sin recompilar tu aplicación.

## Por qué existe

Levantar un entorno de demo conectado a APIs reales suele llenarse de piezas frágiles alrededor del frontend:

- **Scripts y archivos de pegamento por proyecto:** mantener `spec.mjs`, `demo.mjs`, `config/proxy.ts` o `config/settings.ts` duplicados en cada repositorio solo para reenviar tráfico y coordinar entornos.
- **Gestión manual de servicios (`apihub up` / `apihub down`):** obligar al desarrollador a levantar y bajar APIs desde la terminal, mantener listas manuales (`APIHUB_APIS`) por módulo y lidiar con sesiones colgadas cuando una terminal se cierra abruptamente.
- **CORS y múltiples puertos al compartir demos:** exponer el frontend por un túnel mientras las APIs viven en otro origen o puerto rompe cookies, encabezados y peticiones cross-origin.
- **Recompilar para cambiar de entorno:** tener que volver a ejecutar `vite build` para pasar de mocks locales a un entorno demo conectado a APIs reales.
- **Errores en frío al despertar APIs dormidas:** cuando el servidor duerme APIs por inactividad y la primera petición del navegador falla con `503` o duplica operaciones `POST`/`PUT` mientras el servicio termina de arrancar.

`@dev_tools_cli/demo-api-vite` elimina esa capa corriendo como un **middleware HTTP nativo dentro del mismo proceso de Vite** (`dev` y `preview`), activo únicamente cuando ejecutas `--mode demo`:

- **Un solo puerto y mismo origen:** todo el tráfico pasa por Vite, evitando CORS y dejando `vite preview --host --mode demo` listo para túnel.
- **Cero comandos externos ni listas de APIs:** una única regla por prefijo cubre todas las APIs y envía metadatos vía headers HTTP al servidor ApiHub.
- **Un solo build para mock y demo:** compila `dist/` una vez y levántalo indistintamente con `--mode mock` (`@dev_tools_cli/vite-mock-api`) o `--mode demo` (`@dev_tools_cli/demo-api-vite`).
- **Arranque en frío transparente:** realiza un ping automático cada 10 segundos hasta que la API responda `200`, agrupando peticiones simultáneas (*single-flight*) y reenviando la petición original intacta una vez lista.
- **Sin dependencias de runtime y sin acoplamiento a Nx:** construido únicamente sobre `fetch` y APIs nativas de Node.js y Vite.
- **Cero impacto en otros modos:** en `development`, `mock` o `production` el plugin ni siquiera monta middleware.

> **Límite explícito:** `@dev_tools_cli/demo-api-vite` **no** genera clientes OpenAPI (`@dev_tools_cli/auto-openapi`), **no** sirve mocks (`@dev_tools_cli/vite-mock-api`) y **no** depende de Nx.

---

## Qué hace

Cuando inicias Vite con `--mode demo`, cada petición cuya ruta coincide con `prefix` (respetando límites de segmento, ej. `/proxy` coincide con `/proxy/users` pero no con `/proxy-v2`) sigue este flujo:

1. **Resolución de la URL destino:** conserva el prefijo por defecto (`stripPrefix: false`: `/proxy/users` → `<target>/proxy/users`) o lo recorta si activas `stripPrefix: true` (`/proxy/users` → `<target>/users`), preservando siempre la query string.
2. **Inyección de metadatos HTTP:** adjunta en cada petición los headers configurados para la organización (`X-ApiHub-Org`) y el prefijo (`X-ApiHub-Prefix`), conservando cookies, `Authorization`, body y cabeceras del cliente.
3. **Despertar automático con ping cada 10 segundos:**
   - En la primera petición (o si la API se volvió a dormir por inactividad y devuelve `502`/`503`/`504` o error de conexión), el plugin envía un `fetch` de ping con el header `X-ApiHub-Ping: true` junto con `X-ApiHub-Org` y `X-ApiHub-Prefix`.
   - Mientras la respuesta sea distinta a `200` (o falle la red), espera **10 segundos** y reintenta automáticamente.
   - Si el navegador dispara varias peticiones al mismo tiempo mientras despierta, todas comparten un único ciclo de ping (*single-flight*).
   - En cuanto el ping responde `200`, reenvía la petición original intacta (evitando duplicar `POST`/`PUT`/`DELETE`). Las peticiones posteriores pasan directo sin overhead de ping.
4. **Streaming fiel de la respuesta:** devuelve código HTTP, body (incluyendo streaming/SSE), redirecciones (`redirect: 'manual'`) y múltiples `Set-Cookie` sin corromper respuestas comprimidas.

---

## Requisitos

- Node.js `>= 18.0.0`
- Vite `>= 5.0.0`

## Instalación

```bash
npm install -D @dev_tools_cli/demo-api-vite
```

Con otros gestores de paquetes:

```bash
# pnpm
pnpm add -D @dev_tools_cli/demo-api-vite

# yarn
yarn add -D @dev_tools_cli/demo-api-vite

# bun
bun add -d @dev_tools_cli/demo-api-vite
```

---

## Cómo se usa

### 1. Registra el plugin en `vite.config.ts`

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { demoApiVite } from '@dev_tools_cli/demo-api-vite';

export default defineConfig({
  plugins: [
    demoApiVite(),
  ],
});
```

También convive sin conflictos junto con `@dev_tools_cli/auto-openapi` y `@dev_tools_cli/vite-mock-api`:

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { autoOpenApi } from '@dev_tools_cli/auto-openapi/vite';
import { viteMockApi } from '@dev_tools_cli/vite-mock-api';
import { demoApiVite } from '@dev_tools_cli/demo-api-vite';

export default defineConfig({
  plugins: [
    autoOpenApi({ alias: '@api' }),
    viteMockApi(), // activo solo en --mode mock
    demoApiVite(), // activo solo en --mode demo
  ],
});
```

### 2. Define las 3 propiedades obligatorias (`target`, `org`, `prefix`)

Puedes colocarlas en tu `package.json` bajo la clave `"demoApiVite"` (o en un archivo propio, o directo en `vite.config.ts`):

```json
{
  "name": "mi-app",
  "demoApiVite": {
    "target": "http://100.64.0.10:8080",
    "org": "mi-org",
    "prefix": "/proxy"
  }
}
```

### 3. Inicia Vite en modo `demo`

```bash
# Desarrollo conectado a ApiHub
npx vite --mode demo

# Preview de dist/ en un solo puerto listo para túnel (sin recompilar)
npx vite preview --host --mode demo
```

En tu terminal verás el estado de activación, los pings de despertar y cada petición reenviada:

```text
[demo-api-vite] Active in mode "demo" — /proxy (keep) -> http://100.64.0.10:8080 [org: mi-org, ping: 10s (X-ApiHub-Ping), config: package.json]
[demo-api-vite] Waiting for API (org: mi-org) — ping #1 returned HTTP 503, retrying in 10s
[demo-api-vite] API ready (org: mi-org) after 2 pings (10.1s)
[demo-api-vite] 19:45:12 POST   /proxy/orders -> 201 (48ms)
[demo-api-vite] 19:45:13 GET    /proxy/orders -> 200 (19ms)
```

---

## Cómo se configura

Solo **`target`**, **`org`** y **`prefix`** son obligatorias al resolver la configuración final. Todas las demás propiedades son opcionales y cuentan con valores por defecto.

### Opción A: en `package.json` (sin archivos extra)

Toda la configuración puede vivir en la clave `"demoApiVite"` de tu `package.json` (con recarga en caliente al guardar):

```json
{
  "name": "mi-app",
  "demoApiVite": {
    "target": "http://100.64.0.10:8080",
    "org": "mi-org",
    "prefix": "/proxy",
    "stripPrefix": false,
    "headers": {
      "org": "X-ApiHub-Org",
      "prefix": "X-ApiHub-Prefix",
      "ping": "X-ApiHub-Ping"
    },
    "extraHeaders": {
      "X-Demo-Client": "web"
    },
    "ping": {
      "enabled": true,
      "interval": 10000,
      "timeout": 10000,
      "method": "GET",
      "headerValue": "true",
      "maxAttempts": 0,
      "triggerStatuses": [502, 503, 504]
    }
  }
}
```

### Opción B: archivo de configuración propio (opcional)

Si prefieres separar la configuración del `package.json`, el plugin autodetecta cualquiera de estos archivos en la raíz del proyecto (también con recarga en caliente):

- `demo-api-vite.config.ts`, `.mts`, `.mjs`, `.js`
- `demo-api-vite.jsonc`, `demo-api-vite.json`

También puedes indicar una ruta explícita con `configFile: './config/demo.jsonc'` o desactivar la búsqueda con `configFile: false`.

```ts
// demo-api-vite.config.ts
import { defineDemoApiConfig } from '@dev_tools_cli/demo-api-vite';

export default defineDemoApiConfig({
  target: 'http://100.64.0.10:8080',
  org: 'mi-org',
  prefix: '/proxy',
  stripPrefix: false,
  headers: {
    org: 'X-ApiHub-Org',
    prefix: 'X-ApiHub-Prefix',
    ping: 'X-ApiHub-Ping',
  },
});
```

### Opción C: opciones directas en `vite.config.ts`

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { demoApiVite } from '@dev_tools_cli/demo-api-vite';

export default defineConfig({
  plugins: [
    demoApiVite({
      target: 'http://100.64.0.10:8080',
      org: 'mi-org',
      prefix: '/proxy',
      stripPrefix: false,
    }),
  ],
});
```

### Precedencia de configuración

Si combinas más de una fuente, las propiedades se fusionan en este orden (la última gana):

1. Defaults internos del plugin.
2. Clave `"demoApiVite"` en `package.json` (personalizable con `packageJsonKey`).
3. Archivo de configuración propio (`configFile` o autodetectado).
4. Opciones pasadas directamente a `demoApiVite({ ... })` en `vite.config.ts`.

---

### Personalización de headers HTTP

Si omites `headers` (o cualquiera de sus claves), el plugin usa estos valores por defecto:

| Clave | Header por defecto | Cuándo se envía | Valor enviado |
| :--- | :--- | :--- | :--- |
| `headers.org` | `X-ApiHub-Org` | Todas las peticiones | `org` |
| `headers.prefix` | `X-ApiHub-Prefix` | Todas las peticiones | `prefix` |
| `headers.ping` | `X-ApiHub-Ping` | Solo en peticiones de ping | `"true"` *(o `ping.headerValue`)* |

### Manejo del prefijo (`stripPrefix`)

Ejemplo con `prefix: "/proxy"` y petición del frontend a `GET /proxy/users?page=1`:

- `stripPrefix: false` *(default)* → reenvía a `<target>/proxy/users?page=1` junto con `X-ApiHub-Prefix: /proxy`.
- `stripPrefix: true` → reenvía a `<target>/users?page=1` junto con `X-ApiHub-Prefix: /proxy`.

---

## Referencia de opciones

| Opción | Obligatoria | Default | Descripción |
| :--- | :---: | :--- | :--- |
| `target` | **Sí** | — | URL `http://` o `https://` del servidor ApiHub (Tailscale) |
| `org` | **Sí** | — | Nombre de la organización en ApiHub |
| `prefix` | **Sí** | — | Prefijo de ruta del frontend (ej. `"/proxy"`, `"/org"`) |
| `stripPrefix` | No | `false` | Alterna entre conservar (`false`) o recortar (`true`) `prefix` en la ruta enviada |
| `headers` | No | `{ org: "X-ApiHub-Org", prefix: "X-ApiHub-Prefix", ping: "X-ApiHub-Ping" }` | Nombres de headers HTTP enviados a ApiHub |
| `extraHeaders` | No | `{}` | Headers estáticos adicionales enviados en cada petición y ping |
| `ping.enabled` | No | `true` | Activa el ciclo automático de ping wake-on-request |
| `ping.interval` | No | `10000` | Intervalo en milisegundos entre cada ping hasta recibir `200` |
| `ping.timeout` | No | `10000` | Timeout en milisegundos por cada intento de ping |
| `ping.method` | No | `"GET"` | Método HTTP usado en los pings |
| `ping.path` | No | *(ruta solicitada)* | Ruta fija opcional para pings (por defecto usa el mismo path reenviado sin query) |
| `ping.headerValue` | No | `"true"` | Valor enviado en el header de ping (`headers.ping`) |
| `ping.maxAttempts` | No | `0` | Número máximo de pings antes de responder `504` (`0` = espera hasta recibir `200`) |
| `ping.triggerStatuses` | No | `[502, 503, 504]` | Códigos HTTP que disparan un nuevo ciclo de ping + reenvío si la API se durmió |
| `timeout` | No | `0` | Timeout en milisegundos para peticiones normales (`0` = sin timeout) |
| `mode` | No | `"demo"` | Modo(s) de Vite que activan el plugin |
| `enabled` | No | `undefined` | Override booleano para forzar activación o desactivación |
| `configFile` | No | auto | Ruta a archivo de configuración propio o `false` para desactivar la búsqueda |
| `packageJsonKey` | No | `"demoApiVite"` | Clave leída desde `package.json` |
| `log` | No | `true` | Nivel de log en terminal: `true`, `"minimal"`, `"verbose"` o `false` |

---

## Licencia

MIT © DevToolsCli
