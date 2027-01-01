// The programs that the check of a page starts.
import { runProgram } from "../shared/program.ts";

export type MissingTool = { name: string; fix: string };

const TOOLS = [
  { name: "gitleaks", call: ["gitleaks", "version"], fix: "install gitleaks: https://github.com/gitleaks/gitleaks#installing" },
  { name: "python3", call: ["python3", "--version"], fix: "install Python 3.9 or newer" },
  { name: "PyYAML", call: ["python3", "-c", "import yaml"], fix: "install PyYAML, for example with: sudo apt install python3-yaml" },
];

/** Those that cannot be started with this environment. Without Python only Python is named. */
export async function missingTools(env: NodeJS.ProcessEnv): Promise<MissingTool[]> {
  const found = await Promise.all(TOOLS.map(async ({ name, call: [program, ...args], fix }) => {
    const works = await runProgram(program, args, { env }).then(({ status }) => status === 0, () => false);
    return works ? [] : [{ name, fix }];
  }));
  const missing = found.flat();
  return missing.some(({ name }) => name === "python3") ? missing.filter(({ name }) => name !== "PyYAML") : missing;
}
