> **English** | [Español](./README.md)

# cypress-backend-tool

<p align="center">
  <a href="https://www.npmjs.com/package/cypress-backend-tool">
    <img src="https://img.shields.io/npm/v/cypress-backend-tool" alt="npm version">
  </a>
  <a href="https://www.npmjs.com/package/cypress-backend-tool">
    <img src="https://img.shields.io/npm/dm/cypress-backend-tool" alt="npm downloads">
  </a>
  <a href="https://github.com/Gabox301/cypress-backend-tool/blob/master/LICENSE">
    <img src="https://img.shields.io/npm/l/cypress-backend-tool" alt="license">
  </a>
</p>

Cypress plugin for HTTP API testing and PostgreSQL database queries with an integrated visual UI in the runner.

## Features

- **Persistent UI**: Each request/query has its own permanent DOM entry. Cypress snapshots are stable across `it()` blocks — you will never see a blank panel when inspecting a previous call.
- **PostgreSQL support**: Run SQL queries directly from Cypress without exposing default credentials to the browser.
- **Credential redaction**: Masks sensitive request and response values in the UI, Cypress logs, and generated cURL by default; redaction can be explicitly disabled. In bodies and responses, masking is by sensitive field name (`password`, `token`, `api_key`, …) and preserves types and non-sensitive values; headers, auth, query and URL stay fully masked. `redact: false` per request disables masking for that call. Thrown errors are always masked: `redact: false` does not reach them.
- **DB credential isolation**: Default database credentials stay in the Cypress Node process; explicit per-query connection overrides remain supported.
- **Modern API**: Uses Cypress `Cypress.expose()` and `cy.env()` APIs from Cypress 15.10.0+
- **Automatic coloring via `expect()`**: Each `expect()` over `response.status`, `response.body`, `response.headers`, `response.cookies` or nested fields colors the `ResponsePanel`/`CodeBlock` in green (match), red (mismatch) or yellow (nullish). Cookie assertions are recorded as a name→value map (mirroring headers) and highlight cookie rows; comparison uses raw values while `hideCredentials` still redacts the displayed value. Works with `eq`, `deep.eq`, `have.property` and `not` — no extra configuration. Late assertions (aliases) color their original call even if another completed later (`cy.http()` only).
- **Colored snapshots**: The `Cypress.log` for `cy.http()`/`cy.query()` saves a second `'assertions'` snapshot after the `expect()` microtask, so hovering the log in the Command Log shows the panel already colored, not just the live DOM.
- **Precise yellow — only when the _real_ value is `null`/`undefined`**: `expect("hildegard.org").to.not.be.null` is now **green** (not yellow). Yellow only when `response.body.field` is actually `null`/`undefined` in the response.

## Stack

- **Svelte 5** with runes (`$state`, `$derived.by`, `$effect`, `$props`) — 100% runes, `svelte.config.js: { runes: true }` and `vite.config.ts` aligned. No `onMount`, no `$:` or legacy `svelte/store`.
- **Vite+ 1.11.1** (VoidZero unified toolchain: `vite-plus-core` 8.4.4001 / Vite 8, Vitest 5.1.2, Oxlint, Oxfmt) + `@sveltejs/vite-plugin-svelte` 7 and `vite-plugin-dts` for library build (`dist/index.js` + `dist/tasks.js`).
- **TypeScript 6** (`typescript`) only; type check with `npm run check` (`tsc --noEmit` + `tsc -p cypress/tsconfig.json --noEmit` + `svelte-check`), lint with `vp lint` and `eslint-plugin-svelte` as lint plugin.

## Requirements

- Node.js >= 26 (`engines.node`)
- Cypress >= 15.10.0

## Installation

```bash
npm install cypress-backend-tool
# or
yarn add cypress-backend-tool
```

> ESM-only: on Node >= 26 (required), `require("cypress-backend-tool")` also works via native `require(esm)`.

## Configuration

### 1. Import the plugin

```typescript
// cypress/support/e2e.ts
import "cypress-backend-tool"; // Auto-init: registers cy.http() and cy.query()
```

No `init()`, no extra configuration. The plugin auto-initializes on import.

### 2. Configure cypress.config.ts — setupDatabaseTasks() (recommended)

