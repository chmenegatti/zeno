// SOAP (#179): body tipo SOAP 1.1 (text/xml + header SOAPAction) ou 1.2 (application/soap+xml com
// action= no Content-Type). Os headers ficam explícitos no request, então export e geração de código
// levam tudo sem tratamento especial.
import type { KV } from './types'

export type SoapVersion = '1.1' | '1.2'

export const SOAP_MIME: Record<SoapVersion, string> = { '1.1': 'text/xml', '1.2': 'application/soap+xml' }

export function soapVersion(mime: string | null | undefined): SoapVersion | null {
  const m = (mime ?? '').split(';')[0].trim().toLowerCase()
  return m === 'text/xml' ? '1.1' : m === 'application/soap+xml' ? '1.2' : null
}

const ENV: Record<SoapVersion, [string, string]> = {
  '1.1': ['soapenv', 'http://schemas.xmlsoap.org/soap/envelope/'],
  '1.2': ['soap', 'http://www.w3.org/2003/05/soap-envelope']
}

export function soapEnvelope(v: SoapVersion): string {
  const [p, ns] = ENV[v]
  return `<${p}:Envelope xmlns:${p}="${ns}">\n   <${p}:Header/>\n   <${p}:Body>\n      \n   </${p}:Body>\n</${p}:Envelope>\n`
}

const find = (hs: KV[], name: string) => hs.find((h) => h.name.trim().toLowerCase() === name.toLowerCase())
const unquote = (s: string) => s.trim().replace(/^"(.*)"$/, '$1')

/** action do request: header SOAPAction (1.1) ou parâmetro action= do Content-Type (1.2) */
export function soapAction(headers: KV[], v: SoapVersion): string {
  if (v === '1.1') return unquote(find(headers, 'SOAPAction')?.value ?? '')
  const ct = find(headers, 'Content-Type')?.value ?? ''
  const m = /;\s*action\s*=\s*(?:"([^"]*)"|([^;]*))/i.exec(ct)
  return (m?.[1] ?? m?.[2] ?? '').trim()
}

/** headers com Content-Type e action da versão (troca de versão leva a action junto) */
export function soapHeaders(headers: KV[], v: SoapVersion, action: string): KV[] {
  const ct = v === '1.1' ? 'text/xml; charset=utf-8' : `application/soap+xml; charset=utf-8${action ? `; action="${action}"` : ''}`
  const out = headers.filter((h) => {
    const n = h.name.trim().toLowerCase()
    return n !== 'content-type' && !(v === '1.2' && n === 'soapaction')
  })
  const before = headers.findIndex((h) => h.name.trim().toLowerCase() === 'content-type')
  out.splice(before < 0 ? out.length : Math.min(before, out.length), 0, { name: 'Content-Type', value: ct, enabled: true })
  if (v === '1.1') {
    const sa = find(out, 'SOAPAction')
    const value = `"${action}"`
    if (sa) return out.map((h) => (h === sa ? { ...h, value } : h))
    out.push({ name: 'SOAPAction', value, enabled: true })
  }
  return out
}

export interface SoapFault {
  code: string
  reason: string
  detail: string
}

const inner = (xml: string, local: string): string | null => {
  const m = new RegExp(`<(?:[\\w.-]+:)?${local}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${local}>`).exec(xml)
  return m ? m[1] : null
}
const plain = (s: string | null) =>
  (s ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()

/** Fault de um envelope SOAP 1.1 (faultcode/faultstring/detail) ou 1.2 (Code/Reason/Detail); null se não for */
export function soapFault(body: string): SoapFault | null {
  if (!/<(?:[\w.-]+:)?Envelope[\s>]/.test(body)) return null
  const f = inner(body, 'Fault')
  if (f == null) return null
  const code = inner(f, 'faultcode') ?? inner(inner(f, 'Code') ?? '', 'Value')
  const reason = inner(f, 'faultstring') ?? inner(inner(f, 'Reason') ?? '', 'Text')
  const detail = inner(f, 'detail') ?? inner(f, 'Detail')
  return { code: plain(code), reason: plain(reason), detail: plain(detail) }
}
