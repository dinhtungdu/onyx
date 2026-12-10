// Bundles the plugin into one CJS file. `node esbuild.config.mjs [--watch] [--outdir <dir>]`; default outdir: build/.
import { build, context } from "esbuild";
import { builtinModules } from "node:module";
import { copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const args = process.argv.slice(2);
const watch = args.includes("--watch");
const outIndex = args.indexOf("--outdir");
const outdir = resolve(outIndex >= 0 ? args[outIndex + 1] : process.env.ONYX_BUILD_DIR ?? resolve(root, "build"));

// Subpaths that would pull in code mode, tool search, image libraries or the AWS SDK. Importing one fails the build.
const forbidden = /@earendil-works\/pi-durable\/(codemode|tool-search|images)|@earendil-works\/pi-ai\/(bedrock-provider|lazy-bedrock-provider)|@earendil-works\/pi-codemode|@aws-sdk\//;
const noBloat = {
	name: "no-bloat",
	setup(b) {
		b.onResolve({ filter: forbidden }, (a) => ({ errors: [{ text: `${a.path} is not allowed in the Onyx bundle (see AGENTS.md)` }] }));
	},
};

const options = {
	entryPoints: [resolve(root, "src/main.ts")],
	outfile: resolve(outdir, "main.js"),
	bundle: true,
	platform: "node",
	format: "cjs",
	target: "es2022",
	// Obsidian's renderer cannot `import("node:crypto")` (pi-ai's Codex flow does, at load time). With this off, esbuild turns
	// `import(x)` into `require(x)`, which works for Node built-ins there.
	supported: { "dynamic-import": false },
	external: ["obsidian", "electron", "@codemirror/*", "@lezer/*", ...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
	// Bare `fetch` and `globalThis.fetch` in the bundle become the Node fetch. Obsidian's own global is untouched.
	inject: [resolve(root, "src/shims/fetch.ts")],
	define: { "globalThis.fetch": "__onyxFetch", "window.fetch": "__onyxFetch", __ONYX_TEST__: String(args.includes("--test")) },
	plugins: [noBloat],
	// pi-ai's lazy OAuth loader reads import.meta.url, which a CJS bundle never reaches once registerLazyOAuthFlows() ran.
	logOverride: { "empty-import-meta": "silent" },
	logLevel: "info",
	sourcemap: watch ? "inline" : false,
	minify: !watch,
	keepNames: true,
	legalComments: "none",
	metafile: true,
	treeShaking: true,
};

function copyStatic() {
	mkdirSync(outdir, { recursive: true });
	for (const file of ["manifest.json", "styles.css"]) copyFileSync(resolve(root, file), resolve(outdir, file));
}

if (watch) {
	const ctx = await context(options);
	await ctx.watch();
	copyStatic();
	console.log(`Watching; output in ${outdir}`);
} else {
	const result = await build(options);
	copyStatic();
	const bytes = Object.values(result.metafile.outputs).find((o) => o.entryPoint)?.bytes ?? 0;
	console.log(`Built ${outdir}/main.js (${(bytes / 1024 / 1024).toFixed(2)} MB)`);
}
