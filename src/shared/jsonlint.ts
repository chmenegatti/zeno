// Validação do body JSON enquanto digita (#219): acha o 1º erro com posição (o JSON.parse do WebKit
// não diz onde), explica e sugere uma correção que dá pra aplicar com um clique. {{ variáveis }} e
// {% tags %} valem como valor fora de string, como no Insomnia e no beautifyJson.

import { t } from './i18n'

export interface JsonChange {
  from: number
  to: number
  insert: string
}
export interface JsonIssue {
  from: number
  to: number
  message: string
  fix?: { label: string; changes: JsonChange[] }
}

const TAG = /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/y

/** troca as tags por texto do mesmo tamanho: fora de string vira o número 0, dentro vira x */
export function maskTags(text: string): string {
  let out = ''
  let inStr = false
  for (let i = 0; i < text.length; ) {
    TAG.lastIndex = i
    const m = text[i] === '{' ? TAG.exec(text) : null
    if (m) {
      out += inStr ? 'x'.repeat(m[0].length) : '0' + ' '.repeat(m[0].length - 1)
      i += m[0].length
      continue
    }
    const c = text[i]
    if (inStr && c === '\\') {
      out += c + (text[i + 1] ?? '')
      i += 2
      continue
    }
    if (c === '"') inStr = !inStr
    else if (c === '\n') inStr = false
    out += c
    i++
  }
  return out
}

/** linha e coluna (contando de 1) */
export function lineCol(text: string, pos: number): { line: number; col: number } {
  const before = text.slice(0, pos)
  const line = before.split('\n').length
  return { line, col: pos - before.lastIndexOf('\n') }
}

/** aplica as mudanças (de trás pra frente, pra não deslocar as posições) */
export function applyChanges(text: string, changes: JsonChange[]): string {
  return [...changes].sort((a, b) => b.from - a.from).reduce((s, c) => s.slice(0, c.from) + c.insert + s.slice(c.to), text)
}

class Stop {
  constructor(readonly issue: JsonIssue) {}
}

const IDENT = /[A-Za-z_$][\w$]*/y
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
const LITERAL_FIX: Record<string, string> = { True: 'true', False: 'false', None: 'null', TRUE: 'true', FALSE: 'false', NULL: 'null', Null: 'null', undefined: 'null', NaN: 'null', Infinity: 'null' }

