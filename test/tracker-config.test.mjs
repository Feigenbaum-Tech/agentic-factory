// The ticket tool in config.json: both examples, every rule of the check, and where a ticket stands.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { WorkspaceError } from "../core/bin/workspace/errors.ts";
import { releasedFor, standsAt } from "../core/bin/workspace/ticket-targets.ts";
import { validateFactoryConfig } from "../core/bin/workspace/factory-config.ts";
import { FILLED, knowledgeGap, validateTracker } from "../core/bin/workspace/tracker-config.ts";

const example = (name) => JSON.parse(readFileSync(new URL(`../examples/config.${name}.json`, import.meta.url), "utf8")).factory.tracker;
const github = example("github");
const jira = example("jira");

/** The message for the example of GitHub, or another one, after this change. */
function refusal(change, from = github) {
  const tracker = structuredClone(from);
  change(tracker);
  let message;
  assert.throws(() => validateTracker(tracker), (error) => {
    message = error.message;
    return error instanceof WorkspaceError;
  }, String(change));
  return message;
}
/** Every pattern matches the message for its change. */
const refuses = (cases, from) => {
  for (const [change, ...patterns] of cases) for (const pattern of patterns) assert.match(refusal(change, from), pattern, String(change));
};

describe("validateTracker", () => {
  test("both examples are valid and come back unchanged", () => {
    for (const tracker of [github, jira]) assert.equal(validateTracker(tracker), tracker);
  });

  test("a config without the fields for the knowledge stays valid, and the gap names what is missing", () => {
    for (const from of [github, jira]) for (const [drop, gap] of [[[], null], [["create"], "calls.create"], [["knowledge"], "knowledge"], [["knowledge", "create"], "knowledge and calls.create"]]) {
      const tracker = structuredClone(from);
      for (const name of drop) delete (name === "create" ? tracker.calls : tracker)[name];
      assert.equal(knowledgeGap(validateTracker(tracker)), gap);
    }
  });

  test("the ticket about the knowledge has a label of its own and nothing else", () => refuses([
    [(t) => { t.knowledge = {}; }, /^factory\.tracker\.knowledge\.label is missing$/],
    [(t) => { t.knowledge.status = "open"; }, /^factory\.tracker\.knowledge has the unknown field status$/],
    [(t) => { t.knowledge.label = "a,b"; }, /knowledge\.label .*comma/],
    [(t) => { t.knowledge.label = "Factory:Ready"; }, /label Factory:Ready .*runs\.released and .*knowledge$/],
    [(t) => { t.knowledge.label = "factory:review"; }, /label factory:review .*runs\.documents_done and .*knowledge$/],
    [(t) => { t.knowledge.label = "step:plan"; }, /label step:plan .*steps\.plan and .*knowledge$/],
  ]));

  test("a call that opens a ticket gets title, label and one text, and no text as an argument", () => refuses([
    [(t) => { t.calls.create.input.title = "Knowledge"; }, /^factory\.tracker\.calls\.create needs the placeholder \{title\}$/],
    [(t) => { delete t.calls.create.input.labels; }, /calls\.create needs the placeholder \{label\}$/],
    [(t) => { t.calls.create.input.body = "New"; }, /calls\.create\.input needs exactly one of .*\{markdown\} and \{plain\}/],
    [(t) => { t.calls.create.input.body = "{markdown} {data}"; }, /calls\.create\.input has the placeholder \{data\}, which only the input of comment can have$/],
    [(t) => { t.calls.create.run.push("{markdown}"); }, /calls\.create\.run has the placeholder \{markdown\}, which only the input of comment or create can have$/],
    [(t) => { t.calls.create.read = "."; }, /calls\.create\.read is only for calls that read/],
  ]));

  test("an unknown field is named with its place", () => refuses([
    [(t) => { t.type = "github"; }, /^factory\.tracker has the unknown field type$/],
    [(t) => { t.runs.reviewed = { label: "x" }; }, /factory\.tracker\.runs has the unknown field reviewed/],
    [(t) => { t.runs.blocked.color = "red"; }, /factory\.tracker\.runs\.blocked has the unknown field color/],
    [(t) => { t.steps.testing = { label: "x" }; }, /factory\.tracker\.steps has the unknown field testing/],
    [(t) => { t.errors.login = "x"; }, /factory\.tracker\.errors has the unknown field login/],
    [(t) => { t.calls.close = { run: ["gh"] }; }, /factory\.tracker\.calls has the unknown field close/],
    [(t) => { t.calls.get.shell = true; }, /factory\.tracker\.calls\.get has the unknown field shell/],
    [(t) => { t.fields = { points: { id: "1", meaning: "size", type: "number" } }; }, /factory\.tracker\.fields\.points has the unknown field type/],
  ]));

  test("every required target and part that is missing is named", () => {
    for (const event of ["released", "started", "blocked"]) {
      assert.equal(refusal((t) => { delete t.runs[event]; }), `factory.tracker.runs.${event} is missing`);
    }
    for (const part of ["values", "runs", "steps", "errors", "calls"]) {
      assert.equal(refusal((t) => { delete t[part]; }), `factory.tracker.${part} is missing`);
    }
    assert.equal(refusal((t) => { delete t.values.account; }), "factory.tracker.values.account is missing");
  });

  test("released and started have one target or one for each kind, every other event has one", () => {
    for (const event of ["released", "started"]) for (const kind of ["documents", "implementation"]) {
      assert.equal(refusal((t) => { delete t.runs[event][kind]; }, jira), `factory.tracker.runs.${event}.${kind} is missing`);
    }
    refuses([[(t) => { t.runs.blocked = { documents: { label: "a" }, implementation: { label: "b" } }; }, /runs\.blocked has the unknown field documents/]]);
  });

  test("a target needs a status or a label that a ticket can have", () => refuses([
    [(t) => { t.runs.merged = {}; }, /runs\.merged needs a status or a label/],
    [(t) => { t.steps.plan = {}; }, /steps\.plan needs a status or a label/],
    [(t) => { t.steps.plan.label = "step,plan"; }, /steps\.plan\.label .*comma/],
    [(t) => { t.runs.released.label = " ready"; }, /runs\.released\.label .*outer spaces/],
    [(t) => { t.runs.merged.status = ""; }, /runs\.merged\.status must be a name/],
  ]));

  test("no other target may look like released or started, also not in capitals or of the other kind", () => {
    refuses([
      [(t) => { t.runs.documents_done.label = "Factory:Ready"; }, /runs\.documents_done /, /runs\.released;/],
      [(t) => { t.runs.started.label = "factory:ready"; }, /runs\.started /, /runs\.released;/],
      [(t) => { t.runs.pr_ready = { status: "open", label: "factory:running" }; }, /runs\.pr_ready /, /runs\.started;/],
      [(t) => { t.runs.blocked = { label: "factory:ready" }; }, /runs\.blocked /, /runs\.released;/],
    ]);
    refuses([
      [(t) => { t.steps.plan = { status: "ready", label: "step-plan" }; }, /steps\.plan /, /runs\.released\.documents;/],
      [(t) => { t.steps.implementing.status = "Implementing"; }, /steps\.implementing /, /runs\.started\.implementation;/],
      [(t) => { t.runs.released.implementation.status = "Ready"; }, /runs\.released\.implementation /, /runs\.released\.documents;/],
      [(t) => { delete t.runs.started.documents.label; }, /runs\.documents_done /, /runs\.started\.documents;/],
    ], jira);
  });

  test("released and started may not look blocked", () => refuses([
    [(t) => { t.runs.released = { status: "Ready", label: "factory:blocked" }; }, /runs\.released /, /runs\.blocked;/],
    [(t) => { t.runs.started = { status: "Doing", label: "factory:blocked" }; }, /runs\.started /, /runs\.blocked;/],
  ]));

  test("a label stands either in runs or in steps", () => refuses([
    [(t) => { t.steps.review.label = "Factory:Review"; }, /label Factory:Review /, /runs\.documents_done and .*steps\.review$/],
  ]));

  test("every call is there; the ones that read have a filter, the others have none", () => {
    for (const name of Object.keys(github.calls).filter((name) => !["names", "create"].includes(name))) {
      assert.equal(refusal((t) => { delete t.calls[name]; }), `factory.tracker.calls.${name} is missing`);
    }
    for (const name of ["list", "get", "comments", "blockers", "me", "names"]) {
      assert.equal(refusal((t) => { delete t.calls[name].read; }), `factory.tracker.calls.${name}.read is missing`);
    }
    for (const name of ["add_label", "remove_label", "set_status", "assign", "comment"]) {
      assert.equal(refusal((t) => { t.calls[name].read = "."; }), `factory.tracker.calls.${name}.read is only for calls that read`);
    }
  });

  test("a call starts a program by its plain name, and jq cannot take the filter for an option", () => refuses([
    [(t) => { t.calls.get.run[0] = "/usr/bin/gh"; }, /calls\.get\.run must begin with the plain name/],
    [(t) => { t.calls.get.run[0] = "gh api"; }, /calls\.get\.run must begin with the plain name/],
    [(t) => { t.calls.get.run = []; }, /calls\.get\.run must be a program/],
    [(t) => { t.calls.get.run.push(1); }, /calls\.get\.run must be a program/],
    [(t) => { t.calls.get.read = " "; }, /calls\.get\.read must be a jq filter/],
    [(t) => { t.calls.get.read = "-n"; }, /calls\.get\.read must be a jq filter/],
  ]));

  test("every placeholder is filled in, and the text of a comment stays out of the arguments", () => {
    refuses([
      [(t) => { t.calls.get.run.push("{repo}"); }, /calls\.get\.run has the placeholder \{repo\}/],
      [(t) => { t.calls.list.run.push("{ref}"); }, /calls\.list\.run has the placeholder \{ref\}/],
      [(t) => { t.calls.add_label.input.labels.push("{status|uri}"); }, /calls\.add_label\.input has the placeholder \{status\}/],
      [(t) => { t.closes = "Closes {number}"; }, /closes has the placeholder \{number\}/],
      [(t) => { t.calls.set_status.input.why = "{markdown}"; }, /calls\.set_status\.input has the placeholder \{markdown\}/],
      [(t) => { t.calls.comment.input.body = "{markdown}"; }, /calls\.comment\.input needs the placeholder \{data\}/],
      [(t) => { t.calls.comment.input.body = "{data}"; }, /calls\.comment\.input needs exactly one of .*\{markdown\} and \{plain\}/],
      [(t) => { t.calls.comment.input.body = "{markdown} {plain} {data}"; }, /calls\.comment\.input needs exactly one of/],
    ]);
    for (const name of ["markdown", "plain", "data"]) {
      refuses([[(t) => { t.calls.comment.run.push(`{${name}}`); }, new RegExp(`calls\\.comment\\.run has the placeholder \\{${name}\\}, which only the input`)]]);
    }
  });

  test("a value has a name that is free and can be a placeholder", () => refuses([
    [(t) => { t.values.ref = "1"; }, /values\.ref has the name of a placeholder/],
    [(t) => { t.values.person = "alice"; }, /values\.person has the name of a placeholder/],
    [(t) => { t.values.siteUrl = "x"; }, /values\.siteUrl must have a name of small letters/],
    [(t) => { t.values.site = 1; }, /values\.site must be a text/],
  ]));

  test("a broken pattern is named", () => refuses([
    [(t) => { t.errors.retry = "HTTP (5"; }, /errors\.retry is not a valid pattern: HTTP \(5$/],
    [(t) => { t.errors.gone = "["; }, /errors\.gone is not a valid pattern: \[$/],
  ]));

  test("a login is refused by its place, and the message does not show it", () => {
    for (const name of ["token", "jira_token", "PASSWORD", "client_secret", "api_key"]) {
      const message = refusal((t) => { t.values[name] = "hunter2"; });
      assert.ok(message.startsWith(`factory.tracker.values.${name} looks like a login`), message);
      assert.doesNotMatch(message, /hunter2/);
    }
    // Put together here, so that no scanner takes this file for a leak.
    const filler = "0123456789abcdefABCDEF";
    for (const secret of [`ghp_${filler}`, `github_pat_${filler}`, `ATATT${filler}`, `https://alice:${filler}@example.com/`]) {
      for (const [change, place] of [
        [(t) => { t.values.site = secret; }, "values.site"],
        [(t) => { t.notes = `Use ${secret}`; }, "notes"],
        [(t) => { t.calls.list.run.push(`--header=${secret}`); }, "calls.list.run.5"],
        [(t) => { t.calls.comment.input.extra = [secret]; }, "calls.comment.input.extra.0"],
        [(t) => { t[secret] = 1; }, null],
      ]) {
        const message = refusal(change);
        assert.ok(message.startsWith(place ? `factory.tracker.${place} holds a login` : "factory.tracker has a login"), message);
        assert.ok(!message.includes(filler), message);
      }
    }
  });
});

describe("standsAt and releasedFor", () => {
  const at = ({ runs }, status, ...labels) => [standsAt(runs, { status, labels }), releasedFor(runs, { status, labels })];
  const BOTH = ["documents", "implementation"];

  test("labels: blocked before started before released, one target releases both kinds", () => {
    for (const [labels, expected] of [
      [["ready"], ["released", BOTH]], [["ready", "running"], ["started", BOTH]], [["ready", "blocked"], ["blocked", BOTH]],
      [["running"], ["started", []]], [["running", "blocked"], ["blocked", []]], [["review"], [null, []]], [[], [null, []]],
    ]) {
      assert.deepEqual(at(github, "open", "bug", ...labels.map((label) => `factory:${label}`)), expected, String(labels));
    }
    assert.deepEqual(at(github, "open", "Factory:Ready"), ["released", BOTH]);
  });

  test("a board: each column for released has its kind, and a label can be blocked beside any status", () => {
    for (const [status, labels, expected] of [
      ["Ready", [], ["released", ["documents"]]], ["Ready for Implementation", [], ["released", ["implementation"]]],
      ["Planning", ["factory-running"], ["started", []]], ["Planning", [], [null, []]], ["Implementing", [], ["started", []]],
      ["Ready", ["factory-blocked"], ["blocked", ["documents"]]], ["Implementing", ["factory-blocked"], ["blocked", []]],
      ["Ready", ["factory-running"], ["released", ["documents"]]], ["UAT", [], [null, []]],
    ]) {
      assert.deepEqual(at(jira, status, ...labels), expected, `${status} ${labels}`);
    }
  });

  test("started comes before released where a ticket shows both", () => {
    const { runs } = structuredClone(jira);
    runs.started.implementation = { label: "at-work" };
    assert.equal(standsAt(runs, { status: "Ready for Implementation", labels: ["at-work"] }), "started");
  });
});

describe("what people and models read about the config", () => {
  const text = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

  test("ticket_calls.md names every call once, with its placeholders", () => {
    const rows = [...text("core/skills/setup/references/ticket_calls.md").matchAll(/^\| `([a-z_]+)` \| ((?:`\{[a-z]+\}` ?)+|none) \|/gm)];
    const named = rows.map(([, name, placeholders]) => [name, [...placeholders.matchAll(/\{([a-z]+)\}/g)].map((match) => match[1])]);
    assert.deepEqual(named, Object.entries(FILLED));
  });

  test("the parts of a config in the README are valid in the example", () => {
    const parts = [...text("README.md").matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((match) => JSON.parse(match[1])).filter((part) => "factory" in part);
    assert.equal(parts.length, 2);
    for (const { schema_version, factory: { tracker, ...times } } of parts) {
      validateFactoryConfig({ schema_version, factory: { ...times, tracker: { ...github, ...tracker } } });
    }
  });
});
