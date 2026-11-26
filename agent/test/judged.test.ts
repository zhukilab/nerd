// Ticket #340 (2026-11-26): the task's own section on how it is judged becomes the claims Done when must
// cover. The night wxd-1 said done at 47/415: its Done when had no check of the rules on random games nor
// of the bots' strength, the two parts of "How it will be judged" the hidden acceptance is mostly made of.
import assert from "node:assert/strict";
import { test } from "node:test";
import { judgedCoverage, judgedItems, judgedNote } from "../src/judged.ts";
import { lintPlan } from "../src/plan-lint.ts";
import { planStepPrompt } from "../src/plan-step.ts";

// The task of the night wxd-1, the parts around the section as they were.
const WXD = `# Wu Xing Dao: a game server and its bots, in Rust

Build **Wu Xing Dao**, a turn-based game.

## What to deliver

A Cargo workspace at the root of this directory. \`cargo test\` passes.

## How it will be judged

Your server and bots are run and tested from outside, through the API and the command lines, against the
specification: the rules on many random games, what SERVER.md and BOTS.md require, the restart, and how
your bots play against reference bots (BOTS.md §4 gives their strength). Nothing of your code is read by the checks, only its behaviour.

This is a large task. Plan it before you write code.


## Answer sheet

- The rule book to ship and test with is \`rules/recipes.json\`.`;

test("judgedItems: the list of the section's first sentence with one, split at its top-level commas", () => {
	assert.deepEqual(judgedItems(WXD), [
		"the rules on many random games",
		"what SERVER.md and BOTS.md require",
		"the restart",
		"how your bots play against reference bots (BOTS.md §4 gives their strength)",
	]);
});

test("judgedItems: a bullet list is one part per bullet; prose without a list is one part; no section, none", () => {
	assert.deepEqual(judgedItems("# T\n\n## Acceptance\n\n- parses every date of RFC 3339\n- refuses the rest\n  with exit 2\n\n## Notes\n- x"), [
		"parses every date of RFC 3339",
		"refuses the rest with exit 2",
	]);
	assert.deepEqual(judgedItems("## How it will be judged\nThe output is compared with a reference on hidden inputs.\n"), [
		"The output is compared with a reference on hidden inputs.",
	]);
	assert.deepEqual(judgedItems("# Task\n\nWrite slugify(s).\n\n## Examples\n- a"), []);
});

test("judgedNote: the parts numbered J1…Jn, and how an item marks the part it checks", () => {
	const note = judgedNote(judgedItems(WXD));
	assert.match(note, /J1 the rules on many random games/);
	assert.match(note, /J4 how your bots play/);
	assert.match(note, /judged: J1 — check:/);
	assert.equal(judgedNote([]), "");
	assert.match(planStepPrompt(true, true, "", undefined, judgedItems(WXD)), /J3 the restart/);
	assert.doesNotMatch(planStepPrompt(true, true, "", undefined, []), /judged:/);
});

const quoted = (task: string) =>
	task
		.split("\n")
		.map((l) => `> ${l}`.trimEnd())
		.join("\n");
const plan = (done: string) => `# Plan\n\n## Task\n\n${quoted(WXD)}\n\n## Steps\n1. build it — check: \`cargo build\`\n\n## Done when\n${done}\n`;
const judgedErrors = (text: string) =>
	lintPlan(text, { checks: true, rust: true })
		.filter((f) => f.severity === "error" && /\bJ\d\b/.test(f.message) && /judged/.test(f.message))
		.map((f) => f.message.match(/\bJ\d\b/)?.[0]);

