// The task's own section on how it is judged, as the claims Done when must cover (ticket #340, the
// operator, 2026-11-26). The night wxd-1 (2026-11-21/22) said done at 47/415 of the hidden acceptance:
// the task's "How it will be judged" named the rules on many random games, what SERVER.md and BOTS.md
// require, the restart, and the bots against reference bots, and Done when checked only the restart —
// nothing on the rules or the bots' strength, the API by its form alone. The harness cuts the section
// into parts J1…Jn before the plan step, the prompt asks for an item marked `judged: Jn` on each, and
// plan-lint holds every part to a check that runs the work from outside: over many runs when the part
// speaks of many games or inputs, of strength or of play against others. The commands stay the
// model's: they need what the work will be (binaries, ports, report fields).

import { unfailable } from "./done-when.ts";
import { exercisesBehavior, pipeVerdict } from "./plan-lint.ts";

/** A heading of the section on how the work is judged. */
const JUDGED_HEADING =
	/^#{1,6}\s*(how (it|this|the work|your work|the result) (will be|is) (judged|checked|evaluated|tested|graded)|acceptance( criteria| tests?)?|evaluation|judging|grading|приёмка|критерии приёмки|как (будет )?провер\w+)\s*:?\s*$/i;
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const MAX_PARTS = 8;
const MAX_PART = 200;

