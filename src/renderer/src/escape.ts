// Esc fecha a camada de cima (#207): modais, popovers e menus se empilham na ordem em que abrem;
// cada Esc fecha só a última. Quem trata o Esc por dentro (lista aberta, autocomplete, busca do
// editor) chama preventDefault e tem prioridade. Sem camada aberta, cancela o envio em curso.

import { useEffect, useRef } from 'react'

const stack: { close: () => void }[] = []

/** registra uma camada enquanto `on`; o Esc chama `close` se ela for a de cima */
export function useEscape(close: () => void, on = true): void {
  const ref = useRef(close)
  ref.current = close
  useEffect(() => {
    if (!on) return
    const layer = { close: () => ref.current() }
    stack.push(layer)
    return () => {
      const i = stack.lastIndexOf(layer)
      if (i >= 0) stack.splice(i, 1)
    }
  }, [on])
}

/** trata o Esc; true = fechou alguma camada */
export function escapeTop(e: KeyboardEvent): boolean {
  if (e.key !== 'Escape' || e.defaultPrevented) return false
  const top = stack.at(-1)
  if (!top) return false
  e.preventDefault()
  top.close()
  return true
}
