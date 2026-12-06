import { describe, it, expect } from 'vitest';
import { effectiveSendMode, isSendMode } from '../../../src/mailboxes/send-mode.js';

describe('effectiveSendMode', () => {
  it('is draft_only when the sender cannot send, whatever the link says', () => {
    expect(effectiveSendMode({ senderCanSend: false, linkMode: 'auto' })).toBe('draft_only');
    expect(effectiveSendMode({ senderCanSend: false, linkMode: 'ask', ruleMode: 'auto' })).toBe('draft_only');
  });

  it('uses the link mode when the sender can send and no rule speaks', () => {
    expect(effectiveSendMode({ senderCanSend: true, linkMode: 'ask' })).toBe('ask');
    expect(effectiveSendMode({ senderCanSend: true, linkMode: 'auto', ruleMode: null })).toBe('auto');
  });

  it('lets a rule lower the mode', () => {
    expect(effectiveSendMode({ senderCanSend: true, linkMode: 'auto', ruleMode: 'ask' })).toBe('ask');
    expect(effectiveSendMode({ senderCanSend: true, linkMode: 'ask', ruleMode: 'draft_only' })).toBe('draft_only');
  });

  it('never lets a rule raise the mode', () => {
    expect(effectiveSendMode({ senderCanSend: true, linkMode: 'draft_only', ruleMode: 'auto' })).toBe('draft_only');
    expect(effectiveSendMode({ senderCanSend: true, linkMode: 'ask', ruleMode: 'auto' })).toBe('ask');
  });
});

describe('isSendMode', () => {
  it('accepts the three modes and nothing else', () => {
    expect(isSendMode('draft_only')).toBe(true);
    expect(isSendMode('ask')).toBe(true);
    expect(isSendMode('auto')).toBe(true);
    expect(isSendMode('send')).toBe(false);
    expect(isSendMode(undefined)).toBe(false);
  });
});
