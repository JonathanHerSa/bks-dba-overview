import {
  addNotificationListener,
  clipboard,
  confirm,
  getAppInfo,
  getConnectionInfo,
  getPrimaryKeys,
  getSchemas,
  getTableIndexes,
  getTables,
  getViewContext,
  noty,
  openTab,
  removeNotificationListener,
  requestFileSave,
  runQuery,
  type AppInfo,
  type AppTheme,
  type ConnectionInfo,
  type DatabaseType,
  type PluginViewContext,
  type QueryResult,
} from '@beekeeperstudio/plugin'
import type { SupportedEngine } from '../types/dba'

export function normalizeEngine(dbType: DatabaseType): SupportedEngine | null {
  return dbType ?? null
}

export function applyHostTheme(theme: AppTheme): void {
  const styleId = 'bks-host-theme'
  let styleEl = document.getElementById(styleId) as HTMLStyleElement | null
  if (!styleEl) {
    styleEl = document.createElement('style')
    styleEl.id = styleId
    document.head.appendChild(styleEl)
  }

  const rawCss = theme?.cssString?.trim() ?? ''
  if (rawCss) {
    // Beekeeper Studio sends raw CSS declarations (e.g. "--bg-base: #...;") without a selector block.
    styleEl.textContent = rawCss.includes('{') ? rawCss : `:root {\n${rawCss}\n}`
  }

  if (theme?.type) {
    document.documentElement.dataset.theme = theme.type
    document.documentElement.style.colorScheme = theme.type === 'light' ? 'light' : 'dark'
  }
}

export async function execQuery(sql: string): Promise<QueryResult> {
  const res = await runQuery(sql)
  if (res.error) {
    const message = res.error instanceof Error ? res.error.message : String(res.error)
    throw new Error(message)
  }
  return res.results[0] ?? { fields: [], rows: [] }
}

export async function copyToClipboard(text: string): Promise<void> {
  await clipboard.writeText(text)
  await noty.success('Copied to clipboard')
}

export async function openQueryTab(query: string): Promise<void> {
  await openTab('query', { query })
}

async function openTableTabWithFallback(
  openFn: (schema?: string) => Promise<void>,
  schema?: string,
): Promise<void> {
  try {
    await openFn(schema)
  } catch (err) {
    if (schema) {
      try {
        await openFn(undefined)
        return
      } catch (fallbackErr) {
        const msg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)
        await noty.error(msg)
        return
      }
    }
    const msg = err instanceof Error ? err.message : String(err)
    await noty.error(msg)
  }
}

export async function openTableDataTab(name: string, schema?: string): Promise<void> {
  await openTableTabWithFallback((s) => openTab('tableTable', { name, schema: s }), schema)
}

export async function openTableStructureTab(name: string, schema?: string): Promise<void> {
  await openTableTabWithFallback((s) => openTab('tableStructure', { name, schema: s }), schema)
}

export async function saveTextFile(
  fileName: string,
  data: string,
  extension: 'csv' | 'json',
): Promise<void> {
  await requestFileSave({
    fileName,
    data,
    encoding: 'utf8',
    filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
  })
}

export {
  addNotificationListener,
  clipboard,
  confirm,
  getAppInfo,
  getConnectionInfo,
  getPrimaryKeys,
  getSchemas,
  getTableIndexes,
  getTables,
  getViewContext,
  noty,
  openTab,
  removeNotificationListener,
  requestFileSave,
  type AppInfo,
  type AppTheme,
  type ConnectionInfo,
  type PluginViewContext,
}
