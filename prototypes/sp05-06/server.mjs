import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { pathToFileURL } from "node:url";
import express from "express";
import { z } from "zod";
import {
  mcpAuthRouter,
  createOAuthMetadata,
} from "@modelcontextprotocol/sdk/server/auth/router.js";
import {
  InvalidGrantError,
  InvalidRequestError,
  InvalidScopeError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const random = () => randomBytes(32).toString("base64url");
const hash = (s) => createHash("sha256").update(s).digest();
const key = (s) => hash(s).toString("hex");
const scope = "renderhub.production";
export const callbacks = [
  "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://claude.ai/api/mcp/auth_callback",
];

export function prototype(
  origin,
  password,
  now = Date.now,
  trace = () => {},
  cli = false,
) {
  const issuerUrl = new URL(origin);
  if (
    issuerUrl.origin !== origin ||
    !Buffer.isBuffer(password) ||
    password.length !== 32
  )
    throw Error("Invalid origin or missing test password");
  const digest = password;
  const resource = origin + "/mcp";
  const clients = new Map(),
    pending = new Map(),
    codes = new Map(),
    tokens = new Map();
  const apps = new Map([
    ["A", new Map()],
    ["B", new Map()],
  ]);
  function check(scopes, audience) {
    if (scopes?.length && (scopes.length !== 1 || scopes[0] !== scope))
      throw new InvalidScopeError();
    if (audience && audience.href !== resource) throw new InvalidRequestError();
  }
  function lookup(store, value, client) {
    const record = store.get(key(value));
    if (
      !record ||
      record.expires <= now() ||
      record.client !== client.client_id
    )
      throw new InvalidGrantError();
    return record;
  }
  function issue({ client, app, deadline = now() + 3600000 }) {
    const access_token = random(),
      refresh_token = random();
    const access = key(access_token),
      refresh = key(refresh_token);
    const grant = { client, app, access, refresh, deadline };
    tokens.set(access, {
      ...grant,
      expires: Math.min(deadline, now() + 120000),
    });
    tokens.set(refresh, { ...grant, expires: deadline });
    return {
      access_token,
      refresh_token,
      scope,
      token_type: "Bearer",
      expires_in: 120,
    };
  }
  function revoke(grant) {
    tokens.delete(grant.access);
    tokens.delete(grant.refresh);
  }
  const provider = {
    clientsStore: {
      getClient: (id) => clients.get(id),
      registerClient(client) {
        const [uri] = client.redirect_uris;
        if (
          clients.size >= 100 ||
          client.redirect_uris.length !== 1 ||
          !(
            callbacks.includes(uri) ||
            (cli &&
              issuerUrl.hostname === "127.0.0.1" &&
              /^http:\/\/(localhost|127\.0\.0\.1):[0-9]+\/(oauth\/)?callback(\/[\w-]+)?$/.test(
                uri,
              ))
          ) ||
          !["none", "client_secret_post"].includes(
            client.token_endpoint_auth_method,
          )
        )
          throw new InvalidRequestError();
        clients.set(client.client_id, client);
        return client;
      },
    },
    authorize(client, params, res) {
      check(params.scopes, params.resource);
      if (
        !params.state ||
        params.redirectUri !== client.redirect_uris[0] ||
        !/^[\w-]{43}$/.test(params.codeChallenge)
      )
        throw new InvalidRequestError();
      if (pending.size >= 100) throw new InvalidRequestError();
      const nonce = random();
      pending.set(key(nonce), {
        ...params,
        client: client.client_id,
        expires: now() + 300000,
      });
      res.type("html")
        .send(`<!doctype html><meta charset=utf-8><title>RenderHub</title>
        <h1>Autoriser ${new URL(params.redirectUri).hostname} ?</h1>
        <p>Créer et lire des jobs fictifs dans une application de test pendant une heure.</p>
        <form method="post" action="/consent"><input type="hidden" name="nonce" value="${nonce}">
        <label>Application <select name="app"><option>A</option><option>B</option></select></label>
        <label>Mot de passe du prototype <input type="password" name="password" autocomplete="off"></label>
        <button name="choice" value="allow">Autoriser</button><button name="choice" value="deny">Refuser</button></form>`);
    },
    challengeForAuthorizationCode(client, code) {
      return lookup(codes, code, client).codeChallenge;
    },
    exchangeAuthorizationCode(client, code, verifier, uri, audience) {
      const record = lookup(codes, code, client);
      if (uri !== record.redirectUri || (record.resource && !audience))
        throw new InvalidGrantError();
      check([], audience);
      codes.delete(key(code));
      trace("authorization_code", 200);
      return issue(record);
    },
    exchangeRefreshToken(client, token, scopes, audience) {
      check(scopes, audience);
      const grant = lookup(tokens, token, client);
      if (grant.refresh !== key(token)) throw new InvalidGrantError();
      revoke(grant);
      trace("refresh_token", 200);
      return issue(grant);
    },
    revokeToken(client, { token }) {
      const grant = tokens.get(key(token));
      if (grant?.client === client.client_id) revoke(grant);
    },
  };
  const app = express();
  app.set("case sensitive routing", true);
  app.set("strict routing", true);
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    if (
      req.headers.host !== issuerUrl.host ||
      (req.headers.origin && req.headers.origin !== origin)
    )
      return res.sendStatus(403);
    res.set({
      "Cache-Control": "no-store",
      // no-referrer also turns Origin into "null" on browser form POSTs.
      "Referrer-Policy": req.path === "/authorize" ? "strict-origin" : "no-referrer",
      "Content-Security-Policy":
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    });
    for (const map of [pending, codes, tokens])
      for (const [k, v] of map) if (v.expires <= now()) map.delete(k);
    const path = req.path;
    if (
      [
        "/register",
        "/authorize",
        "/token",
        "/revoke",
        "/mcp",
        "/consent",
        "/.well-known/oauth-authorization-server",
        "/.well-known/oauth-protected-resource/mcp",
      ].includes(path)
    )
      res.on("finish", () => trace(path, res.statusCode));
    next();
  });
  const options = {
    provider,
    issuerUrl,
    resourceServerUrl: new URL(resource),
    scopesSupported: [scope],
  };
  app.get("/.well-known/oauth-authorization-server", (req, res) =>
    res.json({
      ...createOAuthMetadata(options),
      authorization_response_iss_parameter_supported: true,
    }),
  );
  app.use(["/authorize", "/consent"], (req, res, next) => {
    const redirect = res.redirect.bind(res);
    res.redirect = (status, location) => {
      const url = new URL(location);
      url.searchParams.set("iss", issuerUrl.href);
      return redirect(status, url.href);
    };
    next();
  });
  app.post(
    "/consent",
    express.urlencoded({ extended: false, limit: "4kb" }),
    (req, res) => {
      const { nonce, app: target, password, choice } = req.body ?? {};
      const record = typeof nonce === "string" && pending.get(key(nonce));
      if (!record || req.headers.origin !== origin) return res.sendStatus(400);
      pending.delete(key(nonce));
      const url = new URL(record.redirectUri);
      url.searchParams.set("state", record.state);
      if (choice === "deny") url.searchParams.set("error", "access_denied");
      else {
        if (
          choice !== "allow" ||
          !apps.has(target) ||
          typeof password !== "string" ||
          !timingSafeEqual(hash(password), digest)
        )
          return res.sendStatus(403);
        const code = random();
        codes.set(key(code), {
          ...record,
          app: target,
          expires: now() + 60000,
        });
        url.searchParams.set("code", code);
      }
      res.redirect(303, url.href);
    },
  );
  app.use(mcpAuthRouter(options));
  app.all("/mcp", express.json({ limit: "32kb" }), async (req, res) => {
    const raw = /^Bearer ([\w-]+)$/i.exec(req.headers.authorization ?? "")?.[1];
    const grant = raw && tokens.get(key(raw));
    if (!grant || grant.access !== key(raw))
      return res
        .set(
          "WWW-Authenticate",
          `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${scope}"`,
        )
        .sendStatus(401);
    if (req.method !== "POST") return res.set("Allow", "POST").sendStatus(405);
    const jobs = apps.get(grant.app);
    if (req.body?.method === "tools/list")
      res.on("finish", () => trace("tools/list", res.statusCode));
    const server = new McpServer({ name: "renderhub-spike", version: "0.1.0" });
    const result = (job) => ({
      content: [{ type: "text", text: JSON.stringify(job) }],
    });
    server.registerTool(
      "submit_job",
      {
        description: "Créer un job simulé sans média",
        inputSchema: {
          operation: z.literal("mock"),
          idempotencyKey: z.string().min(1).max(64),
        },
      },
      ({ idempotencyKey }) => {
        trace("submit_job", 200);
        if (!jobs.has(idempotencyKey) && jobs.size >= 1000)
          return { ...result({ error: "capacity" }), isError: true };
        if (!jobs.has(idempotencyKey))
          jobs.set(idempotencyKey, {
            jobId: randomUUID(),
            status: "completed",
          });
        return result(jobs.get(idempotencyKey));
      },
    );
    server.registerTool(
      "get_job",
      {
        description: "Lire un job simulé",
        inputSchema: { jobId: z.string().uuid() },
      },
      ({ jobId }) => {
        const job = [...jobs.values()].find((x) => x.jobId === jobId);
        trace("get_job", job ? 200 : 404);
        return job
          ? result(job)
          : { ...result({ error: "not_found" }), isError: true };
      },
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.once("close", () => void server.close());
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.use((err, req, res, next) => {
    if (!res.headersSent) res.sendStatus(400);
  });
  return app;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const origin = process.env.SPIKE_ORIGIN ?? "http://127.0.0.1:18765";
  const publicMode = process.env.SPIKE_CONTAINER === "1";
  if (publicMode && !origin.startsWith("https://"))
    throw Error("HTTPS required");
  prototype(
    origin,
    Buffer.from(process.env.SPIKE_PASSWORD_HASH ?? "", "hex"),
    Date.now,
    console.log,
  ).listen(18765, publicMode ? "0.0.0.0" : "127.0.0.1");
}
