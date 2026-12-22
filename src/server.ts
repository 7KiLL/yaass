#!/usr/bin/env bun
import { join } from "node:path";
import { parseArgs } from "node:util";
import onestCyrillic from "@fontsource-variable/onest/files/onest-cyrillic-wght-normal.woff2" with { type: "file" };
import onestLatin from "@fontsource-variable/onest/files/onest-latin-wght-normal.woff2" with { type: "file" };
import sofiaCyrillic from "@fontsource-variable/sofia-sans-extra-condensed/files/sofia-sans-extra-condensed-cyrillic-wght-normal.woff2" with { type: "file" };
import sofiaLatin from "@fontsource-variable/sofia-sans-extra-condensed/files/sofia-sans-extra-condensed-latin-wght-normal.woff2" with { type: "file" };
import { version } from "../package.json";
import * as skills from "./skills";
import { appVersion, autoUpdate, restart, upgrade } from "./upgrade";
// @ts-ignore: with type "file" this is a path
import html from "./web/index.html" with { type: "file" };
// @ts-ignore: with type "file" this is a path
import css from "./web/style.css" with { type: "file" };

// Imported as files so that they end up inside the released binary.
const FILES: Record<string, [path: string, type: string]> = {
  "/": [html as unknown as string, "text/html; charset=utf-8"],
  "/style.css": [css as unknown as string, "text/css; charset=utf-8"],
  "/fonts/onest-latin.woff2": [onestLatin, "font/woff2"],
  "/fonts/onest-cyrillic.woff2": [onestCyrillic, "font/woff2"],
  "/fonts/sofia-latin.woff2": [sofiaLatin, "font/woff2"],
  "/fonts/sofia-cyrillic.woff2": [sofiaCyrillic, "font/woff2"],
};

const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export async function bundle(): Promise<string> {
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, "web/app.tsx")],
    target: "browser",
    minify: true,
  });
  return build.outputs[0]!.text();
}

const file = (body: Uint8Array<ArrayBuffer>, type: string) =>
  new Response(body, {
    headers: { "content-type": type, "content-security-policy": CSP, "x-content-type-options": "nosniff" },
  });

/**
 * Any website you visit can send requests to localhost, and this server deletes files. So the Host must be
 * ours (stops DNS rebinding), and requests that change something must come from our own page.
 */
export function isAllowed(request: Request, port: number): boolean {
  const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
  if (!hosts.includes(request.headers.get("host") ?? "")) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  if (request.method === "GET") return true;
  const origin = request.headers.get("origin");
  return hosts.some((h) => origin === `http://${h}`) && request.headers.get("content-type") === "application/json";
}

type Handler = (url: URL, body: Record<string, unknown>) => Promise<unknown>;

const api: Record<string, Handler> = {
  "GET /api/scopes": () => skills.listScopes(),
  "GET /api/skills": async (url) => {
    const scope = await skills.assertScope(url.searchParams.get("scope"));
    return skills.listSkills(scope, await skills.assertScope(url.searchParams.get("project") ?? scope));
  },
  "GET /api/claude": async (url) => skills.listClaudeSkills(await skills.assertScope(url.searchParams.get("scope"))),
  "GET /api/check": async (url) => skills.checkUpdates(await skills.assertScope(url.searchParams.get("scope"))),
  "GET /api/skill": async (url) =>
    skills.readSkill(await skills.assertScope(url.searchParams.get("scope")), url.searchParams.get("path") ?? ""),
  "GET /api/file": async (url) =>
    skills.readSkillFile(
      await skills.assertScope(url.searchParams.get("scope")),
      url.searchParams.get("path") ?? "",
      url.searchParams.get("file") ?? "",
    ),
  "GET /api/changes": async (url) =>
    skills.previewUpdate(await skills.assertScope(url.searchParams.get("scope")), url.searchParams.get("path") ?? ""),
  "GET /api/audits": async (url) => skills.auditInstalled(await skills.assertScope(url.searchParams.get("scope"))),
  "GET /api/search": (url) => skills.searchSkills(url.searchParams.get("q") ?? ""),
  "GET /api/repository": async (url) => skills.listRepository(skills.assertSource(url.searchParams.get("source"))),
  "GET /api/preview": async (url) => {
    const source = skills.assertSource(url.searchParams.get("source"));
    const [name] = skills.assertNames([url.searchParams.get("name")]);
    const [preview, audits] = await Promise.all([skills.previewSkill(source, name!), skills.auditSkills(source, [name!])]);
    return { ...preview, audits: audits[name!] ?? [] };
  },
  "GET /api/version": async () => appVersion(),
  "POST /api/restart": async () => {
    if (!appVersion().next?.ready) throw new skills.UserError("There is no new version to restart into.");
    return restart();
  },
  "POST /api/install": async (_, body) =>
    skills.installSkills(
      await skills.assertScope(body.scope),
      skills.assertSource(body.source),
      skills.assertNames(body.names),
    ),
  "POST /api/update": async (_, body) =>
    skills.updateSkills(await skills.assertScope(body.scope), skills.assertNames(body.names)),
  "POST /api/undo": (_, body) => skills.undoChange(body.backup),
  "POST /api/remove": async (_, body) =>
    skills.removeSkills(await skills.assertScope(body.scope), skills.assertNames(body.names)),
};

