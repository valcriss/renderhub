import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { prototype, callbacks } from "./server.mjs";

const random = () => randomBytes(32).toString("base64url");
test("DCR, PKCE, consent, MCP ownership, expiry, rotation and revocation", async (t) => {
  let time = Date.now();
  const remote = process.env.RENDERHUB_SPIKE_LIVE === "1";
  let origin, password;
  if (remote) {
    origin = "https://renderhub.asterie.eu";
    password = (await import("node:fs")).readFileSync(0, "utf8").trim();
    if (!/^[0-9A-F]{64}$/.test(password))
      throw Error("Missing test password on stdin");
  } else {
    password = random();
    const server = (await import("node:http"))
      .createServer()
      .listen(0, "127.0.0.1");
    t.after(() => server.close());
    await once(server, "listening");
    origin = "http://127.0.0.1:" + server.address().port;
    server.on(
      "request",
      prototype(
        origin,
        createHash("sha256").update(password).digest(),
        () => time,
      ),
    );
  }
  const resource = origin + "/mcp";
  const form = (url, body) =>
    fetch(url, {
      method: "POST",
      redirect: "manual",
      headers: { origin },
      body: new URLSearchParams(body),
    });
  const probe = (token) =>
    fetch(resource, {
      headers: token ? { authorization: "Bearer " + token } : {},
    });
  const challenge = await probe();
  assert.equal(challenge.status, 401);
  const metadata = await (
    await fetch(
      challenge.headers
        .get("www-authenticate")
        .match(/resource_metadata="([^"]+)"/)[1],
    )
  ).json();
  assert.equal(metadata.resource, resource);
  assert.equal(new URL(metadata.authorization_servers[0]).origin, origin);
  const as = await (
    await fetch(origin + "/.well-known/oauth-authorization-server")
  ).json();
  for (const [field, path] of Object.entries({
    registration_endpoint: "/register",
    authorization_endpoint: "/authorize",
    token_endpoint: "/token",
    revocation_endpoint: "/revoke",
  }))
    assert.equal(as[field], origin + path);
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
  const register = (uri) =>
    fetch(as.registration_endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [uri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
      }),
    });
  assert.equal((await register(callbacks[0] + "/other")).status, 400);
  async function connect(index, app) {
    const redirect_uri = callbacks[index];
    const registration = await register(redirect_uri);
    assert.equal(registration.status, 201);
    const { client_id } = await registration.json();
    const code_verifier = random(),
      state = random();
    const params = {
      client_id,
      redirect_uri,
      resource,
      state,
      response_type: "code",
      scope: "renderhub.production",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256")
        .update(code_verifier)
        .digest("base64url"),
    };
    const authorize = (changes) =>
      fetch(
        as.authorization_endpoint +
          "?" +
          new URLSearchParams({ ...params, ...changes }),
        { redirect: "manual" },
      );
    assert.equal(
      (await authorize({ redirect_uri: callbacks[1 - index] })).status,
      400,
    );
    assert.notEqual(
      (await authorize({ resource: origin + "/other" })).status,
      200,
    );
    assert.notEqual((await authorize({ scope: "admin" })).status, 200);
    const consent = async (choice) => {
      const page = await authorize({});
      assert.equal(page.status, 200);
      assert.equal(page.headers.get("referrer-policy"), "strict-origin");
      const nonce = (await page.text()).match(
        /name="nonce" value="([^"]+)"/,
      )[1];
      if (choice === "deny") {
        for (const foreign of ["null", "https://other.invalid"]) {
          const denied = await fetch(origin + "/consent", {
            method: "POST",
            headers: { origin: foreign },
            body: new URLSearchParams({ nonce, choice, app }),
            redirect: "manual",
          });
          assert.equal(denied.status, 403);
        }
      }
      const response = await form(origin + "/consent", {
        nonce,
        password,
        choice,
        app,
      });
      assert.equal(response.status, 303);
      const url = new URL(response.headers.get("location"));
      assert.equal(url.origin + url.pathname, redirect_uri);
      assert.equal(url.searchParams.get("state"), state);
      assert.equal(url.searchParams.get("iss"), as.issuer);
      return url.searchParams;
    };
    assert.equal((await consent("deny")).get("error"), "access_denied");
    const code = (await consent("allow")).get("code");
    const exchange = (changes) =>
      form(as.token_endpoint, {
        grant_type: "authorization_code",
        code,
        code_verifier,
        client_id,
        redirect_uri,
        resource,
        ...changes,
      });
    assert.equal((await exchange({ code_verifier: random() })).status, 400);
    const reply = await exchange({});
    assert.equal(reply.status, 200);
    assert.equal((await exchange({})).status, 400);
    const tokens = await reply.json();
    assert.equal((await probe(tokens.refresh_token)).status, 401);
    const client = new Client({ name: "local", version: "0.1.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(resource), {
        requestInit: {
          headers: { authorization: "Bearer " + tokens.access_token },
        },
      }),
    );
    t.after(() => client.close());
    return { client, client_id, ...tokens };
  }
  const a = await connect(0, "A"),
    b = await connect(1, "B");
  assert.deepEqual(
    (await a.client.listTools()).tools.map((x) => x.name).sort(),
    ["get_job", "submit_job"],
  );
  const submit = async () =>
    JSON.parse(
      (
        await a.client.callTool({
          name: "submit_job",
          arguments: { operation: "mock", idempotencyKey: "demo" },
        })
      ).content[0].text,
    );
  const job = await submit();
  assert.equal(job.status, "completed");
  assert.deepEqual(await submit(), job);
  const get = (client) =>
    client.callTool({ name: "get_job", arguments: { jobId: job.jobId } });
  assert.deepEqual(JSON.parse((await get(a.client)).content[0].text), job);
  assert.equal((await get(b.client)).isError, true);
  if (remote) {
    console.log(
      "MCP ownership verified. Waiting for the real access token expiry.",
    );
    await new Promise((resolve) => setTimeout(resolve, 121000));
  }
  time += 121000;
  assert.equal((await probe(a.access_token)).status, 401);
  await form(as.revocation_endpoint, {
    client_id: b.client_id,
    token: b.refresh_token,
  });
  const refresh = (changes) =>
    form(as.token_endpoint, {
      client_id: a.client_id,
      grant_type: "refresh_token",
      refresh_token: a.refresh_token,
      resource,
      ...changes,
    });
  assert.equal((await refresh({ client_id: b.client_id })).status, 400);
  const response = await refresh({});
  assert.equal(response.status, 200);
  const next = await response.json();
  assert.equal((await refresh({})).status, 400);
  assert.equal((await probe(next.access_token)).status, 405);
  assert.equal(
    (
      await form(as.revocation_endpoint, {
        client_id: a.client_id,
        token: next.refresh_token,
      })
    ).status,
    200,
  );
  assert.equal((await probe(next.access_token)).status, 401);
  assert.equal(
    (await refresh({ refresh_token: next.refresh_token })).status,
    400,
  );
});
