import { defineConfig } from "cypress";
import { setupDatabaseTasks } from "./src/node/tasks";

try {
  process.loadEnvFile();
} catch (error) {
  if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
}

// S17: specs que dependen de hosts públicos (jsonplaceholder/httpbin) o de un
// Postgres con datos semilla. No corren en el run por defecto (`npm test`).
const LIVE_E2E_SPECS = [
  "cypress/e2e/credential-masking.cy.ts",
  "cypress/e2e/expect-response-coloring.cy.ts",
  "cypress/e2e/http.cy.ts",
  "cypress/e2e/mixed-http-query.cy.ts",
  "cypress/e2e/plugin-config.cy.ts",
  "cypress/e2e/query.cy.ts",
  "cypress/e2e/retry.cy.ts",
  "cypress/e2e/runner-ui-persistence.cy.ts",
  "cypress/e2e/snapshot-coloring-verification.cy.ts",
];
const liveE2e = /^(1|true|yes)$/i.test(process.env.E2E_LIVE ?? "");

export default defineConfig({
  e2e: {
    setupNodeEvents(on, config) {
      return setupDatabaseTasks(on, config);
    },
    supportFile: "cypress/support/e2e.ts",
    specPattern: "cypress/e2e/**/*.cy.{js,jsx,ts,tsx}",
    // S17: por defecto sólo corre el spec hermético (sin red externa ni Postgres
    // semilla). Los specs live quedan opt-in con `E2E_LIVE=1` (los que usan DB
    // además requieren CYPRESS_DB_*/DB_* y se auto-skippean si no hay endpoint).
    excludeSpecPattern: liveE2e ? "*.hot-update.js" : [...LIVE_E2E_SPECS, "*.hot-update.js"],
    testIsolation: false,
    expose: {
      snapshotOnly: false,
      hideCredentials: true,
      CYPRESS_PLUGIN_DEBUG: false,
      // Flag no secreto para que los specs live hagan opt-in (y skip limpio si
      // se invocan directamente sin E2E_LIVE=1). Nunca expone credenciales.
      e2eLive: liveE2e,
    },
    video: false,
    screenshotOnRunFailure: false,
  },
});