export async function serve(port: number) {
  const script = typeof APP_JS === "string" ? APP_JS : await bundle();
  // Read once: an update replaces these files while the old version is still running.
  const files = new Map(
    await Promise.all(Object.entries(FILES).map(async ([url, [path, type]]) => [url, [await Bun.file(path).bytes(), type]] as const)),
  );
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 255, // updating many skills takes a while and sends nothing until it is done
    async fetch(request, server) {
      if (!isAllowed(request, server.port!)) return new Response("Forbidden", { status: 403 });
      const url = new URL(request.url);
      const handler = api[`${request.method} ${url.pathname}`];
      if (handler) {
        try {
          const body = request.method === "POST" ? ((await request.json()) as Record<string, unknown>) : {};
          return Response.json(await handler(url, body), { headers: { "cache-control": "no-store" } });
        } catch (error) {
          const known = error instanceof skills.UserError;
          if (!known) console.error(error);
          const message = error instanceof Error ? error.message : String(error);
          return Response.json({ error: message }, { status: known ? 422 : 500 });
        }
      }
      if (request.method !== "GET") return new Response("Not found", { status: 404 });
      const asset = files.get(url.pathname);
      if (asset) return file(...asset);
      if (url.pathname === "/app.js")
        return new Response(script, { headers: { "content-type": "text/javascript; charset=utf-8" } });
      return new Response("Not found", { status: 404 });
    },
  });
}

const HELP = `yaass ${version}: yet another AI skill shelf

Usage: yaass [--no-open]
       yaass upgrade   Get the latest version of this app

  --no-open      Start without opening a browser
  -v, --version  Show the version
  -h, --help     Show this help

  PORT                 Port to listen on, 4747 by default
  YAASS_PROJECTS       Folder with your projects, ~/code by default
  YAASS_NO_UPDATE      Set to 1 to be told about new versions without installing them`;

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      "no-open": { type: "boolean" },
      version: { type: "boolean", short: "v" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(HELP);
  if (values.version) return console.log(version);
  if (positionals[0] === "upgrade") return upgrade();
  if (positionals[0]) throw new Error(`Unknown command “${positionals[0]}”.\n\n${HELP}`);

  const port = Number(process.env.PORT ?? 4747);
  const address = `http://localhost:${port}`;
  try {
    await serve(port);
  } catch (error) {
    if ((error as { code?: string }).code !== "EADDRINUSE") throw error;
    console.error(`Port ${port} is in use. If the app is already running, open ${address}. Otherwise set PORT.`);
    process.exit(1);
  }
  console.log(`yaass is running at ${address}`);
  void autoUpdate();
  setInterval(autoUpdate, 6 * 60 * 60 * 1000);
  if (!values["no-open"]) {
    const opener = process.platform === "darwin" ? "open" : "xdg-open";
    if (Bun.which(opener)) Bun.spawn([opener, address], { stdio: ["ignore", "ignore", "ignore"] }).unref();
  }
}

if (import.meta.main) {
  if (process.argv[2] === "__skills") {
    process.argv.splice(2, 1);
    await import("skills/bin/cli.mjs");
  } else
    await main().catch((error) => {
      console.error(error.code?.startsWith("ERR_PARSE_ARGS") ? `${error.message}\n\n${HELP}` : error.message);
      process.exit(1);
    });
}
