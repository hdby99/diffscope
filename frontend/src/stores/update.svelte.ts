// Update store: is there a newer version, and installing it.
import { UpdateService, errorText } from '../lib/api'

const DAY = 24 * 60 * 60 * 1000

class UpdateStore {
  current = $state('')
  available = $state('') // newer version, or ''
  notes = $state('')
  automatic = $state(true)
  checking = $state(false)
  installing = $state(false)
  checked = $state(false) // a check has succeeded since launch
  error = $state('')
  private timer: ReturnType<typeof setInterval> | undefined

  /** Read the version and setting, and check now and daily if that's on. */
  async start() {
    const st = await UpdateService.Status().catch(() => null)
    if (!st) return
    this.current = st.current
    this.automatic = st.automatic
    this.schedule()
    if (this.automatic) void this.check(true)
  }

  private schedule() {
    clearInterval(this.timer)
    if (this.automatic) this.timer = setInterval(() => void this.check(true), DAY)
  }

  setAutomatic(on: boolean) {
    this.automatic = on
    void UpdateService.SetAutomatic(on)
    this.schedule()
    if (on) void this.check(true)
  }

  /** `quiet` checks (automatic ones) don't report errors, e.g. being offline. */
  async check(quiet = false) {
    if (this.checking || this.installing) return
    this.checking = true
    if (!quiet) this.error = ''
    try {
      const st = await UpdateService.Check()
      this.available = st.available
      this.notes = st.notes
      this.checked = true
      this.error = ''
    } catch (e) {
      if (!quiet) this.error = errorText(e)
    } finally {
      this.checking = false
    }
  }

  async install() {
    if (this.installing || !this.available) return
    this.installing = true
    this.error = ''
    try {
      await UpdateService.Install() // the app restarts if this succeeds
    } catch (e) {
      this.error = errorText(e)
      this.installing = false
    }
  }
}

export const update = new UpdateStore()
