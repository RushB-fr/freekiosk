import { formatBadgeCount, getBadgeCounts, getNotificationAccessStatus } from '../src/utils/NotificationBadges';

describe('formatBadgeCount (#428)', () => {
  it('shows no badge for nothing', () => {
    expect(formatBadgeCount(undefined)).toBe('');
    expect(formatBadgeCount(0)).toBe('');
    expect(formatBadgeCount(-1)).toBe('');
    expect(formatBadgeCount(NaN)).toBe('');
  });

  it('shows the count up to 99, then 99+', () => {
    expect(formatBadgeCount(1)).toBe('1');
    expect(formatBadgeCount(99)).toBe('99');
    expect(formatBadgeCount(100)).toBe('99+');
  });
});

describe('without the native module', () => {
  it('has no counts and no access', async () => {
    expect(await getBadgeCounts()).toEqual({});
    expect(await getNotificationAccessStatus()).toEqual({ granted: false, connected: false });
  });
});
