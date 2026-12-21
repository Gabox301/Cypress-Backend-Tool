import { pluginConfig } from "$lib/stores.svelte";
import { mount, unmount } from "svelte";
import App from "../components/App.svelte";
import { ensureCopyDelegation } from "./copy-delegation";
import { EntryRegistry } from "./entry-registry";
import { mountEntry, mountEntryInto, reserveEntry } from "./mountEntry";
import { ensureTooltipDelegation } from "./tooltip-delegation";
export { mountEntry, reserveEntry };

// ──────────────────────────────────────────────────────────────────────────
// La UI del plugin se monta UNA VEZ por documento AUT activo y permanece montada.
// App.svelte lee los stores compartidos apiCalls/dbQueries directamente y
// renderiza cada llamada hecha como su propia entrada permanente — ver
// components/App.svelte para la justificación completa.
//
// Antes, mountApiUI()/mountDbQueryUI() llamaban `mount()` desde cero en un
// contenedor que se limpiaba en cada llamada. Eso destruía el nodo DOM al que
// apuntaba cualquier Cypress.log().snapshot() anterior, que es lo que rompió la
// visualización de snapshots entre múltiples bloques it() (y entre múltiples
// llamadas dentro del mismo it()).
// ──────────────────────────────────────────────────────────────────────────
let mountedInstance: object | null = null;
let mountedDocument: Document | null = null;
/** El contenedor exacto donde vive la instancia montada: detecta reemplazos
 * sincrónicos del contenedor (el observer aún no corrió su microtask). */
let mountedContainer: HTMLElement | null = null;
/** El shell de App ya está presente en `mountedContainer` y el watcher está
 * armado — con instancia Svelte propia o con un shell clonado adoptado. */
let shellReady = false;
let _observer: MutationObserver | null = null;
/** El body del AUT capturado cuando se armó el watcher — la señal de intercambio de body. */
let _watchBody: HTMLElement | null = null;

/**
 * Descarta el estado de montaje. La instancia viva se DESMONTA aquí: anular la
 * referencia sin desmontar dejaba una App viva apuntando a DOM desconectado y,
 * peor, permitía que el siguiente ensurePluginMounted montara una segunda App
 * dentro de un contenedor que ya traía el shell (ids duplicados).
 */
function resetMountState(): void {
  if (mountedInstance) {
    try {
      void unmount(mountedInstance);
    } catch {
      // El target puede estar ya desconectado; el reset nunca debe romper el observer.
    }
  }
  mountedInstance = null;
  mountedDocument = null;
  mountedContainer = null;
  shellReady = false;
}

/**
 * Vigila el documento AUT para ambas formas en las que la UI activa puede morir:
 *
 * 1. Eliminación directa del contenedor del plugin (comportamiento existente) — el
 *    observer del padre se dispara con el contenedor en removedNodes.
 * 2. Reemplazo del body — Cypress restoreDom reemplaza TODO el
 *    body del AUT cuando se restaura un snapshot del Command Log; el contenedor
 *    muere con él, y solo la mutación childList de documentElement transporta el
 *    intercambio (el body viejo en removedNodes). El body capturado al armar el
 *    watcher es la señal de intercambio.
 *
 * El observer de documentElement persiste entre intercambios de body; el observer
 * del padre se re-arma en cada (re)montaje para que la ruta de eliminación directa
 * siga funcionando después de un intercambio.
 */
function watchContainer(container: HTMLElement, doc: Document) {
  _observer?.disconnect();
  _watchBody = doc.body;
  _observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      // Detección de intercambio de body — restoreDom reemplaza el body por completo
      if (m.target === doc.documentElement) {
        for (const node of m.removedNodes) {
          if (node === _watchBody) {
            resetMountState();
            reviveOrReArm(doc);
            return;
          }
        }
      }
      // Eliminación directa del contenedor (comportamiento existente preservado)
      for (const node of m.removedNodes) {
        if (node === container) {
          resetMountState();
          _observer?.disconnect();
          _observer = null;
          return;
        }
      }
    }
  });
  _observer.observe(doc.documentElement, { childList: true });
  if (container.parentElement) {
    _observer.observe(container.parentElement, { childList: true });
  }
}

const ENTRY_ELEMENT_PREFIX = "cabt-entry-";

/**
 * Reconcilia `EntryRegistry` cuando se adopta un shell clonado de un snapshot
 * (body swap con el contenedor del plugin incluido, o `ensurePluginMounted`
 * sobre un contenedor nuevo que ya trae `#cabt-scroll-area`).
 *
 * El clon es HTML estático: los registros previos apuntan a los divs del body
 * viejo (ya detached) y sus componentes Svelte siguen vivos. Sin esto,
 * `refreshEntry`/`unmount`/`clear` operan sobre nodos invisibles y los
 * componentes viejos leakean.
 *
 * Estrategia: se capturan payloads y logs; se desmontan las instancias viejas
 * (`EntryRegistry.clear()`); cada id con nodo homólogo `[id^="cabt-entry-"]` en
 * el contenedor adoptado se re-monta en ese mismo nodo visible (preservando
 * posición) y se le re-asocia su log. Los ids sin nodo homólogo se descartan.
 */
