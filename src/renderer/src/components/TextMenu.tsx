import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { EditorView } from '@uiw/react-codemirror'
import { redo, selectAll, undo } from '@codemirror/commands'
import { t } from '@shared/i18n'
import { api } from '../state'
import { kl } from '../keys'

/**
 * Menu de texto no botão direito (#189): recortar, copiar, colar, selecionar tudo (e desfazer/refazer
 * nos campos editáveis) em qualquer campo, editor CodeMirror ou texto selecionável. A webview do Wails
 * não tem menu nativo; menus próprios (sidebar, workspaces) chamam preventDefault e têm prioridade.
 */

type Field = HTMLInputElement | HTMLTextAreaElement
type Act = 'cut' | 'copy' | 'paste' | 'all' | 'undo' | 'redo'
type Target = { kind: 'field'; el: Field } | { kind: 'cm'; view: EditorView } | { kind: 'text'; el: Element }
interface Menu {
  x: number
  y: number
  target: Target
  editable: boolean
  selected: string
  secret: boolean
}

// tipos de <input> que guardam texto (checkbox, range, cor… ficam de fora)
const TEXT_INPUT = new Set(['text', 'search', 'url', 'email', 'password', 'tel', 'number', ''])

function fieldSelection(el: Field): string {
  try {
    const { selectionStart: a, selectionEnd: b } = el
    return a != null && b != null ? el.value.slice(a, b) : ''
  } catch {
    return '' // type=number/email não expõem a seleção
  }
}

/** o que está sob o clique, ou null (sem menu) */
export function menuTarget(node: EventTarget | null): Omit<Menu, 'x' | 'y'> | null {
  const el = node instanceof Element ? node : node instanceof Node ? node.parentElement : null
  if (!el) return null
  const cm = el.closest('.cm-editor')
  if (cm) {
    const view = EditorView.findFromDOM(cm as HTMLElement)
    if (view) {
      const { from, to } = view.state.selection.main
      return { target: { kind: 'cm', view }, editable: !view.state.readOnly && view.contentDOM.isContentEditable, selected: view.state.sliceDoc(from, to), secret: false }
    }
  }
  const f = el.closest('input, textarea') as Field | null
  if (f && (f instanceof HTMLTextAreaElement || TEXT_INPUT.has(f.type))) {
    return { target: { kind: 'field', el: f }, editable: !f.readOnly && !f.disabled, selected: fieldSelection(f), secret: f.type === 'password' }
  }
  const selected = window.getSelection()?.toString() ?? ''
  const md = el.closest('.md')
  if (selected || md) return { target: { kind: 'text', el: md ?? el }, editable: false, selected, secret: false }
  return null
}

function insert(el: Field, text: string): void {
  el.focus()
  // insertText entra no desfazer do campo e dispara o input (onChange do React)
  if (document.execCommand('insertText', false, text)) return
  const a = el.selectionStart ?? el.value.length
  el.setRangeText(text, a, el.selectionEnd ?? a, 'end')
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

async function run(m: Menu, act: Act): Promise<void> {
  const tg = m.target
  if (act === 'copy' || act === 'cut') {
    await api.copyText(m.selected)
    if (act === 'copy') return
    if (tg.kind === 'field') insert(tg.el, '')
    else if (tg.kind === 'cm') tg.view.dispatch(tg.view.state.replaceSelection(''), { userEvent: 'delete.cut' })
  } else if (act === 'paste') {
    const text = await api.readText()
    if (!text) return
    if (tg.kind === 'field') insert(tg.el, text)
    else if (tg.kind === 'cm') tg.view.dispatch(tg.view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true })
  } else if (act === 'all') {
    if (tg.kind === 'field') (tg.el.focus(), tg.el.select())
    else if (tg.kind === 'cm') selectAll(tg.view)
    else {
      const r = document.createRange()
      r.selectNodeContents(tg.el)
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(r)
    }
  } else if (tg.kind === 'field') (tg.el.focus(), document.execCommand(act))
  else if (tg.kind === 'cm') (act === 'undo' ? undo : redo)(tg.view)
  if (tg.kind === 'cm') tg.view.focus()
}

export function TextMenu() {
  const [menu, setMenu] = useState<Menu | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: 0, top: 0 })

  useEffect(() => {
    const open = (e: MouseEvent) => {
      if (e.defaultPrevented) return
      const hit = menuTarget(e.target)
      if (!hit) return
      e.preventDefault()
      setMenu({ ...hit, x: e.clientX, y: e.clientY })
    }
    const close = () => setMenu(null)
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && close()
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close()
    document.addEventListener('contextmenu', open)
    document.addEventListener('mousedown', down, true)
    document.addEventListener('keydown', key, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    document.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('contextmenu', open)
      document.removeEventListener('mousedown', down, true)
      document.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      document.removeEventListener('scroll', close, true)
    }
  }, [])

  // mantém o menu dentro da janela
  useLayoutEffect(() => {
    if (!menu || !ref.current) return
    const { width, height } = ref.current.getBoundingClientRect()
    setPos({ left: Math.max(4, Math.min(menu.x, window.innerWidth - width - 4)), top: Math.max(4, Math.min(menu.y, window.innerHeight - height - 4)) })
  }, [menu])

  if (!menu) return null
  const has = menu.selected !== '' && !menu.secret
  type Item = [string, Act, string, boolean] | null
  const ed = menu.editable
  const items = (
    [
      ed && [t('Desfazer'), 'undo', 'Ctrl+Z', true],
      ed && [t('Refazer'), 'redo', 'Ctrl+Shift+Z', true],
      ed && null,
      ed && [t('Recortar'), 'cut', 'Ctrl+X', has],
      [t('Copiar'), 'copy', 'Ctrl+C', has],
      ed && [t('Colar'), 'paste', 'Ctrl+V', true],
      null,
      [t('Selecionar tudo'), 'all', 'Ctrl+A', true]
    ] as (Item | false)[]
  ).filter((x): x is Item => x !== false)
  return (
    <div
      ref={ref}
      role="menu"
      data-textmenu
      className="fixed z-[80] min-w-[200px] rounded-lg border border-line bg-raised py-1 text-[12.5px] shadow-xl"
      style={{ left: pos.left || menu.x, top: pos.top || menu.y }}
      // não tira o foco nem a seleção do campo
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((it, i) =>
        it ? (
          <button
            key={it[1]}
            role="menuitem"
            data-act={it[1]}
            disabled={!it[3]}
            className="flex w-full items-center justify-between gap-6 px-3 py-1.5 text-left hover:bg-line disabled:text-faint disabled:hover:bg-transparent"
            onClick={() => {
              setMenu(null)
              void run(menu, it[1]).catch((err) => console.error('menu de texto', err))
            }}
          >
            <span>{it[0]}</span>
            <span className="text-[10.5px] text-faint">{kl(it[2])}</span>
          </button>
        ) : (
          <div key={`sep${i}`} className="my-1 border-t border-line" />
        )
      )}
    </div>
  )
}
