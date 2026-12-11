// Mobile mode's Node block really applies to plugin code. In mobile mode, the plugin's own `require` (the one Obsidian hands
// it, exposed as `plugin.test.requireNode`) must not load a Node built-in or Electron, and each try must be recorded in
// `window.__nodeLoads`. The runner fails any scenario that leaves the list non-empty, so a planted import in `src/` fails
// the run. On desktop the same `require` works.
export default async function (obs, t) {
	await t.step(obs.mobile ? "mobile mode: the plugin's require refuses Node and Electron, and each try is recorded" : "desktop: the plugin's require loads Node", async () => {
		const r = await obs.eval(`(() => {
		  const { requireNode } = app.plugins.getPlugin('onyx-agent').test;
		  const out = {};
		  for (const name of ["node:os", "fs", "electron"]) { try { out[name] = requireNode(name) ? "loaded" : "null"; } catch (e) { out[name] = "threw"; } }
		  return { out };
		})()`);
		const loads = await obs.nodeLoads();
		if (obs.mobile) {
			t.check(Object.values(r.out).every((v) => v !== "loaded"), `a Node package loaded in mobile mode: ${JSON.stringify(r.out)}`);
			t.check(["node:os", "fs", "electron"].every((n) => loads.includes(n)), `loads recorded: ${loads}`);
			t.log("recorded:", loads.join(", "));
			await obs.eval("(() => { window.__nodeLoads.length = 0; return true; })()"); // expected here; keep the run's check clean
		} else {
			t.check(r.out["node:os"] === "loaded" && r.out.fs === "loaded", `desktop require: ${JSON.stringify(r.out)}`);
		}
	});
}
