import { actionArgKeys, fail, type Args, type Command, type Budget } from "./protocol.js";
import { search, detail } from "./search.js";
import { suggest } from "./suggestions.js";
import { bookmarks } from "./bookmarks.js";
import { inbox } from "./inbox.js";
import { taskTabs } from "./task-tabs.js";
import { downloads } from "./downloads.js";

type Handler = (args: Args, generation: string, budget: Budget, name: string) => Promise<object>;
const handlers = new Map<string, Handler>([
  ["tabs", taskTabs],
  ["downloads", downloads],
  ["inbox", inbox],
  ["bookmarks", bookmarks],
  ["search", search],
  ["search_detail", detail],
  ["bookmark_suggestions", suggest],
]);

export function personalAction(command: Command, budget: Budget): Promise<object> | undefined {
  const handler = handlers.get(command.action);
  if (!handler) return;
  if (!budget.generation)
    fail("unsupported", "connect a paired profile with session generation support");
  const args = command.args === undefined ? {} : command.args;
  if (
    !args ||
    Array.isArray(args) ||
    typeof args !== "object" ||
    Object.keys(args).some((k) => !actionArgKeys[command.action]!.includes(k))
  )
    fail("invalid_args", "unexpected fields for " + command.action);
  budget.check();
  return handler(args, budget.generation, budget, command.session);
}
