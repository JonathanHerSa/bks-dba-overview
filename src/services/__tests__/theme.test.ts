import type { AppTheme } from '@beekeeperstudio/plugin'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@beekeeperstudio/plugin', () => ({
  addNotificationListener: vi.fn(),
  clipboard: { writeText: vi.fn() },
  confirm: vi.fn(),
  getAppInfo: vi.fn(),
  getConnectionInfo: vi.fn(),
  getPrimaryKeys: vi.fn(),
  getSchemas: vi.fn(),
  getTableIndexes: vi.fn(),
  getTables: vi.fn(),
  getViewContext: vi.fn(),
  noty: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
  openTab: vi.fn(),
  removeNotificationListener: vi.fn(),
  requestFileSave: vi.fn(),
  runQuery: vi.fn(),
}))

import { applyHostTheme } from '../beekeeper'

describe('applyHostTheme', () => {
  let styleEl: { id: string; textContent: string | null } | null
  let appendChild: ReturnType<typeof vi.fn>
  let mockDocument: {
    head: { appendChild: ReturnType<typeof vi.fn> }
    documentElement: { dataset: Record<string, string>; style: { colorScheme: string } }
    getElementById: (id: string) => typeof styleEl
    createElement: (tag: string) => NonNullable<typeof styleEl>
  }

  beforeEach(() => {
    styleEl = null
    appendChild = vi.fn((el) => {
      styleEl = el
      return el
    })
    mockDocument = {
      head: { appendChild },
      documentElement: { dataset: {}, style: { colorScheme: '' } },
      getElementById: (id: string) => (styleEl && styleEl.id === id ? styleEl : null),
      createElement: () => ({ id: '', textContent: '' }),
    }
    vi.stubGlobal('document', mockDocument)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('wraps raw CSS variable declarations in :root', () => {
    const theme = {
      type: 'light',
      palette: {},
      cssString: '--theme-bg: #faf5ff; --text-dark: #2e1065;',
    } as AppTheme

    applyHostTheme(theme)

    expect(appendChild).toHaveBeenCalledTimes(1)
    expect(styleEl?.id).toBe('bks-host-theme')
    expect(styleEl?.textContent).toBe(':root {\n--theme-bg: #faf5ff; --text-dark: #2e1065;\n}')
    expect(mockDocument.documentElement.dataset.theme).toBe('light')
    expect(mockDocument.documentElement.style.colorScheme).toBe('light')
  })

  it('preserves cssString that already contains a selector block and reuses style element', () => {
    applyHostTheme({
      type: 'dark',
      palette: {},
      cssString: '--theme-bg: #111111;',
    } as AppTheme)

    applyHostTheme({
      type: 'dark',
      palette: {},
      cssString: ':root { --theme-bg: #222222; }',
    } as AppTheme)

    expect(appendChild).toHaveBeenCalledTimes(1)
    expect(styleEl?.textContent).toBe(':root { --theme-bg: #222222; }')
    expect(mockDocument.documentElement.dataset.theme).toBe('dark')
    expect(mockDocument.documentElement.style.colorScheme).toBe('dark')
  })
})
