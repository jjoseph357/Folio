import { describe, expect, it } from 'vitest';
import { parseFriendCode } from './friendInvite';

describe('parseFriendCode', () => {
  it('reads a plain code in any case, spacing or dashes', () => {
    expect(parseFriendCode('7K4MQ2')).toBe('7K4MQ2');
    expect(parseFriendCode('7k4 mq2')).toBe('7K4MQ2');
    expect(parseFriendCode('  7K4-MQ2 ')).toBe('7K4MQ2');
    expect(parseFriendCode('7K4_MQ2')).toBe('7K4MQ2');
    expect(parseFriendCode('7K4.MQ2')).toBe('7K4MQ2');
  });

  it('accepts the typographic dashes phones put in pasted text', () => {
    expect(parseFriendCode('7K4\u2014MQ2')).toBe('7K4MQ2');
    expect(parseFriendCode('7K4\u2013MQ2')).toBe('7K4MQ2');
  });

  it('takes the code out of an invite link', () => {
    expect(parseFriendCode('https://folio.example/?addFriend=7K4MQ2')).toBe('7K4MQ2');
    expect(parseFriendCode('https://folio.example/app/?x=1&addFriend=7k4mq2#top')).toBe('7K4MQ2');
    expect(parseFriendCode('https://folio.example/?ADDFRIEND=7K4%20MQ2')).toBe('7K4MQ2');
  });

  it('strips the old FOLIO- prefix and leaves the rest for the server', () => {
    expect(parseFriendCode('FOLIO-7K4MQ2')).toBe('7K4MQ2');
    expect(parseFriendCode('folio 7k4 mq2')).toBe('7K4MQ2');
  });

  it('rejects other links and things that cannot be a code', () => {
    expect(parseFriendCode('https://example.com/profile/7K4MQ2')).toBeNull();
    expect(parseFriendCode('')).toBeNull();
    expect(parseFriendCode('   ')).toBeNull();
    expect(parseFriendCode('ABC')).toBeNull();
    expect(parseFriendCode('A'.repeat(25))).toBeNull();
    expect(parseFriendCode('7K4MQ2!')).toBeNull();
    expect(parseFriendCode('ÉCOLE1')).toBeNull();
  });

  it('copes with a broken escape in a link', () => {
    expect(parseFriendCode('https://folio.example/?addFriend=%E0%A4%A')).toBeNull();
  });

  it('keeps the bounds of 4 and 24 characters', () => {
    expect(parseFriendCode('ABCD')).toBe('ABCD');
    expect(parseFriendCode('A'.repeat(24))).toBe('A'.repeat(24));
  });
});
