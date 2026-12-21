import type { CypressApiPluginConfig } from "$lib/types";

/**
 * Resuelve la configuración del plugin desde un lector clave-valor (Cypress.expose).
 * Función pura — testeable sin el global de Cypress.
 */
export function getPluginConfig(read: (key: string) => unknown): CypressApiPluginConfig {
  const hideCredentialsOptions =
    (read("hideCredentialsOptions") as
      | Partial<CypressApiPluginConfig["hideCredentialsOptions"]>
      | null
      | undefined) ?? {};
  return {
    snapshotOnly: (read("snapshotOnly") as boolean) ?? false,
    hideCredentials: (read("hideCredentials") as boolean) ?? true,
    hideCredentialsOptions: {
      headers: true,
      auth: true,
      body: true,
      query: true,
      ...hideCredentialsOptions,
    },
    CYPRESS_PLUGIN_DEBUG: (read("CYPRESS_PLUGIN_DEBUG") as boolean) ?? false,
  };
}

// ---------------------------------------------------------------------------
// Capa de overrides de configure()
// ---------------------------------------------------------------------------

/**
 * Overrides de configuración a nivel de módulo. Se aplican sobre los valores de
 * Cypress.expose(). configure gana porque es una elección programática explícita.
 */
let configOverrides: Partial<CypressApiPluginConfig> = {};

/**
 * Mezcla en profundidad los valores de override dentro de la config base.
 * Los escalares de nivel superior usan spread superficial; `hideCredentialsOptions` usa
 * una mezcla profunda para que los overrides parciales no borren las claves no establecidas.
 */
export function mergeConfig(
  base: CypressApiPluginConfig,
  overrides: Partial<CypressApiPluginConfig>,
): CypressApiPluginConfig {
  // #7 (S7): `undefined` en un override (típico de `{ flag: maybeFlag }`) significa
  // "no lo especifiqué", no "borralo". Un spread crudo lo pisaría y, p.ej.,
  // `hideCredentials: undefined` desactiva la redacción (fail-open).
  const definedOverrides = Object.fromEntries(
    Object.entries(overrides).filter(([, value]) => value !== undefined),
  ) as Partial<CypressApiPluginConfig>;
  const definedHideOptions = Object.fromEntries(
    Object.entries(overrides.hideCredentialsOptions ?? {}).filter(
      ([, value]) => value !== undefined,
    ),
  ) as Partial<CypressApiPluginConfig["hideCredentialsOptions"]>;
  return {
    ...base,
    ...definedOverrides,
    hideCredentialsOptions: {
      ...base.hideCredentialsOptions,
      ...definedHideOptions,
    },
  };
}

/**
 * Establece overrides de configuración programáticos que tienen precedencia sobre
 * los valores de Cypress.expose(). Llama en el contexto browser/spec (support file,
 * `beforeEach` o spec). NO funciona en `setupNodeEvents`: corre en Node en una
 * instancia de módulo separada y el override no llega al bundle del navegador.
 *
 * @example
 * ```ts
 * import { configure } from 'cypress-backend-tool';
 * configure({ snapshotOnly: true });
 * ```
 */
export function configure(overrides: Partial<CypressApiPluginConfig>): void {
  // Acumulación profunda para hideCredentialsOptions: sin esto, un segundo
  // configure() parcial borraría las claves del anterior (el spread superficial
  // reemplaza el objeto anidado). Reutiliza mergeConfig para la misma semántica
  // que la lectura (el cast de base es seguro: las claves ausentes siguen
  // ausentes tras el spread y el resultado se guarda como Partial).
  configOverrides = mergeConfig(configOverrides as CypressApiPluginConfig, overrides);
}

/**
 * Devuelve los overrides de configuración actuales. Se usa internamente por
 * readPluginConfig() para mezclarlos con los valores base de Cypress.expose().
 * @internal
 */
export function getConfigOverrides(): Partial<CypressApiPluginConfig> {
  return configOverrides;
}

/**
 * Reinicia los overrides de configuración. Exportado solo para pruebas.
 * @internal
 */
export function resetConfig(): void {
  configOverrides = {};
}
