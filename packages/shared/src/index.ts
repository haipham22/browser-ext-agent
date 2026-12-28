export {
  COMMAND_ACTIONS,
  SCENARIO_STEP_ACTIONS,
  commandSchema,
  responseSchema,
  runTagSchema,
  scenarioSchema,
  scenarioStepSchema,
  secretConfigSchema,
  targetSchema,
  type AgentResponse,
  type Command,
  type CommandAction,
  type RunTag,
  type Scenario,
  type ScenarioStep,
  type SecretConfig,
  type Target,
} from './protocol.js';
export { ERROR_CODES, ExtAgentError, wireMessage, type ErrorCode } from './errors.js';
export { ACTION_EVIDENCE, actionEvidence, type ActionEvidence } from './evidence.js';
export {
  DEFAULT_WAIT_MS,
  MAX_WAIT_MS,
  WAIT_STATES,
  normalizeWaitParams,
  type WaitSpec,
  type WaitState,
} from './wait.js';
export {
  MIN_EXTENSION_PROTOCOL,
  MIN_SERVER_PROTOCOL,
  PROTOCOL_VERSION,
  UNKNOWN_REVISION,
  actionIssue,
  capabilitiesFrame,
  capabilitiesSchema,
  connectionIssue,
  type Capabilities,
  type ServerSide,
} from './capabilities.js';
export {
  SCENARIO_ACTIONS,
  SCENARIO_NAME,
  SENSITIVE_FIELD,
  fillScenario,
  prepareScenarioForSave,
  savedScenarioSchema,
  summarizeScenario,
  typedLiterals,
  type SavedScenario,
  type ScenarioSummary,
} from './scenarios.js';
export { MODIFIER_BITS, parseKeyCombo, type KeyPress } from './keys.js';
export {
  RUN_STATES,
  UNKNOWN_OUTCOME_CODES,
  lastConfirmedStep,
  type RunEndState,
  type RunRecord,
  type RunState,
  type RunStepRecord,
  type RunStepState,
} from './runs.js';
export { hasNoAddress, isBlockedFrame, isBlockedOrigin, isBlockedUrl, parseDomainRule } from './domains.js';
export { MAX_PATTERN_LENGTH, patternIssue } from './patterns.js';
export { SCRIPT_LIMITS, SCRIPT_METHODS, type ScriptMethod, type ScriptRunResult } from './script.js';
export { ATTACH_LIMITS, ATTACH_MODES, attachFileSchema, type AttachFile, type AttachMode } from './attach.js';
export { RunTabs } from './run-tab.js';
export { ACTION_PARAM_KEYS, assertKnownParams, assertParamValues } from './action-params.js';
