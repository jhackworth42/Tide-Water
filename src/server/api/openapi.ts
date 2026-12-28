import { z } from "zod";
import { routes } from "./routes";

type Json = Record<string, unknown>;
const schemaOf = (s: z.ZodType) => {
  const { $schema: _drop, ...rest } = z.toJSONSchema(s, { io: "input", unrepresentable: "any" }) as Json;
  return rest;
};

const ERROR = { $ref: "#/components/responses/Error" };

export function openapi() {
  const paths: Record<string, Json> = {};
  for (const r of routes) {
    const params = [...r.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
      name, in: "path", required: true, schema: { type: "string" },
    }));
    const query = r.query ? (schemaOf(r.query) as { properties?: Record<string, Json>; required?: string[] }) : {};
    const queryParams = Object.entries(query.properties ?? {}).map(([name, { description, ...schema }]) => ({
      name, in: "query", required: query.required?.includes(name) ?? false, schema, ...(description ? { description } : {}),
    }));
    (paths[r.path] ??= {})[r.method.toLowerCase()] = {
      operationId: `${r.method.toLowerCase()}_${r.path.replace(/\.csv$/, "_csv").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "")}`,
      tags: [r.tag],
      summary: r.summary,
      ...(r.description ? { description: r.description } : {}),
      ...(params.length + queryParams.length > 0 ? { parameters: [...params, ...queryParams] } : {}),
      ...(r.body ? { requestBody: { required: true, content: { "application/json": { schema: schemaOf(r.body) } } } } : {}),
      responses: {
        "200": {
          description: "Success",
          content: r.csv ? { "text/csv": { schema: { type: "string" } } } : { "application/json": { schema: { type: "object" } } },
        },
        "400": ERROR,
        "401": ERROR,
        ...(params.length > 0 ? { "404": ERROR } : {}),
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Personal finance API",
      version: "1.0.0",
      description:
        "Read and write accounts, transactions, budgets, recurring items, card credits, crypto wallets and an investment ledger. " +
        "Amounts are signed: negative is money out, positive is money in. Balances of credit cards and loans are the amount owed, as a positive number.",
    },
    servers: [{ url: "/api/v1" }],
    // Both apply together: the host's gate reads the first, the app reads the second.
    security: [{ gateKey: [], financeToken: [] }],
    components: {
      securitySchemes: {
        financeToken: { type: "http", scheme: "bearer", description: "FINANCE_API_TOKEN, from the app's Secrets card" },
        gateKey: {
          type: "apiKey", in: "header", name: "x-cursor-app-token",
          description: "A Grok Build API key that can open this private app. The host checks it before the request reaches the app.",
        },
      },
      responses: {
        Error: {
          description: "The request failed",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  error: {
                    type: "object",
                    properties: { code: { type: "string" }, message: { type: "string" }, details: {} },
                    required: ["code", "message"],
                  },
                },
              },
            },
          },
        },
      },
    },
    paths,
  };
}
