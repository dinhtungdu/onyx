// deep_research for Onyx's chat: plan search queries, search and read pages, pull out findings, go one level
// deeper on follow-up questions, then write a cited report and save it as a note. The loop is a port of
// dzhng/deep-research (https://github.com/dzhng/deep-research, MIT, by David Zhang), with GPT Researcher's split
// into a planner, readers and a writer. It uses the chat's own model through `api.models`, and searches with the same
// keyless search as web_search.
//
// This file is a copy of Markup's WebAccess/src/deep-research.ts
// (https://github.com/dinhtungdu/markup/blob/841d3e7/WebAccess/src/deep-research.ts, last synced at 841d3e7).
// Markup's file is the source: to sync, diff it against this one and carry its changes over.
// Onyx-only changes to keep: the injected exists() vault check (instead of api.env), raceAbort() around model
// calls, searches and page reads (Android requestUrl can't be cancelled), pi-schema obj/str for the parameters,
// and citations written as \[n\] so Obsidian's editor does not read them as links.
//
// Every finished step is kept with `api.memo`, and the tool is replay-safe, so a run that the app stops resumes on the next
// open and skips the steps it already did.
import { defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";

import { clampThinkingLevel, type AssistantMessage, type Model, type Api, type Usage} from "@earendil-works/pi-ai";

export type SearchResult = { title: string; url: string; snippet: string };
export type ReadPage = { url: string; title: string; content: string };
type Search = (query: string, count: number, signal: AbortSignal | undefined) => Promise<{ provider: string; results: SearchResult[] }>;
type Read = (url: string, signal: AbortSignal | undefined) => Promise<ReadPage>;
/** Whether a note exists at this vault path, case-insensitive where the file system is. */
type Exists = (path: string) => Promise<boolean>;

/**
 * The limits every run uses: search queries per round, rounds, pages read, and minutes of searching and reading. They
 * are not parameters, because models asked for the most every time; they bound the cost to about 20 model calls.
 */
export const CAPS = { breadth: 3, depth: 2, sources: 24, minutes: 5 };
const PAGES_PER_QUERY = 3;
const RESULTS_PER_QUERY = 6;
const PAGE_CHARS = 12_000;
const PARALLEL_QUERIES = 3;
export const FOLDER = "Research";
const SKIPPED_TIME = "stopped at the time limit";
const SKIPPED_PAGES = "stopped at the page limit";

type Source = { url: string; title: string };
type Finding = { text: string; urls: string[] };
/** One search query's work, as kept in a memo. Children are its follow-up queries, one level deeper. */
type Branch = { query: string; goal: string; sources: Source[]; findings: Finding[]; followUps: string[]; error?: string; usage?: Usage; cut?: boolean };
type Planned = { title?: string; queries: { query: string; goal: string }[]; usage?: Usage };
type Caps = typeof CAPS;

/** What the chat's Deep Research card shows. Written with `api.details`, so it is live while the tool runs. */
export type Progress = {
	topic: string;
	title?: string;
	phase: "planning" | "researching" | "writing" | "saving" | "done";
	step: string;
	queriesDone: number;
	queriesPlanned: number;
	sourcesRead: number;
	caps: Caps;
	startedAt: number;
	finishedAt?: number;
	note?: string;
	cited?: number;
	stoppedEarly?: string;
};

const text = (value: string) => [{ type: "text" as const, text: value }];
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Ends as soon as `signal` fires, even when `work` cannot be cancelled (Android's `requestUrl` has no abort). The
 * request keeps running in the background and its answer is dropped.
 */
function raceAbort<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
	if (!signal) return work;
	work.catch(() => {});
	if (signal.aborted) return Promise.reject(signal.reason);
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
		work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
	});
}

function addUsage(total: Usage, more: Usage | undefined) {
	if (!more) return;
	total.input += more.input;
	total.output += more.output;
	total.cacheRead += more.cacheRead;
	total.cacheWrite += more.cacheWrite;
	total.totalTokens += more.totalTokens;
	total.cost.input += more.cost.input;
	total.cost.output += more.cost.output;
	total.cost.cacheRead += more.cost.cacheRead;
	total.cost.cacheWrite += more.cost.cacheWrite;
	total.cost.total += more.cost.total;
}

