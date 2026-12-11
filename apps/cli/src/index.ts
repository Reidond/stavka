/**
 * What the parity check of `@stavka/tasks` reads: the table of commands by
 * endpoint, and the command tree that is built from it.
 */
export { invocation, type OperatorCommand, PAGE_TITLES, PAGES } from "./command";
export { buildRoot, commandPaths, type ListedCommand, listedCommands } from "./root";
export { operatorCommands } from "./table";
