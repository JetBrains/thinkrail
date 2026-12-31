import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TodoStore } from "pi-todos/core";
import { E2E_FIXTURE_REPO } from "./paths";

export function seedOpenTodo(sessionId: string, title: string): void {
	const cwd = realpathSync(E2E_FIXTURE_REPO);
	const contextDir = join(cwd, ".thinkrail", "context");
	mkdirSync(contextDir, { recursive: true });
	writeFileSync(join(contextDir, ".gitignore"), "*\n");
	new TodoStore(cwd, sessionId).add({ title });
}
