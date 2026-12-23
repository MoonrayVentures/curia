// The assistant beside the books Rules tab (SideChat), with the card for what it proposes. The same conversation as the
// Chat page: the owner asks, the books specialist proposes, and only the owner's Apply or "yes" changes a rule.

import { useChatSession } from './useChatSession.js';
import { SideChatPanel } from './SideChat.js';
import { approveOrSend } from './BudgetChat.js';
import { useBooksRuleProposal } from './useBooksRuleProposal.js';
import { BooksRuleProposalCard } from './BooksRuleProposalCard.js';

export const BOOKS_ASSISTANT = 'Books assistant';
export const BOOKS_RULES_REQUEST = 'Look at my books rules and the accounts in my recent bank files that have no rule, and propose changes to the books rules.';

export function BooksRulesChat({ blocked, onApplied, onClose }: {
  /** Why a proposal cannot be applied yet, if it cannot. */
  blocked: string | null;
  onApplied: () => void;
  onClose: () => void;
}) {
  const session = useChatSession();
  const { sending, work, send, conversationId } = session;
  // Looked up when the work ends, not when the message box unlocks: a slow turn does those at different times.
  const rules = useBooksRuleProposal(conversationId, work !== null, onApplied);
  return (
    <SideChatPanel session={session} title={BOOKS_ASSISTANT} onClose={onClose}
      onSay={text => approveOrSend(text, rules.proposal && !blocked ? [rules.apply] : [], send)}
      cards={(
        <BooksRuleProposalCard proposal={rules.proposal} outcome={rules.outcome} error={rules.error} busy={rules.busy} blocked={rules.proposal ? blocked : null}
          onApply={() => void rules.apply()} onDiscard={() => void rules.discard()} onDismiss={rules.dismiss} />
      )}
      starter={!rules.proposal && (
        <button type="button" className="btn btn-secondary btn-sm side-chat-start" disabled={sending || work !== null} onClick={() => void send(BOOKS_RULES_REQUEST)}>
          Suggest changes to the rules
        </button>
      )} />
  );
}
