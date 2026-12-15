/**
 * The app's links to FreeKiosk Cloud carry utm_source=app, so the cloud's statistics count the
 * visits the app brings. The cloud keeps a tag only if it is a plain value (analytics.js in
 * freekiosk-cloud: [A-Za-z0-9_.-]{1,50}), and its home page redirects and loses the query.
 */
import { CLOUD_SIGNUP_URL, cloudSignupLink } from '../src/utils/cloudLinks';
import type { CloudLinkPlace } from '../src/utils/cloudLinks';

const PLACES: CloudLinkPlace[] = ['first_launch', 'welcome_screen', 'settings'];

describe('cloudSignupLink', () => {
  it('opens the sign-up page, not the home page that redirects', () => {
    expect(CLOUD_SIGNUP_URL).toBe('https://cloud.freekiosk.app/accounts/signup/');
  });

  it.each(PLACES)('tags %s with values the cloud keeps', (place) => {
    // Split by hand: React Native's URL type has no origin, pathname or searchParams.
    const [page, query] = cloudSignupLink(place).split('?');
    expect(page).toBe(CLOUD_SIGNUP_URL);
    const params = query.split('&').map((pair) => pair.split('='));
    expect(params).toEqual([['utm_source', 'app'], ['utm_medium', place]]);
    for (const [, value] of params) {
      expect(value).toMatch(/^[A-Za-z0-9_.-]{1,50}$/);
    }
  });
});
