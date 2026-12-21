import type { ApiRequest } from "$lib/types";
import { describe, expect, it } from "vite-plus/test";
import {
  isSensitiveKey,
  redactApiRequest,
  redactErrorMessage,
  redactUrl,
  redactValue,
} from "./redaction";

const SETTINGS = {
  hideCredentials: true,
  hideCredentialsOptions: { headers: true, auth: true, body: true, query: true },
};

const NO_HIDING = {
  hideCredentials: false,
  hideCredentialsOptions: { headers: true, auth: true, body: true, query: true },
};

describe("isSensitiveKey (AUDIT-T2)", () => {
  it("matches credential-like keys across casings and separators", () => {
    for (const key of [
      "password",
      "userPassword",
      "passwd",
      "authToken",
      "api_key",
      "X-API-Key",
      "Cookie",
      "clientSecret",
      "access_token",
      "key",
      "jwt",
      "oauth",
      "keys",
      "passphrase",
      "authentication",
      "sessionId",
      "APIToken",
      "JWTToken",
      "IDToken",
      "userIDToken",
      "token2",
      "accesskey",
      "accessKey",
    ]) {
      expect(isSensitiveKey(key), `expected sensitive: ${key}`).toBe(true);
    }
  });

  it("does not confuse author with auth and leaves identifiers visible", () => {
    for (const key of ["author", "title", "username", "email", "id", "name"]) {
      expect(isSensitiveKey(key), `expected visible: ${key}`).toBe(false);
    }
  });
});

describe("redactValue — field-aware (AUDIT-T2)", () => {
  it("preserves non-sensitive primitives with their types", () => {
    expect(
      redactValue({ title: "Test Post", count: 3, ok: true, ratio: 1.5, missing: null }),
    ).toEqual({
      title: "Test Post",
      count: 3,
      ok: true,
      ratio: 1.5,
      missing: null,
    });
  });

  it("masks sensitive keys including nested and cased variants", () => {
    expect(
      redactValue({ user: { password: "x", name: "Ada" }, authToken: "y", author: "Bob" }),
    ).toEqual({
      user: { password: "***", name: "Ada" },
      authToken: "***",
      author: "Bob",
    });
  });

  it("keeps masking unkeyed scalars and bind-value arrays", () => {
    expect(redactValue("bare-secret")).toBe("***");
    expect(redactValue(["pw", 42])).toEqual(["***", "***"]);
  });

  it("masks secret columns in row arrays while preserving the rest", () => {
    expect(redactValue([{ id: 1, token: "s" }])).toEqual([{ id: 1, token: "***" }]);
  });

  it("masks realistic credential keys while preserving the rest (R1/R2/R3)", () => {
    expect(redactValue({ jwt: "t", oauthToken: "o", sessionId: "s", count: 1 })).toEqual({
      jwt: "***",
      oauthToken: "***",
      sessionId: "***",
      count: 1,
    });
  });

  it("handles circular structures without throwing", () => {
    const obj: Record<string, unknown> = { name: "Ada" };
    obj.self = obj;
    expect(() => redactValue(obj)).not.toThrow();
    expect(redactValue(obj)).toEqual({ name: "Ada", self: "***" });
  });
});

describe("redactUrl — fragment gating (AUDIT-T2/#9)", () => {
  const url = "https://example.test/callback?state=visible#access_token=fragment-secret";

  it("masks the fragment under the default settings", () => {
    const out = redactUrl(url, SETTINGS);
    expect(out).not.toContain("fragment-secret");
    expect(out).toBe("https://example.test/callback?state=***#***");
  });

  it("keeps masking the fragment when only query redaction is opted out", () => {
    const out = redactUrl(url, {
      hideCredentials: true,
      hideCredentialsOptions: { headers: true, auth: true, body: true, query: false },
    });
    // `query: false` muestra los parámetros de la URL, pero el fragment no es
    // query: `#access_token=...` viaja fuera de la URL y no debe filtrarse.
    expect(out).toContain("state=visible");
    expect(out).not.toContain("fragment-secret");
    expect(out.endsWith("#***")).toBe(true);
  });

  it("shows the fragment only when auth redaction is opted out", () => {
    const out = redactUrl(url, {
      hideCredentials: true,
      hideCredentialsOptions: { headers: true, auth: false, body: true, query: true },
    });
    expect(out.endsWith("#access_token=fragment-secret")).toBe(true);
    expect(out).toContain("state=***");
  });

  it("leaves the fragment untouched when hideCredentials is false", () => {
    expect(redactUrl(url, NO_HIDING)).toBe(url);
  });
});

describe("redactErrorMessage — free-text detail (AUDIT-T2/#7)", () => {
  it("keeps the diagnostic detail and masks the credentials inside it", () => {
    const message =
      "connect ECONNREFUSED https://admin:pw@db.example.test/app?password=s3cret after 3 retries";
    const out = redactErrorMessage(message, SETTINGS);
    expect(out).toContain("ECONNREFUSED");
    expect(out).toContain("db.example.test");
    expect(out).toContain("after 3 retries");
    expect(out).not.toContain("admin:pw@");
    expect(out).not.toContain("s3cret");
  });

  it("masks sensitive key/value pairs outside URLs", () => {
    const out = redactErrorMessage("authentication failed for password=s3cret", SETTINGS);
    expect(out).toBe("authentication failed for password=***");
  });

  it("leaves non-credential details untouched", () => {
    const message = 'relation "users" does not exist';
    expect(redactErrorMessage(message, SETTINGS)).toBe(message);
  });

  it("returns the message verbatim when hiding is disabled", () => {
    const message = "password=s3cret https://admin:pw@db.example.test/app";
    expect(redactErrorMessage(message, NO_HIDING)).toBe(message);
  });

  it("masks the URL fragment of an echoed URL", () => {
    const out = redactErrorMessage(
      "redirect failed https://example.test/callback#access_token=fragment-secret",
      SETTINGS,
    );
    expect(out).not.toContain("fragment-secret");
    expect(out).toContain("redirect failed");
  });
});

