/// <reference types="cypress" />

// El plugin se auto-inicializa al importar — no se necesita una llamada init() explícita
// eslint-disable-next-line typescript/ban-ts-comment -- dist/ puede no existir en un checkout limpio (vp build lo genera)
// @ts-ignore -- el plugin se compila a dist/ (vp build) y se importa por efecto; en checkout limpio dist/ puede no existir.
import "../../dist/index.js";

// Ignora el error benigno de ResizeObserver que puede ocurrir cuando el callback
// provoca un reflow que desencadena otra notificación en el mismo frame.
// Es inofensivo pero Cypress lo trata como excepción no capturada y salta los tests restantes.
Cypress.on("uncaught:exception", (err) => {
  if (
    err.message.includes("ResizeObserver loop") ||
    err.message.includes("ResizeObserver loop completed")
  ) {
    return false;
  }
  return undefined;
});
