// S17: spec live (httpbin/jsonplaceholder). Opt-in con `E2E_LIVE=1`.
export {};
const describeLive = Cypress.expose("e2eLive") === true ? describe : describe.skip;

describeLive("cy.http — diagnóstico de reintentos (B refinada)", () => {
  it("retry: 429 con failOnStatusCode:false reintenta y resuelve con la respuesta final", () => {
    cy.http({
      url: "https://httpbin.org/status/429",
      method: "GET",
      retry: { retries: 2, delay: 50 },
      failOnStatusCode: false,
    }).then((response: any) => {
      expect(response.status).to.eq(429);
      expect(response.retryCount).to.eq(2);
      expect(response.attempts).to.have.length(3); // 1 inicial + 2 reintentos
    });
  });

  it("retry: se detiene en 2xx y retorna la respuesta de éxito", () => {
    cy.http({
      url: "https://jsonplaceholder.typicode.com/users/1",
      method: "GET",
      retry: { retries: 3, delay: 50 },
    }).then((response: any) => {
      expect(response.status).to.eq(200);
      expect(response.retryCount).to.eq(0);
      expect(response.attempts).to.have.length(1);
    });
  });

  it("retry: 500 con failOnStatusCode por defecto agota reintentos y luego lanza", () => {
    cy.on("fail", (error) => {
      expect(error.message).to.include("cy.http request failed: 500");
      return false;
    });

    cy.http({
      url: "https://httpbin.org/status/500",
      method: "GET",
      retry: { retries: 2, delay: 50 },
    });
  });

  it("retry: 400 no es transitorio — no reintenta y retorna de inmediato", () => {
    cy.http({
      url: "https://httpbin.org/status/400",
      method: "GET",
      retry: { retries: 3, delay: 50 },
      failOnStatusCode: false,
    }).then((response: any) => {
      expect(response.status).to.eq(400);
      expect(response.retryCount).to.eq(0);
      expect(response.attempts).to.have.length(1);
    });
  });

  it("sin opción retry: petición única, retryCount ausente, idéntico a v1.1.6", () => {
    cy.http({
      url: "https://jsonplaceholder.typicode.com/posts/1",
      method: "GET",
    }).then((response: any) => {
      expect(response.status).to.eq(200);
      expect(response.retryCount).to.be.undefined;
      expect(response.attempts).to.be.undefined;
      expect(response.duration).to.be.a("number");
      expect(response.size).to.be.a("number");
    });
  });

  it("campos de respuesta: duration y size se completan en el último intento", () => {
    cy.http({
      url: "https://httpbin.org/delay/0",
      method: "GET",
      retry: { retries: 1, delay: 30 },
      failOnStatusCode: false,
    }).then((response: any) => {
      expect(response.duration).to.be.a("number");
      expect(response.size).to.be.a("number");
      expect(response.attempts).to.have.length(1); // httpbin/delay/0 retorna 200 en el primer intento
    });
  });
});
