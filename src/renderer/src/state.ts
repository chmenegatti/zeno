import { create } from 'zustand'
import { t } from '@shared/i18n'
import type { SendResult } from '@shared/api'
import { findNode, walk } from '@shared/tree'
import { prepare } from '@shared/prepare'
import { parseCurl } from '@shared/curl'
import { isGrpcUrl, isWsUrl, type GrpcEvent, type SSEEvent, type WsEvent } from '@shared/stream'
import type { AppState, Environment, PluginInfo, Folder, FolderDoc, RequestDoc, ResponseRecord, TreeNode, Workspace } from '@shared/types'

const api = window.zeno

interface Modal {
  kind: 'env' | 'folder' | 'workspace' | 'import' | 'prompt' | 'curl' | 'confirm' | 'code' | 'git' | 'run' | 'shortcuts' | 'prefs' | 'palette' | 'cookies' | 'plugins' | 'github' | 'workspaces' | 'trash'
  /** id do alvo (pasta/workspace) */
  id?: string
  /** github: workspaces já marcados */
  ids?: string[]
  /** run: pasta a rodar (sem = workspace inteiro) */
  folderId?: string
  title?: string
  value?: string
  message?: string
  onOk?: (value: string) => void
  /** palette: abre com os recentes (Ctrl+Tab) */
  recent?: boolean
}

export interface VarEdit {
  /** vazio = nova variável */
  name: string
  x: number
  y: number
  /** troca o badge por outra variável (só quando aberto a partir de um badge editável) */
  swap?: (name: string) => void
}

export interface NoticeAction {
  label: string
  run: () => void
}

export interface Store {
  ready: boolean
  dataDir: string
  workspaces: Workspace[]
  app: AppState
  /** histórico de respostas por request */
  responses: Record<string, ResponseRecord[]>
  /** resposta escolhida no histórico */
  selectedResponse: Record<string, string>
  sending: Record<string, boolean>
  lastSend: Record<string, Pick<SendResult, 'missing' | 'warnings' | 'scripts'>>
  modal: Modal | null
  /** editor de tag {% %}: fica por cima do modal aberto (ambientes, pasta) */
  tagEdit: { value: string; onOk: (raw: string) => void; onCancel?: () => void } | null
  /** popover de edição de variável */
  varEdit: VarEdit | null
  error: string | null
  /** aviso curto que some sozinho */
  notice: string | null
  noticeAction: NoticeAction | null
  /** badges mostram o valor da variável (Alt+Shift+U) */
  showValues: boolean
  /** lista de métodos aberta (Ctrl+Shift+L) */
  methodMenu: boolean
  /** menu de opções de envio aberto (Ctrl+Shift+Enter) */
  sendMenu: boolean
  /** plugins carregados (tags, ações) */
  plugins: PluginInfo[]
  loadPlugins(reload?: boolean): Promise<void>
  /** SSE (#6): eventos do envio em andamento (ou do último), por request */
  live: Record<string, SSEEvent[]>
  /** WebSocket (#6): log da conexão e estado, por request (só na memória) */
  wsLog: Record<string, WsEvent[]>
  wsState: Record<string, 'connecting' | 'open' | 'closed'>
  /** gRPC (#5): passos da chamada e estado (running; streaming = cliente ainda pode mandar) */
  grpcLog: Record<string, GrpcEvent[]>
  grpcState: Record<string, 'running' | 'streaming' | undefined>
  /** invoca (ou, com envio aberto, manda o body como mais uma mensagem) */
  grpcAction(id?: string, action?: 'start' | 'send' | 'closeSend' | 'cancel'): Promise<void>
  /** conecta (ou, conectado, manda o body como mensagem) */
  wsAction(id?: string, action?: 'connect' | 'send' | 'close'): Promise<void>
  /** envio agendado por request: atrasado (uma vez) ou repetindo */
  sendTimers: Record<string, { mode: 'delay' | 'repeat'; seconds: number }>

  init(): Promise<void>
  setApp(patch: Partial<AppState>): void
  setWorkspaces(ws: Workspace[]): void
  selectRequest(id: string | undefined): void
  updateRequest(req: RequestDoc): void
  flushSaves(): Promise<void>
  /** envia o request ativo (ou o id dado, mesmo que não esteja aberto) */
  sendActive(id?: string): Promise<void>
  openModal(m: Modal): void
  closeModal(): void
  showError(e: unknown): void
  /** com action, o aviso ganha um botão (ex.: Desfazer) e fica mais tempo */
  notify(msg: string, action?: NoticeAction): void
  run<T>(p: Promise<T>): Promise<T | undefined>
}

