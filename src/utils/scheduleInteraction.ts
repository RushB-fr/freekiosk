/**
 * When someone last used the screen, for the screen schedule's Wake on Touch: inside a sleep
 * window the screen stays on until it has been untouched for the wake duration.
 *
 * Kept outside KioskScreen because leaving the PIN or Settings page rebuilds the kiosk screen:
 * a timestamp held there was lost on the way back, and the screen went dark the moment the
 * person who had just changed a setting returned to it.
 */
import { useEffect } from 'react';

let lastInteractionAt = 0;

export const markScheduleInteraction = (at: number = Date.now()): void => {
  lastInteractionAt = at;
};

export const getLastScheduleInteraction = (): number => lastInteractionAt;

/** A page someone has opened on purpose (PIN, Settings) is use: it counts on entry and on leaving. */
export const useScheduleInteractionWhileMounted = (): void => {
  useEffect(() => {
    markScheduleInteraction();
    return () => markScheduleInteraction();
  }, []);
};
