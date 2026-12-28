// Every decision about the version a start runs, as tables: no Git, no process, no files.
import assert from "node:assert/strict";
import { test } from "node:test";

import { goesFirst, newestLine, nextVersion, selfTestFailure } from "../core/bin/daemon/choose.ts";
import { skipAfterInstall } from "../core/bin/daemon/install.ts";
import { afterFailure } from "../core/bin/daemon/versions.ts";

const AT = "2026-12-30T09:12:00.000Z";
const installed = (more = {}) => ({ active: "2.2.0", previous: "2.1.0", commits: { "2.1.0": "b", "2.2.0": "c", "2.3.0": "d" }, ...more });
const attempt = (version, more = {}) => ({ version, at: AT, problem: "it broke", ...more });

test("a start changes to what is newer than the active version and than skip", () => {
  for (const [skip, newest, expected] of [
    [undefined, "2.3.0", "2.3.0"],
    [undefined, "2.10.0", "2.10.0"],
    [undefined, "2.2.0", null],
    [undefined, "2.1.9", null],
    ["2.3.0", "2.3.0", null],
    ["2.3.0", "2.2.9", null],
    ["2.3.0", "2.3.1", "2.3.1"],
    ["2.1.0", "2.3.0", "2.3.0"],
  ]) assert.equal(nextVersion(installed({ skip }), newest), expected, `${newest}, skip ${skip}`);
});

test("only a defect raises skip, and nothing lowers it; a version that can still fit stays on the disk", () => {
  const kept = { "2.1.0": "b", "2.2.0": "c" };
  for (const [what, before, version, defective, commit, skip, commits] of [
    ["defective", undefined, "2.3.0", true, "d", "2.3.0", kept],
    ["defective, older than skip", "2.4.0", "2.3.0", true, "d", "2.4.0", kept],
    ["defective, newer than skip", "2.3.0", "2.4.0", true, undefined, "2.4.0", kept],
    ["not fetched", undefined, "2.3.0", false, undefined, undefined, kept],
    ["does not fit", "2.2.5", "2.3.0", false, "d", "2.2.5", { ...kept, "2.3.0": "d" }],
  ]) {
    const trial = { version, since: AT };
    const last = attempt(version);
    assert.deepEqual(afterFailure(installed({ trial, ...(before && { skip: before }) }), last, defective, commit),
      { active: "2.2.0", previous: "2.1.0", commits, ...(skip && { skip }), last_attempt: last }, what);
  }
});

test("an interrupted task goes before the change only when the active version can go on with it and has not tried yet", () => {
  const run = (id, folder, end = null) => ({ folder, ticket: { id }, end });
  const request = { version: "2.3.0", at: AT };
  const open = [run("acme/docs#50", "/docs")];
  for (const [what, left, runs, fitting, expected] of [
    ["the first start after it", null, open, ["/docs"], "acme/docs#50"],
    ["a person has asked", request, open, ["/docs"], "acme/docs#50"],
    ["tried", { ...request, tried: true }, open, ["/docs"], undefined],
    ["tried, of a start", { ...request, automatic: true, tried: true }, open, ["/docs"], undefined],
    ["the skills fit only to the new version", null, open, [], undefined],
    ["one of two fits", null, [...open, run("acme/other#7", "/other")], ["/other"], "acme/other#7"],
    ["it has its end", null, [run("acme/docs#50", "/docs", { state: "review" })], ["/docs"], undefined],
    ["its workspace is not added any more", null, [run("acme/gone#1", "/gone")], ["/gone"], undefined],
  ]) assert.equal(goesFirst(left, runs, ["/docs", "/other"], (folder) => fitting.includes(folder))?.ticket.id, expected, what);
});

test("an installation skips up to the newest version, without a network up to the highest one known here", () => {
  for (const [version, before, newest, expected] of [
    ["2.2.0", null, "2.3.0", "2.3.0"],
    ["2.3.0", installed(), "2.3.0", undefined],
    ["2.1.0", installed(), "2.3.0", "2.3.0"],
    ["2.1.0", installed(), null, "2.2.0"],
    ["2.3.0", installed(), null, undefined],
    ["2.2.0", installed({ skip: "2.3.0" }), null, "2.3.0"],
    ["2.2.0", installed({ trial: { version: "2.3.0", since: AT } }), null, "2.3.0"],
    // Given up without a defect, for example because the skills are too old.
    ["2.2.0", installed({ last_attempt: attempt("2.3.0") }), null, "2.3.0"],
    ["2.2.0", null, null, undefined],
  ]) assert.equal(skipAfterInstall(version, before, newest), expected, `${version}, newest ${newest}`);
});

