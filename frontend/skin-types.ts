import type { LauncherBridge } from './launcher-types'

export type SkinModel = 'classic' | 'slim'
export type SkinSite = 'little' | 'ely' | 'namemc' | 'skindex'

export interface SkinAccount {
  id: string
  name: string
  type: 'offline' | 'microsoft' | 'third'
  localSkin?: { id: string; model: SkinModel }
  skin?: string
  skinModel?: SkinModel
}

export interface SkinItem {
  id: string
  name: string
  thumb: string
  height: 32 | 64
  source: 'file' | 'little' | 'ely' | 'link' | 'custom' | 'microsoft'
  model: SkinModel
}

export type LocalSkin = Omit<SkinItem, 'source'> & { source: 'local' }
type DefaultSkin = { source: 'default'; id: string; name: string; model: SkinModel; height: 64; png: string }
export type RemoteSkin = (
  | { source: 'little' | 'ely'; id: string }
  | { source: 'link'; url: string; id?: never }
) & { name?: string; model?: SkinModel }
export type SkinCandidate = LocalSkin | DefaultSkin | RemoteSkin

export type SkinSort = 'latest' | 'favorites' | 'random'

export interface SkinSearchResult {
  items: { source: 'little'; id: string; name: string; model: SkinModel; creator: string; thumb: string; hd: boolean }[]
  next: boolean
  page: number
  totalPages: number | null
}

interface SkinPreview {
  png: string
  height: 32 | 64
  name?: string
  model?: SkinModel
}

interface SkinImportResult {
  items: SkinItem[]
  errors: string[]
}

interface SkinLauncher {
  call(action: 'skinList'): Promise<SkinItem[]>
  call(action: 'skinImport'): Promise<SkinImportResult>
  call(action: 'skinSearch', payload: { keyword: string; page: number; order: SkinSort }): Promise<SkinSearchResult>
  call(action: 'skinPageCount', payload: { keyword: string }): Promise<number>
  call(action: 'skinPreview', payload: LocalSkin | RemoteSkin): Promise<SkinPreview>
  call(action: 'skinSave', payload: RemoteSkin): Promise<SkinItem>
  call(action: 'skinCreate', payload: { png: string; name: string; model: SkinModel }): Promise<SkinItem>
  call(action: 'skinExport', payload: { png: string; name: string }): Promise<boolean>
  call(action: 'skinApply', payload: { accountId: string; id: string | null; model: SkinModel }): Promise<void>
  call(action: 'skinRemove', payload: { id: string }): Promise<void>
  call(action: 'skinSite', payload: { key: SkinSite }): Promise<void>
  importDroppedSkins(files: File[]): Promise<SkinImportResult>
}

declare global {
  interface Window {
    launcher: SkinLauncher & LauncherBridge
    skinview3d?: Pick<typeof import('skinview3d'), 'SkinViewer' | 'IdleAnimation' | 'FunctionAnimation'>
  }
}
