const PASSWORD_RETRY_MS = 60_000;

/** Serializes automatic recovery with the interactive login and sign-out paths. */
export function createSessionRecovery(runtime, vault, onRecovered, now = Date.now) {
  let tail = Promise.resolve();
  let restoring;
  let passwordRetry;

  function exclusive(work) {
    const next = tail.then(work);
    tail = next.catch(() => undefined);
    return next;
  }

  function restore(verify = false) {
    if (restoring) return restoring;
    restoring = exclusive(async () => {
      const current = runtime.auth.status();
      const owner = runtime.username();
      if (!owner || runtime.runtime.desktopStatus().explicitLogout || current.twoFactor?.pending) return current;
      if (current.authenticated) {
        if (!verify || await runtime.runtime.revalidateUniversitySession()) return runtime.auth.status();
      } else {
        try {
          if ((await runtime.auth.restore()).authenticated) {
            onRecovered();
            return runtime.auth.status();
          }
        } catch (error) {
          if (error?.code !== "AUTH_PROBE_UNAVAILABLE") throw error;
        }
      }

      if (runtime.username() !== owner || runtime.runtime.desktopStatus().explicitLogout) return runtime.auth.status();
      if (passwordRetry?.owner === owner && now() < passwordRetry.until) throw passwordRetry.error;
      const password = await vault.load(owner);
      if (!password || runtime.username() !== owner || runtime.runtime.desktopStatus().explicitLogout) return runtime.auth.status();

      try {
        await runtime.auth.login({ username: owner, password, trustDevice: false });
      } catch (error) {
        passwordRetry = { owner, until: now() + PASSWORD_RETRY_MS, error };
        throw error;
      }
      const updated = runtime.auth.status();
      if (updated.authenticated) onRecovered();
      return updated;
    }).finally(() => { restoring = undefined; });
    return restoring;
  }

  return { exclusive, restore, clearRetry: () => { passwordRetry = undefined; } };
}