// The wxd-1 Done when as the model would have marked it: the checks it had, nothing on J1, J2 only the form.
const WXD1 = [
	"- **Two binaries build:** — check: `cargo build --release && [ -f target/release/wxd-server ] && [ -f target/release/wxd-botd ]`",
	"- **`cargo test` passes:** — check: `cargo test`",
	"- **The API has the form of openapi.yaml** — judged: J2 — check: `tools/contract-check http://127.0.0.1:7878 --quiet`",
	"- **Restart preserves a running game** — judged: J3 — check: `target/release/wxd-server --data d & sleep 1; curl -s -X POST http://127.0.0.1:7878/games -d '{}' | grep -q code`",
	"- **Bots complete a duel run** — judged: J4 — check: `target/release/wxd-botd run --server http://127.0.0.1:7878 --mode duel --pairs greedy:random --games 5 --out r.json && jq -e '.games == 5' r.json`",
].join("\n");

test("plan-lint: the wxd-1 Done when leaves J1, J2 and J4 of the task's judging uncovered (#340)", () => {
	assert.deepEqual(judgedErrors(plan(WXD1)), ["J1", "J2", "J4"]);
});

test("plan-lint: every judged part covered from outside, over many runs where it says so — no judged error", () => {
	const good = [
		"- **Rules hold on random games** — judged: J1 — check: `python3 tests/random_games.py --games 300`",
		"- **Lobby, timers and errors as SERVER.md says** — judged: J2 — check: `bash tests/api_scenarios.sh`",
		"- **Restart preserves a game** — judged: J3 — check: `bash tests/restart.sh`",
		"- **greedy beats random as BOTS.md §4 says** — judged: J4 — check: `target/release/wxd-botd run --server http://127.0.0.1:7878 --mode duel --pairs greedy:random --games 200 --out r.json && jq -e '.pairs[0].x_share >= 0.8' r.json`",
	].join("\n");
	assert.deepEqual(judgedErrors(plan(good)), []);
});

test("plan-lint: an unmarked Done when names every part; a part checked only by a check that cannot fail is not covered", () => {
	assert.deepEqual(judgedErrors(plan("- it works — check: `cargo test`")), ["J1", "J2", "J3", "J4"]);
	const swallowed = "- restart — judged: J3 — check: `bash tests/restart.sh || true`";
	assert.ok(judgedErrors(plan(swallowed)).includes("J3"));
});

// #1207: the rally run's J1 and J2 checks, verbatim; both run ./rally on inputs, and both were refused.
test("judgedCoverage: the work's own ./program on arguments runs the program, also in a loop", () => {
	const parts = ["the verdicts on hand-made races at the edges of the rules", "the verdicts on bad maps of every reason"];
	const items = [
		{
			claim: "`./rally check-map examples/ring.json` — judged: J1",
			cmd: "./rally check-map examples/ring.json | python3 -c \"import json,sys; d=json.loads(sys.stdin.read()); assert d['valid'], d\"", // whole-read: a fixture string, the agent's check
			line: 1,
		},
		{
			claim: "Multiple invalid maps of each reason (format, start, unreachable) — judged: J2",
			cmd: "for i in {0..9}; do printf '{\"size\":[2,2],\"walls\":[],\"start\":[[0,0]],\"finish\":[[0,1],[1,1]]}' > /tmp/t$i.json; ./rally check-map /tmp/t$i.json; done | python3 -c \"import json,sys; [json.loads(l) for l in sys.stdin]\"",
			line: 2,
		},
	];
	assert.deepEqual(judgedCoverage(parts, items), []);
	const inLoop = [{ claim: "judged: J1", cmd: "for m in maps/*.json; do ./rally check-map $m || exit 1; done", line: 1 }];
	assert.deepEqual(judgedCoverage(parts.slice(0, 1), inLoop), []);
	// A bare ./program with no input is not a run on an input.
	assert.equal(judgedCoverage(parts.slice(0, 1), [{ claim: "judged: J1", cmd: "./rally", line: 1 }]).length, 1);
});

test("judgedCoverage: a part about the work's own tests is covered by a test run; several parts in one mark", () => {
	const parts = ["the project's tests pass", "the CLI refuses bad dates"];
	const items = [{ claim: "tests and refusals — judged: J1, J2", cmd: "npm test && node cli.js 2024-13-01; test $? -eq 2", line: 9 }];
	assert.deepEqual(judgedCoverage(parts, items), []);
});
