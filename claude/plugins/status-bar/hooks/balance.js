export const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance'

const DEEPSEEK_HOST = 'api.deepseek.com'

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed !== '') return trimmed
    }
  }
  return undefined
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
    const total = Number.parseFloat(info.total_balance)
    if (!Number.isFinite(total)) continue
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
  const value = Number.isFinite(total) ? total.toFixed(2) : '0.00'
  if (currency === 'CNY') return `¥${value}`
  if (currency === 'USD') return `$${value}`
  return `${currency} ${value}`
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
