/**
 * Stops a phone from sleeping while a long job runs: a locked screen suspends the
 * page, and a suspended page is often thrown away. Does nothing where the Screen
 * Wake Lock API is missing or refused (battery saver, embedded frames).
 */
export function keepScreenAwake(): () => void {
  if (typeof document === 'undefined' || !navigator.wakeLock) return () => {};
  let lock: WakeLockSentinel | null = null;
  let released = false;

  // The browser drops the lock when the page is hidden, so ask again on return.
  const request = async () => {
    if (released || document.hidden || (lock && !lock.released)) return;
    try {
      const next = await navigator.wakeLock.request('screen');
      if (released) await next.release();
      else lock = next;
    } catch {
      // Refused: the job carries on without it.
    }
  };
  const onChange = () => void request();
  document.addEventListener('visibilitychange', onChange);
  void request();

  return () => {
    released = true;
    document.removeEventListener('visibilitychange', onChange);
    lock?.release().catch(() => {});
    lock = null;
  };
}
