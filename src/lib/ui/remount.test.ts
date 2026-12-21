import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ApiCall } from "$lib/types";
import { refreshEntry } from "./entry-refresh";
import {
  ensurePluginMounted,
  mountEntry,
  reserveEntry,
  sweepOrphanEntryPlaceholders,
  teardownPluginUI,
} from "./index";
import { EntryRegistry } from "./entry-registry";

// T7: si el contenedor del plugin se elimina y se crea uno nuevo en el MISMO
// documento (restore de snapshot de Cypress), el shell de la App debe montarse
// en el contenedor nuevo. Sin esto, mountEntry lanza 'scroll-area not found'
// y un cy.http exitoso (200) muere con error del plugin.
function freshContainer(doc: Document = document): HTMLElement {
  const c = doc.createElement("div");
  c.id = "cypress-api-plugin-container";
  doc.body.appendChild(c);
  return c;
}

/** Espera la entrega de los MutationObserver (microtareas) tras una mutación DOM. */
function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

function apiCall(id: string): ApiCall {
  return {
    id,
    request: { url: "https://example.com/api", method: "GET" },
    response: {
      status: 200,
      statusText: "OK",
      headers: {},
      body: { ok: true },
      duration: 10,
      size: 50,
    },
    timestamp: Date.now(),
  } as ApiCall;
}

/**
 * Simula `restoreDom` de Cypress: reemplaza TODO el body del AUT. `withContainer`
 * decide si el body de reemplazo conserva un clon del contenedor del plugin
 * (restauración de un snapshot con paneles) o no (página limpiada).
 */
function swapBody(withContainer: HTMLElement | null): HTMLElement {
  const newBody = document.createElement("body");
  if (withContainer) newBody.appendChild(withContainer.cloneNode(true));
  document.documentElement.replaceChild(newBody, document.body);
  return newBody;
}

describe("ensurePluginMounted — reemplazo de contenedor", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    EntryRegistry.clear();
    teardownPluginUI();
  });

  afterEach(() => {
    teardownPluginUI();
    document.body.innerHTML = "";
    EntryRegistry.clear();
  });

  it("monta el shell en el contenedor nuevo cuando el anterior fue eliminado", () => {
    const c1 = freshContainer();
    ensurePluginMounted(c1, document);
    expect(c1.querySelector("#cabt-scroll-area")).not.toBeNull();

    // Cypress restaura un snapshot: el contenedor viejo desaparece y se crea
    // otro en el mismo documento antes de que corra el observer.
    c1.remove();
    const c2 = freshContainer();
    ensurePluginMounted(c2, document);

    expect(c2.querySelector("#cabt-scroll-area")).not.toBeNull();
  });
});

// #3: resetMountState() anulaba la instancia SIN desmontarla. Si el body de
// reemplazo preserva el contenedor (ruta reviveOrReArm), la siguiente llamada
// volvía a montar App dentro de un contenedor que YA tenía el DOM de App,
// duplicando #cabt-scroll-area y todos los ids internos.
describe("#3 — body de reemplazo que preserva el contenedor", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    EntryRegistry.clear();
    teardownPluginUI();
  });

  afterEach(() => {
    teardownPluginUI();
    document.body.innerHTML = "";
    EntryRegistry.clear();
  });

  it("no monta una segunda App cuando el body de reemplazo conserva el contenedor", async () => {
    const c1 = freshContainer();
    ensurePluginMounted(c1, document);
    expect(document.querySelectorAll("#cabt-scroll-area")).toHaveLength(1);

    swapBody(c1);
    await flush();

    // La siguiente llamada del plugin reutiliza el contenedor clonado.
    const replacement = document.getElementById("cypress-api-plugin-container") as HTMLElement;
    ensurePluginMounted(replacement, document);

    expect(document.querySelectorAll("#cabt-scroll-area")).toHaveLength(1);
    expect(document.querySelectorAll('[data-testid="scroll-track"]')).toHaveLength(1);
    expect(document.querySelectorAll(".bottom-anchor")).toHaveLength(1);
    // El contenedor huérfano (body viejo) sí se descarta: la instancia vieja se
    // desmonta en el reset en vez de quedar viva apuntando a DOM desconectado.
    expect(c1.childElementCount).toBe(0);
  });

  it("sigue montando el shell cuando el body de reemplazo NO trae el contenedor (revive)", async () => {
    const c1 = freshContainer();
    ensurePluginMounted(c1, document);
    const call = apiCall("revive-1");
    mountEntry(call, document);

    swapBody(null);
    await flush();

    const container = document.getElementById("cypress-api-plugin-container");
    expect(container).not.toBeNull();
    expect(container!.querySelector("#cabt-scroll-area")).not.toBeNull();
    expect(document.querySelectorAll("#cabt-scroll-area")).toHaveLength(1);
    expect(document.getElementById("cabt-entry-revive-1")).not.toBeNull();
  });
});