function reconcileAdoptedEntries(container: HTMLElement): void {
  const entries = EntryRegistry.snapshot().map(({ id, data }) => ({
    id,
    data,
    log: EntryRegistry.get(id)?.log,
  }));
  if (entries.length === 0) return;
  const adoptedNodes = new Map<string, HTMLElement>();
  for (const element of Array.from(
    container.querySelectorAll<HTMLElement>(`[id^="${ENTRY_ELEMENT_PREFIX}"]`),
  )) {
    const id = element.id.slice(ENTRY_ELEMENT_PREFIX.length);
    if (!adoptedNodes.has(id)) adoptedNodes.set(id, element);
  }
  // Desmonta las instancias viejas (sus elementos estaban detached) y borra
  // sus registros; los nodos clonados del shell adoptado no se tocan.
  EntryRegistry.clear();
  for (const { id, data, log } of entries) {
    const element = adoptedNodes.get(id);
    if (!element) continue;
    mountEntryInto(data, element);
    if (log) EntryRegistry.setLog(id, log);
  }
}

/**
 * Desmonta y descarta registros cuyos nodos ya no viven en `container` (p.ej.
 * el contenedor viejo fue eliminado y se monta un shell nuevo vacío): evita
 * dejar componentes vivos apuntando a DOM detached.
 */
function clearStaleEntries(container: HTMLElement): void {
  for (const { id } of EntryRegistry.snapshot()) {
    const record = EntryRegistry.get(id);
    if (record && !container.contains(record.element)) {
      EntryRegistry.unmount(id);
    }
  }
}

/**
 * Después de un intercambio de body, decide entre:
 * - Re-armar el watcher sobre un contenedor que sobrevivió en el body de
 *   reemplazo (la restauración de un snapshot con paneles ya muestra los
 *   paneles capturados del clon; reconstruirlos los destruiría y crearía riesgos
 *   de ids duplicados).
 * - Revivir la vista activa en un contenedor nuevo cuando el body de reemplazo
 *   no tiene el contenedor del plugin (el caso "Clear page" / about:blank —
 *   el escenario de blanqueo real).
 */
function reviveOrReArm(doc: Document): void {
  const existing = doc.getElementById("cypress-api-plugin-container") as HTMLElement | null;
  if (existing) {
    // El body de reemplazo ya trae el contenedor (con el shell clonado): se
    // adopta tal cual. El clon es HTML estático sin instancia Svelte viva, así
    // que montar App aquí duplicaría #cabt-scroll-area y los ids internos. Las
    // entradas registradas se reconcilian con los nodos clonados visibles.
    mountedInstance = null;
    mountedDocument = doc;
    mountedContainer = existing;
    shellReady = true;
    reconcileAdoptedEntries(existing);
    watchContainer(existing, doc);
    return;
  }
  reviveInFreshContainer(doc);
}

/**
 * Re-renderiza cada entrada registrada en un contenedor nuevo en `doc` después
 * de que el body del AUT fue reemplazado por uno sin el contenedor del plugin.
 *
 * Usa solo los datos de props capturados de cada entrada — NUNCA referencias a
 * elementos desmontados ni a componentes: cada revive crea divs nuevos y
 * montajes Svelte nuevos, de modo que el invariante de reconexión se mantiene.
 */
function reviveInFreshContainer(doc: Document): void {
  // Captura payloads + Cypress.Log por id ANTES de limpiar: snapshot() solo
  // transporta {id, data} y clear() descarta el EntryRecord completo (con su
  // log). Sin re-aplicar el log tras mountEntry, el refresh de la entrada
  // revivida encontraría el registro pero su log.snapshot() sería un no-op
  // silencioso — el Command Log perdería el snapshot con el coloreo chai (#10).
  const payloads = EntryRegistry.snapshot().map(({ id, data }) => ({
    id,
    data,
    log: EntryRegistry.get(id)?.log,
  }));
  if (payloads.length === 0) {
    // Con un registry vacío no hay nada que revivir
    // crear un contenedor pintaría una cáscara vacía sobre la página
    // restaurada. Deja la página intacta y desarma el watcher (el _watchBody
    // obsoleto no debe permanecer); la siguiente llamada cy.http()/cy.query()
    // crea y monta como de costumbre.
    _observer?.disconnect();
    _observer = null;
    _watchBody = null;
    return;
  }
  EntryRegistry.clear(); // desmonta los componentes viejos (los elementos ya están desmontados)
  const container = doc.createElement("div");
  container.id = "cypress-api-plugin-container";
  container.classList.toggle("cypress-plugin-collapsed", pluginConfig.snapshotOnly);
  doc.body.appendChild(container);
  ensurePluginMounted(container, doc); // monta el shell; re-arma el watcher
  for (const { id, data, log } of payloads) {
    mountEntry(data, doc); // un div#cabt-entry-{id} nuevo cada vez
    if (log) EntryRegistry.setLog(id, log); // re-asocia el log del registro anterior
  }
}

