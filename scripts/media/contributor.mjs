import { execFile } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

// The caller supplies an existing, empty directory dedicated to this run.
export async function contributor(home, binary) {
  if (!isAbsolute(home)) throw new Error("OMW_HOME must be an absolute path");
  const directory = await lstat(home);
  if (!directory.isDirectory() || (await readdir(home)).length !== 0) {
    throw new Error("OMW_HOME must be an empty directory");
  }
  const commands = [
    ["contributor", "on"],
    ["report-issue", "--command", "click", "--symptom", "timeout"],
    ["stats"],
  ];
  const entries = [];
  for (const args of commands) {
    const { stdout } = await run(resolve(binary), args, {
      env: { ...process.env, OMW_HOME: home },
    });
    entries.push({ command: `omw ${args.join(" ")}`, output: stdout });
  }
  return entries;
}
