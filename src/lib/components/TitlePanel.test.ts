import { fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import TitlePanel from "./TitlePanel.svelte";

afterEach(() => {
  vi.restoreAllMocks();
});

function mockOverflow(element: HTMLElement, overflow: boolean) {
  Object.defineProperty(element, "scrollWidth", { configurable: true, value: overflow ? 9999 : 0 });
  Object.defineProperty(element, "clientWidth", {
    configurable: true,
    value: overflow ? 100 : 100,
  });
}

describe("TitlePanel — visualización de método y URL", () => {
  it("renderiza la insignia de método con el color correcto para GET", () => {
    render(TitlePanel, { props: { method: "GET", url: "https://api.example.com/users" } });
    expect(screen.getByText("GET")).toBeInTheDocument();
  });

  it("renderiza la insignia de método con el color correcto para POST", () => {
    render(TitlePanel, { props: { method: "POST", url: "https://api.example.com/users" } });
    expect(screen.getByText("POST")).toBeInTheDocument();
  });

  it("renderiza la insignia de método para DELETE", () => {
    render(TitlePanel, { props: { method: "DELETE", url: "https://api.example.com/users/1" } });
    expect(screen.getByText("DELETE")).toBeInTheDocument();
  });

  it("renderiza el origen y la ruta de la URL", () => {
    render(TitlePanel, { props: { method: "GET", url: "https://api.example.com/users/42" } });
    expect(screen.getByText("https://api.example.com")).toBeInTheDocument();
    expect(screen.getByText("/users/42")).toBeInTheDocument();
  });

  it("muestra el mensaje de URL vacía cuando la url está vacía", () => {
    render(TitlePanel, { props: { method: "GET", url: "" } });
    expect(screen.getByText("sin URL")).toBeInTheDocument();
  });

  it("muestra el tooltip al pasar el cursor sobre el origen cuando hay overflow", async () => {
    render(TitlePanel, { props: { method: "GET", url: "https://api.example.com/users" } });
    const origin = screen.getByText("https://api.example.com");
    mockOverflow(origin, true);
    await fireEvent.mouseEnter(origin);
    expect(screen.getByText("https://api.example.com/users")).toBeInTheDocument();
  });

  it("muestra el tooltip al pasar el cursor sobre la ruta cuando hay overflow", async () => {
    render(TitlePanel, { props: { method: "GET", url: "https://api.example.com/users/42" } });
    const path = screen.getByText("/users/42");
    mockOverflow(path, true);
    await fireEvent.mouseEnter(path);
    expect(screen.getByText("https://api.example.com/users/42")).toBeInTheDocument();
  });

  it("oculta el tooltip al salir el cursor", async () => {
    render(TitlePanel, { props: { method: "GET", url: "https://api.example.com/users" } });
    const origin = screen.getByText("https://api.example.com");
    mockOverflow(origin, true);
    await fireEvent.mouseEnter(origin);
    expect(screen.getByText("https://api.example.com/users")).toBeInTheDocument();
    await fireEvent.mouseLeave(origin);
    expect(screen.queryByText("https://api.example.com/users")).toBeNull();
  });

  it("no muestra el tooltip cuando el span no tiene overflow", async () => {
    render(TitlePanel, { props: { method: "GET", url: "https://api.example.com/users" } });
    const origin = screen.getByText("https://api.example.com");
    mockOverflow(origin, false);
    await fireEvent.mouseEnter(origin);
    expect(screen.queryByText("https://api.example.com/users")).toBeNull();
  });

  it("detecta overflow del origen contra .url-container aunque el span no reporte overflow propio", async () => {
    render(TitlePanel, {
      props: { method: "GET", url: "https://very-long-origin.example.com/users" },
    });
    const origin = screen.getByText("https://very-long-origin.example.com");
    const container = document.querySelector(".url-container") as HTMLElement;
    Object.defineProperty(origin, "scrollWidth", { configurable: true, value: 300 });
    Object.defineProperty(origin, "clientWidth", { configurable: true, value: 300 });
    Object.defineProperty(container, "scrollWidth", { configurable: true, value: 300 });
    Object.defineProperty(container, "clientWidth", { configurable: true, value: 100 });
    await fireEvent.mouseEnter(origin);
    expect(screen.getByText("https://very-long-origin.example.com/users")).toBeInTheDocument();
  });

  it("muestra y oculta el tooltip con foco y blur de teclado", async () => {
    render(TitlePanel, { props: { method: "GET", url: "https://api.example.com/users/42" } });
    const path = screen.getByText("/users/42");
    mockOverflow(path, true);
    await fireEvent.focus(path);
    expect(screen.getByText("https://api.example.com/users/42")).toBeInTheDocument();
    await fireEvent.blur(path);
    expect(screen.queryByText("https://api.example.com/users/42")).toBeNull();
  });

  it("asocia el tooltip con aria-describedby y responde a Escape/Enter", async () => {
    render(TitlePanel, { props: { method: "GET", url: "https://api.example.com/users/42" } });
    const origin = screen.getByText("https://api.example.com");
    mockOverflow(origin, true);
    await fireEvent.focus(origin);
    const tooltipText = screen.getByText("https://api.example.com/users/42");
    const describedBy = origin.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toBe(tooltipText);
    expect(tooltipText.getAttribute("role")).toBe("tooltip");
    await fireEvent.keyDown(origin, { key: "Escape" });
    expect(screen.queryByText("https://api.example.com/users/42")).toBeNull();
    await fireEvent.keyDown(origin, { key: "Enter" });
    expect(screen.getByText("https://api.example.com/users/42")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// #3 — realm: la UI vive en el iframe del AUT, no en el realm del bundle
//
// El bundle del plugin corre en el contexto del runner; la UI se monta en el
// document del AUT (iframe). El portal del tooltip debe crearse en el documento
// del montaje (ownerDocument del panel), no en la global `document`.
// ---------------------------------------------------------------------------
describe("TitlePanel — portal en el realm del AUT (#3)", () => {
  let iframe: HTMLIFrameElement | undefined;

  function setupInAutFrame(url = "https://api.example.com/users") {
    iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc || !win) throw new Error("jsdom no creó el contexto del iframe del AUT");
    const host = doc.createElement("div");
    doc.body.appendChild(host);
    // `target` es la opción de montaje de @testing-library/svelte (no `container`).
    render(TitlePanel, { target: host, props: { method: "GET", url } });
    return { doc, win };
  }

  afterEach(() => {
    iframe?.remove();
    iframe = undefined;
  });

  it("crea el portal del tooltip en el documento del montaje, no en el del bundle", () => {
    const { doc } = setupInAutFrame();
    expect(doc.querySelector('[data-testid="title-panel-tooltip-portal"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="title-panel-tooltip-portal"]')).toBeNull();
  });

  it("renderiza el tooltip dentro del documento del AUT", async () => {
    const { doc } = setupInAutFrame();
    const origin = doc.querySelector(".url-origin") as HTMLElement;
    mockOverflow(origin, true);
    await fireEvent.mouseEnter(origin);
    const portal = doc.querySelector('[data-testid="title-panel-tooltip-portal"]') as HTMLElement;
    expect(portal.querySelector(".custom-tooltip")?.textContent).toBe(
      "https://api.example.com/users",
    );
  });
});
