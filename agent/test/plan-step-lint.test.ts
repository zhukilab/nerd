// The plan step with plan-lint (ticket 065 of the process), driven through a
// fake Pi: a plan with an unusable check goes back once; the corrected plan is
// saved; a plan still wrong after the retry is saved with a "Plan lint" section.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hasPlan, noPlanEndNote, PLAN_TOOLS, planStep, planStepOptions } from "../src/plan-step.ts";
import { tempDir } from "./tmp.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

function fakePi() {
	const handlers = new Map<string, Handler>();
	const pi = {
		on: (name: string, h: Handler) => handlers.set(name, h),
		registerCommand: () => {},
		setActiveTools: () => {},
		sendUserMessage: () => {},
	} as unknown as ExtensionAPI;
	return { pi, handlers };
}

function session(cwd: string, env: Record<string, string>) {
	const { pi, handlers } = fakePi();
	const opts = planStepOptions(false, ["read", "write", "bash"], env, PLAN_TOOLS);
	assert.ok(opts);
	planStep(pi, opts);
	const ctx = { cwd, sessionManager: { getBranch: () => [] } };
	handlers.get("before_agent_start")?.({ prompt: "build a semver module" }, ctx);
	const reply = (text: string, stopReason = "stop") =>
		handlers.get("agent_before_settle")?.(
			{ outcome: "completed", context: { contextMessages: [{ role: "assistant", content: text, stopReason }] } },
			ctx,
		) as { entries: { customType: string; content: string }[]; continue: boolean };
	return Object.assign(reply, { request: (payload: object) => handlers.get("before_provider_request")?.({ payload }, ctx) });
}

const BAD = "ASSUMPTIONS\n- none\nQUESTIONS\nnone\nPLAN\n1. write semver.js — check: `npm test`\nDONE WHEN\n- parses — check: `node -e \"import('./semver.js').then(m=>console.log(m.parse('1.2.3')))\"` prints the version\n";
const GOOD = "PLAN\n1. write semver.js — check: `npm test`\nDONE WHEN\n- parses — check: `node -e \"import('./semver.js').then(m=>process.exit(m.parse('1.2.3').major===1?0:1))\"`\n";

function repo(): string {
	const d = tempDir("nerd-plan-lint-test-");
	spawnSync("git", ["init", "-q"], { cwd: d });
	spawnSync("git", ["config", "user.name", "t"], { cwd: d });
	spawnSync("git", ["config", "user.email", "t@t"], { cwd: d });
	return d;
}

