import { describe, expect, it } from 'vitest';
import { type ResetRequest, resetPhase } from './reset.ts';

const DAY = 24 * 60 * 60_000;
const requested: ResetRequest = {
  requestedAt: 0,
  notifiedAt: null,
  cancelledAt: null,
  blockedUntil: null,
};
const notified = { ...requested, notifiedAt: DAY };
const cancelled = { ...notified, cancelledAt: 2 * DAY, blockedUntil: 32 * DAY };

describe('作り直しの申し込みの様子', () => {
  it.each([
    ['申し込みがない', undefined, 0, 'available'],
    ['知らせを送れないまま 7 日の直前', requested, 7 * DAY - 1, 'requested'],
    ['知らせを送れないまま 7 日', requested, 7 * DAY, 'available'],
    ['送れてから 7 日の直前', notified, 8 * DAY - 1, 'waiting'],
    ['送れてから 7 日', notified, 8 * DAY, 'confirmable'],
    ['送れてから 14 日の直前', notified, 15 * DAY - 1, 'confirmable'],
    ['送れてから 14 日', notified, 15 * DAY, 'available'],
    ['取り消してから 30 日の直前', cancelled, 32 * DAY - 1, 'cancelled'],
    ['取り消してから 30 日', cancelled, 32 * DAY, 'available'],
  ])('%s', (_name, request, now, phase) => {
    expect(resetPhase(request, now).phase).toBe(phase);
  });
});