function emptyUsage(): Usage {
	return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

/** The first JSON object in a model's reply, which may wrap it in a code fence or a sentence. */
export function parseJSON<T>(reply: string): T {
	const start = reply.indexOf("{");
	const end = reply.lastIndexOf("}");
	if (start < 0 || end <= start) throw new Error("The model did not answer with JSON.");
	return JSON.parse(reply.slice(start, end + 1)) as T;
}

/** A note title as a file name: no path or line characters, at most 80 characters. */
export function fileName(title: string): string {
	const name = title.replace(/[\/\\:\n\r\t#^[\]|*?"<>]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, 80).trim();
	return name || "Research";
}

/**
 * Sources get numbers in the order the research tree read them, so a rerun numbers them the same way. A finding's
 * citations become those numbers, and the report's citations of numbers that do not exist are dropped.
 */
export function numberSources(branches: Branch[]): { sources: Source[]; findings: string[] } {
	const sources: Source[] = [];
	const index = new Map<string, number>();
	for (const branch of branches) for (const source of branch.sources) {
		if (!index.has(source.url)) {
			sources.push(source);
			index.set(source.url, sources.length);
		}
	}
	const findings = branches.flatMap((branch) => branch.findings.map((finding) => {
		const numbers = [...new Set(finding.urls.map((url) => index.get(url)).filter((n): n is number => n !== undefined))];
		return `${finding.text}${numbers.length ? ` ${numbers.map((n) => `[${n}]`).join("")}` : ""}`;
	}));
	return { sources, findings };
}

/**
 * The report the model wrote, cleaned up, under a line saying how it was made, with the Sources list. Obsidian shows the
 * file name as the note's title, so the note has no title heading.
 */
export function renderNote(options: { topic: string; report: string; sources: Source[]; date: string; model: string; caps: Caps; stoppedEarly?: string }): { content: string; cited: number } {
	const { topic, sources, date, model, caps } = options;
	let body = options.report.trim()
		// The file name is the title, and the note gets its own Sources list.
		.replace(/^#\s+.*\n+/, "")
		.replace(/\n#{1,3}\s*(Sources|References|Bibliography|Works cited)\s*\n[\s\S]*$/i, "")
		.trim();
	const cited = new Set<number>();
	body = body.replace(/\[(\d{1,3})\](?!\()/g, (match, digits: string) => {
		const n = Number(digits);
		if (n < 1 || n > sources.length) return "";
		cited.add(n);
		// Escaped, because Obsidian's live preview treats a bare [n] as a link: the first one on a line looks like a link and the others do not.
		return `\\[${n}\\]`;
	});
	const about = [`Deep research · ${date} · ${sources.length} source${sources.length === 1 ? "" : "s"} · ${model}`,
		`Limits: ${caps.breadth} queries per round, ${caps.depth} round${caps.depth === 1 ? "" : "s"}, ${caps.sources} pages, ${caps.minutes} minutes${options.stoppedEarly ? ` · ${options.stoppedEarly}` : ""}`,
		`Asked: ${topic.replace(/\s+/g, " ").trim()}`];
	const list = sources.map((source, i) => `${i + 1}. [${source.title.replace(/[\[\]]/g, "").trim() || source.url}](${source.url})`);
	const content = `${about.map((line) => `> ${line}`).join("  \n")}\n\n${body}\n\n## Sources\n\n${list.join("\n")}\n`;
	return { content, cited: cited.size };
}

const RESEARCHER = (today: string) => `You are an expert researcher. Today is ${today}. Assume the user is right about events after your training data. Be accurate, specific and information dense: keep names, numbers and dates. Flag speculation as speculation.`;

const PLAN = (topic: string, count: number, findings: string[]) => `Plan web research for this request. Return at most ${count} search queries, fewer if the request is narrow. Make each query different from the others. For each query, write its research goal: what it should find and how to go deeper once it does.${findings.length ? `\n\nWhat earlier research already found, to make the queries more specific:\n${findings.join("\n")}` : ""}

<request>${topic}</request>

Answer with only this JSON: {"title": "a short note title for the report, 3 to 8 words, in the request's language", "queries": [{"query": "...", "goal": "..."}]}`;

const EXTRACT = (query: string, pages: ReadPage[], followUps: number) => `These pages came from a web search for <query>${query}</query>. Write at most 4 findings from them. Make each finding one or two dense sentences with the names, numbers and dates it rests on, and list the numbers of the pages it comes from. Leave out anything the pages do not say. Then write at most ${followUps} follow-up questions that would take the research further.

${pages.map((page, i) => `<page number="${i + 1}" title="${page.title.replace(/"/g, "'")}">\n${page.content.slice(0, PAGE_CHARS)}\n</page>`).join("\n")}

Answer with only this JSON: {"findings": [{"text": "...", "pages": [1]}], "followUps": ["..."]}`;

const REPORT = (topic: string, findings: string[], sources: Source[]) => `Write a research report for this request from the findings below. Use Markdown: start with "## Summary" (one paragraph that answers the request), then sections with ## headings, and end with "## Open questions" if anything stayed unclear. Aim for 600 to 1500 words. After every claim, cite the numbered sources it comes from, like [2] or [2][5], using only the numbers on the findings. Use only the findings; do not add facts. Do not write a title or a sources list. Write in the request's language.

<request>${topic}</request>

<sources>
${sources.map((source, i) => `[${i + 1}] ${source.title} — ${source.url}`).join("\n")}
</sources>

<findings>
${findings.join("\n")}
</findings>`;

export function createDeepResearchTool(search: Search, read: Read, exists: Exists | undefined) {
	return defineTool({
		name: "deep_research",
		description: `Research a topic on the web in depth and save a cited report as a new note in ${FOLDER}/. It plans search queries, reads up to ${CAPS.sources} pages in about ${CAPS.minutes} minutes, follows up on what it finds, and writes a report with numbered citations and a Sources list. Use it when the user asks to research something, asks for deep research, starts a message with "Deep research:", or wants a thorough cited report; not for a quick fact (use web_search for that). Ask 1 to 3 clarifying questions first only when the topic is too vague to research well.`,
		parameters: obj({
			topic: str({ description: "What to research, with the user's answers to any clarifying questions, the scope, and what the report is for" }),
		}),
		replay: "safe",
		async execute(args, api, context) {
			const signal = context.abortSignal;
			const topic = args.topic.trim();
			if (!topic) return { output: text("Give a topic to research."), isError: true };
			const caps = CAPS;
			const agent = await api.agent(context);
			const ref = agent.model;
			const model = ref ? api.models.getModel(ref.provider, ref.modelId) : undefined;
			if (!model) return { output: text("Choose a model for this chat before researching."), isError: true };

			// The start time is kept, so the time limit counts from the first start, not from a resume.
			const startedAt = await api.memo("started", Date.now(), context);
			const deadline = startedAt + caps.minutes * 60_000;
			const usage = emptyUsage();
			const progress: Progress = { topic, phase: "planning", step: "Planning the research", queriesDone: 0, queriesPlanned: 0, sourcesRead: 0, caps, startedAt };
			const report = async (change: Partial<Progress>) => {
				Object.assign(progress, change);
				await api.details(progress, context);
				if (change.step) api.output(`${change.step}\n`);
			};
			await report({});

			const today = new Date(startedAt).toISOString().slice(0, 10);
			const ask = async (prompt: string, level: "low" | "agent") => {
				const reasoning = level === "agent" ? agent.thinkingLevel : clampThinkingLevel(model as Model<Api>, "low");
				const reply: AssistantMessage = await raceAbort(api.models.completeSimple(model, {
					systemPrompt: RESEARCHER(today),
					messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
				}, { signal, reasoning: reasoning === "off" ? undefined : reasoning }), signal);
				if (reply.stopReason === "error" || reply.stopReason === "aborted") throw new Error(reply.errorMessage ?? "The model stopped.");
				return { text: reply.content.map((block) => (block.type === "text" ? block.text : "")).join(""), usage: reply.usage };
			};
			/** A step's result from its memo, or run it and keep the result. */
			const step = async <T extends object>(name: string, run: () => Promise<T>): Promise<T> => {
				const kept: unknown = await api.memo(name, context);
				if (kept !== undefined) return kept as T;
				const result: unknown = await api.memo(name, JSON.parse(JSON.stringify(await run())), context);
				return result as T;
			};

			const visited = new Set<string>();
			let reading = 0;
			// Which limit stops new searches, if one does. The report says when one did.
			const limitReached = () => (Date.now() > deadline ? SKIPPED_TIME : reading >= caps.sources ? SKIPPED_PAGES : undefined);
			let stopped: string | undefined;
			// At most PARALLEL_QUERIES queries search and read at once, across every level.
			let running = 0;
			const waiting: (() => void)[] = [];
			const slot = async () => {
				while (running >= PARALLEL_QUERIES) await new Promise<void>((resume) => waiting.push(resume));
				running++;
			};
			const release = () => { running--; waiting.shift()?.(); };

			const plan = async (path: string, request: string, count: number, known: string[]) => step<Planned>(`plan:${path}`, async () => {
				const reply = await ask(PLAN(request, count, known), "low");
				const parsed = parseJSON<Planned>(reply.text);
				const queries = (parsed.queries ?? []).filter((q) => q?.query?.trim()).slice(0, count)
					.map((q) => ({ query: q.query.trim(), goal: (q.goal ?? "").trim() }));
				if (queries.length === 0) throw new Error("The model planned no search queries.");
				return { title: parsed.title?.trim(), queries, usage: reply.usage };
			});

			const research = async (path: string, query: { query: string; goal: string }, depth: number, breadth: number): Promise<Branch[]> => {
				const followUpCount = Math.ceil(breadth / 2);
				await slot();
				let branch: Branch;
				try {
					branch = await step<Branch>(`query:${path}`, async () => {
						signal?.throwIfAborted();
						const limit = limitReached();
						if (limit) return { ...query, sources: [], findings: [], followUps: [], error: limit };
						await report({ phase: "researching", step: `Searching: ${query.query}` });
						let found: SearchResult[];
						try {
							found = (await raceAbort(search(query.query, RESULTS_PER_QUERY, signal), signal)).results;
						} catch (error) {
							if (signal?.aborted) throw error;
							return { ...query, sources: [], findings: [], followUps: [], error: message(error) };
						}
						const fresh = found.filter((result) => !visited.has(result.url));
						const room = caps.sources - reading;
						if (room <= 0) return { ...query, sources: [], findings: [], followUps: [], error: SKIPPED_PAGES };
						const picked = fresh.slice(0, Math.min(PAGES_PER_QUERY, room));
						// The page limit, not the search, kept this query from reading more.
						const cut = room < PAGES_PER_QUERY && fresh.length > picked.length;
						for (const result of picked) visited.add(result.url);
						reading += picked.length;
						await report({ step: `Reading ${picked.length} page${picked.length === 1 ? "" : "s"} for: ${query.query}` });
						const pages = (await Promise.all(picked.map((result) => raceAbort(read(result.url, signal), signal).then(
							(page) => ({ ...page, url: result.url, title: page.title || result.title }),
							() => null)))).filter((page): page is ReadPage => page !== null && page.content.trim().length > 200);
					// A stopped read is not an unreadable page: do not keep it as a finished step.
					signal?.throwIfAborted();
						reading -= picked.length - pages.length;
						if (pages.length === 0) return { ...query, sources: [], findings: [], followUps: [], error: "no readable pages" };
						const reply = await ask(EXTRACT(query.query, pages, followUpCount), "low");
						const parsed = parseJSON<{ findings?: { text?: string; pages?: number[] }[]; followUps?: string[] }>(reply.text);
						const findings = (parsed.findings ?? []).filter((f) => f?.text?.trim()).slice(0, 4).map((f) => ({
							text: f.text!.trim(),
							urls: (f.pages ?? []).map((n) => pages[n - 1]?.url).filter((url): url is string => !!url),
						}));
						return {
							...query,
							sources: pages.map((page) => ({ url: page.url, title: page.title.trim() || page.url })),
							findings,
							followUps: (parsed.followUps ?? []).filter((q) => typeof q === "string" && q.trim()).slice(0, followUpCount),
							usage: reply.usage,
							...(cut ? { cut } : {}),
						};
					});
				} finally {
					release();
				}
				// A kept branch from before a restart still counts its pages.
				for (const source of branch.sources) if (!visited.has(source.url)) { visited.add(source.url); reading++; }
				addUsage(usage, branch.usage);
				progress.queriesDone++;
				await report({ sourcesRead: Math.min(reading, caps.sources) });
				if (branch.error === SKIPPED_TIME || branch.error === SKIPPED_PAGES) stopped ??= branch.error;
				if (branch.cut) stopped ??= SKIPPED_PAGES;
				if (depth <= 1 || branch.followUps.length === 0 || branch.error) return [branch];
				const limit = limitReached();
				if (limit) {
					stopped ??= limit;
					return [branch];
				}
				const next = await plan(path, `Earlier research goal: ${branch.goal}\nFollow-up questions:\n${branch.followUps.join("\n")}`,
					followUpCount, branch.findings.map((f) => f.text)).catch((error) => {
					if (signal?.aborted) throw error;
					return { queries: [] } as Planned;
				});
				addUsage(usage, next.usage);
				progress.queriesPlanned += next.queries.length;
				const children = await Promise.all(next.queries.map((q, i) => research(`${path}.${i}`, q, depth - 1, followUpCount)));
				return [branch, ...children.flat()];
			};

			try {
				const root = await plan("", topic, caps.breadth, []);
				addUsage(usage, root.usage);
				const title = root.title || (topic.split("\n")[0] ?? "").slice(0, 80);
				await report({ title, queriesPlanned: root.queries.length, phase: "researching", step: `Planned ${root.queries.length} searches` });
				const branches = (await Promise.all(root.queries.map((q, i) => research(String(i), q, caps.depth, caps.breadth)))).flat();
				const { sources, findings } = numberSources(branches);
				const skipped = stopped;
				if (findings.length === 0) {
					const why = branches.map((b) => b.error).find((e) => e && e !== SKIPPED_PAGES);
					return { output: text(`The research found nothing to report.${why ? ` ${why}.` : ""} Try a more specific topic or try again later.`), isError: true, usage };
				}

				await report({ phase: "writing", step: `Writing the report from ${sources.length} sources`, sourcesRead: sources.length, stoppedEarly: skipped });
				const written = await step<{ text: string; usage?: Usage }>("report", () => ask(REPORT(topic, findings, sources), "agent"));
				addUsage(usage, written.usage);
				const date = new Date(startedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
				const note = renderNote({ topic, report: written.text, sources, date, model: model.name ?? model.id, caps, stoppedEarly: skipped });

				// A stopped run saves nothing.
				signal?.throwIfAborted();
				await report({ phase: "saving", step: "Saving the note" });
				// Without a way to tell which names are taken, and write replaces a file, save nothing rather than risk
				// replacing a note. The same when the check itself fails.
				const unsafe = (why: string) => ({ output: text(`The report is written, but ${why}\n\n${note.content}`), isError: true, usage });
				if (!exists) return unsafe("this chat has no workspace to save it in.");
				let path: { path: string };
				try {
					path = await step<{ path: string }>("path", async () => {
						for (let n = 1; ; n++) {
							const candidate = `${FOLDER}/${fileName(title)}${n === 1 ? "" : ` ${n}`}.md`;
							if (!(await exists(candidate))) return { path: candidate };
						}
					});
				} catch (error) {
					if (signal?.aborted) throw error;
					return unsafe(`the chat could not check which note names are free (${message(error)}), so nothing was saved.`);
				}
				// The chat's own write tool saves the note, the same way it writes every other note.
				const saved = await api.executeTool("write", { path: path.path, content: note.content }, context, { key: "save" });
				if (saved.isError) {
					const why = typeof saved.structuredOutput === "string" ? saved.structuredOutput : saved.diagnostics.map((d) => d.message).join(" ");
					return { output: text(`The report is written but could not be saved to ${path.path}. ${why}\n\n${note.content}`), isError: true, usage };
				}
				await report({ phase: "done", step: `Saved ${path.path}`, note: path.path, cited: note.cited, finishedAt: Date.now() });
				const summary = written.text.match(/##\s*Summary\s*\n+([\s\S]*?)(?=\n#{1,3}\s|$)/i)?.[1]?.trim() ?? "";
				return {
					output: text(`Saved the report to ${path.path}: "${title}", ${sources.length} sources, ${note.cited} cited.${skipped ? ` The research ${skipped}.` : ""}\n\nSummary:\n${summary}\n\nTell the user in 2 to 4 sentences what the report found and link the note as [[${path.path.replace(/\.md$/, "")}]]. Do not repeat the report.`),
					details: progress,
					usage,
				};
			} catch (error) {
				if (signal?.aborted) throw error;
				return { output: text(`Deep research failed. ${message(error)}`), isError: true, usage };
			}
		},
	});
}
