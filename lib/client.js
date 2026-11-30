/**
 * dsh-quicklook — client half (minimal probe).
 *
 * Stage 1: prove a client module can load without breaking the host UI.
 * Stage 2 (once loading is confirmed): read the active session id from the
 * client store and report it to the host half.
 */

window.__ModuleLoader__.load({
  id: 'dsh-quicklook',
  factory: (require) => {
    try {
      // eslint-disable-next-line no-console
      console.log('[dsh-quicklook] client half loaded')
      window.__DSH_QUICKLOOK_CLIENT__ = { loadedAt: Date.now() }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[dsh-quicklook] client probe failed', error)
    }
    return {
      // Cordis rejects a client plugin whose value exposes no `apply`; keep a no-op so the
      // probe loads without breaking the settings page sync.
      apply() {},
    }
  },
})