test("plan-lint: an unusable check goes back once; the corrected plan is saved", () => {
	const d = repo();
	const reply = session(d, { NERD_RALPH: "1" });
	const first = reply(BAD);
	assert.equal(first.entries[0].customType, "nerd-plan-lint");
	assert.match(first.entries[0].content, /only prints/);
	const second = reply(GOOD);
	assert.equal(second.entries[0].customType, "nerd-plan");
	const saved = readFileSync(join(d, "PLAN.md"), "utf8");
	assert.match(saved, /process\.exit/);
	assert.doesNotMatch(saved, /## Plan lint/);
});

test("plan-lint: still wrong after the retry — saved with the findings, the work goes on", () => {
	const d = repo();
	const reply = session(d, { NERD_RALPH: "1" });
	reply(BAD);
	const second = reply(BAD);
	assert.equal(second.entries[0].customType, "nerd-plan");
	assert.match(readFileSync(join(d, "PLAN.md"), "utf8"), /## Plan lint[\s\S]*only prints/);
});

// Ticket 070: after the call budget the tools are put away and the model went on
// "calling" them as text (4 of 20 plans of the plan-only stand).
const CALL = "<tool_call>\n<function=read>\n<parameter=path>\ntest/slug.test.js\n</parameter>\n</function>\n</tool_call>";

test("tool-call text: a reply that is only a call gets a direct note, at most twice", () => {
	const d = repo();
	const reply = session(d, { NERD_RALPH: "1" });
	const first = reply(CALL);
	assert.equal(first.entries[0].customType, "nerd-plan");
	assert.match(first.entries[0].content, /not run/);
	assert.match(first.entries[0].content, /read/);
	assert.match(reply(CALL).entries[0].content, /not run/);
	const third = reply(CALL);
	// No third tool note: a reply without a plan gets the no-plan note (#1207), not a frozen empty plan.
	assert.match(third.entries[0].content, /no plan in the form asked for/);
});

// #1207: the first run of rally — two replies of only ASSUMPTIONS, the deliberation inside them, both ended
// normally; the plan was frozen without steps or checks.
const ONLY_ASSUMPTIONS =
	"ASSUMPTIONS\n- The geometry is exact.\n- Wait, actually, \"racing\" means the race has not ended?\n- Hmm, let me reconsider the timeout.\n- I think I've been overthinking this.\n";

test("no plan: a reply of only ASSUMPTIONS is asked again, twice; then the step ends with nothing saved", () => {
	const d = repo();
	const reply = session(d, { NERD_RALPH: "1" });
	const first = reply(ONLY_ASSUMPTIONS);
	assert.equal(first.continue, true);
	assert.match(first.entries[0].content, /no plan in the form asked for/);
	assert.match(reply(ONLY_ASSUMPTIONS).entries[0].content, /no plan in the form asked for/);
	const end = reply(ONLY_ASSUMPTIONS);
	assert.notEqual(end.continue, true);
	assert.match(end.entries[0].content, /Still no plan[\s\S]*nothing is saved[\s\S]*run ends here/);
	assert.equal(existsSync(join(d, "PLAN.md")), false);
});

test("no plan after plan-lint's retry: the plan it sent back is saved with its findings, and the work goes on", () => {
	const d = repo();
	const reply = session(d, { NERD_RALPH: "1" });
	assert.equal(reply(BAD).entries[0].customType, "nerd-plan-lint");
	assert.match(reply(ONLY_ASSUMPTIONS).entries[0].content, /no plan in the form asked for/);
	assert.match(reply(ONLY_ASSUMPTIONS).entries[0].content, /no plan in the form asked for/);
	const last = reply(ONLY_ASSUMPTIONS);
	assert.equal(last.continue, true);
	assert.doesNotMatch(last.entries[0].content, /Still no plan/);
	const saved = readFileSync(join(d, "PLAN.md"), "utf8"); // whole-read: the plan, a page
	assert.match(saved, /semver\.js/);
	assert.match(saved, /## Plan lint[\s\S]*only prints/);
	assert.doesNotMatch(saved, /overthinking/);
});

test("no plan: PLAN without DONE WHEN after it is no plan either; the plan after a note is saved", () => {
	const d = repo();
	const reply = session(d, { NERD_RALPH: "1" });
	assert.match(reply("PLAN\n1. write semver.js — check: `npm test`\n").entries[0].content, /no plan in the form asked for/);
	assert.match(reply("DONE WHEN\n- it works — check: `npm test`\nPLAN\n1. write it\n").entries[0].content, /no plan in the form asked for/);
	assert.equal(reply(GOOD).entries[0].customType, "nerd-plan");
	assert.match(readFileSync(join(d, "PLAN.md"), "utf8"), /process\.exit/); // whole-read: the plan, a page
});

test("no plan: the thinking is off for the request after the note", () => {
	const reply = session(repo(), { NERD_RALPH: "1", NERD_THINKING: "medium" });
	reply(ONLY_ASSUMPTIONS);
	assert.equal((reply.request({ model: "m", chat_template_kwargs: {} }) as Record<string, unknown>).enable_thinking, false);
});

test("no plan: with an operator the end note says how to go on", () => {
	assert.match(noPlanEndNote(true), /\/task/);
	assert.doesNotMatch(noPlanEndNote(false), /\/task/);
	assert.equal(hasPlan(GOOD), true);
	assert.equal(hasPlan("**PLAN**\n1. a\n\n## DONE WHEN:\n- b"), true);
	assert.equal(hasPlan(ONLY_ASSUMPTIONS), false);
});

test("tool-call text: a plan with a call after it is saved without the call", () => {
	const d = repo();
	const reply = session(d, { NERD_RALPH: "1" });
	const r = reply(`Now the plan.\n\n${GOOD}\n${CALL}\n`);
	assert.equal(r.entries[0].customType, "nerd-plan");
	const saved = readFileSync(join(d, "PLAN.md"), "utf8");
	assert.match(saved, /process\.exit/);
	assert.doesNotMatch(saved, /tool_call|function=/);
});

// Ticket 071: a plan step whose one reply kept re-drafting the plan for 40 minutes.
test("plan step: max_tokens is capped while planning, not during the work", () => {
	const d = repo();
	const reply = session(d, { NERD_RALPH: "1" });
	assert.deepEqual(reply.request({ max_tokens: 16384, model: "m" }), { max_tokens: 6144, model: "m" });
	assert.deepEqual(reply.request({ max_tokens: 1000 }), { max_tokens: 1000 });
	// OpenAI's own API: the cap goes into the field the request uses, never a max_tokens it refuses.
	assert.deepEqual(reply.request({ max_completion_tokens: 16384 }), { max_completion_tokens: 6144 });
	reply(GOOD);
	assert.equal(reply.request({ max_tokens: 16384 }), undefined);
	const capped = session(repo(), { NERD_PLAN_MAX_TOKENS: "0" });
	assert.equal(capped.request({ max_tokens: 16384 }), undefined);
});

// Ticket 077: the thinking counts into max_tokens; 6144 cut it before the plan. Ticket 089:
// with no cap, replies of 63-91 min and three cut only by the window, so a wide one.
test("plan step: with thinking on the cap is a wide one of its own, unless asked for", () => {
	const thinking = session(repo(), { NERD_RALPH: "1", NERD_THINKING: "medium" });
	assert.deepEqual(thinking.request({ max_tokens: 65536 }), { max_tokens: 24576 });
	const asked = session(repo(), { NERD_THINKING: "medium", NERD_PLAN_MAX_TOKENS: "20000" });
	assert.deepEqual(asked.request({ max_tokens: 65536 }), { max_tokens: 20000 });
	const off = session(repo(), { NERD_THINKING: "off" });
	assert.deepEqual(off.request({ max_tokens: 65536 }), { max_tokens: 6144 });
});

test("plan step: a reply cut at the cap gives its last complete draft", () => {
	const d = repo();
	const reply = session(d, { NERD_RALPH: "1" });
	const draft1 = GOOD.replace("write semver.js", "first draft");
	const draft2 = GOOD.replace("write semver.js", "second draft");
	const r = reply(`${draft1}\nHmm, actually, wait. Let me redo it.\n\n${draft2}\nActually no.\n\nPLAN\n1. third dra`, "length");
	assert.equal(r.entries[0].customType, "nerd-plan");
	const saved = readFileSync(join(d, "PLAN.md"), "utf8");
	assert.match(saved, /second draft/);
	assert.doesNotMatch(saved, /first draft|third dra|Hmm/);
});

test("plan step: a reply with two drafts, not cut, gives its last one (with the assumptions)", () => {
	const d = repo();
	const reply = session(d, { NERD_RALPH: "1" });
	const draft1 = "PLAN\n1. first draft — check: `npm test`\nDONE WHEN\n- it works\n";
	reply(`ASSUMPTIONS\n- ESM\nQUESTIONS\nnone\n${draft1}\nNow with commands:\n\n${GOOD}`);
	const saved = readFileSync(join(d, "PLAN.md"), "utf8");
	assert.match(saved, /process\.exit/);
	assert.doesNotMatch(saved, /first draft/);
	assert.match(saved, /## Assumptions[\s\S]*ESM/);
	assert.equal((saved.match(/## Done when/g) ?? []).length, 1);
});

test("plan step: a reply cut at the cap with no complete draft gets a note, at most twice", () => {
	const reply = session(repo(), { NERD_RALPH: "1" });
	const cut = "PLAN\n1. read the tests — check: `npm test`\nHmm, wait, let me reconsider";
	assert.match(reply(cut, "length").entries[0].content, /re-?draft|final plan/i);
	assert.match(reply(cut, "length").entries[0].content, /re-?draft|final plan/i);
	assert.doesNotMatch(reply(cut, "length").entries[0].content, /length budget/);
});

// Ticket 089 of the process: three cut replies in a row with no text; the third was frozen.
test("plan step: a cut or empty reply with no plan — the next request goes with thinking off", () => {
	const reply = session(repo(), { NERD_RALPH: "1", NERD_THINKING: "medium" });
	assert.equal((reply.request({ model: "m" }) as Record<string, unknown>).enable_thinking, undefined);
	const note = reply("", "length").entries[0].content;
	assert.match(note, /final plan/);
	assert.doesNotMatch(note, /0 tokens/);
	const p = reply.request({ model: "m", chat_template_kwargs: { foo: 1 } }) as Record<string, unknown>;
	assert.deepEqual(p.chat_template_kwargs, { foo: 1, enable_thinking: false });
	assert.equal(p.enable_thinking, false);
	// A cloud provider's request (no local thinking switch in it) gets no fields it would refuse.
	const cloud = reply.request({ model: "m", max_completion_tokens: 100 }) as Record<string, unknown>;
	assert.deepEqual([cloud.chat_template_kwargs, cloud.enable_thinking], [undefined, undefined]);
	const empty = session(repo(), { NERD_RALPH: "1" });
	assert.match(empty("").entries[0].content, /final plan/);
});

test("plan step: the note with no cap names no token count", () => {
	const reply = session(repo(), { NERD_PLAN_MAX_TOKENS: "0" });
	const note = reply("PLAN\n1. hmm", "length").entries[0].content;
	assert.match(note, /length limit/);
	assert.doesNotMatch(note, /\(0 tokens\)/);
});

test("plan step: past the time budget the tools go away with a note and thinking is off", () => {
	const d = repo();
	const { pi, handlers } = fakePi();
	let active: string[] = [];
	(pi as unknown as { setActiveTools: (t: string[]) => void }).setActiveTools = (t) => {
		active = t;
	};
	const opts = planStepOptions(false, ["read", "write"], { NERD_PLAN_MAX_MINUTES: "0.0001" }, PLAN_TOOLS);
	assert.ok(opts);
	planStep(pi, opts);
	const ctx = { cwd: d, sessionManager: { getBranch: () => [] } };
	handlers.get("before_agent_start")?.({ prompt: "t" }, ctx);
	assert.deepEqual(active, PLAN_TOOLS);
	const start = Date.now();
	while (Date.now() - start < 20) {} // past 0.0001 min = 6 ms
	const r = handlers.get("tool_result")?.({ content: [{ type: "text", text: "file" }] }, ctx) as { content: { text: string }[] };
	assert.match(r.content[1].text, /time budget/);
	assert.deepEqual(active, []);
	// As Pi sends it to llama-server (local.ts: always a reasoning model with the chat-template switch).
	const payload = { model: "m", chat_template_kwargs: { enable_thinking: true } };
	const p = handlers.get("before_provider_request")?.({ payload }, ctx) as Record<string, unknown>;
	assert.equal(p.enable_thinking, false);
	assert.equal(handlers.get("tool_result")?.({ content: [] }, ctx), undefined); // noted once
});

test("plan-lint: NERD_PLAN_LINT=0 saves the plan as it is", () => {
	const d = repo();
	const reply = session(d, { NERD_RALPH: "1", NERD_PLAN_LINT: "0" });
	assert.equal(reply(BAD).entries[0].customType, "nerd-plan");
	assert.doesNotMatch(readFileSync(join(d, "PLAN.md"), "utf8"), /## Plan lint/);
});
