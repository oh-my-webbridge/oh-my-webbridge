import { once } from "node:events";
import { rm } from "node:fs/promises";

async function stopChild(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
  try {
    await exited;
  } finally {
    clearTimeout(timer);
  }
}

export async function cleanupBenchmark(dir, children) {
  // Relays can write their final state after receiving SIGTERM.
  await Promise.all(children.map(stopChild));
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