// ---------- helpers ----------

function replaceNode(nodes: TreeNode[], next: TreeNode): TreeNode[] {
  return nodes.map((n) => {
    if (n.id === next.id) return next.kind === 'folder' ? next : { ...next }
    if (n.kind === 'folder') {
      const children = replaceNode(n.children, next)
      return children === n.children ? n : { ...n, children }
    }
    return n
  })
}

export function activeWorkspace(s: Pick<Store, 'workspaces' | 'app'>): Workspace | undefined {
  return s.workspaces.find((w) => w.id === s.app.activeWorkspaceId) ?? s.workspaces[0]
}

export function activeEnvId(s: Pick<Store, 'workspaces' | 'app'>): string | null {
  const ws = activeWorkspace(s)
  if (!ws) return null
  const id = s.app.activeEnv[ws.id]
  return id && ws.environments.some((e) => e.id === id) ? id : null
}

export function activeRequest(s: Pick<Store, 'workspaces' | 'app'>): { req: RequestDoc; ancestors: Folder[]; ws: Workspace } | null {
  const ws = activeWorkspace(s)
  const id = s.app.activeRequestId
  if (!ws || !id) return null
  const f = findNode(ws, id)
  return f && f.node.kind === 'request' ? { req: f.node, ancestors: f.ancestors, ws } : null
}

/** request em qualquer workspace */
export function findRequest(s: Pick<Store, 'workspaces'>, id: string): { req: RequestDoc; ws: Workspace } | null {
  for (const ws of s.workspaces) {
    const f = findNode(ws, id)
    if (f?.node.kind === 'request') return { req: f.node, ws }
  }
  return null
}

// saves pendentes por request (debounce)
const pending = new Map<string, { req: RequestDoc; timer: ReturnType<typeof setTimeout> }>()

async function saveNow(id: string): Promise<void> {
  const p = pending.get(id)
  if (!p) return
  clearTimeout(p.timer)
  pending.delete(id)
  await api.saveRequest(p.req)
}

const LOG_MAX = 2000

let stateTimer: ReturnType<typeof setTimeout> | null = null

