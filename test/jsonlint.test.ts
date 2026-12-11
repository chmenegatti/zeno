import { describe, expect, it } from 'vitest'
import { applyChanges, checkJson, lineCol, maskTags } from '../src/shared/jsonlint'
import { setLang } from '../src/shared/i18n'

setLang('pt')

/** aplica a correção sugerida até ficar válido (ou acabar a sugestão) */
function fixAll(text: string, max = 10): string {
  for (let k = 0; k < max; k++) {
    const e = checkJson(text)
    if (!e) return text
    if (!e.fix) throw new Error(`sem correção: ${e.message}`)
    text = applyChanges(text, e.fix.changes)
  }
  return text
}

describe('validação do JSON do body', () => {
  it('válido, vazio e com variáveis', () => {
    expect(checkJson('')).toBeNull()
    expect(checkJson('  \n')).toBeNull()
    expect(checkJson('{"a": [1, -2.5e3, true, null, {"b": "x\\n\\u00e9"}]}')).toBeNull()
    expect(checkJson('{"id": {{ id }}, "token": "Bearer {{ token }}", "n": {% uuid \'v4\' %}}')).toBeNull()
    expect(checkJson('[{{ a }}, "{% now %}"]')).toBeNull()
  })

  it('máscara mantém o tamanho', () => {
    const s = '{"a": {{ x }}, "b": "{{ y }}"}'
    expect(maskTags(s)).toHaveLength(s.length)
  })

  it('vírgula sobrando', () => {
    const s = '{\n  "a": 1,\n}'
    const e = checkJson(s)!
    expect(e.message).toMatch(/Vírgula sobrando/)
    expect(lineCol(s, e.from)).toEqual({ line: 2, col: 9 })
    expect(applyChanges(s, e.fix!.changes)).toBe('{\n  "a": 1\n}')
    expect(fixAll('[1, 2,]')).toBe('[1, 2]')
  })

  it('falta vírgula', () => {
    const s = '{\n  "a": 1\n  "b": 2\n}'
    const e = checkJson(s)!
    expect(e.message).toMatch(/Falta vírgula/)
    expect(applyChanges(s, e.fix!.changes)).toBe('{\n  "a": 1,\n  "b": 2\n}')
    expect(fixAll('[1 2 3]')).toBe('[1, 2, 3]')
  })

  it('chave sem aspas, aspas simples e dois-pontos', () => {
    expect(fixAll('{nome: "ana"}')).toBe('{"nome": "ana"}')
    expect(fixAll("{'nome': 'd\\'ávila'}")).toBe('{"nome": "d\'ávila"}')
    expect(fixAll('{"a" 1}')).toBe('{"a": 1}')
  })

  it('literais de Python/JS, comentários, texto sem aspas', () => {
    expect(fixAll('{"a": True, "b": None, "c": undefined}')).toBe('{"a": true, "b": null, "c": null}')
    expect(fixAll('{\n  // id\n  "a": 1 /* x */\n}')).toBe('{\n  \n  "a": 1 \n}')
    expect(fixAll('{"a": ativo}')).toBe('{"a": "ativo"}')
  })

  it('aberto no fim, fechamento trocado e sobrando', () => {
    expect(fixAll('{"a": [1, {"b": 2')).toBe('{"a": [1, {"b": 2}]}')
    expect(fixAll('{"a": [1, 2,')).toBe('{"a": [1, 2]}')
    expect(fixAll('{"a": [1, 2}}')).toBe('{"a": [1, 2]}')
    expect(fixAll('{"a": 1}}')).toBe('{"a": 1}')
    expect(checkJson('{"a": 1} x')!.fix).toBeUndefined()
  })

  it('strings e números', () => {
    expect(fixAll('{"a": "sem fim\n}')).toBe('{"a": "sem fim"\n}')
    expect(fixAll('{"p": "C:\\dados"}')).toBe('{"p": "C:\\\\dados"}')
    expect(fixAll('{"a": "x\ty"}')).toBe('{"a": "x\\ty"}')
    expect(fixAll('{"a": .5, "b": +1}')).toBe('{"a": 0.5, "b": 1}')
    expect(checkJson('{"a": 01}')!.message).toMatch(/Número inválido/)
  })

  it('correções produzem JSON que o parse aceita', () => {
    for (const s of ['{a: 1, b: [1 2], c: \'x\',}', "[True, None, {'k': v}", '{"a": 1 "b": 2,']) {
      expect(() => JSON.parse(fixAll(s))).not.toThrow()
    }
  })
})