// #10: EntryRegistry.snapshot() solo transporta {id, data}; clear() descarta
// EntryRecord.log. Sin re-aplicarlo tras mountEntry, refreshEntry encuentra la
// entrada pero su log.snapshot() es un no-op silencioso: el Command Log pierde
// el segundo snapshot con el DOM coloreado por chai tras un intercambio de body.
describe("#10 — el revival conserva el Cypress.Log por entrada", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    EntryRegistry.clear();
    teardownPluginUI();
  });

  afterEach(() => {
    teardownPluginUI();
    document.body.innerHTML = "";
    EntryRegistry.clear();
  });

  it("conserva el log de la entrada revivida y permite re-snapshotear", async () => {
    const c1 = freshContainer();
    ensurePluginMounted(c1, document);
    const call = apiCall("revive-log-1");
    mountEntry(call, document);
    const log = { snapshot: vi.fn() };
    EntryRegistry.setLog(
      "revive-log-1",
      log as unknown as { snapshot: (name?: string) => unknown },
    );

    swapBody(null);
    await flush();

    expect(document.getElementById("cabt-entry-revive-log-1")).not.toBeNull();
    // El log debe sobrevivir al clear() + re-registro del revival.
    expect(EntryRegistry.get("revive-log-1")?.log).toBe(log);

    refreshEntry("revive-log-1");

    expect(log.snapshot).toHaveBeenCalledWith("assertions");
  });
});

// hooks-placeholder: `reserveEntry()` crea div#cabt-entry-{id} en orden de llamada
// ANTES de que la request resuelva, pero no lo registra en EntryRegistry (se
// registra recién en mountEntry). Si el comando muere entre reserva y montaje,
// EntryRegistry.clear() no lo conoce y el div queda huérfano en el DOM del AUT.
// hooks.ts barre esos placeholders con el nuevo export antes del clear.
describe("hooks — barrido de placeholders huérfanos", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    EntryRegistry.clear();
    teardownPluginUI();
  });

  afterEach(() => {
    teardownPluginUI();
    document.body.innerHTML = "";
    EntryRegistry.clear();
  });

  it("elimina los placeholders sin registro y conserva las entradas registradas", () => {
    ensurePluginMounted(freshContainer(), document);
    mountEntry(apiCall("registered-1"), document);
    reserveEntry("orphan-1", document);
    expect(document.getElementById("cabt-entry-orphan-1")).not.toBeNull();

    // Orden del hook: barrido primero, clear después.
    expect(sweepOrphanEntryPlaceholders(document)).toBe(1);

    expect(document.getElementById("cabt-entry-orphan-1")).toBeNull();
    expect(document.getElementById("cabt-entry-registered-1")).not.toBeNull();

    EntryRegistry.clear();
    expect(document.getElementById("cabt-entry-registered-1")).toBeNull();
  });

  it("sin documento explícito barre los documentos de las entradas registradas", () => {
    ensurePluginMounted(freshContainer(), document);
    mountEntry(apiCall("registered-2"), document);
    reserveEntry("orphan-2", document);

    expect(sweepOrphanEntryPlaceholders()).toBe(1);

    expect(document.getElementById("cabt-entry-orphan-2")).toBeNull();
    expect(document.getElementById("cabt-entry-registered-2")).not.toBeNull();
  });

  it("es un no-op cuando no hay placeholders huérfanos", () => {
    ensurePluginMounted(freshContainer(), document);
    mountEntry(apiCall("registered-3"), document);

    expect(sweepOrphanEntryPlaceholders(document)).toBe(0);
    expect(document.getElementById("cabt-entry-registered-3")).not.toBeNull();
  });
});