export const useStore = create<Store>((set, get) => ({
  ready: false,
  dataDir: '',
  workspaces: [],
  app: { activeEnv: {} },
  responses: {},
  selectedResponse: {},
  sending: {},
  lastSend: {},
  modal: null,
  tagEdit: null,
  varEdit: null,
  error: null,
  notice: null,
  noticeAction: null,
  showValues: false,
  sendMenu: false,
  methodMenu: false,
  sendTimers: {},
  plugins: [],
  live: {},
  grpcLog: {},
  grpcState: {},
  wsLog: {},
  wsState: {},

  async init() {
    const { workspaces, state, dataDir } = await api.load()
    set({ workspaces, app: state, dataDir, ready: true })
    get().loadPlugins()
    api.onChanged(async (ws) => {
      await get().flushSaves()
      set({ workspaces: ws })
    })
    api.onResponse((id, history) => set((s) => ({ responses: { ...s.responses, [id]: history } })))
    api.onSseEvent((id, e) => set((s) => ({ live: { ...s.live, [id]: [...(s.live[id] ?? []), e].slice(-LOG_MAX) } })))
    api.onGrpcEvent((e) =>
      set((s) => ({
        grpcLog: { ...s.grpcLog, [e.reqId]: [...(s.grpcLog[e.reqId] ?? []), e].slice(-LOG_MAX) },
        grpcState:
          e.kind === 'start' ? { ...s.grpcState, [e.reqId]: e.clientStream ? 'streaming' : 'running' } : e.kind === 'status' ? { ...s.grpcState, [e.reqId]: undefined } : s.grpcState
      }))
    )
    api.onWsEvent((e) =>
      set((s) => ({
        wsLog: { ...s.wsLog, [e.reqId]: [...(s.wsLog[e.reqId] ?? []), e].slice(-LOG_MAX) },
        wsState: e.kind === 'open' || e.kind === 'close' ? { ...s.wsState, [e.reqId]: e.kind === 'open' ? 'open' : 'closed' } : s.wsState
      }))
    )
    const id = get().app.activeRequestId
    if (id) get().selectRequest(id)
  },

  setApp(patch) {
    // trocou de workspace: guarda quando (ordenar por "usados recentemente")
    const prev = get().app
    if (patch.activeWorkspaceId && patch.activeWorkspaceId !== prev.activeWorkspaceId) {
      const meta = { ...(patch.wsMeta ?? prev.wsMeta) }
      meta[patch.activeWorkspaceId] = { ...meta[patch.activeWorkspaceId], lastUsed: Date.now() }
      patch = { ...patch, wsMeta: meta }
    }
    set((s) => ({ app: { ...s.app, ...patch } }))
    if (stateTimer) clearTimeout(stateTimer)
    stateTimer = setTimeout(() => api.setState(get().app), 300)
  },

  setWorkspaces(workspaces) {
    set({ workspaces })
  },

  selectRequest(id) {
    get().setApp({ activeRequestId: id })
    if (id && !get().responses[id]) {
      api.responses(id).then((list) => set((s) => ({ responses: { ...s.responses, [id]: list } })))
    }
  },

  updateRequest(req) {
    set((s) => ({ workspaces: s.workspaces.map((w) => (findNode(w, req.id) ? { ...w, children: replaceNode(w.children, req) } : w)) }))
    const prev = pending.get(req.id)
    if (prev) clearTimeout(prev.timer)
    // renomear mexe no arquivo: salva mais devagar pra não renomear a cada tecla
    pending.set(req.id, { req, timer: setTimeout(() => get().run(saveNow(req.id)), 500) })
  },

  async flushSaves() {
    await Promise.all([...pending.keys()].map(saveNow))
  },

  async wsAction(target, action) {
    const s = get()
    const cur = target ? findRequest(s, target) : activeRequest(s)
    if (!cur) return
    const id = cur.req.id
    const env = cur.ws.id === activeWorkspace(s)?.id ? activeEnvId(s) : (s.app.activeEnv[cur.ws.id] ?? null)
    const state = s.wsState[id]
    const act = action ?? (state === 'open' ? 'send' : 'connect')
    const log = (e: Omit<WsEvent, 'reqId' | 'at'>): void =>
      set((st) => ({ wsLog: { ...st.wsLog, [id]: [...(st.wsLog[id] ?? []), { ...e, reqId: id, at: Date.now() }].slice(-LOG_MAX) } }))
    if (act === 'close') return void api.wsClose(id)
    if (act === 'send') {
      if (state !== 'open') return get().notify(t('Conecte primeiro'))
      if (cur.req.body.fields) return get().notify(t('Formulário não vira mensagem de WebSocket: escolha JSON ou texto na aba Mensagem'))
      await api.wsSend(cur.ws.id, cur.req, env, cur.req.body.text ?? '').catch((e: unknown) => log({ kind: 'error', data: e instanceof Error ? e.message : String(e) }))
      return
    }
    if (state === 'connecting') return
    await saveNow(id).catch(() => undefined)
    set((st) => ({ wsState: { ...st.wsState, [id]: 'connecting' } }))
    try {
      await api.wsConnect(cur.ws.id, cur.req, env)
    } catch (e) {
      log({ kind: 'error', data: e instanceof Error ? e.message : String(e) })
      set((st) => ({ wsState: { ...st.wsState, [id]: 'closed' } }))
    }
  },

  async grpcAction(target, action) {
    const s = get()
    const cur = target ? findRequest(s, target) : activeRequest(s)
    if (!cur) return
    const id = cur.req.id
    const env = cur.ws.id === activeWorkspace(s)?.id ? activeEnvId(s) : (s.app.activeEnv[cur.ws.id] ?? null)
    const state = s.grpcState[id]
    // Ctrl+Enter: invoca; com envio aberto, manda mais uma mensagem; rodando unary, nada
    const act = action ?? (state === 'streaming' ? 'send' : state ? null : 'start')
    if (!act) return
    const fail = (e: unknown): void =>
      set((st) => ({
        grpcLog: { ...st.grpcLog, [id]: [...(st.grpcLog[id] ?? []), { reqId: id, kind: 'error' as const, data: e instanceof Error ? e.message : String(e), at: Date.now() }].slice(-LOG_MAX) }
      }))
    if (act === 'cancel') return void api.grpcCancel(id)
    if (act === 'closeSend') return void api.grpcCloseSend(id).catch(fail)
    if (act === 'send') return void (await api.grpcSend(cur.ws.id, cur.req, env, cur.req.body.text ?? '').catch(fail))
    if (state) return
    await saveNow(id).catch(() => undefined)
    set((st) => ({ grpcState: { ...st.grpcState, [id]: 'running' } }))
    try {
      await api.grpcStart(cur.ws.id, cur.req, env)
    } catch (e) {
      fail(e)
      set((st) => ({ grpcState: { ...st.grpcState, [id]: undefined } }))
    }
  },

  async sendActive(target) {
    const s = get()
    const cur = target ? findRequest(s, target) : activeRequest(s)
    if (!cur || s.sending[cur.req.id]) return
    const id = cur.req.id
    // ws:// e wss://: conectar/mandar mensagem em vez de enviar HTTP
    const f = findNode(cur.ws, id)
    const env0 = cur.ws.id === activeWorkspace(s)?.id ? activeEnvId(s) : (s.app.activeEnv[cur.ws.id] ?? null)
    const url0 = prepare(cur.ws, cur.req, f?.ancestors ?? [], env0).input.url
    if (isWsUrl(url0)) return get().wsAction(id)
    if (isGrpcUrl(url0)) return get().grpcAction(id)
    await saveNow(id).catch(() => undefined)
    set((st) => ({ sending: { ...st.sending, [id]: true }, live: { ...st.live, [id]: [] } }))
    try {
      const env = cur.ws.id === activeWorkspace(s)?.id ? activeEnvId(s) : (s.app.activeEnv[cur.ws.id] ?? null)
      const r = await api.send(cur.ws.id, cur.req, env)
      // não enviado (prompt cancelado): não entra no histórico, só avisa
      if (r.response.error && !r.history.some((h) => h.id === r.response.id)) return get().showError(r.response.error)
      set((st) => ({
        responses: { ...st.responses, [id]: r.history },
        selectedResponse: { ...st.selectedResponse, [id]: r.response.id },
        lastSend: { ...st.lastSend, [id]: { missing: r.missing, warnings: r.warnings, scripts: r.scripts } }
      }))
    } catch (e) {
      get().showError(e)
    } finally {
      set((st) => ({ sending: { ...st.sending, [id]: false } }))
    }
  },

  async loadPlugins(reload) {
    const list = await get().run(reload ? api.pluginsReload() : api.pluginsList())
    if (list) set({ plugins: list })
  },

  openModal(m) {
    set({ modal: m })
  },
  closeModal() {
    set({ modal: null })
  },
  showError(e) {
    const msg = e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)
    set({ error: msg })
    setTimeout(() => get().error === msg && set({ error: null }), 6000)
  },
  notify(msg, action) {
    set({ notice: msg, noticeAction: action ?? null })
    setTimeout(() => get().notice === msg && set({ notice: null, noticeAction: null }), action ? 8000 : 3500)
  },
  async run(p) {
    try {
      return await p
    } catch (e) {
      get().showError(e)
      return undefined
    }
  }
}))

