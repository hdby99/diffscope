// Workspace store: which workspace is open, and the "Recent workspaces" list.
//
// Svelte 5 "runes": a class field initialised with $state(...) is reactive.
// Any component that reads it re-renders automatically when it changes.
// $derived(...) is a value computed from other reactive values.
import { WorkspaceService, Ev, on, errorText, type Workspace, type WorkspaceSummary, type WorkspaceChangedEvent, type Root } from '../lib/api'

class WorkspaceStore {
  current = $state<Workspace | null>(null)
  recent = $state<WorkspaceSummary[]>([])
  ready = $state(false)
  error = $state('')

  rootsById = $derived(new Map<string, Root>((this.current?.roots ?? []).map((r) => [r.id, r])))

  async init() {
    on<WorkspaceChangedEvent>(Ev.WorkspaceChanged, (e) => {
      this.current = e.workspace ?? null
      void this.refreshRecent()
    })
    try {
      this.current = (await WorkspaceService.Current()) ?? null
      await this.refreshRecent()
    } catch (e) {
      this.error = errorText(e)
    }
    this.ready = true
  }

  async refreshRecent() {
    this.recent = (await WorkspaceService.List()) ?? []
  }

  // Each action below calls the Go backend. The backend then emits
  // "workspace:changed", which updates `current` via the listener above.
  private async run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    this.error = ''
    try {
      return await fn()
    } catch (e) {
      this.error = errorText(e)
    }
  }

  createFromPicker = () => this.run(() => WorkspaceService.CreateFromPicker())
  open = (id: string) => this.run(() => WorkspaceService.Open(id))
  close = () => this.run(() => WorkspaceService.Close())
  addFolder = () => this.run(() => WorkspaceService.AddFolderFromPicker())
  removeFolder = (rootId: string) => this.run(() => WorkspaceService.RemoveFolder(rootId))

  async rename(id: string, name: string) {
    await this.run(() => WorkspaceService.Rename(id, name.trim()))
    await this.refreshRecent()
  }

  async remove(id: string) {
    await this.run(() => WorkspaceService.Delete(id))
    await this.refreshRecent()
  }
}

export const workspace = new WorkspaceStore()