describe("redactApiRequest — per-request override (AUDIT-T2)", () => {
  it("returns the request unmasked and strips the flag when redact is false", () => {
    const req = {
      url: "https://x.test",
      method: "GET",
      body: { password: "p" },
      redact: false,
    } as unknown as ApiRequest;
    const out = redactApiRequest(req, SETTINGS);
    expect(out.body).toEqual({ password: "p" });
    expect(out).not.toHaveProperty("redact");
  });

  it("still masks sensitive body fields by default", () => {
    const out = redactApiRequest(
      { url: "https://x.test", method: "GET", body: { password: "p", title: "t" } } as ApiRequest,
      SETTINGS,
    );
    expect(out.body).toEqual({ password: "***", title: "t" });
  });

  it("keeps masking headers, auth and query as a whole", () => {
    const out = redactApiRequest(
      {
        url: "https://x.test",
        method: "GET",
        headers: { "Content-Type": "application/json" },
        qs: { name: "visible-by-name" },
        auth: { username: "admin", password: "pw" },
      } as unknown as ApiRequest,
      SETTINGS,
    );
    expect(out.headers).toEqual({ "Content-Type": "***" });
    expect(out.qs).toEqual({ name: "***" });
    expect(out.auth).toEqual({ username: "***", password: "***" });
  });
});

describe("redactErrorMessage — structured detail patterns (AUDIT-T7/S9)", () => {
  it("masks sensitive header-style colon pairs", () => {
    const message =
      "upstream failed\nAuthorization: Bearer abc.def.ghi\npassword: hunter2";
    const out = redactErrorMessage(message, SETTINGS);
    expect(out).toContain("upstream failed");
    expect(out).toContain("Authorization: ***");
    expect(out).toContain("password: ***");
    expect(out).not.toContain("abc.def.ghi");
    expect(out).not.toContain("hunter2");
  });

  it("masks sensitive keys in JSON payloads while preserving other fields", () => {
    const message = 'db error {"token":"tok-123","password":"pw-456","name":"Ada"}';
    const out = redactErrorMessage(message, SETTINGS);
    expect(out).toContain('"token":"***"');
    expect(out).toContain('"password":"***"');
    expect(out).toContain('"name":"Ada"');
    expect(out).not.toContain("tok-123");
    expect(out).not.toContain("pw-456");
  });

  it("masks PostgreSQL Key (column)=(value) details", () => {
    const out = redactErrorMessage(
      "Key (email)=(alice@example.com) already exists.",
      SETTINGS,
    );
    expect(out).toBe("Key (email)=(***) already exists.");
  });

  it("leaves non-sensitive colon and JSON fields untouched", () => {
    const message = 'request failed: content-type: text/plain {"name":"Ada","count":3}';
    const out = redactErrorMessage(message, SETTINGS);
    expect(out).toContain("content-type: text/plain");
    expect(out).toContain('{"name":"Ada","count":3}');
  });

  it("leaves structured details unchanged when hiding is disabled", () => {
    const message =
      'Authorization: Bearer tok password=pw {"token":"t"} Key (email)=(a@b.test)';
    expect(redactErrorMessage(message, NO_HIDING)).toBe(message);
  });

  it("combines URL redaction with structured detail masking", () => {
    const message =
      'request https://admin:pw@db.test/app?password=secret failed\nAuthorization: Bearer tok-999\n{"token":"t2"} Key (email)=(a@b.test) already exists';
    const out = redactErrorMessage(message, SETTINGS);
    expect(out).not.toContain("admin:pw@");
    expect(out).not.toContain("secret");
    expect(out).not.toContain("tok-999");
    expect(out).not.toContain("t2");
    expect(out).not.toContain("a@b.test");
    expect(out).toContain("db.test");
    expect(out).toContain("already exists");
  });

  it("uses isSensitiveKey for cased/separated header and JSON keys", () => {
    const message = 'X-API-Key: abc123 {"access_token":"t1","attempts":2,"name":"Ada"}';
    const out = redactErrorMessage(message, SETTINGS);
    expect(out).not.toContain("abc123");
    expect(out).not.toContain("t1");
    expect(out).toContain("X-API-Key: ***");
    expect(out).toContain('"attempts":2');
    expect(out).toContain('"name":"Ada"');
  });

  it("preserves non-sensitive colon text and multiple PG detail columns", () => {
    const message = 'error: relation users does not exist; Key (email, tenant)=(a@b.test, 7)';
    const out = redactErrorMessage(message, SETTINGS);
    expect(out).toContain("error: relation users does not exist");
    expect(out).not.toContain("a@b.test");
    expect(out).toBe("error: relation users does not exist; Key (email, tenant)=(***)");
  });
});