/** 1º erro do JSON, ou null se está válido (ou vazio) */
export function checkJson(src: string): JsonIssue | null {
  if (!src.trim()) return null
  const s = maskTags(src)
  const n = s.length
  let i = 0
  const closers: string[] = []

  const stop = (from: number, message: string, fix?: JsonIssue['fix'], to = from + 1): never => {
    throw new Stop({ from: Math.min(from, n), to: Math.min(Math.max(to, from), n), message, fix })
  }
  const show = (c: string | undefined): string => (c === undefined ? t('o fim do texto') : c === '\n' ? t('quebra de linha') : `"${c}"`)

  // texto acabou com algo aberto: fecha o que faltar (e tira a vírgula pendurada no fim)
  const incomplete = (): never => {
    const end = s.trimEnd().length
    const changes: JsonChange[] = []
    if (s[end - 1] === ',') changes.push({ from: end - 1, to: end, insert: '' })
    const close = [...closers].reverse().join('')
    changes.push({ from: end, to: end, insert: close })
    return stop(end, t('JSON incompleto: falta fechar {close}', { close }), { label: t('Fechar com {close}', { close }), changes }, end)
  }

  const ws = (): void => {
    for (;;) {
      while (i < n && /\s/.test(s[i])) i++
      if (s[i] === '/' && s[i + 1] === '/') {
        const end = s.indexOf('\n', i)
        const to = end < 0 ? n : end
        stop(i, t('Comentário não é permitido em JSON'), { label: t('Remover comentário'), changes: [{ from: i, to, insert: '' }] }, to)
      }
      if (s[i] === '/' && s[i + 1] === '*') {
        const end = s.indexOf('*/', i + 2)
        const to = end < 0 ? n : end + 2
        stop(i, t('Comentário não é permitido em JSON'), { label: t('Remover comentário'), changes: [{ from: i, to, insert: '' }] }, to)
      }
      return
    }
  }

  // 'texto' → "texto"
  const singleQuoted = (): never => {
    const from = i
    let j = i + 1
    while (j < n && s[j] !== "'" && s[j] !== '\n') j += s[j] === '\\' ? 2 : 1
    if (s[j] !== "'") return stop(from, t('Use aspas duplas em JSON'))
    const inner = src.slice(from + 1, j).replace(/\\'/g, "'")
    return stop(from, t('Use aspas duplas em JSON'), { label: t('Trocar por aspas duplas'), changes: [{ from, to: j + 1, insert: JSON.stringify(inner) }] }, j + 1)
  }

  const string = (): void => {
    const from = i
    i++
    for (;;) {
      const c = s[i]
      if (c === undefined || c === '\n') {
        stop(from, t('Texto sem as aspas de fechamento'), { label: t('Fechar as aspas'), changes: [{ from: i, to: i, insert: '"' }] }, i)
      }
      if (c === '"') {
        i++
        return
      }
      if (c === '\\') {
        const e = s[i + 1]
        if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) i += 6
        else if (e !== undefined && '"\\/bfnrt'.includes(e)) i += 2
        else stop(i, t('Escape inválido: {seq}', { seq: `\\${e ?? ''}` }), { label: t('Escapar a barra invertida'), changes: [{ from: i, to: i + 1, insert: '\\\\' }] }, i + 2)
        continue
      }
      if (c < ' ') {
        const esc = c === '\t' ? '\\t' : c === '\r' ? '\\r' : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
        stop(i, t('Caractere de controle dentro do texto'), { label: t('Trocar por {esc}', { esc }), changes: [{ from: i, to: i + 1, insert: esc }] })
      }
      i++
    }
  }

  const startsValue = (c: string | undefined): boolean => c !== undefined && /["'{[\-0-9A-Za-z_$]/.test(c)

  const value = (): void => {
    ws()
    const c = s[i]
    if (c === undefined) return incomplete()
    if (c === '{') return object()
    if (c === '[') return array()
    if (c === '"') return string()
    if (c === "'") return singleQuoted()
    if (c === '-' || (c >= '0' && c <= '9')) {
      NUMBER.lastIndex = i
      const m = NUMBER.exec(s)
      if (!m || /[\d.]/.test(s[i + m[0].length] ?? '')) {
        const bad = /^-?[\d.eE+-]+/.exec(s.slice(i))?.[0] ?? c
        return stop(i, t('Número inválido: {num}', { num: bad }), undefined, i + bad.length)
      }
      i += m[0].length
      return
    }
    if (c === '.' || c === '+') {
      const bad = /^[.+][\d.eE+-]*/.exec(s.slice(i))?.[0] ?? c
      const ok = c === '.' ? `0${bad}` : bad.slice(1)
      if (!Number.isNaN(Number(ok)) && ok) return stop(i, t('Número inválido: {num}', { num: bad }), { label: t('Trocar por {v}', { v: ok }), changes: [{ from: i, to: i + bad.length, insert: ok }] }, i + bad.length)
      return stop(i, t('Número inválido: {num}', { num: bad }), undefined, i + bad.length)
    }
    IDENT.lastIndex = i
    const id = IDENT.exec(s)?.[0]
    if (id) {
      const to = i + id.length
      if (id === 'true' || id === 'false' || id === 'null') {
        i = to
        return
      }
      const fixed = LITERAL_FIX[id]
      if (fixed) return stop(i, t('{word} não existe em JSON', { word: id }), { label: t('Trocar por {v}', { v: fixed }), changes: [{ from: i, to, insert: fixed }] }, to)
      return stop(i, t('Texto sem aspas: {word}', { word: id }), { label: t('Pôr entre aspas'), changes: [{ from: i, to, insert: `"${id}"` }] }, to)
    }
    return stop(i, t('Esperava um valor, veio {got}', { got: show(c) }))
  }

  // depois de um item: vírgula, fecha, ou erro com a correção mais provável
  const after = (close: string, prevEnd: number, isKey: () => boolean): 'more' | 'done' => {
    ws()
    const c = s[i]
    if (c === ',') {
      i++
      return 'more'
    }
    if (c === close) {
      i++
      closers.pop()
      return 'done'
    }
    if (c === undefined) return incomplete()
    if ((c === '}' || c === ']') && c !== close) {
      return stop(i, t('Esperava {want}, veio {got}', { want: `"${close}"`, got: show(c) }), { label: t('Trocar por {v}', { v: close }), changes: [{ from: i, to: i + 1, insert: close }] })
    }
    if (isKey() || startsValue(c)) {
      return stop(prevEnd, t('Falta vírgula entre os itens'), { label: t('Inserir vírgula'), changes: [{ from: prevEnd, to: prevEnd, insert: ',' }] }, i + 1)
    }
    return stop(i, t('Esperava "," ou {want}, veio {got}', { want: `"${close}"`, got: show(c) }))
  }

  const trailingComma = (comma: number): never =>
    stop(comma, t('Vírgula sobrando antes de fechar'), { label: t('Remover a vírgula'), changes: [{ from: comma, to: comma + 1, insert: '' }] })

  const object = (): void => {
    i++
    closers.push('}')
    ws()
    if (s[i] === '}') {
      i++
      closers.pop()
      return
    }
    let comma = -1
    for (;;) {
      ws()
      const c = s[i]
      const keyFrom = i
      if (c === '"') string()
      else if (c === "'") singleQuoted()
      else if (c === '}' && comma >= 0) trailingComma(comma)
      else if (c === undefined) incomplete()
      else {
        IDENT.lastIndex = i
        const id = IDENT.exec(s)?.[0]
        if (id) stop(i, t('Chave sem aspas: {word}', { word: id }), { label: t('Pôr entre aspas'), changes: [{ from: i, to: i + id.length, insert: `"${id}"` }] }, i + id.length)
        stop(i, t('Esperava uma chave entre aspas, veio {got}', { got: show(c) }))
      }
      const keyEnd = i
      ws()
      if (s[i] !== ':') {
        if (s[i] === undefined) incomplete()
        if (startsValue(s[i])) stop(keyEnd, t('Falta ":" depois da chave'), { label: t('Inserir ":"'), changes: [{ from: keyEnd, to: keyEnd, insert: ':' }] }, i + 1)
        stop(i, t('Esperava ":" depois da chave {key}, veio {got}', { key: src.slice(keyFrom, keyEnd), got: show(s[i]) }))
      }
      i++
      value()
      const end = i
      const next = after('}', end, () => s[i] === '"')
      if (next === 'done') return
      comma = i - 1
    }
  }

  const array = (): void => {
    i++
    closers.push(']')
    ws()
    if (s[i] === ']') {
      i++
      closers.pop()
      return
    }
    for (;;) {
      ws()
      if (s[i] === ']') {
        // só chega aqui depois de uma vírgula
        let k = i - 1
        while (k >= 0 && s[k] !== ',') k--
        trailingComma(k)
      }
      value()
      const next = after(']', i, () => false)
      if (next === 'done') return
    }
  }

  try {
    value()
    ws()
    if (i < n) {
      const c = s[i]
      if (c === '}' || c === ']') return { from: i, to: i + 1, message: t('{got} sobrando depois do fim do JSON', { got: show(c) }), fix: { label: t('Remover {got}', { got: show(c) }), changes: [{ from: i, to: i + 1, insert: '' }] } }
      return { from: i, to: n, message: t('Texto depois do fim do JSON') }
    }
    return null
  } catch (e) {
    if (e instanceof Stop) return e.issue
    throw e
  }
}