/**
 * Elimina los div#cabt-entry-{id} que NO tienen entrada registrada en
 * EntryRegistry — los placeholders de `reserveEntry()` cuyo comando murió antes
 * de `mountEntry()`.
 *
 * `EntryRegistry` solo conoce los montajes: un placeholder reservado nunca se
 * registra, así que `EntryRegistry.clear()` lo deja huérfano en el DOM del AUT y
 * la UI del siguiente test hereda una fila vacía. Debe llamarse ANTES del
 * `clear()` (así las entradas registradas, que el clear desmonta y elimina, no
 * se confunden con huérfanos); sin `doc` explícito barre también el documento de
 * cada entrada registrada, porque el spec-bridge y el AUT son documentos
 * distintos.
 *
 * @returns Cuántos nodos huérfanos se eliminaron.
 */
export function sweepOrphanEntryPlaceholders(doc?: Document): number {
  const documents = new Set<Document>();
  if (doc) documents.add(doc);
  for (const { id } of EntryRegistry.snapshot()) {
    const ownerDocument = EntryRegistry.get(id)?.element.ownerDocument;
    if (ownerDocument) documents.add(ownerDocument);
  }
  const orphans: HTMLElement[] = [];
  for (const ownerDocument of documents) {
    const container = ownerDocument.getElementById("cypress-api-plugin-container");
    if (!container) continue;
    for (const element of Array.from(
      container.querySelectorAll<HTMLElement>(`[id^="${ENTRY_ELEMENT_PREFIX}"]`),
    )) {
      const id = element.id.slice(ENTRY_ELEMENT_PREFIX.length);
      if (!EntryRegistry.get(id)) orphans.push(element);
    }
  }
  for (const element of orphans) element.remove();
  return orphans.length;
}

/**
 * Monta la App del plugin en `container` si no está ya montada para este
 * documento. Es seguro llamarla antes de cada cy.http()/cy.query() — es un
 * no-op después de la primera llamada, hasta que el documento en sí cambia
 * (p. ej. una navegación real de página, o Cypress reiniciando el AUT antes
 * de un test nuevo).
 */
export function ensurePluginMounted(container: HTMLElement, doc: Document): void {
  // La UI vive en el document del AUT. El listener delegado debe registrarse
  // aquí, no desde CodeBlock, porque el bundle se ejecuta en el contexto del
  // spec/runner y su document global puede ser otro documento.
  ensureCopyDelegation(doc);
  ensureTooltipDelegation(doc);
  // Contenedor eliminado del DOM (reproducción de snapshot de Cypress), en otro
  // documento, o reemplazado sincrónicamente por uno nuevo (el observer aún no
  // corrió) — reset para que el shell se monte en el contenedor vigente.
  if (!container.isConnected || mountedDocument !== doc || mountedContainer !== container) {
    resetMountState();
  }
  // Shell ya listo en este contenedor (instancia propia o clon adoptado): no
  // re-montar ni re-armar el watcher en cada cy.http()/cy.query().
  if (shellReady && mountedContainer === container) return;
  mountedDocument = doc;
  // Liveness: el contenedor puede traer ya el shell de App (clon restaurado de
  // un snapshot). Montar otra App sobre ese DOM duplicaría el shell y todos sus
  // ids; se adopta el existente y solo se arma el watcher.
  if (container.querySelector("#cabt-scroll-area")) {
    mountedContainer = container;
    shellReady = true;
    reconcileAdoptedEntries(container);
    watchContainer(container, doc);
    return;
  }
  // Contenedor nuevo sin shell: registros de contenedores eliminados quedaron
  // apuntando a DOM detached; se desmontan antes de montar App.
  clearStaleEntries(container);
  mountedInstance = mount(App, { target: container });
  mountedContainer = container;
  shellReady = true;
  watchContainer(container, doc);
}

/** Teardown explícito, expuesto por completitud / pruebas. No es necesario para
 * el funcionamiento normal — una recarga de página ya descarta todo. */
export function teardownPluginUI(): void {
  resetMountState();
  _observer?.disconnect();
  _observer = null;
  _watchBody = null;
  // Teardown explícito: las entradas registradas también se desmontan/eliminan;
  // sin esto sus componentes quedaban vivos apuntando a nodos detached.
  EntryRegistry.clear();
}
