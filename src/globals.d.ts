/** The page's script, put in by build.ts. Missing when running from source. */
declare const APP_JS: string | undefined;
declare module "*.woff2" {
  const path: string;
  export default path;
}
declare module "skills/bin/cli.mjs";
declare module "*.svg" {
  const text: string;
  export default text;
}
