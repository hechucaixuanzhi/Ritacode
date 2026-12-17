export function clean(x: unknown, limit = 32000) {
  return String(x ?? '')
    .replace(/(?:bearer\s+|sk-|ghp_|eyJ[a-z0-9_-]{8,}\.)[\w.+\/=-]{6,}/gi, '[已隐藏]')
    .replace(
      /((?:api[_-]?key|access[_-]?token|authorization|cookie|password|refresh[_-]?token|secret|oauth[_-]?token)["']?\s*[:=]\s*)[^\n,}]+/gi,
      '$1[已隐藏]',
    )
    .replace(/https?:\/\/[^\s]*[?&](?:token|code|key|state|signature)=[^\s]+/gi, '[授权地址已隐藏]')
    .slice(0, limit)
}