// S8: la rama de "adoptar shell clonado" (body swap con el contenedor clonado,
// o ensurePluginMounted sobre un contenedor nuevo que ya trae shell) reemplaza
// el body pero los registros de EntryRegistry siguen apuntando a los divs del
// body viejo (detached) y sus EntryPanel siguen montados. Refresh/unmount/clear
// deben operar sobre los nodos visibles del clon y los componentes viejos deben
// desmontarse.
describe("S8 — reconciliación de EntryRegistry al adoptar shell clonado", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    EntryRegistry.clear();
    teardownPluginUI();
  });

  afterEach(() => {
    teardownPluginUI();
    document.body.innerHTML = "";
    EntryRegistry.clear();
  });

  it("re-apunta los registros a los nodos clonados visibles y desmonta los componentes viejos", async () => {
    const c1 = freshContainer();
    ensurePluginMounted(c1, document);
    mountEntry(apiCall("s8-adopt-1"), document);
    mountEntry(apiCall("s8-adopt-2"), document);

    const oldEl1 = EntryRegistry.get("s8-adopt-1")!.element;
    const oldComponent1 = EntryRegistry.get("s8-adopt-1")!.component;
    const oldEl2 = EntryRegistry.get("s8-adopt-2")!.element;

    swapBody(c1);
    await flush();

    const visible1 = document.getElementById("cabt-entry-s8-adopt-1") as HTMLElement | null;
    const visible2 = document.getElementById("cabt-entry-s8-adopt-2") as HTMLElement | null;
    expect(visible1).not.toBeNull();
    expect(visible2).not.toBeNull();
    expect(visible1).not.toBe(oldEl1);
    expect(visible2).not.toBe(oldEl2);

    const record1 = EntryRegistry.get("s8-adopt-1");
    expect(record1?.element).toBe(visible1);
    expect(record1?.component).not.toBe(oldComponent1);
    expect(EntryRegistry.get("s8-adopt-2")?.element).toBe(visible2);
    expect(visible1!.childElementCount).toBeGreaterThan(0);
    // Los componentes viejos quedaron desmontados: su DOM renderizado se vació.
    expect(oldEl1.childElementCount).toBe(0);
    expect(oldEl2.childElementCount).toBe(0);
  });

  it("refreshEntry actúa sobre el nodo clonado visible tras la adopción", async () => {
    const c1 = freshContainer();
    ensurePluginMounted(c1, document);
    mountEntry(apiCall("s8-refresh"), document);
    const oldEl = EntryRegistry.get("s8-refresh")!.element;

    swapBody(c1);
    await flush();

    const visible = document.getElementById("cabt-entry-s8-refresh") as HTMLElement;
    const adoptedComponent = EntryRegistry.get("s8-refresh")!.component;
    visible.dataset.adopted = "yes";

    refreshEntry("s8-refresh");

    const refreshed = EntryRegistry.get("s8-refresh");
    expect(refreshed?.element).toBe(visible);
    expect(refreshed?.component).not.toBe(adoptedComponent);
    expect(visible.isConnected).toBe(true);
    expect(visible.dataset.adopted).toBe("yes");
    // El refresh no re-monta nada en el nodo viejo detached.
    expect(oldEl.childElementCount).toBe(0);
  });

  it("EntryRegistry.unmount elimina el nodo clonado visible, no el detached", async () => {
    const c1 = freshContainer();
    ensurePluginMounted(c1, document);
    mountEntry(apiCall("s8-unmount"), document);
    mountEntry(apiCall("s8-keep"), document);
    const oldEl = EntryRegistry.get("s8-unmount")!.element;

    swapBody(c1);
    await flush();

    const visible = document.getElementById("cabt-entry-s8-unmount");
    expect(visible).not.toBeNull();
    expect(visible).not.toBe(oldEl);

    EntryRegistry.unmount("s8-unmount");

    expect(EntryRegistry.get("s8-unmount")).toBeUndefined();
    expect(document.getElementById("cabt-entry-s8-unmount")).toBeNull();
    expect(document.getElementById("cabt-entry-s8-keep")).not.toBeNull();
    expect(EntryRegistry.get("s8-keep")?.element.isConnected).toBe(true);
  });

  it("EntryRegistry.clear limpia los nodos clonados visibles del shell adoptado", async () => {
    const c1 = freshContainer();
    ensurePluginMounted(c1, document);
    mountEntry(apiCall("s8-clear-1"), document);
    mountEntry(apiCall("s8-clear-2"), document);

    swapBody(c1);
    await flush();

    expect(document.getElementById("cabt-entry-s8-clear-1")).not.toBeNull();
    expect(document.getElementById("cabt-entry-s8-clear-2")).not.toBeNull();

    EntryRegistry.clear();

    expect(EntryRegistry.size()).toBe(0);
    expect(document.getElementById("cabt-entry-s8-clear-1")).toBeNull();
    expect(document.getElementById("cabt-entry-s8-clear-2")).toBeNull();
  });

  it("reconcilia también cuando ensurePluginMounted adopta un contenedor nuevo con shell clonado", () => {
    const c1 = freshContainer();
    ensurePluginMounted(c1, document);
    mountEntry(apiCall("s8-sync"), document);
    const oldEl = EntryRegistry.get("s8-sync")!.element;

    const cloned = c1.cloneNode(true) as HTMLElement;
    c1.remove();
    document.body.appendChild(cloned);
    ensurePluginMounted(cloned, document);

    const visible = cloned.querySelector("#cabt-entry-s8-sync") as HTMLElement | null;
    expect(visible).not.toBeNull();
    expect(EntryRegistry.get("s8-sync")?.element).toBe(visible);
    expect(oldEl.childElementCount).toBe(0);
  });

  it("al montar un shell nuevo sin clon, limpia registros stale de contenedores eliminados", () => {
    const c1 = freshContainer();
    ensurePluginMounted(c1, document);
    mountEntry(apiCall("s8-stale"), document);
    const oldEl = EntryRegistry.get("s8-stale")!.element;

    c1.remove();
    const c2 = freshContainer();
    ensurePluginMounted(c2, document);

    expect(EntryRegistry.get("s8-stale")).toBeUndefined();
    expect(EntryRegistry.size()).toBe(0);
    expect(oldEl.childElementCount).toBe(0);
  });

  it("descarta registros sin nodo homólogo en el clon y desmonta su componente viejo", async () => {
    const c1 = freshContainer();
    ensurePluginMounted(c1, document);
    mountEntry(apiCall("s8-keep-clone"), document);
    mountEntry(apiCall("s8-drop-clone"), document);
    const oldDropped = EntryRegistry.get("s8-drop-clone")!.element;

    const clone = c1.cloneNode(true) as HTMLElement;
    clone.querySelector("#cabt-entry-s8-drop-clone")?.remove();
    const newBody = document.createElement("body");
    newBody.appendChild(clone);
    document.documentElement.replaceChild(newBody, document.body);
    await flush();

    expect(EntryRegistry.get("s8-drop-clone")).toBeUndefined();
    expect(oldDropped.childElementCount).toBe(0);
    expect(EntryRegistry.get("s8-keep-clone")?.element).toBe(
      clone.querySelector("#cabt-entry-s8-keep-clone"),
    );
  });

  it("conserva el Cypress.Log de las entradas adoptadas y permite re-snapshotear", async () => {
    const c1 = freshContainer();
    ensurePluginMounted(c1, document);
    mountEntry(apiCall("s8-log"), document);
    const log = { snapshot: vi.fn() };
    EntryRegistry.setLog("s8-log", log as unknown as { snapshot: (name?: string) => unknown });

    swapBody(c1);
    await flush();

    expect(EntryRegistry.get("s8-log")?.log).toBe(log);
    refreshEntry("s8-log");
    expect(log.snapshot).toHaveBeenCalledWith("assertions");
  });

  it("teardownPluginUI desmonta las entradas registradas y limpia el registry", () => {
    ensurePluginMounted(freshContainer(), document);
    mountEntry(apiCall("s8-teardown"), document);
    const entryEl = EntryRegistry.get("s8-teardown")!.element;
    expect(EntryRegistry.size()).toBe(1);

    teardownPluginUI();

    expect(EntryRegistry.size()).toBe(0);
    expect(EntryRegistry.get("s8-teardown")).toBeUndefined();
    expect(entryEl.parentElement).toBeNull();
  });
});
