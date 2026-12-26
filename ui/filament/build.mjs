import { build } from "esbuild";
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
const { outputFiles } = await build({
  entryPoints: ["ui/filament/app.js"],
  bundle: true,
  platform: "browser",
  minify: true,
  write: false,
  legalComments: "inline",
  pure: ["console.debug"],
});
for (const pkg of [
  "@modelcontextprotocol/ext-apps",
  "@modelcontextprotocol/sdk",
  "zod",
]) {
  copyFileSync(
    "node_modules/" + pkg + "/LICENSE",
    "dist/" + pkg.split("/").pop() + "-LICENSE.txt"
  );
}
const fonts = [
  ["archivo-black", 400],
  ["space-grotesk", 500],
  ["jetbrains-mono", 500],
]
  .map(([font, weight]) => {
    const dir = "node_modules/@fontsource/" + font;
    copyFileSync(dir + "/LICENSE", "dist/" + font + "-LICENSE.txt");
    const src = readFileSync(
      dir + "/files/" + font + "-latin-" + weight + "-normal.woff2",
      "base64"
    );
    return (
      "@font-face{font-family:" +
      font +
      ";src:url(data:font/woff2;base64," +
      src +
      ') format("woff2");font-display:swap}'
    );
  })
  .join("");
const html = readFileSync("ui/filament/card.html", "utf8")
  .replace("/* fonts */", fonts)
  .replace("/* app */", () =>
    outputFiles[0].text.replaceAll(/<\/script/gi, "<\\/script")
  );
writeFileSync("dist/filament/filament-discovery.html", html);
