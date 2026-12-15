/**
 * Links from the app to FreeKiosk Cloud, tagged so the cloud's audience statistics can tell the
 * visits (and so the sign-ups) the app brings from the others. They open the sign-up page: the
 * cloud's home redirects to the login page and loses the tag, and a signed-in visitor is sent on
 * to the dashboard anyway. The cloud keeps only utm_source, utm_medium and utm_campaign.
 */
export const CLOUD_SIGNUP_URL = 'https://cloud.freekiosk.app/accounts/signup/';

/** Where in the app the link was tapped. */
export type CloudLinkPlace = 'first_launch' | 'welcome_screen' | 'settings';

export function cloudSignupLink(place: CloudLinkPlace): string {
  return `${CLOUD_SIGNUP_URL}?utm_source=app&utm_medium=${place}`;
}
