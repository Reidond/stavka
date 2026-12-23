import type { OperatorEndpointKey } from "@stavka/operator-api";

import type { OperatorCommand } from "./command";
import { alarm } from "./commands/alarm";
import {
  hostBuilds,
  hostCheck,
  hostCheckResult,
  hostChecks,
  hostDoctor,
  hostInstall,
  hostInstallStatus,
  hostInstallWait,
  hostLogs,
  hostRestart,
  hostStart,
  hostStatus,
  hostStop,
} from "./commands/host";
import {
  modelsProbe,
  modelsProviders,
  modelsSave,
  modelsTiers,
  modelsUsage,
} from "./commands/models";
import {
  sessionCommands,
  sessionDebrief,
  sessionDecision,
  sessionDecisions,
  sessionEnd,
  sessionExport,
  sessionForget,
  sessionGrant,
  sessionLog,
  sessionMatch,
  sessionMatches,
  sessionMode,
  sessionRenew,
  sessionRevoke,
  sessionRewrite,
  sessionShow,
  sessionUnmatched,
} from "./commands/session";
import { sessionsList, sessionsStopAi } from "./commands/sessions";
import { revision, whoami } from "./commands/shell";

type Commands = readonly [OperatorCommand, ...Array<OperatorCommand>];

/**
 * Every endpoint of the operator API and the commands that stand for it.
 *
 * The keys are derived from the contract (`OperatorEndpointKey`), so this
 * file stops compiling when the contract gains an endpoint that has no entry
 * here, or loses one that still has. The command tree, `stavka --help` and
 * the parity check of `pnpm verify` are all built from this table: a command
 * that is not in it does not exist.
 *
 * A command is listed under the endpoint it is for. One that reads something
 * first (the mission epoch before a grant, the player count before a restart
 * dialog) is not listed under what it reads.
 */
export const operatorCommands = {
  "sessions.list": [sessionsList],
  "sessions.stopAll": [sessionsStopAi],
  "sessions.get": [sessionShow, sessionUnmatched, sessionLog],
  "sessions.decisions": [sessionDecisions],
  "sessions.commands": [sessionCommands],
  "sessions.decision": [sessionDecision],
  "sessions.matches": [sessionMatches],
  "sessions.match": [sessionMatch],
  "sessions.debrief": [sessionDebrief],
  "sessions.exportDebrief": [sessionExport],
  "sessions.rewriteDebrief": [sessionRewrite],
  "sessions.grant": [sessionGrant, sessionRenew],
  "sessions.revoke": [sessionRevoke],
  "sessions.setMode": [sessionMode],
  "sessions.endMission": [sessionEnd],
  "sessions.forget": [sessionForget],
  "models.tiers": [modelsTiers, modelsProviders],
  "models.probe": [modelsProbe],
  "models.putTiers": [modelsSave],
  "models.usage": [modelsUsage],
  "host.status": [hostStatus],
  "host.start": [hostStart],
  "host.stop": [hostStop],
  "host.restart": [hostRestart],
  "host.listBuilds": [hostBuilds],
  "host.startInstall": [hostInstall],
  "host.installState": [hostInstallStatus],
  "host.installAddon": [hostInstallWait],
  "host.startCheck": [hostCheck],
  "host.listChecks": [hostChecks],
  "host.getCheck": [hostCheckResult],
  "host.logs": [hostLogs],
  "host.doctor": [hostDoctor],
  "me.get": [whoami],
  "deployment.get": [revision],
  "alarm.get": [alarm],
} as const satisfies Record<OperatorEndpointKey, Commands>;
