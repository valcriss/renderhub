import { prototype } from "./server.mjs";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pty from "node-pty";
import { stripVTControlCharacters } from "node:util";
import { once } from "node:events";
import http from "node:http";

const server = http.createServer().listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
const pass = randomBytes(32).toString("hex");
const events = [];
server.on(
  "request",
  prototype(
    origin,
    createHash("sha256").update(pass).digest(),
    Date.now,
    (route, status) => {
      events.push(route + " " + status);
      console.log(route, status);
    },
    true,
  ),
);
const codex = process.argv.includes("--codex");
const cwd = mkdtempSync(join(tmpdir(), "rh-sp05-"));
const env = {
  ...process.env,
  CLAUDE_CONFIG_DIR: join(cwd, "test"),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};
const name = "rh-test-" + randomBytes(6).toString("hex");
async function cli(args, login = false) {
  const options = codex
    ? ["-c", "mcp_servers." + name + '.url="' + origin + '/mcp"']
    : [];
  const child = pty.spawn(
    codex ? process.env.SPIKE_CODEX : "claude.exe",
    [...options, ...args],
    { cwd, env, cols: 1800, rows: 30 },
  );
  const timer = setTimeout(() => child.kill(), 16000);
  let output = "",
    handled = false;
  async function onData(data) {
    output += stripVTControlCharacters(data);
    const url = output
      .split(codex ? "After " : "Waiting for authorization")[0]
      .match(/http:\/\/127\.0\.0\.1:\d+\/authorize\?[^\s\x1b]+/);
    if (
      !handled &&
      login &&
      url &&
      new URL(url[0]).searchParams.get("resource") === origin + "/mcp"
    ) {
      handled = true;
      if (new URL(url[0]).origin !== origin) throw Error("origin");
      const page = await fetch(url[0], { redirect: "manual" });
      const nonce = (await page.text()).match(
        /name="nonce" value="([^"]+)"/,
      )?.[1];
      if (!nonce) throw Error("consent unavailable");
      const reply = await fetch(origin + "/consent", {
        method: "POST",
        headers: { origin },
        redirect: "manual",
        body: new URLSearchParams({
          nonce,
          app: "A",
          password: pass,
          choice: "allow",
        }),
      });
      if (reply.status !== 303) throw Error("consent rejected");
      child.write(reply.headers.get("location") + "\r");
    }
  }
  child.onData((data) => onData(data).catch(() => child.write("\x03")));
  const code = await new Promise((resolve) =>
    child.onExit(({ exitCode }) => resolve(exitCode)),
  );
  clearTimeout(timer);
  console.log(args[1], code);
  return code;
}
let ok = false;
try {
  if (
    !codex &&
    (await cli(["mcp", "add", "--transport", "http", name, origin + "/mcp"]))
  )
    throw Error("add failed");
  const code = await cli(["mcp", "login", "--no-browser", name], true);
  if (!code && !codex) await cli(["mcp", "list"]);
  ok =
    code === 0 &&
    events.includes("authorization_code 200") &&
    (codex || events.includes("tools/list 200"));
} finally {
  const logout = await cli(["mcp", "logout", name]);
  server.close();
  rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  process.exit(ok && logout === 0 ? 0 : 1);
}
