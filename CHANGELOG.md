# Changelog

Todos los cambios notables de este proyecto serán documentados en este archivo.

El formato está basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/),
y este proyecto adhiere a [Semantic Versioning](https://semver.org/lang/es/).

## [1.7.0] - 2026-12-21

### Security

- **Redacción de errores ampliada:** cubre `Authorization: Bearer …`, campos sensibles JSON y `Key (col)=(val)` de pg; los errores de `CYPRESS_DB_SSL` inválido ya no ecoan el valor crudo.
- **Fail-closed de configuración y conexión:** `configure({ hideCredentials: undefined })` (top-level o anidado) ya no desactiva la redacción; `cy.query()` falla en cerrado sin endpoint resoluble (`host`/`port`/`database` u snapshot).

### Fixed

- **Contratos de base de datos (`db`):** `db:query` nunca rechaza (valida args y resuelve SSL dentro de `try`, siempre envelope); un único `dbTaskPrefix` compartido entre las tareas registradas y `config.expose`; resolución de conexión única y coherente (env vacío = unset) con `idleTimeoutMillis` en `DbConnectionOptions`.
- **Contratos HTTP (`http`):** `attempts` son copias planas por intento (sin ciclos) con `retryCount` consistente; los headers del cURL generado se escapan con `shellQuote`.
- **UI y parser SQL (`ui`, `db`):** CSS acotado a `#cypress-api-plugin-container`; ScrollArea sin listeners globales de error; `EntryRegistry` reconciliado al adoptar un shell clonado; claves compuestas de cookies y lookup completo; tope de 200 filas con "Show more"; CodeBlock sin `data-copy-text` y con tope de líneas; tooltip accesible por foco/teclado con portal reactivo; test store reseteado en reintentos; parser SQL basado en lexer con CTE `RECURSIVE`, listas de columnas y paréntesis balanceados.

### Changed

- **Cobertura y código muerto:** thresholds de coverage (85/75/90/85) excluyendo tests/setup; envelope de fallo DB compartido; eliminados exports muertos (`DbQueryResult`, `activeTab`, `isLoading`, `createMockCypress`, `DEBUG`).
- **CI/CD:** `.github/workflows/ci.yml` (PR/push: check, lint, coverage con thresholds, build + `npm pack --dry-run` con chequeo de artefactos en `dist` y E2E hermético con Node/npm pinneados desde `devEngines` y cache del binario Cypress), `.github/workflows/release.yml` (tag `v*`: valida tag == versión, build y `npm publish --provenance` vía trusted publishing OIDC + GitHub Release) y Dependabot semanal (npm + GitHub Actions).
- **Toolchain y docs:** Node >= 26 (`engines.node`), TypeScript 6 (`typescript`) único, Vite+ 1.11.1 / Vitest 5.1.2; `svelte-check` integrado en `npm run check` (0 errores y 0 warnings; migrados `class:`, `use:` y `{@const}` a idioms Svelte 5) y `vp check` sin warnings; README/JSDoc alineados con los contratos y el flujo de `Cypress.expose()`.

## [1.6.0] - 2026-11-24

### Fixed

- **3xx resuelven (`http`):** 2xx–3xx resuelven el comando (antes todo 3xx fallaba); la etiqueta REDIR del panel vuelve alcanzable.
- **Envelope `db:query` (`db`, `security`):** el task nunca rechaza (el contrato `Chainable.then` no tiene overload de rechazo): ante error devuelve `{ok:false}` y el browser lanza el Error redactado. Sin eco de SQL ni secretos en el canal lanzado.
- **Store AUT redactado (`security`):** `window.__cypress_backend_tool__` solo lleva proyecciones redactadas; el store crudo vive en el scope del spec (las aserciones sobre valores crudos siguen funcionando).
- **UI/panel (`ui`):** portal TitlePanel en el realm del AUT; cURL fiel (qs, `-u`, cuerpos falsy, escaping); error con SQL visible + detalle redactado; fragmento atado a `auth`.
- **UI/shell (`ui`):** revive reatacha `Cypress.Log`; `beforeEach` barre placeholders huérfanos; `DEBUG` lazy sin side-effect en import (ahora es función); atribución nullish por flags de Chai; comentario de orden de registro corregido.

## [1.5.0] - 2026-11-24

### Changed

- **Toolchain y runtime:** Vite+ 1.6.0 → 1.8.0; Node.js >= 24 requerido (`engines`); al ser ESM-only, `require("cypress-backend-tool")` funciona vía `require(esm)` nativo.
- **Guard de publish:** `prepack` corre el build completo primero; el tarball siempre incluye `dist/` recién compilado.

### Security

- **TLS fail-closed:** `CYPRESS_DB_SSL` desconocido o JSON malformado aborta `setupDatabaseTasks` (antes, sin TLS en silencio); variable vacía = unset (aplican `defaults.ssl`).
- **Errores redactados y estrictos:** el SQL crudo y los secretos salieron de los `Error` lanzados (el panel conserva el detalle); `cy.query` falla en cerrado sin endpoint resoluble y envuelve el rechazo de `db:query` (código postgres + connectionId); `received` inválido truncado a 500 en el throw; transporte clasificado refused/timeout sin eco; `toErrorMessage` blindado; tipos per-query completos en `DbConnectionOptions`.

### Fixed

- **Pool persistente real (`db`):** la config del Pool usa los mismos fallbacks que el handler (localhost/5432/test_db/postgres); en el path por defecto las queries reutilizan el Pool en vez de abrir un `pg.Client` por llamada. `db:getConfig` devuelve 5432 ante puerto no numérico. Cliente por query con listener de error best-effort; timeouts por query participan del ruteo Pool-vs-Cliente; `.env` siempre se carga (nunca sobrescribe).
- **UI/panel (`ui`):** sin doble montaje tras restore de snapshot (unmount al reset + guard de liveness); registry DOM acotado con el store (cap 100 por tipo); drag de ScrollArea en el realm del AUT; negación y aserciones fallidas ya no pintan pills incorrectos (probe de retries pendiente: requiere run e2e).

## [1.4.0] - 2026-11-12

### Added

- **Retry seguro e idempotente (`http`, P1):** `retry` solo reintenta en métodos idempotentes (GET/HEAD/OPTIONS/PUT/DELETE); POST/PATCH se suprimen a un intento. Backoff con cap (10s) + jitter ±20% y `Retry-After` como mínimo; `retries` se cota a 5 y `delay` a 10s.
- **Timeouts de pool configurables (`db`, P1):** `idleTimeoutMillis` por defecto 10s (antes 2s) y nuevo `statement_timeoutMillis` (30s por defecto, overridable por consulta con ruteo por `Client` dedicado).
- **Passthrough de transporte (`http`, P2):** `gzip`/`encoding`/`timeout` declarados ahora llegan a `cy.request` (antes se descartaban en silencio); los internos (`expect`, `retry`, `redact`) siguen excluidos.
- **`DEBUG` live (`dx`, P3):** `logDebug` lee el store en vivo, así `configure({ CYPRESS_PLUGIN_DEBUG: true })` funciona sin reimportar (nuevo `support/debug.test.ts`).
- **`deepEqual` endurecido (`ui`, P3):** guarda anti-ciclos, `Date`/`RegExp`/`Map`/`Set` por valor y `NaN` equivale a `NaN` como en Chai; indentación del coloreo detectada en vez de asumir 2 espacios.

### Fixed

- **Sink de debug gateado (`security`, P0):** `__cbtDebug` solo con `CYPRESS_PLUGIN_DEBUG`, cap 100 entradas, previews truncadas y seguras ante circulares.
- **Snapshot sin HTML (`security`, P0):** `__cbtLastSnapshotInfo` conserva solo booleanos; se eliminó el `innerHTML.slice` y la exposición en `document`.
- **TitlePanel sin `innerHTML` (`security`, P0):** el tooltip se construye con `createElement` + `textContent` y `left/top` validados.
- **TLS seguro por default (`security/docs`, P0):** `CYPRESS_DB_SSL=true` marcado como legacy con warning MITM; docs ES/EN recomiendan `require` + CA, `insecure` solo como opt-in explícito.
- **Interceptor Chai observable (`ui`, P3):** los fallos internos de atribución se loguean vía debug gateado en vez de desvanecerse; previews circulares-seguras.
- **Sync de config sin renders inútiles (`perf`, P3):** `readPluginConfig()` solo muta el store cuando la config realmente cambió.

### Changed

- **`npm test` con build primero (P2):** `test` = `build` (check+lint+unit+`vp build`) + `cypress run`; el E2E importa `dist/`, ahora garantizado fresco.

### Removed

- **Dependencia muerta (P2):** `set-cookie-parser` eliminado de `dependencies` (sin imports en `src/` ni `cypress/`; las cookies vienen de `cy.request`).

## [1.3.3] - 2026-11-06

### Fixed

- **Aislamiento de credenciales (`db`, e2e):** el spec exigía `user`/`password` de `db:getConfig` pero el handler devuelve solo metadatos no-secretos desde 1.3.0; el spec ahora aserta la ausencia de credenciales del lado browser.
- **Docs de `configure()`:** solo funciona donde corre el browser bundle (support file, hooks, spec) — `setupNodeEvents` es un no-op silencioso en otra instancia de módulo; orden de merge corregido (`configure()` gana).
- **Acumulación de `configure()` (`http`/`db`):** `configure()` sucesivos con `hideCredentialsOptions` parciales ya no se pisan entre sí (deep-merge, igual que en lectura); evita fugas de enmascarado.
- **`rowCount` coherente (`db`):** `null` de handlers legacy cae a `rows.length` tanto en el valor devuelto como en el panel (antes `0` vs N).
- **Contrato `dbName`/`dbDatabase` (`db`):** `dbName` fantasma eliminado de `ExposeValues` (tipaba `string` pero jamás se escribía); `dbDatabase` requerido, como escriben/leen writer y reader.
- **Fail-closed de `cy.query` (`db`):** snapshot con segmentos vacíos (`''` sin env) ahora falla con `database connection is unknown` en vez de consultar `localhost:5432/test_db` en silencio.
- **Remount de UI (`http`/`db`):** contenedor reemplazado en el mismo documento vuelve a montar el shell; un `cy.http` exitoso ya no muere con `scroll-area not found`.
- **Pills de status (`http`):** una aserción fallida ya no pinta pills (su `expected ≠ actual` no es evidencia).
- **Dots de reintento (`http`):** el último dot es verde solo si su intento terminó en 2xx (antes siempre verde por posición).

## [1.3.2] - 2026-11-05

### Fixed

- **Badge de duración en enteros (`http`/`db`):** el badge mostraba floats crudos de `performance.now()` (ej. `188.80000001192093ms`); nuevo helper `formatDuration` con `Math.round`, aplicado en `ResponsePanel` y `QueryPanel`. El valor numérico sigue intacto para los umbrales de color.

## [1.3.1] - 2026-10-24

### Fixed

- **Limpieza del tarball publicado:** `*.test.d.ts` ya no se emiten ni publican (`exclude` en `vite-plugin-dts`); sin cambios de código.

## [1.3.0] - 2026-10-24

### Added

- **TLS verificado y CA por env (`db`):** `CYPRESS_DB_SSL`/`DB_SSL` aceptan `require`/`verify` (TLS verificado) e `insecure`/`no-verify` (opt-in explícito al modo inseguro); nuevo `CYPRESS_DB_SSL_CA`/`DB_SSL_CA` para CA custom en PEM. El histórico `"true"` sigue funcionando pero emite un warning en Node (no verifica el certificado).
- **Enmascarado por campo + override por request (`http`):** cuerpos y respuestas enmascaran por nombre de campo sensible y preservan tipos y valores no sensibles; `redact: false` en `cy.http()` desactiva el enmascarado de esa llamada (nunca viaja al servidor).
- **Reintentos ante transitorios (`http`, refinada):** con `retry` se reintentan 5xx, 408 y 429 con backoff exponencial, independiente de `failOnStatusCode` (tras agotar se aplica); `attempts`/`retryCount` conservados.
- **`DbConnectionOptions` parcial honesto (`db`):** todos los campos opcionales; lo ausente se resuelve por snapshot/env/fallbacks (antes el tipo exigía el objeto completo que el runtime no pedía).
- **Tipos de query `TRUNCATE`/`MERGE`/`CALL` (`db`):** `extractQueryType` los reconoce además de SELECT/INSERT/UPDATE/DELETE.

### Fixed

- **Whitelist de transporte (`http`):** solo `url/method/headers/body/qs/auth` llegan a `cy.request`; los internos `expect`/`retry`/`redact` nunca salen del plugin.
- **Atribución de aserciones por llamada (`http`):** los `expect()` tardíos (alias) colorean su llamada original aunque otra haya completado después (activa primero, luego más reciente primero); coloreo sigue HTTP-only.
- **Pool sobrevive errores idle (`db`):** `pool.on('error')` loguea y continúa en vez de tumbar el proceso Node.
- **Métricas reales (`http`/`db`):** `size` en bytes UTF-8 (no unidades UTF-16), `duration` monotónica, UUID con fallback sin `randomUUID`.
- **Historial acotado (`http`/`db`):** stores y per-test stores evictan lo más viejo pasado 100 entradas.
- **`ApiRequestOptions` single-source:** declaración canónica en `lib/types`, re-exportada (la duplicación había divergido).
- **Recursión infinita al redactar con `attempts` (`http`):** la respuesta final se incluía a sí misma y el enmascarado cicla sin fin con `retry` configurado; los `attempts` ahora se aplanan.
- **Matcher de credenciales ampliado (`http`):** `jwt`, `oauth`, `keys`, `passphrase`, `authentication`, `sessionId`, `token2` y acronyms (`APIToken`/`JWTToken`) ahora se enmascaran; `author` sigue visible.

### Changed

- **Helper `reserveCallPlaceholder` (interno):** placeholder en orden de llamada extraído de `cy.http`/`cy.query`; sin cambios visibles.

### Removed

- **`prismjs`:** dependencia sin ningún import en `src` (CodeBlock usa tokenizer propio sin HTML crudo); eliminada de `package.json` + lock.
- **Docs:** `defaults.ssl: true` es TLS verificado con defaults de `pg` (no insecure); corrección en tablas ES/EN.

## [1.2.6] - 2026-10-22

### Changed

- **Migración del toolchain a Vite+ (`vp`):** scripts (`build`/`lint`/`unit`/`test`/`watch`/`coverage`), pins (`vite`, `vitest`), `overrides` y `devEngines` gestionados por `vp`; `eslint.config.js` eliminado a favor de `vp lint`.
- **TypeScript 7 en paralelo (sin cambio de comportamiento):** `@typescript/native` (TS 7.0.2 nativo) alimenta `tsc --noEmit`; `typescript` queda en 6.0 para la API que usan Svelte y `vite-plugin-dts`. Superficie pública y bundles idénticos.
- **Formato unificado con oxfmt:** comillas dobles y ancho 120 en `src`/`cypress`; solo formato, sin cambios de lógica.

## [1.2.5] - 2026-10-09

### Changed

- **Split de `src/index.ts` en barrel + módulos (sin cambio de comportamiento):** la entrada queda como barrel delgado (`src/index.ts`) con los comandos en `src/commands/http.ts` y `src/commands/query.ts` más los presenters de `src/support/` (config/store/UI); se preserva el orden de registro y el setup en una línea sigue intacto.

### Fixed

- **Superficie pública `d.ts` restaurada:** el barrel re-exporta los tipos públicos (`ApiRequestOptions`, `DbConnectionOptions`, `DbQueryResponse`) y la ampliación `Cypress.Chainable` vuelve a viajar en los tipos publicados; el bundle runtime es idéntico.

## [1.2.4] - 2026-10-09

### Fixed

- **Cadena de `cy.query` aplanada (una sola tarea):** `cy.query()` ahora resuelve en una única tarea sin eslabones intermedios, eliminando el riesgo de interop entre tareas; el diagnóstico del guardia conserva el nombre de tarea con prefijo, `connectionId`, claves de argumentos, tipo de resultado y payload recibido.
- **`setupDatabaseTasks(on, config)` en una línea:** el setup fusiona automáticamente las tareas con la configuración existente y mantiene soporte legacy para firmas previas, sin cableado manual extra.
- **Fail-closed intacto:** los resultados inválidos de `db:query` (`rows` ausente o no-arreglo) siguen fallando de forma cerrada con entrada visible; cero filas válidas sigue siendo éxito visible.

## [1.2.3] - 2026-10-09

### Fixed

- **Guardia fail-closed para resultados inválidos de `db:query`:** cuando la tarea `db:query` devuelve un `rows` ausente o que no es arreglo, `cy.query()` ahora falla de forma cerrada con una entrada de fallo visible en el historial del panel (igual que los errores HTTP), en lugar de romperse o pasar en silencio. Un resultado válido de cero filas sigue siendo un éxito visible. `QueryPanel` también refuerza la entrada de filas no-arreglo para renderizar de forma segura.

## [1.2.2] - 2026-10-09

### Changed

- **Carga de `.env` con Node nativo:** se reemplazó la dependencia `dotenv` por `process.loadEnvFile()` nativo (Node >= 22). El guard solo ignora `ENOENT` para preservar el comportamiento silencioso cuando falta el `.env` por defecto, sin sobrescribir variables existentes.

## [1.2.1] - 2026-10-09

### Added

- **Entradas de historial para llamadas fallidas:** cuando `cy.http()` o `cy.query()` fallan, el panel conserva la entrada en el historial (request más response cuando hay respuesta, o el error si no la hay) para inspeccionar qué se envió y qué volvió. El comando de Cypress sigue fallando como antes; solo la evidencia queda visible. El contenido del error respeta la redacción de `hideCredentials`.

### Fixed

- **Tooltip de snapshots en previews:** el tooltip de rutas truncadas ahora aparece en los previews de snapshots. El guard `instanceof` fallaba al cruzar el límite entre realms del runner y el AUT; se reemplazó por una comprobación segura entre realms, con test de regresión.

## [1.2.0] - 2026-10-08

### Added

- **Valores enlazados (bind values) en `cy.query`:** nueva firma `cy.query(texto, valores?, opcionesDeConexion?)` para consultas parametrizadas (`$1`, `$2`, …). Los valores se reenvían a la tarea Node (`db:query`) y se ejecutan de forma segura contra Postgres. Compatible hacia atrás: llamar solo con opciones (`cy.query(texto, { host, ... })`) sigue funcionando.
- **Redacción de credenciales activada por defecto:** los paneles de request/response/query, los logs de tareas y la salida cURL ocultan contraseñas y secretos automáticamente. Se puede desactivar de forma explícita con `hideCredentials: false` (ver `hideCredentialsOptions` para un control granular).
- **Conteo de filas afectadas en el historial:** el historial de queries conserva `rowCount`, así que `INSERT`/`UPDATE`/`DELETE` ahora muestran cuántas filas afectaron.

### Changed

- **Prefijo de tareas y `defaultPrefix` vía `e2e.expose`:** `setupDatabaseTasks()` devuelve metadatos que se exponen en la configuración, así los prefijos personalizados se resuelven igual en Node y en el navegador. También se corrigió la resolución de `defaults.database`.
- **Credenciales por defecto solo en Node:** los valores de conexión por defecto ya no se exponen al navegador (`db:getConfig` no los devuelve).

### Fixed

- **Limpieza de clientes temporales:** los clientes creados para una consulta puntual ahora se cierran en `finally`, también cuando la query falla (antes quedaban conexiones abiertas).
- **Tooltip en snapshots:** el tooltip de rutas truncadas ahora también aparece al pasar el cursor sobre el preview de un snapshot, igual que en el runner en vivo.

## [1.1.6] - 2026-09-07

### Fixed

- **Tooltip de `TitlePanel` montado como portal a `document.body`:** El tooltip ya no se renderiza dentro del `.title-panel` (que tiene `overflow: hidden`), evitando que paneles hermanos lo recortaran. Se monta en un host anexado a `document.body` con `data-testid="title-panel-tooltip-portal"` y se limpia en el `return` del `$effect`. La clase `.custom-tooltip` ahora es `:global(...)` para que funcione fuera del alcance del estilo del componente.
- **Tooltip solo aparece cuando hay truncamiento real:** `handleMouseEnter` comprueba `target.scrollWidth <= target.clientWidth` antes de mostrar el tooltip, así que solo aparece cuando el texto del span está recortado con `text-overflow: ellipsis`. Tests de `TitlePanel.test.ts` ampliados con `mockOverflow` (verde/rojo) + `afterEach` con `vi.restoreAllMocks()`.

- **Consistencia visual de badges en `ResponsePanel`:** Los badges de duración, tamaño y retry ahora comparten el mismo sistema de colores (color, border y background). Antes solo el texto del badge de duración cambiaba de color según el umbral, dejando el badge sin fondo/border. Ahora todos los badges usan variables CSS `--pill-color` / `--pill-glow` con `color-mix` para background, y el SVG interno usa `stroke: currentColor` para heredar el color del badge.
- `getDurationColor` ahora devuelve códigos hex (`#4ade80` / `#facc15` / `#ef4444`) en lugar de strings `'green' | 'yellow' | 'red'`, para permitir su uso directo en estilos inline.
- Nuevas utilidades `getSizeColor` y `getSizeGlow` en `src/lib/utils/format.ts` con los mismos umbrales de color (verde < 10 KB, amarillo < 1 MB, rojo >= 1 MB).
- Tests de `format.test.ts` actualizados a los nuevos valores hex.

### Changed

- **`vite.config.ts` — `dts` restringido a entries públicos:** `include: ['src/index.ts', 'src/node/tasks.ts']`. Antes el plugin recorría todo `src/**/*.ts` y `src/**/*.svelte` (incluyendo tests y componentes), lo que hacía que `unplugin-dts` tardara 2.7s en `buildStart`. Ahora solo genera `index.d.ts` y `tasks.d.ts`, y el build bajó de 3.6s a 2.56s (dts: 2165ms).

## [1.1.5] - 2026-08-25

### Fixed

- **ResizeObserver loop crítico (robusto):** `ScrollArea.svelte` eliminado `ResizeObserver` por completo (queda solo `MutationObserver childList:true` + `scroll`/`resize` vía `requestAnimationFrame`); handler `Cypress.on('uncaught:exception')` endurecido a `String(err).includes('ResizeObserver')` y añadido `window.addEventListener('error')` en `src/index.ts` para producción (con `void 0` para `eslint no-empty`), evitando que el loop benigno de Chrome rompa `afterEach`.

## [1.1.4] - 2026-08-25

### Fixed

- **ResizeObserver loop crítico:** `ScrollArea.svelte` causaba `ResizeObserver loop completed with undelivered notifications` (observaba `track` además de `viewport` y `MutationObserver` con `subtree:true` generaba thrash) que rompía `afterEach` y salteaba todos los tests. Corregido: solo observa `viewport`, `updateThumb` solo escribe si cambió, `handleScroll` y `resize` vía `requestAnimationFrame`, `MutationObserver` solo `childList:true`, y `Cypress.on('uncaught:exception')` ignora el loop benigno. Añadido guard en `src/test-setup.ts` para `requestAnimationFrame` síncrono en jsdom.

## [1.1.3] - 2026-08-24

### Added

- **ScrollArea personalizado:** Nuevo componente `src/lib/components/ScrollArea.svelte` que reemplaza el scroll nativo del runner (capa outer). Scroll global del documento con CSS custom para tarjetas internas (`scrollbar-width: thin`, `6px`, color `#00d4ff` / `rgba(0,212,255,0.35)`). Thumb visible solo on-hover, track transparente. Sincronización por `ResizeObserver` + `MutationObserver`. Evita doble `contain` y colapso de layout.
- **Paneles responsivos:** Sistema `dvh` + `clamp()` + `auto-fit` + container queries. `min-height: clamp(240px, 40dvh, 400px)` y `max-height: min(65dvh, 580px)`. Single-entry `fill` con `gap: 12px`, N-card `hug` (`flex: 0 0 auto`). Breakpoints fluidos sin media queries fijas. Soporta viewport dinámico móvil (barra de navegación).
- **Badges Database / Table en QueryPanel:** Header de `QueryPanel.svelte` ahora muestra `Database: <name>` (siempre, `—` si no resuelto) y `Table: <name>` / `Tables: a, b +N` con `title` tooltip completo. Util `src/lib/utils/sql-table-parser.ts` (regex MVP, **+0 KB**): `parseDatabase()` (resuelve `connectionId` contra `dbConnectionsGlobal`), `extractTables()` (FROM/JOIN/INTO/UPDATE, elimina `/* */`, `--`, `'...'`, CTE `WITH`, normaliza identificadores con esquema/comillas), `extractQueryType()`. Props `database?: string` y `tables?: string[]` extendidas en `DbQuery` y cableadas vía `EntryPanel`.
- **Badge max-width 240px:** `badge-db` / `badge-table` con `max-width: 240px` (antes `120px`), `flex: 0 1 auto`, `ellipsis`, `white-space: nowrap`, `flex: 1 1 0` en `badge-cluster` + `flex-wrap: wrap` para JOINS con múltiples tablas. Sin overflow en `680px`.
- **`.env.example` genérico:** Plantilla para cualquier Postgres (local, Neon, Supabase, RDS) con placeholders `<tu-host>` y documentación de `CYPRESS_DB_*` / `DB_*` + `SSL`.
- **Mejoras en `svelte.config.js`:** `vitePreprocess()` para TS/PostCSS, `vitePlugin.dynamicCompileOptions` (activa `runes: true` solo fuera de `node_modules` — evita `runes:true` global según docs Svelte), `inspector: true` para DX en dev, filtro de warnings `a11y_click_events_have_key_events`.
- **Tests ampliados (total 263):** `ScrollArea` 17 tests (viewport, thumb, scroll, ResizeObserver, hover), `sql-table-parser` 15 tests (stripCommentsAndStrings, removeCTE, normalizeIdentifier, extractTables, extractQueryType), `QueryPanel` badges 18 tests (Database/Table, +N, tooltip, 240px), `query.cy.ts` y `mixed-http-query.cy.ts` con aserciones de badge + wrap `680px`, E2E con DB real poblada. Nombres y comentarios 100% en español, con IDs SDD para suites spec-driven.

### Changed

- **Campo query de altura adaptativa:** `QueryPanel` `.code-container` ahora `height: auto; flex: 0 1 auto; max-height: min(36dvh, 320px)` (antes `flex fill`). Comportamiento hug hasta `320px`, luego scroll interno. Evita bloque de query gigante que empujaba la tabla de resultados.
- **Badge max-width 120 → 240px con flex:** `badge-cluster` con `flex: 1 1 0` + `flex-wrap: wrap` y badges con `flex: 0 1 auto; max-width: 240px`. Soporta `JOIN` con múltiples tablas (`Tables: users, posts +1`) sin truncar prematuramente.
- **Manejo de runes en `svelte.config.js`:** Migración de `{ runes: true }` global a `dynamicCompileOptions(({ filename }) => !filename.includes('node_modules') ? { runes: true } : undefined)` para compatibilidad con librerías que aún no usan runes.

### Fixed

- **Truncamiento JSON en CodeBlock a 16 líneas:** Colapso por `flex + double contain` (`contain: layout` en panel + scroll). Corregido eliminando `contain` en `App.svelte` entry wrapper y usando `flex: 0 1 auto` + `min-height: 0` + `overflow: visible` donde corresponde.
- **Scroll con poca altura en campo query:** Antes el campo query tenía altura fija pequeña con scroll prematuro. Ahora hug adaptativo y `overscroll-behavior: contain`.
- **Doble `contain` colapsa layout cuando el outer scroll es visible:** Eliminado `contain: layout paint` duplicado entre outer `ScrollArea` y cards internas; `isolation: isolate` preservado para stacking sin colapso.
- **Visibilidad `mixed-http-query` (`scrollIntoView`) y `http.cy.ts` detached DOM:** `mixed-http-query.cy.ts` fuerza `scrollIntoView` antes de asertar panels superpuestos; `http.cy.ts` corrige selector detached tras re-render.

## [1.1.2] - 2026-08-21

### Added

- **Coloreo amarillo preciso sin mock:** Nuevo test E2E `7. Amarillo real — POST title:null` que usa `POST /posts` con `{ title: null }` en jsonplaceholder (devuelve `title: null` real, verificado sin mocks). Cubre el caso `line-nullish` cuando el valor _real_ es `null`.
- **Snapshot con coloreo verificado:** Nuevo spec `snapshot-coloring-verification.cy.ts` (2 tests) que verifica que el segundo snapshot `'assertions'` en el mismo `Cypress.Log` contiene `line-match`/`line-mismatch`/`line-nullish` vía `window.__cbtLastSnapshotInfo`.
- **Stack documentado:** Nueva sección `## Stack` en README (Svelte 5.56.10, Vite 8.2.2, TypeScript 6.0.3).
- **CHANGELOG.md** inicial.

### Changed

- **Svelte 5 — 100% runes:** Migración completa a runes. `svelte.config.js: { runes: true }` + `vite.config.ts` alineado. Sin `onMount`, sin `$:` ni `svelte/store` legacy.
  - `QueryPanel.svelte`: `$derived(()=>)` → `$derived.by(()=>)` y `{#each columns as col}` (fix push-pull reactivity, antes guardaba una función).
  - `ResponsePanel.svelte`: `onMount` → `$effect` para inyección de `<style id="cypress-api-db-ui-overrides">`.
- **Amarillo solo si el valor real es `null`/`undefined`:** `expect-matcher.ts` ahora marca `nullish` solo cuando `actVal` es `null`/`undefined` (antes era `expVal || actVal`). `expect("hildegard.org").to.not.be.null` ahora es **verde** (no amarillo), como corresponde a un string.
- **README:** Ampliado `## Características` (coloreo automático, snapshot con coloreo, amarillo preciso), `## Uso` con ejemplo `expect` + `POST title:null`, `## Persistencia de UI y Snapshots con Coloreo` y `## Desarrollo` con scripts completos (`check + lint + unit + vite build`, `watch`, `coverage`, `ui`).

### Fixed

- **`chai-interceptor.ts` — `not.be.null` / `not.be.undefined`:** Chai no pasa `expected`/`actual` para `be.null` (ambos `undefined`). Ahora detecta `isNullAssertion` por mensaje y distingue `negate`:
  - `not.be.null` sobre string → `expected = actual` (verde, no amarillo)
  - `be.null` sobre `null` → `expected = null` (amarillo solo si real es null)
- **Snapshot sin coloreo al hacer hover:** `showApiUi()` hacía `log.snapshot('response')` antes de `expect()`, el hover se veía sin colores. Ahora `EntryRegistry` guarda el `Cypress.Log` por `id` y `refreshEntry()` hace un segundo `log.snapshot('assertions')` en el **mismo** log tras `queueMicrotask`, con el DOM ya re-renderizado. Expone `window.__cbtLastSnapshotInfo` y `window.__cbtDebug` para depuración (`CYPRESS_PLUGIN_DEBUG=true`).
- **`vite.config.ts`:** Añadido `runes: true` para no pisar `svelte.config.js`.
- **Tests E2E:** `expect-response-coloring.cy.ts` 6→7 tests (corregidos `not.be.null` y `status` solo, añadido amarillo real). `snapshot-coloring-verification` 2/2. `vitest` 213/213, `svelte-check` 0 errores, `vite build` ok.

## [1.1.1] - 2026-08-21

### Fixed

- `repository.url` corregida en `package.json` (`git+https://github.com/Gabox301/cypress-backend-tool.git`).

## [1.1.0] - 2026-08-21

### Added

- Soporte PostgreSQL con `setupDatabaseTasks()` (Pool persistente, `db:getConfig`/`db:query`, prefijos `defaultPrefix`/`envPrefix`).
- UI persistente por documento (`EntryRegistry` + `mountEntry` en `div#cabt-entry-{id}`), snapshots estables entre `it()` blocks.
- Sanitización de credenciales (`hideCredentials` + `hideCredentialsOptions` granular).
- Copy delegado con `registerLiveCopyButton` y fallback para snapshots clonados.
- Tests E2E `credential-isolation`, `runner-ui-persistence`, `http`, `query`, `plugin-config`.

### Changed

- Fix UI runner persistence (acumulación de múltiples `cy.http()`/`cy.query()`).
