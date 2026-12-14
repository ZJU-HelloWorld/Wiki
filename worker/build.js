import { build } from "esbuild";
await build({
  entryPoints: ["client/app.js"],
  outfile: "public/app.js",
  bundle: true,
  minify: true,
  legalComments: "external",
});
