// Which task a ticket belongs to: its first reference has the address of the ticket.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { findTask } from "../core/bin/daemon/find-task.ts";

test("an address that was copied with a query, an anchor, a slash or other letters still finds its task; another ticket does not", () => {
  const folder = mkdtempSync(join(tmpdir(), "find-task-"));
  const task = join(folder, "tasks", "41-export");
  const find = (reference, url) => {
    writeFileSync(join(task, "01-task.md"), `---\nreferences:\n  - url: "${reference}"\n---\n`);
    return findTask(folder, { ref: "41", url });
  };
  try {
    mkdirSync(task, { recursive: true });
    writeFileSync(join(task, "status.json"), JSON.stringify({ schema_version: 1, workflow: "rpi", state: "plan" }));
    for (const url of ["https://github.com/acme/app/issues/41", "https://tickets.example.test/browse/KEY-41"]) {
      for (const end of ["", "?x=1", "/?x=1#comment-1", "#comment-1", "/"]) assert.deepEqual(find(url + end, url), { slug: "41-export" }, url + end);
      assert.deepEqual(find(url.toUpperCase().replace("HTTPS", "https"), url), { slug: "41-export" });
      assert.match(find(`${url}1?x=1`, url).problem, /no open task/);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