// ---------- ações estruturais (retornam workspaces novos do main) ----------

const st = (): Store => useStore.getState()

export async function createRequestIn(parentId: string): Promise<void> {
  await st().flushSaves()
  const r = await st().run(api.createRequest(parentId, t('Novo request')))
  if (!r) return
  st().setWorkspaces(r.workspaces)
  st().selectRequest(r.id)
  // foca o nome pra renomear direto
  setTimeout(() => document.getElementById('request-name')?.focus(), 50)
}

/** janela pra colar um curl; id = pasta (ou workspace) onde o request nasce */
export function openCurl(parentId: string, text = ''): void {
  st().openModal({ kind: 'curl', id: parentId, value: text })
}

/** novo request a partir de um comando curl; o curl inválido lança antes de criar */
export async function createRequestFromCurl(parentId: string, cmd: string): Promise<void> {
  const p = parseCurl(cmd)
  await st().flushSaves()
  const r = await st().run(api.createRequest(parentId, p.name))
  if (!r) return
  st().setWorkspaces(r.workspaces)
  const ws = r.workspaces.find((w) => findNode(w, r.id))
  const node = ws && findNode(ws, r.id)?.node
  if (!ws || node?.kind !== 'request') return
  st().updateRequest({ ...node, method: p.method, url: p.url, params: p.params, headers: p.headers, body: p.body, auth: p.auth })
  await st().flushSaves()
  st().selectRequest(r.id)
  const notes = [...p.warnings]
  if (p.insecure && !ws.settings.insecureTLS) notes.push(t('o curl usa -k: ative "Aceitar certificado TLS inválido" nas configurações do workspace'))
  st().notify(notes.length ? t('curl importado. {notes}', { notes: notes.join('; ') }) : t('curl importado'))
}

