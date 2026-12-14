// Layout store: sidebar tab and width, and which overlays are open.
export type SidebarTab = 'files' | 'search' | 'changes'

class LayoutStore {
  sidebarTab = $state<SidebarTab>('files')
  sidebarWidth = $state(280)
  quickOpen = $state(false)
  switcher = $state(false)
  /** Repository whose "Compare with" branch picker is open, or null. */
  basePicker = $state<string | null>(null)
  themePicker = $state(false)
  updateDialog = $state(false)
  /** Bumped to ask the search box to take keyboard focus. */
  focusSearch = $state(0)

  showTab(tab: SidebarTab) {
    this.sidebarTab = tab
    if (tab === 'search') this.focusSearch++
  }
}

export const layout = new LayoutStore()