/** The lines of the judging section, without its heading; [] when the task has none. */
function judgedSection(task: string): string[] {
	const lines = task.split("\n").map((l) => l.replace(/\r$/, ""));
	const start = lines.findIndex((l) => JUDGED_HEADING.test(l.trim()));
	if (start < 0) return [];
	const rest = lines.slice(start + 1);
	const end = rest.findIndex((l) => /^#{1,6}\s/.test(l.trim()));
	return end < 0 ? rest : rest.slice(0, end);
}

/** Split at the commas outside parentheses, dropping a leading "and"/"or". */
function topLevelList(text: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let cur = "";
	for (const ch of text) {
		if (ch === "(" || ch === "[") depth += 1;
		else if ((ch === ")" || ch === "]") && depth > 0) depth -= 1;
		if (ch === "," && depth === 0) {
			out.push(cur);
			cur = "";
		} else cur += ch;
	}
	out.push(cur);
	return out.map((s) => s.trim().replace(/^(and|or)\s+/i, "").trim()).filter(Boolean);
}

/** The sentence's end after `from`: a full stop outside parentheses before a capital, or the text's end. */
function sentenceEnd(text: string, from: number): number {
	let depth = 0;
	for (let k = from; k < text.length; k++) {
		const ch = text[k];
		if (ch === "(" || ch === "[") depth += 1;
		else if ((ch === ")" || ch === "]") && depth > 0) depth -= 1;
		else if (ch === "." && depth === 0 && (k + 1 === text.length || /^\s+[A-ZА-Я]/.test(text.slice(k + 1, k + 3)))) return k;
	}
	return text.length;
}

const clip = (s: string) => (s.length > MAX_PART ? `${s.slice(0, MAX_PART - 1)}…` : s);

/**
 * The parts of the task's judging section: its bullets, one part each; else the list after a colon in
 * its first paragraph, split at the top-level commas; else that paragraph whole. [] without a section.
 */
export function judgedItems(task: string): string[] {
	const section = judgedSection(task);
	const bullets: string[] = [];
	for (const l of section) {
		const b = BULLET.exec(l);
		if (b) bullets.push(b[1].trim());
		else if (bullets.length && /^\s+\S/.test(l)) bullets[bullets.length - 1] += ` ${l.trim()}`;
	}
	if (bullets.length) return bullets.slice(0, MAX_PARTS).map(clip);
	const paragraph: string[] = [];
	for (const l of section) {
		if (l.trim()) paragraph.push(l.trim());
		else if (paragraph.length) break;
	}
	const text = paragraph.join(" ");
	if (!text) return [];
	for (let colon = text.indexOf(":"); colon >= 0; colon = text.indexOf(":", colon + 1)) {
		const list = topLevelList(text.slice(colon + 1, sentenceEnd(text, colon + 1)));
		if (list.length >= 2) return list.slice(0, MAX_PARTS).map(clip);
	}
	return [clip(text)];
}

/** The plan prompt's note on the judged parts; "" when there are none. */
export function judgedNote(parts: string[]): string {
	if (!parts.length) return "";
	return `The task says how it will be judged; the harness numbered the parts of that section:
${parts.map((p, k) => `J${k + 1} ${p}`).join("\n")}
DONE WHEN needs for every part at least one item that checks it from outside — running the programs, not reading the code — marked with the part in its claim: \`- <claim> — judged: J1 — check: \`<command>\`\` (one item may name several: \`judged: J1, J3\`). A part about many games or inputs, about strength, or about play against other programs gets a command over many runs: a loop, a script of your own that generates the inputs, or the program's own count of 100 or more.`;
}

/** A part whose check must go over many runs. */
const MANY = /\b(many|random|randomly|strength|stronger|win|wins|winning|against|hundreds?|thousands?)\b/i;
/** A part about the work's own tests: a test run checks it. */
const OWN_TESTS = /\btests?\b/i;
/** A script of the work's own run as a check: `bash tests/x.sh`, `./x.sh`, `tests/x.py`. */
const OWN_SCRIPT = /(^|[;&|(]\s*)(?:(?:bash|sh)\s+)?(?:\.\.?\/)?[\w-]+(?:\/[\w.-]+)*\.(sh|py|mjs|js)\b/;
/**
 * The work's own program run on arguments: `./rally check-map m.json`, also in a loop (`do ./rally …`).
 * #1207: the rally run's J1 and J2 checks were this, piped into an assert, and were taken for not running
 * the program — the lint's retry then lost the whole plan.
 */
const OWN_PROGRAM = /(^|[;&|(]\s*|\b(?:do|then|else)\s+)\.\/[\w.-]+\s+[^\s;&|]/;
/** A count of runs given to a program: `--games 200`, `-n 500`. */
const COUNT = /(?:^|\s)--?(?:games|runs|rounds|iterations|count|seeds|cases|n)[ =](\d+)\b/g;

const LOOP = /\bfor\b[^;]*\bin\b[^;]*(range\(\s*\d{2,}|seq\s+\d+\s+\d{2,}|\{\d+\.\.\d{2,}\})/;
const GENERATOR = /\b(randint|randrange|shuf|itertools|hypothesis|proptest|quickcheck)\b/;
const MANY_SCRIPT = /[\w/-]*(prop|fuzz|random|stress|brute|exhaust|many|league|tournament)[\w-]*\.(py|js|mjs|ts|sh)\b/i;

/** The command runs the work many times. A count given decides; `greedy:random` is a bot's name, not a generator. */
function overMany(cmd: string): boolean {
	const counts = [...cmd.matchAll(COUNT)].map((m) => Number(m[1]));
	if (counts.length) return counts.some((n) => n >= 100);
	return LOOP.test(cmd) || GENERATOR.test(cmd) || MANY_SCRIPT.test(cmd);
}

/** Whether a command can stand for a part at all: it runs and can fail. */
const sound = (cmd: string) => !unfailable(cmd) && !pipeVerdict(cmd).some((p) => p.severity === "error");

/** The parts (1-based) a claim marks: `judged: J1, J3`, `(J2)`. */
export function markedParts(claim: string): number[] {
	return [...claim.matchAll(/\bJ(\d+)\b/g)].map((m) => Number(m[1]));
}

/** What is wrong with the coverage of the judged parts by the Done when items. */
export function judgedCoverage(parts: string[], items: { claim: string; cmd?: string; line: number }[]): { part: number; line: number; message: string }[] {
	const out: { part: number; line: number; message: string }[] = [];
	const firstLine = items[0]?.line ?? 1;
	parts.forEach((text, k) => {
		const n = k + 1;
		const mine = items.filter((i) => i.cmd && markedParts(i.claim).includes(n));
		const quote = `J${n} ("${text.slice(0, 90)}")`;
		if (!mine.length) {
			out.push({
				part: n,
				line: firstLine,
				message: `${quote} of the task's judging has no Done when item marked \`judged: J${n}\`: the work is judged on it, so a check of it must be in the plan — add \`- <claim> — judged: J${n} — check: \`<command>\`\` that runs the programs from outside`,
			});
			return;
		}
		const ok = mine.filter((i) => sound(i.cmd as string));
		const runs = (cmd: string) => exercisesBehavior(cmd) || OWN_SCRIPT.test(cmd) || OWN_PROGRAM.test(cmd);
		const outside = OWN_TESTS.test(text) ? ok : ok.filter((i) => runs(i.cmd as string));
		if (!outside.length) {
			out.push({
				part: n,
				line: mine[0].line,
				message: `${quote} is judged from outside, by what the programs do, and its judged items do not run them on inputs (a tool that checks the form, a build, a test suite the work writes itself, or a check that cannot fail): add a check that runs the programs, or a script of your own that does, and fails when they do wrong`,
			});
			return;
		}
		if (MANY.test(text) && !outside.some((i) => overMany(i.cmd as string))) {
			out.push({
				part: n,
				line: outside[0].line,
				message: `${quote} speaks of many games or inputs, of strength or of play against others, and its judged checks run only a few: a handful of runs passes work that is wrong or weak on most. Check it over many runs — a loop or a script of your own that generates them, or the program's own count of 100 or more — and fail on a share or a result below what the task asks`,
			});
		}
	});
	return out;
}
