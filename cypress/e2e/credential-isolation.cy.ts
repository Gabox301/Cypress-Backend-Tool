/// <reference types="cypress" />

/**
 * Contrato de aislamiento de credenciales (S17).
 *
 * Hermético: no toca Postgres ni red externa. Intercepta `cy.task` sólo para
 * observar los argumentos que `cy.query()` envía a `db:query` y simular el
 * desenlace, de modo que estas aserciones corren en el run por defecto.
 */
export {};

type TaskCall = { event: string; arg: unknown; options: unknown };

const SECRET = "CANARY_CREDENTIAL_9f3c";
const taskCalls: TaskCall[] = [];
let nextDbQueryResult: Record<string, unknown> = { rows: [], rowCount: 0 };
let capturedWindow: Window | undefined;

const overwriteTask: Cypress.CommandFnWithOriginalFn<"task"> = function (
  originalFn,
  event,
  arg,
  options,
) {
  if (typeof event === "string" && event.endsWith("db:query")) {
    taskCalls.push({ event, arg, options });
    return cy.wrap(nextDbQueryResult) as Cypress.Chainable<unknown>;
  }
  return originalFn(event, arg, options);
};

Cypress.Commands.overwrite("task", overwriteTask);

describe("Aislamiento de Credenciales", () => {
  beforeEach(() => {
    Cypress.expose({ hideCredentials: true });
    taskCalls.length = 0;
    nextDbQueryResult = { rows: [], rowCount: 0 };
    capturedWindow = undefined;
  });

  afterEach(() => {
    // Limpia cualquier valor expuesto entre tests
    cy.document().then((doc) => {
      const container = doc.getElementById("cypress-api-plugin-container");
      if (container) container.remove();
    });
  });

  describe("las credenciales de BD NUNCA entran al contexto del navegador", () => {
    it("Cypress.expose expone sólo el snapshot no secreto de BD (sin user/password)", () => {
      const exposed = Cypress.expose<Record<string, unknown>>();
      const dbKeys = Object.keys(exposed)
        .filter((key) => /^db/i.test(key))
        .sort();
      expect(dbKeys).to.deep.equal(["dbDatabase", "dbHost", "dbPort", "dbTaskPrefix"]);
      // `hideCredentials` es la bandera booleana de configuración del plugin,
      // no un secreto: se excluye del patrón de claves sensibles.
      expect(
        Object.keys(exposed)
          .filter((key) => /(user|pass|secret|cred)/i.test(key))
          .filter((key) => key !== "hideCredentials"),
      ).to.deep.equal([]);

      expect(Cypress.expose("dbHost")).to.be.a("string");
      expect(Cypress.expose("dbPort")).to.be.a("string");
      expect(Cypress.expose("dbDatabase")).to.be.a("string");
      expect(Cypress.expose("dbTaskPrefix")).to.be.a("string");
      expect(Cypress.expose("dbUser")).to.be.undefined;
      expect(Cypress.expose("dbPassword")).to.be.undefined;
      expect(Cypress.expose("dbName")).to.be.undefined;

      cy.window().then((win: Window) => {
        const winRecord = win as unknown as Record<string, unknown>;
        expect(winRecord["dbUser"]).to.be.undefined;
        expect(winRecord["dbPassword"]).to.be.undefined;
        expect(winRecord["dbHost"]).to.be.undefined;
        expect(winRecord["dbPort"]).to.be.undefined;
        expect(winRecord["dbName"]).to.be.undefined;
      });
    });

    it("cy.query envía db:query sin user/password por defecto", () => {
      const query = "SELECT 'credential-isolation' AS label";
      cy.query(query, {
        host: "credential-isolation.example.test",
        port: 5544,
        database: "isolation_db",
      }).then((result) => {
        expect(result.rows).to.deep.equal([]);
        expect(result.rowCount).to.equal(0);
      });
      cy.then(() => {
        expect(taskCalls).to.have.length(1);
        const call = taskCalls[0];
        expect(call, "llamada db:query capturada").to.not.be.undefined;
        if (!call) return;
        expect(call.event).to.match(/db:query$/);
        expect(call.arg).to.be.an("object");
        const args = call.arg as Record<string, unknown>;
        expect(args).to.have.property("query", query);
        expect(args).to.have.property("host", "credential-isolation.example.test");
        expect(args).to.have.property("port", 5544);
        expect(args).to.have.property("database", "isolation_db");
        expect(args).to.not.have.property("user");
        expect(args).to.not.have.property("password");
        expect(call.options).to.deep.equal({ log: false });
      });
    });

    it("la proyección de window.__cypress_backend_tool__ redacta errores bajo hideCredentials: true", () => {
      nextDbQueryResult = {
        ok: false,
        code: "28P01",
        message: `password=${SECRET} token=${SECRET} authorization: Bearer ${SECRET}`,
      };

      cy.window().then((win: Window) => {
        capturedWindow = win;
        delete win.__cypress_backend_tool__;
      });
      cy.once("fail", (error) => {
        expect(error.message).to.include("cy.query failed: db:query rejected");
        const win = capturedWindow;
        expect(win, "ventana AUT capturada").to.not.be.undefined;
        if (!win) return false;
        const bucket = win.__cypress_backend_tool__;
        expect(bucket, "window.__cypress_backend_tool__ existe").to.not.be.undefined;
        const queries = Object.values(bucket ?? {}).flatMap((entry) => entry.dbQueries);
        expect(queries, "entrada de error proyectada").to.have.length(1);
        const projected = queries[0];
        expect(projected, "entrada proyectada").to.not.be.undefined;
        if (!projected) return false;
        expect(JSON.stringify(projected)).to.not.contain(SECRET);
        expect(projected.error).to.be.a("string").and.contain("password=***");
        expect(projected.query).to.equal("***");
        return false;
      });

      cy.query("SELECT 'projection-secret' AS secret", {
        host: "credential-isolation.example.test",
        port: 5544,
        database: "isolation_db",
      });
    });
  });
});
