// Onyx's vault tools and skills in real Obsidian. A faux model calls each tool; the checks read the real results,
// the real files, the open editor and the system prompt the model got.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SETUP = `(() => {
  const p = app.plugins.getPlugin('onyx-agent'), { piAi } = p.test;
  const faux = piAi.fauxProvider({ tokensPerSecond: 2000 });
  p.models.setProvider(faux.provider);
  window.__faux = faux;
  window.__turn = async (name, args, final) => {
    const p = app.plugins.getPlugin('onyx-agent'), { piAi, ctx } = p.test;
    const results = async () => (await p.chat.conversation.context(ctx)).messages.filter((m) => m.role === "toolResult");
    const before = (await results()).length;
    faux.setResponses([piAi.fauxAssistantMessage([piAi.fauxToolCall(name, args)], { stopReason: "toolUse" }), piAi.fauxAssistantMessage([piAi.fauxText(final ?? "ok")])]);
    await p.chat.setModel({ provider: "faux", modelId: faux.getModel().id });
    const s = await (await p.chat.send("go")).wait(ctx);
    const out = (await results()).slice(before).map((m) => ({ name: m.toolName, error: !!m.isError, text: m.content.filter((c) => c.type === "text").map((c) => c.text).join("") }));
    return { status: s.status, result: out[0] };
  };
  window.__prompt = async () => {
    const p = app.plugins.getPlugin('onyx-agent'), { ctx } = p.test;
    const sections = {};
    for (const m of (await p.chat.conversation.context(ctx)).messages) if (m.role === "system") Object.assign(sections, m.sections);
    return sections;
  };
  return true;
})()`;

export default async function (obs, t) {
	const T = async (name, args, final) => {
		const r = await obs.eval(`window.__turn(${JSON.stringify(name)}, ${JSON.stringify(args)}, ${JSON.stringify(final)})`);
		t.check(r.status === "done" && r.result, `turn ${name} did not finish: ${JSON.stringify(r)}`);
		return r.result;
	};
	const ok = async (name, args) => {
		const r = await T(name, args);
		t.check(!r.error, `${name} ${JSON.stringify(args)} failed: ${r.text}`);
		return r.text;
	};
	const fails = async (name, args, pattern) => {
		const r = await T(name, args);
		t.check(r.error && pattern.test(r.text), `${name} ${JSON.stringify(args)} should fail with ${pattern}: ${JSON.stringify(r)}`);
		return r.text;
	};
	const fileOf = (rel) => join(obs.vault, rel);
	const reload = async () => {
		await obs.eval(`(async () => { await app.plugins.disablePlugin("onyx-agent"); await app.plugins.enablePlugin("onyx-agent"); return true; })()`);
		for (let i = 0; !(await obs.eval("!!app.plugins.getPlugin('onyx-agent')?.chat")); i++) {
			t.check(i < 40, "plugin did not come back");
			await new Promise((r) => setTimeout(r, 250));
		}
		await obs.eval(SETUP);
	};

	await obs.eval(SETUP);

	await t.step("list_files lists a folder and the whole vault, without hidden folders", async () => {
		t.check((await ok("list_files", { path: "Ideas" })) === "Ideas/A place for someday.md\nIdeas/The art of paying attention.md", "Ideas listing is wrong");
		t.check((await ok("list_files", { path: "/Ideas/" })).startsWith("Ideas/A place"), "a leading and trailing slash should work");
		const all = (await ok("list_files", {})).split("\n");
		t.check(all.includes("Small rituals.md") && all.includes("Journal/A Sunday, slowly.md"), "vault listing misses notes");
		t.check(!all.some((p) => p.startsWith(".")), `hidden entries listed: ${all.filter((p) => p.startsWith("."))}`);
		await fails("list_files", { path: "Nope" }, /Not found/);
	});

	await t.step("the system prompt has the date, conventions and skill catalog, and no skill body", async () => {
		const s = await obs.eval("window.__prompt()");
		t.check(/^<current-date>\nCurrent local date is \d{4}-\d\d-\d\d\. The time zone is \S+ \(UTC[+-]\d\d:\d\d\)\. Use this date for today\.\n<\/current-date>$/.test(s["current-date"]), `current-date: ${s["current-date"]}`);
		t.check(s["vault-conventions"].includes("[[Note name]]"), "conventions miss wiki links");
		t.check(s.skills.includes("- weekly-review: Sum up the week from the notes. Use when the user asks for a weekly review or what happened this week. (.agents/skills/weekly-review/SKILL.md)"), `catalog: ${s.skills}`);
		t.check(!s.skills.includes("bad-skill") && !s.skills.includes("Bad_Name"), "an invalid skill is in the catalog");
		t.check(s.instructions.includes("You are Onyx"), "instructions missing");
		t.check(!JSON.stringify(s).includes("WEEKLY-REVIEW-SKILL-BODY") && !s["loaded-skills"], "a skill body is in the prompt before load_skill");
		t.log("sections:", Object.keys(s).join(", "));
	});

	await t.step("search is literal and case-insensitive, and reports no results, big files and long lines", async () => {
		const hit = await ok("search", { query: "SMALL RITUALS" });
		t.check(hit.includes("Small rituals.md:1:# Small rituals"), `search output: ${hit.slice(0, 300)}`);
		t.check((await ok("search", { query: "a.c" })) === "No results.", "a regex must not match; the query is literal");
		t.check((await ok("search", { query: "zzz-not-in-the-vault" })) === "No results.", "No results. expected");
		await fails("search", { query: "" }, /must not be empty/);
		mkdirSync(fileOf("Bulk"), { recursive: true });
		for (let i = 0; i < 250; i++) writeFileSync(fileOf(`Bulk/n${String(i).padStart(3, "0")}.md`), `a needle line ${i}\n`);
		writeFileSync(fileOf("Bulk/long.md"), `needle ${"x".repeat(700)}\n`);
		writeFileSync(fileOf("Bulk/huge.md"), `needle\n${"y".repeat(2.1 * 1024 * 1024)}\n`);
		writeFileSync(fileOf("Bulk/data.json"), "needle in json\n");
		const listed = (await ok("list_files", { path: "Bulk" })).split("\n");
		t.check(listed.length === 201 && listed.at(-1) === "Results truncated; narrow the directory path.", `list: ${listed.length} lines, last ${listed.at(-1)}`);
		const found = (await ok("search", { query: "needle", path: "Bulk" })).split("\n");
		t.check(found.length === 202 && found.at(-1) === "Results truncated; narrow the directory path." && found.at(-2) === "Skipped 1 files larger than 2 MiB." && found.at(-3).startsWith("Bulk/"), `search: ${found.length} lines, ${found.slice(-3)}`);
		t.check(!found.some((l) => l.includes("data.json")), "search must only read .md, .markdown and .txt");
		// A narrower folder shows the other limits.
		rmSync(fileOf("Bulk"), { recursive: true });
		mkdirSync(fileOf("Bulk"));
		writeFileSync(fileOf("Bulk/long.md"), `needle ${"x".repeat(700)}\n`);
		writeFileSync(fileOf("Bulk/huge.md"), `needle\n${"y".repeat(2.1 * 1024 * 1024)}\n`);
		const small = (await ok("search", { query: "needle", path: "Bulk" })).split("\n");
		t.check(small[0].length === "Bulk/long.md:1:".length + 500, `long line is ${small[0].length} characters`);
		t.check(small.at(-1) === "Skipped 1 files larger than 2 MiB." && small.length === 2, `small search: ${JSON.stringify(small.map((l) => l.slice(0, 60)))}`);
		t.log("200 results then a truncation note; a 700-character line cut to 500; one 2.1 MiB file skipped");
		rmSync(fileOf("Bulk"), { recursive: true });
	});

	await t.step("read returns text, honors offset and limit, and cuts at 2000 lines or 50 KB", async () => {
		t.check((await ok("read", { path: "Small rituals.md" })).startsWith("# Small rituals\n"), "full read");
		const part = await ok("read", { path: "/Small rituals.md", offset: 3, limit: 2 });
		t.check(part.startsWith("Good days are often built") && part.includes("## Morning") === false && part.includes("Use offset=5 to continue."), `part: ${part}`);
		writeFileSync(fileOf("Long.md"), Array.from({ length: 3000 }, (_, i) => `line ${i + 1}`).join("\n") + "\n");
		const cut = await ok("read", { path: "Long.md" });
		t.check(cut.includes("line 2000\n") && !cut.includes("line 2001") && cut.endsWith("Use offset=2001 to continue.]"), `lines cut: ${JSON.stringify(cut.slice(-150))} / ${JSON.stringify(cut.slice(0,40))}`);
		const rest = await ok("read", { path: "Long.md", offset: 2001 });
		t.check(rest.startsWith("line 2001\n") && rest.includes("line 3000") && !rest.includes("Use offset"), "continuing from offset");
		writeFileSync(fileOf("Wide.md"), Array.from({ length: 100 }, (_, i) => `${i}:${"w".repeat(1000)}`).join("\n") + "\n");
		const wide = await ok("read", { path: "Wide.md" });
		t.check(wide.length < 52 * 1024 && wide.includes("Use offset=") && wide.includes("Showing lines 1-"), `bytes cut: ${wide.length} chars, ${wide.slice(-100)}`);
		await fails("read", { path: "Small rituals.md", offset: 99 }, /beyond the end/);
		await fails("read", { path: "Missing.md" }, /not a file/);
		await fails("read", { path: "Ideas" }, /not a file/);
		rmSync(fileOf("Long.md"));
		rmSync(fileOf("Wide.md"));
	});

	await t.step("write makes a note and its folders; the file explorer shows it", async () => {
		t.check((await ok("write", { path: "Projects/Road map/Plan.md", content: "# Plan\n\n- ship the vault tools\n- see [[Small rituals]]\n" })) === "Successfully wrote to Projects/Road map/Plan.md", "write message");
		const seen = await obs.eval(`(() => { const f = app.vault.getFileByPath("Projects/Road map/Plan.md"); return { file: !!f, folder: !!app.vault.getFolderByPath("Projects/Road map"), body: f && app.vault.cachedRead(f) }; })()`);
		t.check(seen.file && seen.folder, `Obsidian does not know the new note: ${JSON.stringify(seen)}`);
		t.check(readFileSync(fileOf("Projects/Road map/Plan.md"), "utf8") === "# Plan\n\n- ship the vault tools\n- see [[Small rituals]]\n", "file content on disk");
		await ok("write", { path: "Plan overwrite.md", content: "one" });
		await ok("write", { path: "Plan overwrite.md", content: "two" });
		t.check(readFileSync(fileOf("Plan overwrite.md"), "utf8") === "two", "overwrite");
		await fails("write", { path: "Projects", content: "x" }, /./);
		await fails("write", { path: "Projects/Road map/Plan.md/inner.md", content: "x" }, /./);
		await obs.eval(`(async () => { app.workspace.leftSplit.expand(); const f = app.vault.getFileByPath("Projects/Road map/Plan.md"); await app.workbench?.revealInFolder?.(f); const ex = app.workspace.getLeavesOfType("file-explorer")[0]; if (ex) { await app.workspace.revealLeaf(ex); ex.view.revealInFolder(f); } return true; })()`);
		await new Promise((r) => setTimeout(r, 800));
		const rows = await obs.eval(`[...document.querySelectorAll(".nav-file-title, .nav-folder-title")].map((e) => e.getAttribute("data-path"))`);
		t.check(rows.includes("Projects") && rows.includes("Projects/Road map/Plan.md"), `file explorer rows: ${rows}`);
	});

	await t.step("edit changes the open editor too; a failed edit changes nothing", async () => {
		await obs.eval(`(async () => { const f = app.vault.getFileByPath("Projects/Road map/Plan.md"); await app.workspace.getLeaf("tab").openFile(f); return true; })()`);
		const editorText = () => obs.eval(`app.workspace.getLeavesOfType("markdown").find((l) => l.view.file?.path === "Projects/Road map/Plan.md")?.view.editor.getValue()`);
		t.check((await editorText()).includes("ship the vault tools"), "editor did not open the note");
		const edited = await ok("edit", { path: "Projects/Road map/Plan.md", edits: [{ oldText: "ship the vault tools", newText: "ship the vault tools and skills" }, { oldText: "# Plan", newText: "# Plan for December" }] });
		t.check(edited === "Successfully replaced 2 block(s) in Projects/Road map/Plan.md.", edited);
		await new Promise((r) => setTimeout(r, 300));
		const open = await editorText();
		t.check(open.startsWith("# Plan for December") && open.includes("ship the vault tools and skills"), `the open editor still shows: ${open}`);
		const onDisk = readFileSync(fileOf("Projects/Road map/Plan.md"), "utf8");
		t.check(onDisk === open, "disk and editor differ");
		const before = readFileSync(fileOf("Projects/Road map/Plan.md"), "utf8");
		const mtime = await obs.eval(`app.vault.getFileByPath("Projects/Road map/Plan.md").stat.mtime`);
		await fails("edit", { path: "Projects/Road map/Plan.md", edits: [{ oldText: "# Plan for December", newText: "# Changed" }, { oldText: "text that is not there", newText: "x" }] }, /Could not find edits\[1\]/);
		await fails("edit", { path: "Projects/Road map/Plan.md", edits: [{ oldText: "[[", newText: "(" }, { oldText: "- ", newText: "x" }] }, /more than once/); // "- " starts two list items
		await fails("edit", { path: "Projects/Road map/Plan.md", edits: [{ oldText: "see [[Small rituals]]\n", newText: "x" }, { oldText: "Small rituals]]\n", newText: "y" }] }, /overlap/);
		await fails("edit", { path: "Nope.md", edits: [{ oldText: "a", newText: "b" }] }, /does not exist/);
		await new Promise((r) => setTimeout(r, 300));
		t.check(readFileSync(fileOf("Projects/Road map/Plan.md"), "utf8") === before, "a failed edit changed the file");
		t.check((await editorText()) === before, "a failed edit changed the open editor");
		t.check((await obs.eval(`app.vault.getFileByPath("Projects/Road map/Plan.md").stat.mtime`)) === mtime, "a failed edit touched the file");
		await obs.screenshot("05-vault-tools-write-edit");
	});

	await t.step("delete_note moves the note to the trash and keeps the rest", async () => {
		await obs.eval(`(() => { app.vault.setConfig("trashOption", "local"); return true; })()`);
		await ok("write", { path: "Scratch/Throwaway.md", content: "bye" });
		const text = await ok("delete_note", { path: "Scratch/Throwaway.md" });
		t.check(text === 'Moved "Throwaway" (Scratch/Throwaway.md) to the trash.', text);
		t.check(!existsSync(fileOf("Scratch/Throwaway.md")), "the note is still in the vault");
		t.check(existsSync(fileOf(".trash/Throwaway.md")) && readFileSync(fileOf(".trash/Throwaway.md"), "utf8") === "bye", "the note is not in the vault's .trash");
		t.check(!(await obs.eval(`!!app.vault.getFileByPath("Scratch/Throwaway.md")`)), "Obsidian still has the note");
		await fails("delete_note", { path: "Scratch/Throwaway.md" }, /not a note/);
		await fails("delete_note", { path: "Scratch" }, /not a note/);
		await fails("delete_note", { path: ".obsidian/app.json" }, /config folder/);
		t.check(existsSync(fileOf("Small rituals.md")), "other notes must stay");
	});

	// Waits until Obsidian's metadata cache has indexed what the write tool just made.
	const indexed = async (js) => {
		for (let i = 0; i < 40; i++) {
			if (await obs.eval(js)) return;
			await new Promise((r) => setTimeout(r, 250));
		}
		t.check(false, `the metadata cache never showed: ${js}`);
	};

	await t.step("move_note renames, makes folders, updates links, and never overwrites", async () => {
		await obs.eval(`(() => { app.vault.setConfig("alwaysUpdateLinks", true); return true; })()`);
		await ok("write", { path: "Moves/Source.md", content: "# Source\n" });
		await ok("write", { path: "Moves/Pointer.md", content: "see [[Source]] and [[Source|that note]]\n" });
		await ok("write", { path: "Moves/Taken.md", content: "taken" });
		await indexed(`app.metadataCache.resolvedLinks["Moves/Pointer.md"]?.["Moves/Source.md"] === 2`);
		const moved = await ok("move_note", { from: "Moves/Source.md", to: "Moves/Deep/New folder/Renamed.md" });
		t.check(moved === "Moved Moves/Source.md to Moves/Deep/New folder/Renamed.md. 1 note(s) linked to it. Obsidian updated their links as the user's settings say.", moved);
		t.check(!existsSync(fileOf("Moves/Source.md")) && readFileSync(fileOf("Moves/Deep/New folder/Renamed.md"), "utf8") === "# Source\n", "the file did not move");
		t.check(await obs.eval(`!!app.vault.getFolderByPath("Moves/Deep/New folder")`), "the folder is not in Obsidian");
		const linker = readFileSync(fileOf("Moves/Pointer.md"), "utf8");
		t.check(linker.includes("[[Renamed]]") && linker.includes("[[Renamed|that note]]") && !linker.includes("[[Source"), `links not updated: ${linker}`);
		// No extension keeps the old one; a move out of a folder to the root works; a file nobody links to says so.
		t.check((await ok("move_note", { from: "Moves/Deep/New folder/Renamed.md", to: "Moves/Plain name" })).startsWith("Moved Moves/Deep/New folder/Renamed.md to Moves/Plain name.md. 1 note(s)"), "extension kept");
		t.check((await ok("move_note", { from: "Moves/Taken.md", to: "/Taken now.md" })) === "Moved Moves/Taken.md to Taken now.md. No notes linked to it.", "root move");
		await ok("move_note", { from: "Moves/Plain name.md", to: "Moves/Back.md" });
		// Refusals leave everything as it was.
		await fails("move_note", { from: "Moves/Pointer.md", to: "Moves/Back.md" }, /already there/);
		await fails("move_note", { from: "Moves/Gone.md", to: "Moves/Anywhere.md" }, /not a file/);
		await fails("move_note", { from: "Moves", to: "Elsewhere" }, /not a file/);
		await fails("move_note", { from: "Moves/Pointer.md", to: "Moves/Pointer.md" }, /already at that path/);
		await fails("move_note", { from: "Moves/Pointer.md", to: ".hidden/Linker.md" }, /hidden/);
		await fails("move_note", { from: "Moves/Pointer.md", to: ".obsidian/Linker.md" }, /config folder/);
		await fails("move_note", { from: ".obsidian/app.json", to: "app.json" }, /config folder/);
		await fails("move_note", { from: "Moves/Pointer.md", to: "../Out.md" }, /inside the vault/);
		t.check(existsSync(fileOf("Moves/Pointer.md")) && existsSync(fileOf("Moves/Back.md")), "a refused move changed the vault");
		t.log("renamed into new folders, links rewritten, extension kept, 8 refusals");
	});

	await t.step("open_note opens the note in the main area and leaves the chat open and focused", async () => {
		await ok("write", { path: "Moves/Long.md", content: Array.from({ length: 120 }, (_, i) => `line ${i + 1}`).join("\n") + "\n" });
		await indexed(`!!app.vault.getFileByPath("Moves/Long.md")`);
		await obs.eval(`(async () => { await app.commands.executeCommandById("onyx-agent:open-onyx"); return true; })()`);
		await new Promise((r) => setTimeout(r, 500));
		const state = () => obs.eval(`(() => {
		  const w = app.workspace;
		  const main = w.getLeavesOfType("markdown").filter((l) => l.getRoot() === w.rootSplit).map((l) => l.view.file?.path);
		  return { main, right: !w.rightSplit.collapsed, typing: document.activeElement?.classList.contains("onyx-chat-input") };
		})()`);
		await obs.eval(`(() => { document.querySelector(".onyx-chat-input").focus(); return true; })()`);
		t.check((await state()).right && (await state()).typing, "the chat is not open and focused before the test");
		const text = await ok("open_note", { path: "Moves/Long.md", line: 100 });
		t.check(text === "Opened Moves/Long.md at line 100.", text);
		await new Promise((r) => setTimeout(r, 600));
		const after = await state();
		t.check(after.main.includes("Moves/Long.md"), `the note is not open in the main area: ${JSON.stringify(after)}`);
		t.check(after.right, `the Onyx sidebar closed: ${JSON.stringify(after)}`);
		t.check(after.typing, `focus left the chat input: ${JSON.stringify(after)}`);
		const scroll = await obs.eval(`(() => { const l = app.workspace.getLeavesOfType("markdown").find((l) => l.view.file?.path === "Moves/Long.md"); const e = l.view.getEphemeralState(); return { top: e.scroll ?? null, line: e.line ?? null, cursor: l.view.editor?.getCursor?.() ?? null }; })()`);
		t.log("after open_note:", JSON.stringify(after), "scroll:", JSON.stringify(scroll));
		t.check((scroll.top ?? 0) > 60 || (scroll.cursor?.line ?? 0) >= 90, `the note did not scroll to line 100: ${JSON.stringify(scroll)}`);
		t.check((await ok("open_note", { path: "/Small rituals.md" })) === "Opened Small rituals.md.", "no line");
		await fails("open_note", { path: "Moves/Nope.md" }, /not a file/);
		await fails("open_note", { path: ".obsidian/app.json" }, /config folder/);
		await obs.screenshot("05-open-note");
		rmSync(fileOf("Moves"), { recursive: true });
	});

	await t.step("note_info and find_by_tag read tags, headings, links and backlinks from the metadata cache", async () => {
		await ok("write", { path: "Tags/Project A.md", content: "---\ntags: [project/onyx, Shared]\nauthor: Tung\n---\n# Project A\n\n## Plan\nSee [[Project B]], [[Missing note]] and [[Project B]] again. #inline-tag #project/onyx\n\n![[Small rituals]]\n" });
		await ok("write", { path: "Tags/Project B.md", content: "# Project B\n\nBack to [[Project A]] and [[Project A|the first]]. #project\n" });
		await ok("write", { path: "Tags/Other.md", content: "Not the same: #projects #shared\n" });
		await indexed(`(() => { const c = app.metadataCache, r = c.resolvedLinks; return ["Tags/Project A.md", "Tags/Project B.md", "Tags/Other.md"].every((p) => c.getFileCache(app.vault.getFileByPath(p))) && r["Tags/Project B.md"]?.["Tags/Project A.md"] === 2 && r["Tags/Project A.md"]?.["Tags/Project B.md"] === 2; })()`);
		const info = await ok("note_info", { path: "Tags/Project A.md" });
		t.log(info);
		t.check(info.startsWith("Tags/Project A.md\n\nFrontmatter:\n") && /author: Tung/.test(info) && /project\/onyx/.test(info.split("Tags (")[0]), "frontmatter");
		t.check(/Tags \(3\):\n#project\/onyx\n#Shared\n#inline-tag\n/.test(info), `tags are not deduped or not in order: ${info}`);
		t.check(info.includes("Headings (2):\n# Project A\n## Plan\n"), "headings");
		t.check(info.includes("Links (2):\nTags/Project B.md\nMissing note (unresolved)\n"), "links");
		t.check(info.includes("Embeds (1):\nSmall rituals.md\n"), "embeds");
		t.check(info.includes("Backlinks (1):\nTags/Project B.md (2)"), "backlinks");
		const plain = await ok("note_info", { path: "Tags/Other.md" });
		t.check(!plain.includes("Frontmatter") && !plain.includes("Backlinks") && plain.includes("#projects") && plain.includes("#shared"), `plain note: ${plain}`);
		await fails("note_info", { path: "Tags" }, /not a note/);
		await fails("note_info", { path: ".obsidian/app.json" }, /config folder/);
		const nested = await ok("find_by_tag", { tag: "project" });
		t.check(nested === "Tags/Project A.md (#project/onyx)\nTags/Project B.md (#project)", `nested match: ${nested}`);
		t.check((await ok("find_by_tag", { tag: "#PROJECT/Onyx" })) === "Tags/Project A.md (#project/onyx)", "exact nested tag, any case");
		t.check((await ok("find_by_tag", { tag: "shared" })) === "Tags/Other.md (#shared)\nTags/Project A.md (#Shared)", "frontmatter and inline tags both count");
		t.check((await ok("find_by_tag", { tag: "ideas", path: "Ideas" })).startsWith("Ideas/A place for someday.md"), "fixture tag in a folder");
		t.check(/^No notes carry #ideas/.test(await ok("find_by_tag", { tag: "#ideas", path: "Tags" })), "path limits the search");
		t.check(/^No notes carry/.test(await ok("find_by_tag", { tag: "nothing-here" })), "unknown tag");
		const all = (await ok("find_by_tag", { path: "Tags" })).toLowerCase().split("\n");
		t.check(all.join("|") === "#shared (2)|#inline-tag (1)|#project (1)|#project/onyx (1)|#projects (1)", `tags in Tags/: ${all}`);
		const vaultWide = await ok("find_by_tag", {});
		t.check(vaultWide.includes("#ideas (") && vaultWide.includes("#someday (1)") && vaultWide.includes("#project/onyx (1)"), `vault-wide tags: ${vaultWide}`);
		await fails("find_by_tag", { tag: "x", path: ".obsidian" }, /config folder/);
		rmSync(fileOf("Tags"), { recursive: true });
	});

	await t.step("list_commands finds core commands and hides Onyx's own; run_command runs one and refuses unknown ids", async () => {
		const sidebar = `app.workspace.leftSplit.collapsed`;
		const found = await ok("list_commands", { query: "TOGGLE LEFT" });
		t.check(/^app:toggle-left-sidebar: .*[Ss]idebar/m.test(found), `list_commands: ${found}`);
		t.check((await ok("list_commands", { query: "zzz-no-such-command" })).startsWith("No commands match"), "no match");
		t.check(!(await ok("list_commands", { query: "onyx" })).includes("onyx-agent:"), "Onyx's own command is listed");
		const everything = (await ok("list_commands", {})).split("\n");
		t.check(everything.length === 101 && /^Results truncated: \d+ more/.test(everything.at(-1)), `all commands: ${everything.length} lines, last ${everything.at(-1)}`);
		const before = await obs.eval(sidebar);
		const ran = await ok("run_command", { id: "app:toggle-left-sidebar" });
		t.check(/^Ran ".*" \(app:toggle-left-sidebar\)\.$/.test(ran), ran);
		t.check((await obs.eval(sidebar)) === !before, "the command did not change the sidebar");
		await ok("run_command", { id: "app:toggle-left-sidebar" });
		t.check((await obs.eval(sidebar)) === before, "the sidebar is not back");
		await fails("run_command", { id: "no-such:command" }, /Unknown command id/);
		await fails("run_command", { id: "onyx-agent:open-onyx" }, /Unknown command id/);
		await fails("run_command", { id: "" }, /Unknown command id/);
	});

	// The symlink checks are desktop only: Android has no Node to follow a link with. In mobile mode the symlink
	// parts of this step are skipped; ../, absolute paths and the config folder are still refused.
	const links = !obs.mobile;
	await t.step("../, absolute paths, the config folder and symlinks out of the vault are refused", async () => {
		for (const leftover of ["Bulk", "Long.md", "Wide.md"]) rmSync(fileOf(leftover), { recursive: true, force: true });
		const outside = join(obs.root, "outside");
		mkdirSync(outside, { recursive: true });
		writeFileSync(join(outside, "secret.md"), "SECRET-OUTSIDE\n");
		if (links) {
			symlinkSync(outside, fileOf("Link"));
			symlinkSync(join(outside, "secret.md"), fileOf("Linked secret.md"));
		} else t.log("mobile mode: symlink checks skipped");
		for (const path of ["../outside/secret.md", "Ideas/../../outside/secret.md", "..", ...(links ? ["Link/secret.md", "Linked secret.md"] : []), `${outside}/secret.md`, ".obsidian/app.json"]) {
			const r = await T("read", { path });
			t.check(r.error && !r.text.includes("SECRET-OUTSIDE"), `read ${path}: ${JSON.stringify(r)}`);
		}
		t.check(/inside the vault/.test((await T("read", { path: "../outside/secret.md" })).text), "../ should say why");
		if (links) t.check(/outside the vault/.test((await T("read", { path: "Link/secret.md" })).text), "a symlink out should say why");
		for (const [name, args] of [
			["write", { path: "../evil.md", content: "x" }],
			...(links ? [["write", { path: "Link/evil.md", content: "x" }], ["write", { path: "Link/deep/evil.md", content: "x" }], ["write", { path: "Linked secret.md", content: "OVERWRITTEN" }]] : []),
			["write", { path: ".obsidian/evil.json", content: "{}" }],
			...(links ? [["edit", { path: "Linked secret.md", edits: [{ oldText: "SECRET", newText: "CHANGED" }] }]] : []),
			["edit", { path: "../outside/secret.md", edits: [{ oldText: "SECRET", newText: "CHANGED" }] }],
			...(links ? [["delete_note", { path: "Linked secret.md" }], ["list_files", { path: "Link" }]] : []),
			["list_files", { path: "../outside" }],
			["list_files", { path: ".obsidian" }],
			["search", { query: "SECRET", path: ".obsidian" }],
			...(links ? [["search", { query: "SECRET", path: "Link" }]] : []),
		]) {
			const r = await T(name, args);
			t.check(r.error && !r.text.includes("SECRET-OUTSIDE"), `${name} ${JSON.stringify(args)} should be refused: ${JSON.stringify(r)}`);
		}
		t.check(readFileSync(join(outside, "secret.md"), "utf8") === "SECRET-OUTSIDE\n", "the outside file changed");
		t.check(readdirSync(outside).join() === "secret.md", `the outside folder changed: ${readdirSync(outside)}`);
		t.check(!existsSync(join(obs.root, "evil.md")) && !existsSync(fileOf(".obsidian/evil.json")), "a refused write created a file");
		const all = await ok("list_files", {});
		t.check(!all.includes("Link") && !all.includes("secret"), "a listing shows the symlinks");
		const leak = await ok("search", { query: "SECRET-OUTSIDE" });
		t.check(leak === "No results.", `search followed a symlink out of the vault: ${leak}`);
		// An absolute path to a note inside the vault is fine.
		t.check((await ok("read", { path: `${obs.vault}/Small rituals.md` })).startsWith("# Small rituals"), "absolute path inside the vault");
		t.log(links ? "refused: ../, absolute, config folder, symlinked folder and file, for read, write, edit, delete_note, list_files, search" : "refused: ../, absolute and config folder, for read, write, edit, list_files, search (symlinks skipped in mobile mode)");
	});

	await t.step("load_skill keeps a skill active; it is in the prompt from the next request and after a reload", async () => {
		await fails("load_skill", { name: "Bad_Name" }, /Unknown vault skill/);
		await fails("load_skill", { name: "constructor" }, /Unknown vault skill/);
		t.check((await ok("load_skill", { name: "weekly-review" })) === "Loaded skill weekly-review. Follow its instructions in loaded-skills.", "load message");
		t.check((await ok("load_skill", { name: "weekly-review" })) === "Skill weekly-review is already active.", "second load");
		let s = await obs.eval("window.__prompt()");
		t.check(s["loaded-skills"]?.startsWith("<loaded-skills>\n# weekly-review\nBase directory: .agents/skills/weekly-review\n---\nname: weekly-review") && s["loaded-skills"].includes("WEEKLY-REVIEW-SKILL-BODY"), `loaded-skills: ${s["loaded-skills"]}`);
		await reload();
		await T("list_files", { path: "Ideas" }, "after reload");
		s = await obs.eval("window.__prompt()");
		t.check(s["loaded-skills"]?.includes("WEEKLY-REVIEW-SKILL-BODY"), "the loaded skill is gone after disabling and enabling the plugin");
		t.check((await ok("load_skill", { name: "weekly-review" })) === "Skill weekly-review is already active.", "still loaded after reload");
		t.log("loaded-skills survives disable and enable");
	});

	await t.step("a loaded skill survives a compaction", async () => {
		const before = await obs.eval(`(async () => { const p = app.plugins.getPlugin('onyx-agent'), { ctx } = p.test; return (await p.chat.conversation.context(ctx)).messages.length; })()`);
		await obs.eval(`(async () => {
		  const p = app.plugins.getPlugin('onyx-agent'), { piAi, ctx } = p.test;
		  window.__faux.setResponses([piAi.fauxAssistantMessage([piAi.fauxText("## Summary\\nThe user explored the vault and loaded a skill.")])]);
		  await p.chat.conversation.compact(undefined, ctx);
		  await p.chat.conversation.waitForIdle(ctx);
		  return true;
		})()`);
		const after = await obs.eval(`(async () => { const p = app.plugins.getPlugin('onyx-agent'), { ctx } = p.test; const v = await p.chat.conversation.context(ctx); return { n: v.messages.length, kinds: v.entries.map((e) => e.kind) }; })()`);
		t.check(after.kinds.includes("pi.compaction"), `no compaction happened: ${after.kinds}`);
		t.check(after.n < before, `the context did not shrink: ${before} -> ${after.n}`);
		await T("list_files", { path: "Ideas" }, "after compaction");
		const s = await obs.eval("window.__prompt()");
		t.check(s["loaded-skills"]?.includes("WEEKLY-REVIEW-SKILL-BODY"), "the loaded skill is gone after compaction");
		t.log(`context ${before} -> ${after.n} messages; loaded-skills still in the prompt`);
	});
}
