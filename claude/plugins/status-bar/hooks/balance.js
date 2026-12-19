export const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance'

const DEEPSEEK_HOST = 'api.deepseek.com'
const DECIMAL_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed !== '') return trimmed
    }
  }
  return undefined
}

export async function sha256Hex(value) {
  if (typeof crypto !== 'undefined' && crypto?.subtle?.digest) {
    const bytes = new TextEncoder().encode(value)
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < value.length; i += 1) {
    const ch = value.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0')
}

export function balanceCacheKey(url, tokenHash) {
  return `deepseek:balance:${url}:${tokenHash}`
}

export function isValidBalance(value) {
  if (!value || typeof value !== 'object') return false
  if (typeof value.available !== 'boolean') return false
  if (!Array.isArray(value.wallets) || value.wallets.length === 0) return false
  return value.wallets.every(
    (wallet) =>
      wallet &&
      typeof wallet === 'object' &&
      typeof wallet.currency === 'string' &&
      wallet.currency !== '' &&
      typeof wallet.total === 'number' &&
      Number.isFinite(wallet.total),
  )
}

function parseStrictBalanceNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!DECIMAL_NUMBER_RE.test(trimmed)) return undefined
  const total = Number(trimmed)
  return Number.isFinite(total) ? total : undefined
}

export function isDeepSeekBaseUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') return false
  try {
    const parsed = new URL(value.trim())
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === DEEPSEEK_HOST &&
      (parsed.port === '' || parsed.port === '443')
    )
  } catch {
    return false
  }
}

export function resolveDeepSeekConfig({
  envBaseUrl,
  settingsBaseUrl,
  envToken,
  settingsToken,
  envApiKey,
  settingsApiKey,
  envDeepSeekKey,
  settingsDeepSeekKey,
} = {}) {
  const baseUrl = firstNonEmpty(envBaseUrl, settingsBaseUrl)
  if (!isDeepSeekBaseUrl(baseUrl)) return null
  const token = firstNonEmpty(
    envToken,
    settingsToken,
    envApiKey,
    settingsApiKey,
    envDeepSeekKey,
    settingsDeepSeekKey,
  )
  if (!token) return null
  return { url: DEEPSEEK_BALANCE_URL, token }
}

export function parseDeepSeekBalance(text) {
  if (typeof text !== 'string' || text.trim() === '') return undefined
  let body
  try {
    body = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return undefined
  }
  if (!body || typeof body !== 'object' || !Array.isArray(body.balance_infos)) return undefined
  const wallets = []
  for (const info of body.balance_infos) {
    if (!info || typeof info !== 'object') continue
    const total = parseStrictBalanceNumber(info.total_balance)
    if (total === undefined) continue
    const currency =
      typeof info.currency === 'string' && info.currency.trim() !== ''
        ? info.currency.trim().toUpperCase()
        : 'CNY'
    wallets.push({ currency, total })
  }
  if (wallets.length === 0) return undefined
  return {
    available: body.is_available === true,
    wallets,
  }
}

export function pickPrimaryWallets(wallets) {
  if (!Array.isArray(wallets) || wallets.length === 0) return []
  const positive = wallets.filter((wallet) => wallet.total > 0)
  if (positive.length > 0) return positive
  const cny = wallets.find((wallet) => wallet.currency === 'CNY')
  return [cny || wallets[0]]
}

export function formatWallet({ currency, total }) {
  const safe = Number.isFinite(total) ? total : 0
  const absText = Math.abs(safe).toFixed(2)
  const sign = safe < 0 && absText !== '0.00' ? '-' : ''
  if (currency === 'CNY') return `${sign}¥${absText}`
  if (currency === 'USD') return `${sign}$${absText}`
  return `${sign}${currency} ${absText}`
}

function walletColor({ currency, total }) {
  if (!Number.isFinite(total) || total <= 0) return 'red'
  if (currency === 'USD') {
    if (total < 1) return 'red'
    if (total < 5) return 'yellow'
    return 'green'
  }
  if (total < 5) return 'red'
  if (total < 20) return 'yellow'
  return 'green'
}

export function balanceColorFor(balance) {
  if (!balance || !Array.isArray(balance.wallets) || balance.wallets.length === 0) return undefined
  if (!balance.available) return 'red'
  const colors = pickPrimaryWallets(balance.wallets).map(walletColor)
  if (colors.includes('green')) return 'green'
  if (colors.includes('yellow')) return 'yellow'
  return 'red'
}

export function composeBalance({ balance, columns, showLabel = columns >= 50 }) {
  if (!balance || !Array.isArray(balance.wallets) || balance.wallets.length === 0) return []
  if (columns < 30) return []
  const selected = pickPrimaryWallets(balance.wallets)
  const amount = selected.map(formatWallet).join(' / ')
  const color = balanceColorFor(balance)
  const runs = []
  // The right-hand status names the model beside the amount, so it leaves the
  // `DeepSeek ` label out and keeps only the colored figure.
  if (showLabel) runs.push({ text: 'DeepSeek ', dimColor: true })
  runs.push({ text: amount, color })
  return runs
}
