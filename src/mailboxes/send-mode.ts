// send-mode.ts — what a project may do from a mailbox (ADR-102).
//
// The effective mode is the strictest of four limits: the sending mailbox's capability, the project-mailbox link's setting,
// the matching rule's `send` request, and the outbound gateway. The gateway's checks run at send time on every send, so
// they are not decided here; this module covers the first three. A rule can only ask for less than the link allows.

export const SEND_MODES = ['draft_only', 'ask', 'auto'] as const;
export type SendMode = (typeof SEND_MODES)[number];

// Least to most permissive.
const RANK: Record<SendMode, number> = { draft_only: 0, ask: 1, auto: 2 };

export function isSendMode(value: unknown): value is SendMode {
  return typeof value === 'string' && (SEND_MODES as readonly string[]).includes(value);
}

export interface SendModeInputs {
  /**
   * The `can_send` capability of the mailbox the mail would go out from: the link's reply-from mailbox, or the mailbox
   * itself when there is none. A principal mailbox is always false.
   */
  senderCanSend: boolean;
  /** The project-mailbox link's `send_mode`. */
  linkMode: SendMode;
  /** The matched rule's `send`, when a rule sets one. A rule can lower the mode, never raise it. */
  ruleMode?: SendMode | null;
}

/** The strictest of the three limits. A sender that cannot send is draft-only whatever the link says. */
export function effectiveSendMode(inputs: SendModeInputs): SendMode {
  if (!inputs.senderCanSend) return 'draft_only';
  const modes: SendMode[] = [inputs.linkMode];
  if (inputs.ruleMode) modes.push(inputs.ruleMode);
  return modes.reduce((strictest, mode) => (RANK[mode] < RANK[strictest] ? mode : strictest));
}
