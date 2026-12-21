import { render } from "@testing-library/svelte";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import App from "./App.svelte";

describe("UI-MOUNT-11: Componente App — contenedor principal", () => {
  it("UI-MOUNT-11: viewport es objetivo de montaje queryable con id cabt-scroll-area", () => {
    const { container } = render(App);
    expect(container.querySelector("#cabt-scroll-area")).not.toBeNull();
  });

  it("UI-MOUNT-11: renderiza el ancla inferior dentro del scroll-area", () => {
    const { container } = render(App);
    const scrollArea = container.querySelector("#cabt-scroll-area");
    expect(scrollArea?.querySelector(".bottom-anchor")).not.toBeNull();
  });

  it("UI-MOUNT-11: no renderiza elementos cabt-entry-* fuera de mountEntry", () => {
    const { container } = render(App);
    expect(container.querySelector('[id^="cabt-entry"]')).toBeNull();
  });
});

describe("App — CSS acotado al overlay (S1)", () => {
  const source = readFileSync(resolve(import.meta.dirname, "App.svelte"), "utf8");

  it("no declara reglas globales sobre body ni sobre *", () => {
    expect(source).not.toMatch(/:global\(\s*body\s*\)/);
    expect(source).not.toMatch(/:global\(\s*\*\s*\)/);
  });

  it("acota los estilos de scrollbar al contenedor del plugin", () => {
    expect(source).toMatch(/:global\(#cypress-api-plugin-container \*\)/);
    expect(source).toMatch(/:global\(#cypress-api-plugin-container \*::-webkit-scrollbar\)/);
  });
});
