// Builds one file that runs without Bun or node_modules: `bun run build` → dist/yaass
import { bundle } from "./src/server";

await Bun.build({
  entrypoints: ["src/server.ts"],
  minify: true,
  define: { APP_JS: JSON.stringify(await bundle()) },
  // The CLI runs inside your projects, so their .env and bunfig.toml must not reach it.
  compile: { outfile: "dist/yaass", autoloadDotenv: false, autoloadBunfig: false, trim: { locales: ["en"] } },
});

// The binary contains other people's code, and their licences ask to travel with it.
const notices: string[] = [];
for (const name of ["skills", "nostics", "tar", "yaml", "preact", "highlight.js", "@fontsource-variable/onest", "@fontsource-variable/sofia-sans-extra-condensed"])
  for (const file of new Bun.Glob("{LICENSE*,ThirdParty*}").scanSync(`node_modules/${name}`))
    notices.push(`==== ${name}: ${file}\n\n${await Bun.file(`node_modules/${name}/${file}`).text()}`);
await Bun.write("dist/THIRD-PARTY-LICENSES.txt", notices.join("\n\n"));