export function createFolderIn(parentId: string): void {
  st().openModal({
    kind: 'prompt',
    title: t('Nova pasta'),
    value: '',
    onOk: async (name) => {
      const r = await st().run(api.createFolder(parentId, name || t('Nova pasta')))
      if (r) st().setWorkspaces(r.workspaces)
    }
  })
}

export async function duplicateNode(id: string): Promise<void> {
  await st().flushSaves()
  const r = await st().run(api.duplicate(id))
  if (!r) return
  st().setWorkspaces(r.workspaces)
  const ws = activeWorkspace(st())
  if (ws && findNode(ws, r.id)?.node.kind === 'request') st().selectRequest(r.id)
}

// lixeira (#155): excluir não pergunta mais; o aviso tem Desfazer e Ctrl+Z restaura o último
const trashed: string[] = []

export async function deleteNode(node: TreeNode): Promise<void> {
  await st().flushSaves()
  const r = await st().run(api.deleteNode(node.id))
  if (!r) return
  st().setWorkspaces(r.workspaces)
  const cur = activeWorkspace(st())
  if (cur && st().app.activeRequestId && !findNode(cur, st().app.activeRequestId!)) st().selectRequest(undefined)
  if (!r.id) return
  trashed.push(r.id)
  let n = 0
  if (node.kind === 'folder') walk(node.children, (x) => x.kind === 'request' && n++)
  const msg = node.kind === 'folder' ? t('Pasta "{name}" ({n} requests) foi pra lixeira', { name: node.name, n }) : t('"{name}" foi pra lixeira', { name: node.name })
  st().notify(msg, { label: t('Desfazer'), run: () => restoreTrash(r.id) })
}

export async function restoreTrash(id: string): Promise<void> {
  const r = await st().run(api.restoreTrash(id))
  if (!r) return
  const i = trashed.indexOf(id)
  if (i >= 0) trashed.splice(i, 1)
  st().setWorkspaces(r.workspaces)
  for (const w of r.workspaces) {
    const found = findNode(w, r.id)
    if (!found) continue
    if (found.node.kind === 'request') {
      if (w.id !== activeWorkspace(st())?.id) st().setApp({ activeWorkspaceId: w.id })
      st().selectRequest(found.node.id)
    }
    st().notify(t('"{name}" restaurado', { name: found.node.name }))
  }
}

/** Ctrl+Z na lateral: desfaz a última exclusão desta sessão */
export function undoDelete(): void {
  const id = trashed.at(-1)
  if (id) restoreTrash(id)
  else st().notify(t('Nada pra desfazer'))
}

export async function moveNode(id: string, parentId: string, sortKey: number): Promise<void> {
  await st().flushSaves()
  const ws = await st().run(api.moveNode(id, parentId, sortKey))
  if (ws) st().setWorkspaces(ws)
}

export async function renameNode(node: TreeNode, name: string): Promise<void> {
  if (!name.trim() || name === node.name) return
  if (node.kind === 'request') st().updateRequest({ ...node, name: name.trim() })
  else await saveFolder({ ...node, name: name.trim() })
}

export async function saveFolder(doc: FolderDoc): Promise<void> {
  const { children: _c, ...rest } = doc as Folder
  await st().flushSaves()
  const ws = await st().run(api.saveFolder(rest))
  if (ws) st().setWorkspaces(ws)
}

export async function saveEnvironment(wsId: string, env: Environment): Promise<void> {
  const ws = await st().run(api.saveEnvironment(wsId, env))
  if (ws) st().setWorkspaces(ws)
}

export async function deleteEnvironment(id: string): Promise<void> {
  const ws = await st().run(api.deleteEnvironment(id))
  if (ws) st().setWorkspaces(ws)
}

export { api }
