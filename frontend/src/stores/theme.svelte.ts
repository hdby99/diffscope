// Theme store: the colour theme of the whole app. The colours themselves are
// CSS variables, in styles/app.css (the default) and styles/themes.css.
import { WorkspaceService } from '../lib/api'

export const themes = [
  { id: '', name: 'Native Mac', note: 'Frosted sidebar and your system accent colour' },
  { id: 'graphite', name: 'Graphite', note: 'Near black and quiet, so changes stand out' },
  { id: 'github-dark', name: 'GitHub Dark', note: 'Familiar from pull request review' },
  { id: 'catppuccin-mocha', name: 'Catppuccin Mocha', note: 'Soft pastels' },
  { id: 'tokyo-night', name: 'Tokyo Night', note: 'Cool blue' },
  { id: 'rose-pine', name: 'Rosé Pine', note: 'Warm and muted' },
]

class ThemeStore {
  id = $state('')
  private chosen = false

  get name() {
    return themes.find((t) => t.id === this.id)?.name ?? themes[0].name
  }

  /** Show a theme without saving it (the picker's live preview). */
  preview(id: string) {
    const el = document.documentElement
    if (id && themes.some((t) => t.id === id)) el.dataset.theme = id
    else delete el.dataset.theme
  }

  set(id: string) {
    this.chosen = true
    this.id = id
    this.preview(id)
    void WorkspaceService.SetTheme(id)
  }

  async load() {
    const saved = await WorkspaceService.Theme().catch(() => '')
    if (this.chosen) return // picked while we were loading
    this.id = themes.some((t) => t.id === saved) ? saved : ''
    this.preview(this.id)
  }
}

export const theme = new ThemeStore()
