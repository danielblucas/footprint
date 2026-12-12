import { defineConfig } from "vite";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

const read = (path: string) => readFileSync(join("public", path));
function regionIndex() {
  const regions = JSON.parse(read("data/states.geojson").toString());
  return JSON.stringify(regions.features.map((region: { properties: unknown }) => region.properties));
}

// Only explicitly public files may enter the web build or desktop bundle.
const assets = [
  "logo.svg", "manifest.webmanifest",
  "icons/apple-touch-icon.png", "icons/icon-256.png", "icons/icon-512.png", "icons/icon-1024.png",
  "basemap/positron.json", "basemap/dark-matter.json",
  "data/countries.geojson", "data/cities.geojson", "data/states.geojson", "data/visited.json",
];

export default defineConfig({
  server: {
    host: "127.0.0.1",
    port: 5173,
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/timeline-raw/**", "**/visited.json.*"] },
  },
  build: { copyPublicDir: false },
  plugins: [{
    name: "footprint-assets",
    configureServer(server) {
      // Vite serves public/ outside its ordinary filesystem deny checks.
      server.middlewares.use((req, res, next) => {
        const path = new URL(req.url || "/", "http://localhost").pathname;
        if (/(^|\/)timeline-raw(\/|$)|\/visited\.json\./i.test(decodeURIComponent(path))) {
          res.statusCode = 404;
          res.end();
          return;
        }
        next();
      });
      server.middlewares.use("/data/regions.json", (_req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.end(regionIndex());
      });
    },
    writeBundle(options, bundle) {
      const out = options.dir!;
      for (const dir of ["data", "icons", "basemap"]) mkdirSync(join(out, dir), { recursive: true });
      for (const file of assets) copyFileSync(join("public", file), join(out, file));
      writeFileSync(join(out, "data/regions.json"), regionIndex());

      const files = Object.keys(bundle).filter(file => file.startsWith("assets/"));
      const version = createHash("sha256").update(read("sw.js"));
      for (const file of [...files, ...assets, "data/regions.json", "index.html"]) {
        version.update(readFileSync(join(out, file)));
      }
      const worker = read("sw.js").toString()
        .replace("__VERSION__", version.digest("hex").slice(0, 16))
        .replace("/* bundles */", files.map(file => JSON.stringify("./" + file)).join(","));
      writeFileSync(join(out, "sw.js"), worker);
    },
  }],
});