The simplest way to configure database tasks is with `setupDatabaseTasks()`, which automatically registers `db:getConfig` and `db:query` with a persistent Pool:

```typescript
// cypress.config.ts
import { defineConfig } from "cypress";
import { setupDatabaseTasks } from "cypress-backend-tool/tasks";

process.loadEnvFile(); // loads .env automatically (native Node loader)

export default defineConfig({
  e2e: {
    setupNodeEvents(on, config) {
      return setupDatabaseTasks(on, config);
    },
    expose: {
      snapshotOnly: false,
      hideCredentials: true,
      hideCredentialsOptions: {
        headers: true,
        auth: true,
        body: true,
        query: true,
      },
      CYPRESS_PLUGIN_DEBUG: false,
    },
  },
});
```

Credentials are configured via environment variables (see [Environment variables](#environment-variables)); the default user and password remain in the Cypress Node process.

`setupDatabaseTasks(on, config)` registers `db:getConfig` and `db:query` and returns the same `config` with a non-secret snapshot merged into `config.expose` (`dbTaskPrefix`, `dbHost`, `dbPort`, `dbDatabase`); `cy.query()` reads it synchronously via `Cypress.expose()`. Existing `config.expose` keys are never overwritten except `dbTaskPrefix`, which is normalized to the resolved prefix so it matches the registered tasks. `db:getConfig` stays only for backward compatibility: `cy.query()` no longer calls it. The legacy no-`config` pattern (`setupDatabaseTasks(on)` + manually merging the returned `{ dbTaskPrefix }` metadata) is still supported, but without the snapshot, queries without `connectionOptions` fail closed with `unknown` instead of guessing an endpoint.

The plugin reads DB env vars in Node at setup (snapshot) and at query time (handler). If your credentials live in a root `.env` file, the plugin loads it automatically (`process.loadEnvFile()`, which never overrides already-defined variables).

> **Secure default:** request and response values are redacted in the plugin panels, Cypress log text and console properties, and generated cURL output. The cURL command may need credentials restored before replay.

Values returned by `cy.http()` and `cy.query()` remain unchanged for test assertions; redaction applies to plugin-generated output.

> 💡 **HTTP only**: if you only use `cy.http()`, you don't need `setupNodeEvents` — the plugin works with no Node-side configuration.

### 2b. Manual configuration (alternative)

If you prefer to handle tasks manually:

```typescript
// cypress.config.ts
import { defineConfig } from 'cypress';
import pg from 'pg';

export default defineConfig({
  e2e: {
    setupNodeEvents(on, config) {
      const dbDefaults = {
        host: process.env.CYPRESS_DB_HOST || 'localhost',
        port: parseInt(process.env.CYPRESS_DB_PORT || '5432', 10),
        database: process.env.CYPRESS_DB_NAME || 'test_db',
        user: process.env.CYPRESS_DB_USER || 'postgres',
        password: process.env.CYPRESS_DB_PASSWORD || '',
      };
      on('task', {
        'db:query': async ({ query, ...overrides }) => {
          const client = new pg.Client({ ...dbDefaults, ...overrides });
          try {
            await client.connect();
            const result = await client.query(query);
            return { rows: result.rows, rowCount: result.rowCount };
          } finally {
            // Cleanup runs even when connect/query fails; a cleanup
            // failure never hides the original error.
            await client.end().catch(() => {});
          }
        },
        'db:getConfig': () => ({ host: dbDefaults.host, port: dbDefaults.port, database: dbDefaults.database }),
      });
      return config;
    },
    expose: { ... },
  },
});
```

> `cy.query()` no longer calls `db:getConfig`: in manual setups expose `dbTaskPrefix`/`dbHost`/`dbPort`/`dbDatabase` in `config.expose`, or pass `connectionOptions` (`host`/`port`/`database`) per query. Without either, the query fails closed. The `db:getConfig` task remains only for backward compatibility.

### 3. Environment variables

Database credentials are resolved in this order (highest priority first):

| Priority | Prefix                      | Example                                                                                                          |
| -------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1 (max)  | `CYPRESS_DB_`               | `CYPRESS_DB_HOST=localhost`                                                                                      |
| 2        | `DB_`                       | `DB_HOST=localhost`                                                                                              |
| 3        | defaults (code)             | `host: 'localhost'`                                                                                              |
| —        | `CYPRESS_DB_SSL` / `DB_SSL` | `CYPRESS_DB_SSL=require` → verified TLS (recommended); `=true` → legacy insecure `{ rejectUnauthorized: false }` |

> `SSL` resolution follows the same priority: `CYPRESS_DB_SSL` → `DB_SSL` → `defaults.ssl`.

```env
# Recommended prefix (less collision-prone)
CYPRESS_DB_HOST=localhost
CYPRESS_DB_PORT=5432
CYPRESS_DB_NAME=my_db
CYPRESS_DB_USER=postgres
CYPRESS_DB_PASSWORD=secret
CYPRESS_DB_SSL=require        # Verified TLS (recommended for Neon/Supabase/RDS). Legacy insecure: true => {rejectUnauthorized:false} (MITM warning). Best with CA: require + CYPRESS_DB_SSL_CA; false disables; or secure JSON: {"ca":"..."}
# Optional timeouts via defaults (not via env, see below)

# Fallback — only if CYPRESS_DB_* is not set
DB_HOST=localhost
DB_PORT=5432
```

Create a `.env` file at the root — `cypress.config.ts` and `src/node/tasks.ts` load it automatically via the native Node loader (`process.loadEnvFile()`, no dependencies) (no manual `fs` needed). Example `.env` for Neon:

```env
CYPRESS_DB_HOST=ep-xxx.neon.tech
CYPRESS_DB_PORT=5432
CYPRESS_DB_NAME=neondb
CYPRESS_DB_USER=neondb_owner
CYPRESS_DB_PASSWORD=npg_...
CYPRESS_DB_SSL=require
CYPRESS_DB_SSL_CA="-----BEGIN CERTIFICATE-----..."
```

> For local Postgres without SSL, omit `CYPRESS_DB_SSL` or set `CYPRESS_DB_SSL=false`.

Do not place database credentials in `e2e.env`, `Cypress.expose()`, or values read by `cy.env()`. Keep defaults in Node-side environment variables or `setupDatabaseTasks({ defaults })`; the `config.expose` snapshot (`dbTaskPrefix`, `dbHost`, `dbPort`, `dbDatabase`) and `db:getConfig` return only non-secret connection metadata.

### setupDatabaseTasks() — Options

```typescript
import { defineConfig } from "cypress";
import { setupDatabaseTasks } from "cypress-backend-tool/tasks";

export default defineConfig({
  e2e: {
    setupNodeEvents(on, config) {
      return setupDatabaseTasks(on, config, {
        defaultPrefix: "myapp_", // tasks → myapp_db:getConfig, myapp_db:query
        envPrefix: "MY_DB_", // reads MY_DB_HOST instead of CYPRESS_DB_HOST
        defaults: {
          host: "localhost",
          port: 5432,
          database: "test_db",
          user: "postgres",
          password: "",
          ssl: { ca: "..." }, // Verified TLS (recommended). Legacy insecure: { rejectUnauthorized: false } only as explicit opt-in
          connectionTimeoutMillis: 5000,
          idleTimeoutMillis: 10000,
        },
      });
    },
  },
});
```

The snapshot (`dbTaskPrefix`, `dbHost`, `dbPort`, `dbDatabase`) merges into `config.expose` without overwriting your keys (except `dbTaskPrefix`, which always reflects the resolved prefix of the registered tasks). This keeps `cy.query()` aligned with the registered task names without adding a per-query prefix option.

| Option                             | Type                | Default         | Description                                                 |
| ---------------------------------- | ------------------- | --------------- | ----------------------------------------------------------- |
| `defaultPrefix`                    | `string`            | `''`            | Prefix for registered task names                            |
| `envPrefix`                        | `string`            | `'CYPRESS_DB_'` | Prefix of environment variables to read                     |
| `defaults`                         | `object`            | —               | Fallback values when no env vars are set                    |
| `defaults.host`                    | `string`            | —               | Database host                                               |
| `defaults.port`                    | `number`            | —               | Database port                                               |
| `defaults.database`                | `string`            | —               | Database name                                               |
| `defaults.user`                    | `string`            | —               | Database user                                               |
| `defaults.password`                | `string`            | —               | Database password                                           |
| `defaults.ssl`                     | `boolean \| object` | `undefined`     | `true`→verified TLS, `false`→no SSL, object passed to `pg`  |
| `defaults.connectionTimeoutMillis` | `number`            | `2000`          | Pool/Client connection timeout                              |
| `defaults.idleTimeoutMillis`       | `number`            | `10000`         | Pool idle timeout (avoids thrash in slow suites)            |
| `defaults.statement_timeoutMillis` | `number`            | `30000`         | Per-query timeout (`statement_timeout`); per-query override |

`options.defaults` has no connection values unless configured. For compatibility, when no environment value or per-query override is available, `db:query` uses `localhost`, port `5432`, database `test_db`, user `postgres`, and an empty password inside Node. These are query fallbacks, not Pool defaults; `db:getConfig` returns only configured connection metadata.

> `CYPRESS_DB_SSL` / `DB_SSL` take priority over `defaults.ssl`. Env values: `"require"`/`"verify"` → verified TLS (recommended), `"true"`/`"1"`/`"yes"` → legacy insecure `{ rejectUnauthorized: false }` (MITM warning in Node: prefer `insecure` if you explicitly accept it), `"insecure"`/`"no-verify"` → explicit opt-in to insecure mode, `"false"`/`"0"`/`"no"`/`"disable"` → `false`, JSON (`{"rejectUnauthorized":false,"ca":"..."}`) is parsed as object. `CYPRESS_DB_SSL_CA` / `DB_SSL_CA` provide the CA in PEM (literal `\n` newlines accepted); an explicit `false` wins over the CA. Any other non-empty value — or malformed JSON — aborts `setupDatabaseTasks` with an error listing the accepted values (fail-closed: it never connects without TLS silently). An empty variable equals unset: `defaults.ssl` decides (without `defaults.ssl`, no TLS).

#### SSL for Neon / Supabase / RDS

- **Neon** (pooler) uses `CYPRESS_DB_SSL=require` + `CYPRESS_DB_SSL_CA` (or `ssl: { ca: '...' }` in `defaults`) and, if you use `DATABASE_URL`, append `?sslmode=require` to the URL. Legacy insecure only as opt-in: `CYPRESS_DB_SSL=insecure`.
- **Supabase** similar: `CYPRESS_DB_SSL=require` + CA. Legacy insecure: `CYPRESS_DB_SSL=insecure`.
- **RDS / custom CA**: `CYPRESS_DB_SSL=require` + `CYPRESS_DB_SSL_CA="<pem>"` (or `ssl: { ca: '...' }` in `defaults`) for verified TLS with a custom CA.
- **Local Postgres without SSL**: omit the variable or use `CYPRESS_DB_SSL=false` / `defaults.ssl: false`.

Both approaches are equivalent:

```env
# via .env (recommended for Neon)
CYPRESS_DB_SSL=require
CYPRESS_DB_SSL_CA="-----BEGIN CERTIFICATE-----..."
# or verified JSON with CA
CYPRESS_DB_SSL={"ca":"..."}
# legacy insecure only as explicit opt-in
# CYPRESS_DB_SSL=insecure
```

```typescript
// via defaults — verified TLS (recommended)
setupDatabaseTasks(on, {
  defaults: {
    ssl: { ca: "..." },
    // or ssl: true  → verified TLS with pg defaults
    // or ssl: false → no SSL
    // legacy insecure only as explicit opt-in: { rejectUnauthorized: false }
  },
});
```

## Usage

### cy.http() - HTTP API Testing

```typescript
// Basic request
cy.http({
  url: "https://api.example.com/users",
  method: "GET",
}).then((response) => {
  expect(response.status).to.eq(200);
});

// With headers and body
cy.http({
  url: "https://api.example.com/users",
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: "Bearer your_token",
  },
  body: {
    name: "John Doe",
    email: "john@example.com",
  },
}).then((response) => {
  expect(response.body).to.have.property("id");
});

// Automatic coloring — each expect colors the panel and snapshot
cy.http("https://jsonplaceholder.typicode.com/users/1").then((r) => {
  expect(r.status).to.eq(200); // → green status + snapshot with green
  expect(r.body.name).to.eq("Leanne Graham"); // → green line in CodeBlock
  expect(r.body.email).to.not.eq("other@test.com"); // → red line
  expect(r.body.website).to.not.be.null; // → green (not yellow, because real value is string)
});

// Real yellow — only if API data is null/undefined (verified without mocks)
// jsonplaceholder GET has no nulls, but POST with title:null returns real null:
cy.http({
  url: "https://jsonplaceholder.typicode.com/posts",
  method: "POST",
  body: { title: null, body: "test", userId: 1 },
}).then((r) => {
  expect(r.body.title).to.eq(null); // → yellow line (real is null)
});

// Cookie assertions — recorded as a name→value map (mirroring headers)
cy.http("https://example.com/login").then((r) => {
  expect(r.cookies).to.have.property("session", "abc123"); // → green cookie row on match, red on mismatch
});

// Per-request redaction override — only this call renders unredacted
cy.http({
  url: "https://api.example.com/users",
  method: "GET",
  redact: false, // plugin-internal: never sent to the server
});

// Transport note: url/method/headers/body/qs/auth plus gzip/encoding/timeout
// reach the server (passthrough to cy.request). Plugin internals
// (expect, retry, redact) never leave the plugin.

// Retries: with retry, 5xx, 408 and 429 are retried only on idempotent methods
// (GET/HEAD/OPTIONS/PUT/DELETE) with capped backoff + ±20% jitter and
// `Retry-After` honored as a minimum, independent of failOnStatusCode (applied
// after exhaustion); `retries` is clamped to 5 and `delay` to 10s; other 4xx
// never retry; network fails on the first attempt. POST/PATCH with `retry`
// are suppressed to a single attempt.
cy.http({
  url: "https://api.example.com/flaky",
  method: "GET",
  retry: { retries: 2, delay: 100 },
}).then((response) => {
  expect(response.status).to.eq(200);
  expect(response.retryCount).to.eq(0); // 0 retries when the first try is 2xx
});
```

### cy.query() - PostgreSQL Queries

Signature: `cy.query(text, values?, connectionOptions?)`. Pass bind values as a positional array — a second argument that is an object is still treated as connection options.

```typescript
// No explicit options: Node resolves environment values, defaults, or compatibility fallbacks.
cy.query("SELECT * FROM users LIMIT 10").then((result) => {
  expect(result.rows).to.have.length.greaterThan(0);
  console.log(result.rows);
});

// Parameterized query: values are forwarded to the db:query task as pg bind parameters.
cy.query("SELECT * FROM users WHERE id = $1 AND status = $2", [42, "active"]).then((result) => {
  expect(result.rows).to.have.length.greaterThan(0);
  expect(result.values).to.deep.eq([42, "active"]); // raw values stay available for assertions
});

// Values combined with explicit connection options
cy.query("SELECT * FROM users WHERE id = $1", [42], {
  host: "localhost",
  port: 5432,
  database: "mydb",
  user: "postgres",
  password: "secret",
}).then((result) => {
  console.log(result.rows);
});

// Dynamic value from a previous call: no string interpolation needed.
cy.http({ url: ".../users", method: "POST", body: { name: "Ada" } }).then((response) => {
  cy.query("SELECT * FROM users WHERE id = $1", [response.body.id]).then((result) => {
    expect(result.rows).to.have.length(1);
  });
});

// INSERT with RETURNING: bound values alongside the affected-row count.
cy.query("INSERT INTO users(name, status) VALUES ($1, $2) RETURNING id", ["Ada", "active"]).then(
  (result) => {
    expect(result.rowCount).to.eq(1);
    expect(result.values).to.deep.eq(["Ada", "active"]);
  },
);
```

Bind values follow the existing query-text redaction flag (`hideCredentials` + `hideCredentialsOptions.query`): they are redacted in Cypress logs wherever SQL text is redacted, while the raw `result.values` remain available for assertions. Bound values are not shown in the query panel.

## Advanced Configuration

### Cypress.expose() — Options

```typescript
// cypress.config.ts
export default defineConfig({
  e2e: {
    expose: {
      // Collapse UI after execution (useful for clean screenshots)
      snapshotOnly: false,
      // Redact sensitive data in the UI, Cypress logs, and cURL by default
      hideCredentials: true,
      // Granular control per output section
      hideCredentialsOptions: {
        headers: true, // Request/response headers and cookie values
        auth: true, // Authentication values and URL user information
        body: true, // Request/response bodies and query result values
        query: true, // URL parameters and SQL query text
      },
      // Diagnostic logs in console
      CYPRESS_PLUGIN_DEBUG: false,
    },
  },
});
```

### Options table

| Option                   | Type                                 | Default    | Description                        |
| ------------------------ | ------------------------------------ | ---------- | ---------------------------------- |
| `snapshotOnly`           | `boolean`                            | `false`    | Collapse UI after each command     |
| `hideCredentials`        | `boolean`                            | `true`     | Redact sensitive output by default |
| `hideCredentialsOptions` | `{headers,auth,body,query: boolean}` | All `true` | Granular control per section       |
| `CYPRESS_PLUGIN_DEBUG`   | `boolean`                            | `false`    | Diagnostic logs                    |

Set `hideCredentials: false` explicitly to show unredacted values. Individual `hideCredentialsOptions` can opt a section out; otherwise all listed values are masked. cURL output is sanitized by default and may need credentials restored before replay. In bodies and responses, "sensitive" means field name (`password`, `token`, `api_key`, …) — everything else renders with its type. `redact: false` in `cy.http()` disables masking for that call only.

### configure() — Programmatic override

As an alternative to `Cypress.expose()`, you can use `configure()` from anywhere that runs in the browser bundle (e.g., the support file, test hooks, or directly in the spec). It does NOT work in `setupNodeEvents`, which runs in Node in a separate module instance:

```typescript
import { configure } from "cypress-backend-tool";

// In the support file or beforeEach:
configure({ snapshotOnly: true });

// Explicitly opt out of redaction for a trusted test run
configure({ hideCredentials: false });

// configure() values take priority over Cypress.expose()
configure({
  hideCredentialsOptions: {
    headers: false, // Only disable headers, rest is preserved
  },
});
```

**Merge order** (highest priority wins):

1. `configure()` — programmatic overrides (wins)
2. `Cypress.expose()` — base values from `cypress.config.ts`

`hideCredentialsOptions` does a deep merge: if you only pass `{ headers: false }`, the `auth`, `body`, and `query` options are preserved from `Cypress.expose()`. You don't need to repeat all options. Setting an individual option to `false` reveals that section; `hideCredentials: false` disables redaction globally.

### Public API table

| Export                          | Source     | Description                                                               |
| ------------------------------- | ---------- | ------------------------------------------------------------------------- |
| `import 'cypress-backend-tool'` | `index.js` | Auto-init: registers `cy.http()` and `cy.query()`                         |
| `{ configure }`                 | `index.js` | Programmatic plugin config override                                       |
| `{ createFreshContainer }`      | `index.js` | Returns/creates and mounts the persistent UI container (mainly for tests) |
| `{ setupDatabaseTasks }`        | `tasks.js` | Helper for DB tasks with persistent Pool                                  |

## UI Persistence and Colored Snapshots

Unlike other plugins that re-create the DOM on each call, `cypress-backend-tool` mounts the UI **once per document** and each `cy.http()`/`cy.query()` appends its own permanent entry with a unique ID.

This means:

- Cypress snapshots (`Cypress.log().snapshot()`) are stable across `it()` blocks. You can navigate to a previous command's log and see exactly its request/response, not the last executed command.
- No "blank panels" when inspecting previous calls.
- The DOM accumulates all calls from the current test — each with its own `<section id="cabt-entry-{id}">`.
- In-memory history is capped at 100 entries per test (oldest evicted first); snapshots already taken are unaffected.

### Snapshot includes `expect()` coloring

The `cy.http()` log saves a first `'response'` snapshot after mount and, after the microtask where all `expect()`s in the `then` run, saves a second `log.snapshot('assertions')` on the **same** log with the DOM already re-rendered via `refreshEntry()` (re-mounts `EntryPanel` in the same `div#cabt-entry-{id}`).

- Hovering the command in the Command Log shows the panel **already colored** (green/red/yellow), not just the live DOM.
- Verified via `window.__cbtLastSnapshotInfo` (`hasMatch`/`hasMismatch`/`hasNullish`) and the E2E `snapshot-coloring-verification.cy.ts`.
- For debugging: `CYPRESS_PLUGIN_DEBUG=true` exposes `window.__cbtDebug` with each intercepted `assert`.

### Failed calls remain visible

Failed `cy.http()`/`cy.query()` calls still leave their panel history entry (request plus response when available, otherwise the error) while Cypress fails the command as before. Error content follows the same `hideCredentials` redaction as other panel output.

## DB Credential Isolation

Default database credentials stay in the Cypress Node process. `setupDatabaseTasks(on, config)` — as in `cypress.config.ts` — registers the tasks and merges the non-secret snapshot `{ dbTaskPrefix, dbHost, dbPort, dbDatabase }` into `config.expose`; the user and password are never exposed to the browser. `db:query` resolves default credentials inside Node.

1. `cy.query()` reads the snapshot (`dbTaskPrefix`, `dbHost`, `dbPort`, `dbDatabase`) synchronously via `Cypress.expose()` at execution time.
2. It sends the SQL, bind values, and explicit `connectionOptions` to `cy.task('{dbTaskPrefix}db:query')`; Node resolves defaults.
3. Query rows return to Cypress for assertions. The plugin panels and Cypress logs redact query data by default.

`db:getConfig` remains registered only for backward compatibility: `cy.query()` no longer calls it. Without a `Cypress.expose()` snapshot or `host`/`port`/`database` in `connectionOptions`, `cy.query()` fails closed (`unknown`) instead of guessing an endpoint. Isolation tests verify that the default user and password are absent from `config.expose`, are not returned by `db:getConfig`, and are not forwarded in `cy.query()` task arguments. Explicit per-query overrides remain supported.

### Runtime overrides

You can change config at runtime with `Cypress.expose()`:

```typescript
beforeEach(() => {
  Cypress.expose({ snapshotOnly: true }); // Collapse UI in all tests
});

it("specific test", () => {
  Cypress.expose({ hideCredentials: false }); // Explicitly show unredacted values for this test
  cy.http({ url: "...", method: "GET" });
});
```

## Development

```bash
# Install dependencies
npm install

# Package build (check + lint + unit + vp build)
npm run build

# All tests (gates + unit + build + E2E; E2E runs against freshly built dist/)
npm test

# Unit only (vp test)
npm run unit

# Watch
npm run watch

# Coverage
npm run coverage

# Linter (vp lint: oxlint + eslint-plugin-svelte)
npm run lint

# Type check (tsc, 0 errors)
npm run check

# Open Cypress runner
npm run ui
```

### Development stack

- **Svelte 5 runes only:** Don't use `onMount`, `$:` or reactive `let` without `$state`. Use `$derived.by()` for complex derivations (see `QueryPanel.svelte`).
- **Coloring:** `expect-matcher.ts` marks `nullish` (yellow) **only if the real value is `null`/`undefined`**. `not.be.null` on string is green.
- **Snapshot:** If you touch `chai-interceptor.ts` or `entry-refresh.ts`, verify `cypress/e2e/snapshot-coloring-verification.cy.ts` — the second snapshot must still include coloring.
- **Real yellow without mocks:** Use `POST /posts` with `{ title: null }` on jsonplaceholder (returns real `title: null`). `GET /users` has no nulls.

## Response API

### ApiResponse

```typescript
interface ApiResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: unknown;
  duration: number;
  size: number;
  cookies?: Array<{
    name: string;
    value: string;
    domain?: string;
    path?: string;
    expires?: string;
    httpOnly?: boolean;
    secure?: boolean;
  }>;
  attempts?: ApiResponse[];
  retryCount?: number;
}
```

With `retry` configured, `attempts` stores a flat snapshot per attempt (not referencing the final response, so it is serializable) and `retryCount` is the number of retries; both fields are optional.

### DbQueryResponse

```typescript
interface DbQueryResponse {
  rows: unknown[];
  rowCount: number;
  duration: number;
  query: string;
  values?: unknown[];
}
```

`values` preserves the raw bind values when the query received a positional array; it is optional.

## License

MIT
