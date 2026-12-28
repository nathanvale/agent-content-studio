import { commonCauses } from "agent-cli-kernel";
import type { CauseTable } from "agent-cli-kernel";

const nextRow = {
  outcome: "refused",
  transactionState: "unchanged",
  failureClass: "domain",
  exitCode: 3,
  retryable: false,
  guidance: "next",
} as const;

const handoffRow = { ...nextRow, guidance: "handoff" } as const;

export const causes = {
  ...commonCauses,
  DOMAIN_ADAPTER_MISSING: nextRow,
  DOMAIN_SIGN_IN_NEEDED: nextRow,
  DOMAIN_SOURCE_UNREADABLE: nextRow,
  DOMAIN_SOURCE_CHANGED: nextRow,
  DOMAIN_SETTINGS_CHANGED: nextRow,
  DOMAIN_JOB_NOT_LISTED: nextRow,
  DOMAIN_JOB_NOT_RECORDED: nextRow,
  DOMAIN_RUN_KEY_INVALID: nextRow,
  DOMAIN_PACK_UNREADABLE: nextRow,
  DOMAIN_ARTIFACT_UNKNOWN: nextRow,
  DOMAIN_JOB_LIMIT_REACHED: nextRow,
  DOMAIN_ARTIFACT_NOT_PREVIEW: nextRow,
  DOMAIN_ARTIFACT_NOT_FINAL: nextRow,
  DOMAIN_FEED_UNKNOWN: nextRow,
  DOMAIN_CREDENTIAL_MISSING: nextRow,
  DOMAIN_KEEP_REFUSED: nextRow,
  DOMAIN_EPISODE_WITHDRAWN: nextRow,
  DOMAIN_STATE_UNREADABLE: nextRow,
  DOMAIN_STEP_FAILED: nextRow,
  DOMAIN_CONCEPT_UNREADABLE: nextRow,
  DOMAIN_ORIGINAL_UNREADABLE: nextRow,
  DOMAIN_ARCHETYPE_INVALID: nextRow,
  DOMAIN_ITEM_INVALID: nextRow,
  DOMAIN_JOKE_INVALID: nextRow,
  DOMAIN_HAND_IN_INVALID: nextRow,
  DOMAIN_YES_MISMATCH: nextRow,
  DOMAIN_YES_UNEXPECTED: nextRow,
  DOMAIN_RUN_USED: nextRow,
  DOMAIN_RUN_LABEL_CHANGED: nextRow,
  DOMAIN_RUN_UNKNOWN: nextRow,
  DOMAIN_ARTIFACT_NOT_AUDIO: nextRow,
  DOMAIN_IMAGE_FINAL: nextRow,
  DOMAIN_IMAGE_EARLY: nextRow,
  DOMAIN_REACTION_FOLDER: nextRow,
  DOMAIN_REACTION_INVALID: nextRow,
  DOMAIN_SETUP_CHECK_FAILED: {
    ...commonCauses.DOMAIN_PRECONDITION_UNMET,
    carriesData: true,
  },
  DOMAIN_SETUP_INPUT_NEEDED: {
    ...commonCauses.DOMAIN_PRECONDITION_UNMET,
    carriesData: true,
  },
  DOMAIN_SETUP_UNFINISHED: {
    ...handoffRow,
    outcome: "failed",
    transactionState: "completed",
  },
  DOMAIN_CHANGE_HELD: handoffRow,
  DOMAIN_RUN_UNRESOLVED: handoffRow,
  DOMAIN_STATE_UNAVAILABLE: handoffRow,
  DOMAIN_JOB_PENDING: {
    ...handoffRow,
    outcome: "failed",
    transactionState: "partially-completed",
  },
  DOMAIN_JOB_FAILED: {
    ...handoffRow,
    outcome: "failed",
    transactionState: "partially-completed",
  },
  DOMAIN_CHANGE_PARTIAL: {
    ...handoffRow,
    outcome: "failed",
    transactionState: "partially-completed",
  },
  DOMAIN_IMAGE_NOT_DRAWN: {
    ...handoffRow,
    outcome: "failed",
    transactionState: "completed",
  },
  DOMAIN_IMAGE_DRAWING: {
    ...handoffRow,
    outcome: "failed",
    transactionState: "partially-completed",
  },
  DOMAIN_IMAGE_WAITING: {
    ...handoffRow,
    outcome: "failed",
    transactionState: "partially-completed",
  },
  DOMAIN_IMAGE_IN_DOUBT: {
    ...handoffRow,
    outcome: "failed",
    transactionState: "unknown",
  },
  DOMAIN_CHANGE_UNCONFIRMED: {
    ...handoffRow,
    outcome: "failed",
    transactionState: "unknown",
  },
} as const satisfies CauseTable;