test("only exit code 3 of the self-test means that the version does not fit", () => {
  const ended = (status, stderr) => selfTestFailure({ status, stdout: "", stderr });
  assert.equal(ended(0, ""), null);
  assert.deepEqual(ended(3, "/docs: no config"), { problem: "it does not fit to the settings in /docs: no config", fix: "repair them", defective: false });
  assert.deepEqual(ended(1, "7 |   boom();\n      ^\nTypeError: no\n      at f (/x/loop.ts:7:3)\n      at g (/x/a.ts:1:1)\n\nBun v1.3.3"),
    { problem: "its self-test fails: TypeError: no at f (/x/loop.ts:7:3)", defective: true });
  assert.deepEqual(ended(2, "factory: no"), { problem: "its self-test fails: factory: no", defective: true });
  assert.deepEqual(ended(null, "self-test ended after 60 seconds without a result"),
    { problem: "its self-test fails: self-test ended after 60 seconds without a result", defective: true });
});

test("status says what the next start does with the newest version, and why", () => {
  const defective = { skip: "2.3.0", last_attempt: attempt("2.3.0") };
  const unfit = { last_attempt: attempt("2.3.0", { fix: "run the installer" }) };
  const back = { last_attempt: attempt("2.1.0", { requested: true }) };
  const asked = { last_attempt: attempt("2.3.0", { requested: true }) };
  const givenUp = `2.3.0, not used: it broke (tried ${AT})\n  -> a newer version is tried by itself; try this one again with: agentic-factory update\n`;
  for (const [more, version, added, expected] of [
    [{}, "2.2.0", true, "2.2.0\n"],
    [{}, "2.3.0", true, "2.3.0; the next start changes to it\n"],
    [{}, "2.3.0", false, "2.3.0; a start changes to it once a workspace is added\n"],
    [{ trial: { version: "2.3.0", since: AT } }, "2.3.0", true, "2.3.0\n"],
    [defective, "2.3.0", true, givenUp],
    [defective, "2.4.0", true, "2.4.0; the next start changes to it\n"],
    [unfit, "2.3.0", true, `2.3.0, not used: it broke (tried ${AT})\n  -> run the installer; every start tries again\n`],
    [{ skip: "2.3.0" }, "2.3.0", true, "2.3.0, not used: a start only changes to a version newer than 2.3.0\n  -> change to it with: agentic-factory update\n"],
    [back, "2.2.0", true, `2.2.0\nlast attempt: 2.1.0, not used: it broke (tried ${AT})\n  -> try this one again with: agentic-factory update 2.1.0\n`],
    // Not the newest one: no start tries it again.
    [asked, "2.4.0", true, `2.4.0; the next start changes to it\nlast attempt: 2.3.0, not used: it broke (tried ${AT})\n  -> try this one again with: agentic-factory update 2.3.0\n`],
    [asked, "2.3.0", true, `2.3.0, not used: it broke (tried ${AT})\n  -> every start tries again\n`],
    // The reason why 2.4.0 was given up is gone with the later attempt.
    [{ ...asked, skip: "2.4.0" }, "2.4.0", true, "2.4.0, not used: a start only changes to a version newer than 2.4.0\n  -> change to it with: agentic-factory update\n" +
      `last attempt: 2.3.0, not used: it broke (tried ${AT})\n  -> try this one again with: agentic-factory update 2.3.0\n`],
    [{ last_attempt: attempt("2.3.0", { requested: true, fix: "repair it" }), skip: "2.3.0" }, "2.3.0", true,
      `2.3.0, not used: it broke (tried ${AT})\n  -> repair it; try this one again with: agentic-factory update 2.3.0\n`],
  ]) assert.equal(newestLine(installed(more), { version }, added), `newest: ${expected}`);
  assert.equal(newestLine(installed(defective), { problem: "no network" }, true), `newest: unknown: no network\nlast attempt: ${givenUp}`);
  assert.equal(newestLine(installed(asked), { problem: "no network" }, true),
    `newest: unknown: no network\nlast attempt: 2.3.0, not used: it broke (tried ${AT})\n  -> try this one again with: agentic-factory update 2.3.0\n`);
});
