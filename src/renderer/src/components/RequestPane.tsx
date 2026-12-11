import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { prepare } from '@shared/prepare'
import { pathParamNames } from '@shared/pathparams'
import { effectiveAuth } from '@shared/tree'
import type { Auth, AuthType, Body, KV, RequestDoc, RequestSettings, Workspace } from '@shared/types'
import { activeEnvId, activeRequest, api, useStore } from '../state'
import { CodeEditor, langFor } from './CodeEditor'
import type { EditorView } from '@uiw/react-codemirror'
import { KeyValueTable } from './KeyValueTable'
import { Count, Segmented } from './ui'
import { RequestVars, UrlField } from './Vars'
import { MethodPicker } from './MethodPicker'
import { SecretInput } from './Secret'
import { hasScripts, ScriptsEditor } from './Scripts'
import { AssertionsEditor } from './Runner'
import { editorTags, TemplateInput } from './Tags'
import type { GraphQLCtx } from './GraphQLBody'
import { maskSecrets } from '@shared/secret'
import { isGrpcUrl, isWsUrl } from '@shared/stream'
import { GrpcBar, GrpcButton, GrpcSendBar } from './Grpc'
import { askSchedule, stopSend } from '../sendSchedule'
import { parseCurl } from '@shared/curl'
import { beautifyJson } from '@shared/format'
import { applyChanges, checkJson, lineCol } from '@shared/jsonlint'
import { Select } from './Select'
import { kl } from '../keys'
import { SOAP_MIME, soapAction, soapEnvelope, soapHeaders, soapVersion } from '@shared/soap'
import { newOAuth2, OAuthFields, OAuthTokenPanel } from './OAuth'
import { ExamplesEditor } from './Mock'
import { t, tk } from '@shared/i18n'

const GraphQLBody = lazy(() => import('./GraphQLBody'))
const DocsEditor = lazy(() => import('./Markdown'))

type Section = 'params' | 'headers' | 'body' | 'auth' | 'scripts' | 'assertions' | 'notes' | 'examples' | 'settings'

const BODY_TYPES: { mime: string | null; label: string }[] = [
  { mime: null, label: tk('Sem body') },
  { mime: 'application/json', label: 'JSON' },
  { mime: 'application/xml', label: 'XML' },
  { mime: SOAP_MIME['1.1'], label: 'SOAP 1.1' },
  { mime: SOAP_MIME['1.2'], label: 'SOAP 1.2' },
  { mime: 'text/plain', label: tk('Texto') },
  { mime: 'application/x-www-form-urlencoded', label: 'Form URL-encoded' },
  { mime: 'multipart/form-data', label: 'Multipart' },
  { mime: 'application/graphql', label: 'GraphQL' }
]

// troca o namespace do envelope ao mudar entre SOAP 1.1 e 1.2
function swapEnvelope(text: string, to: '1.1' | '1.2'): string {
  const ns11 = 'http://schemas.xmlsoap.org/soap/envelope/'
  const ns12 = 'http://www.w3.org/2003/05/soap-envelope'
  return to === '1.2' ? text.split(ns11).join(ns12) : text.split(ns12).join(ns11)
}

const AUTH_LABEL: Record<AuthType, string> = {
  inherit: tk('Herdar da pasta'),
  none: tk('Sem auth'),
  basic: 'Basic',
  bearer: 'Bearer token',
  apikey: 'API key',
  digest: 'Digest',
  awsv4: 'AWS Signature v4',
  oauth2: 'OAuth 2.0'
}

export function RequestPane() {
  const workspaces = useStore((s) => s.workspaces)
  const app = useStore((s) => s.app)
  const sending = useStore((s) => s.sending)
  const lastSend = useStore((s) => s.lastSend)
  const cur = activeRequest({ workspaces, app })
  const envId = activeEnvId({ workspaces, app })
  const [section, setSection] = useState<Section>('params')

  const preview = useMemo(() => (cur ? prepare(cur.ws, cur.req, cur.ancestors, envId) : null), [cur, envId])

  if (!cur) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-faint">
        <div className="text-3xl text-line">◇</div>
        <p>{t('Escolha um request na lateral')}</p>
        <p className="text-[12px]">{t('Ctrl+N novo · Ctrl+P buscar · Ctrl+E ambiente · Ctrl+Enter enviar')}</p>
      </div>
    )
  }

  const { req, ancestors } = cur
  const update = (patch: Partial<RequestDoc>) => useStore.getState().updateRequest({ ...req, ...patch })
  const isSending = !!sending[req.id]
  const wsMode = isWsUrl(preview?.input.url)
  const grpcMode = isGrpcUrl(preview?.input.url)
  // aba escondida no modo atual (params no gRPC, exemplos no WS/gRPC) cai na mensagem
  const sec: Section = (grpcMode && section === 'params') || ((wsMode || grpcMode) && section === 'examples') ? 'body' : section
  /** substitui o request pelo que o curl descreve (nome só muda se ainda for o padrão) */
  const applyCurl = (cmd: string) => {
    const { showError, notify } = useStore.getState()
    try {
      const p = parseCurl(cmd)
      update({
        // nome padrão nas duas línguas (criado antes ou depois de trocar o idioma)
        name: req.name === 'Novo request' || req.name === 'New request' ? p.name : req.name,
        method: p.method,
        url: p.url,
        params: p.params,
        headers: p.headers,
        body: p.body,
        auth: p.auth
      })
      const notes = [...p.warnings]
      if (p.insecure && !cur.ws.settings.insecureTLS) notes.push(t('o curl usa -k: ative "Aceitar certificado TLS inválido" nas configurações do workspace'))
      notify(notes.length ? t('curl importado. {notes}', { notes: notes.join('; ') }) : t('curl importado'))
    } catch (e) {
      showError(e)
    }
  }
  const warn = lastSend[req.id]

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-3 pt-3">
        <input
          id="request-name"
          className="min-w-0 flex-1 bg-transparent text-[15px] font-semibold outline-none focus:text-accent"
          value={req.name}
          onChange={(e) => update({ name: e.target.value })}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
        {ancestors.length > 0 && <span className="truncate text-[11.5px] text-faint">{ancestors.map((a) => a.name).join(' / ')}</span>}
        <button className="btn btn-ghost px-2 py-0.5 font-mono text-[11.5px]" title={t('Gerar código (cURL, Go, JavaScript, Python)')} onClick={() => useStore.getState().openModal({ kind: 'code', id: req.id })}>{'</>'}</button>
      </div>

      <div className="flex items-center gap-1.5 p-3">
        {wsMode || grpcMode ? (
          <span className="rounded-md bg-raised px-2 py-1 font-mono text-[12px] font-semibold text-tpurple" title={grpcMode ? t('gRPC (URL grpc:// ou grpcs:// com TLS)') : t('WebSocket (URL ws:// ou wss://)')}>{grpcMode ? 'gRPC' : 'WS'}</span>
        ) : (
          <MethodPicker value={req.method} onChange={(method) => update({ method })} />
        )}
        <div data-hk="url" className="contents">
          <UrlField value={req.url} onChange={(url) => update({ url })} onEnter={() => useStore.getState().sendActive()} onCurl={applyCurl} />
        </div>
        {wsMode ? (
          <WsButton reqId={req.id} />
        ) : grpcMode ? (
          <GrpcButton reqId={req.id} />
        ) : isSending ? (
          <button className="btn w-[88px]" onClick={() => api.cancel(req.id)}>{t('Cancelar')}</button>
        ) : (
          <button className="btn btn-accent w-[88px]" onClick={() => useStore.getState().sendActive()} title="Ctrl+Enter">{t('Enviar')}</button>
        )}
        {!wsMode && !grpcMode && <SendOptions reqId={req.id} />}
      </div>

      <div className="-mt-1.5 truncate px-3 pb-1.5 font-mono text-[11px] text-faint select-text" title={maskSecrets(preview?.input.url ?? '')}>
        → {maskSecrets(preview?.input.url ?? '') || '…'}
      </div>
      {grpcMode && <GrpcBar ws={cur.ws} req={req} url={preview?.input.url ?? ''} envId={envId} onChange={update} />}
      <RequestVars req={req} />
      {warn && warn.warnings.length > 0 && (
        <div className="mx-3 mb-2 rounded-md border border-torange/30 bg-torange/10 px-2 py-1 text-[11.5px] text-torange">
          {warn.warnings.map((w) => <div key={w} className="truncate" title={w}>{w}</div>)}
        </div>
      )}

      <div className="border-b border-line px-2 pb-1.5">
        <Segmented
          value={sec}
          onChange={setSection}
          options={[
            ...(grpcMode ? [] : [{ id: 'params' as const, label: <>Params<Count n={req.params.length + pathParamNames(req.url).length} /></> }]),
            { id: 'headers', label: <>{grpcMode ? 'Metadata' : 'Headers'}<Count n={req.headers.length} /></> },
            { id: 'body', label: <>{wsMode || grpcMode ? t('Mensagem') : 'Body'}{req.body.mime && <span className="ml-1 whitespace-nowrap text-[10.5px] text-faint">{t(BODY_TYPES.find((b) => b.mime === req.body.mime)?.label ?? req.body.mime)}</span>}</> },
            { id: 'auth', label: <>Auth<span className="ml-1 text-[10.5px] text-faint">{req.auth.type === 'inherit' ? '↑' : req.auth.type === 'none' ? '' : req.auth.type === 'oauth2' ? 'OAuth2' : t(AUTH_LABEL[req.auth.type])}</span></> },
            { id: 'scripts', label: <>Scripts{hasScripts(req.scripts) ? <span className="ml-1 text-[10.5px] text-tpurple">●</span> : ancestors.some((a) => hasScripts(a.scripts)) ? <span className="ml-1 text-[10.5px] text-faint">↑</span> : null}</> },
            { id: 'assertions', label: <>{t('Asserções')}<Count n={req.assertions?.filter((a) => a.enabled).length ?? 0} /></> },
            ...(wsMode || grpcMode ? [] : [{ id: 'examples' as const, label: <>{t('Exemplos')}<Count n={req.examples?.length ?? 0} /></> }]),
            ...(grpcMode ? [] : [{ id: 'settings' as const, label: <>{t('Opções')}{req.settings && Object.keys(req.settings).length ? <span className="ml-1 text-[10.5px] text-tpurple">●</span> : null}</> }]),
            { id: 'notes', label: <>Docs{req.description?.trim() ? <span className="ml-1 text-[10.5px] text-faint">●</span> : null}</> }
          ]}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {sec === 'params' && (
          <div className="p-3">
            <PathParams req={req} update={update} />
            <KeyValueTable rows={req.params} onChange={(params) => update({ params })} />
          </div>
        )}
        {sec === 'headers' && (
          <div className="p-3">
            <KeyValueTable rows={req.headers} onChange={(headers) => update({ headers })} keyPlaceholder="Header" />
            <div className="mt-3 flex items-center gap-4 text-[11.5px] text-dim">
              <label className="flex items-center gap-1.5" title={t('Manda os cookies guardados do workspace que valem pra esta URL')}>
                <input type="checkbox" checked={req.sendCookies !== false} onChange={(e) => update({ sendCookies: e.target.checked ? undefined : false })} />
                {t('Enviar cookies')}
              </label>
              <label className="flex items-center gap-1.5" title={t('Guarda os Set-Cookie da resposta no jar do workspace')}>
                <input type="checkbox" checked={req.storeCookies !== false} onChange={(e) => update({ storeCookies: e.target.checked ? undefined : false })} />
                {t('Guardar cookies da resposta')}
              </label>
              <button className="btn btn-ghost px-1.5 py-0 text-[11.5px]" onClick={() => useStore.getState().openModal({ kind: 'cookies', id: cur.ws.id })}>{t('ver cookies ({key})', { key: kl('Ctrl+K') })}</button>
            </div>
            {ancestors.some((a) => a.headers.length) && (
              <div className="mt-3 text-[11.5px] text-faint">
                {t('Herdados das pastas:')}{' '}
                {ancestors.flatMap((a) => a.headers.filter((h) => h.enabled).map((h) => <code key={a.id + h.name} className="mr-2">{h.name}</code>))}
              </div>
            )}
          </div>
        )}
        {sec === 'body' && <BodyEditor body={req.body} onChange={(body) => update({ body })} headers={req.headers} onSoap={(body, headers) => update({ body, headers })} gql={{ wsId: cur.ws.id, req, envId }} ws={wsMode ? req.id : undefined} grpc={grpcMode ? req.id : undefined} />}
        {sec === 'auth' && <AuthEditor auth={req.auth} inherited={effectiveAuth({ ...req, auth: { type: 'inherit' } }, ancestors)} onChange={(auth) => update({ auth })} oauthCtx={{ wsId: cur.ws.id, req, envId }} />}
        {sec === 'scripts' && <ScriptsEditor scripts={req.scripts} onChange={(scripts) => update({ scripts })} />}
        {sec === 'assertions' && <AssertionsEditor list={req.assertions ?? []} onChange={(assertions) => update({ assertions: assertions.length ? assertions : undefined })} />}
        {sec === 'examples' && <ExamplesEditor ws={cur.ws} req={req} onChange={(examples) => update({ examples })} />}
        {sec === 'settings' && <RequestSettingsEditor req={req} ws={cur.ws} update={update} />}
        {sec === 'notes' && (
          <Suspense fallback={null}>
            <DocsEditor key={req.id} className="h-full" placeholder={t('Documentação deste request, em Markdown…')} value={req.description ?? ''} onChange={(description) => update({ description })} />
          </Suspense>
        )}
      </div>
    </section>
  )
}

function WsButton({ reqId }: { reqId: string }) {
  const state = useStore((s) => s.wsState[reqId]) ?? 'closed'
  const { wsAction } = useStore.getState()
  if (state === 'open')
    return (
      <button className="btn w-[104px]" onClick={() => void wsAction(reqId, 'close')} title={t('Fecha a conexão')}>
        {t('Desconectar')}
      </button>
    )
  return (
    <button className="btn btn-accent w-[104px]" disabled={state === 'connecting'} onClick={() => void wsAction(reqId, 'connect')} title="Ctrl+Enter">
      {state === 'connecting' ? t('Conectando…') : t('Conectar')}
    </button>
  )
}

function BodyEditor({ body, onChange, gql, ws, grpc, headers, onSoap }: { body: Body; onChange: (b: Body) => void; gql: GraphQLCtx; ws?: string; grpc?: string; headers?: KV[]; onSoap?: (b: Body, h: KV[]) => void }) {
  const wsOpen = useStore((s) => (ws ? s.wsState[ws] === 'open' : false))
  const isForm = body.mime === 'application/x-www-form-urlencoded' || body.mime === 'multipart/form-data'
  const soap = soapVersion(body.mime)
  // JSON: 1º erro enquanto digita, com a correção sugerida (#219)
  const jsonText = useDeferredValue(body.mime !== null && !isForm && langFor(body.mime) === 'json' ? (body.text ?? '') : '')
  const issue = useMemo(() => (jsonText ? checkJson(jsonText) : null), [jsonText])
  // aplica na view (entra no desfazer); trocar o value por fora logo depois de digitar o editor ignora
  const view = useRef<EditorView | null>(null)
  const applyFix = (): void => {
    const v = view.current
    const text = v ? v.state.doc.toString() : (body.text ?? '')
    const cur = checkJson(text)
    if (!cur?.fix) return
    if (v) {
      v.dispatch({ changes: cur.fix.changes, userEvent: 'input' })
      v.focus()
    } else onChange({ ...body, text: applyChanges(text, cur.fix.changes) })
  }
  const setMime = (mime: string | null) => {
    const toForm = mime === 'application/x-www-form-urlencoded' || mime === 'multipart/form-data'
    const next: Body = toForm ? { mime, fields: body.fields ?? [] } : { mime, text: body.text ?? '' }
    const to = soapVersion(mime)
    if (headers && onSoap && (to || soap)) {
      // SOAP (#179): Content-Type e SOAPAction explícitos nos headers; o envelope troca de namespace junto
      if (to) {
        const text = body.text ?? ''
        next.text = !text.trim() ? soapEnvelope(to) : soap && soap !== to ? swapEnvelope(text, to) : text
        return onSoap(next, soapHeaders(headers, to, soap ? soapAction(headers, soap) : ''))
      }
      return onSoap(next, headers.filter((h) => !/^(content-type|soapaction)$/i.test(h.name.trim())))
    }
    onChange(next)
  }
  const format = () => {
    try {
      onChange({ ...body, text: JSON.stringify(JSON.parse(body.text ?? ''), null, 2) })
    } catch {
      useStore.getState().showError(t('JSON inválido'))
    }
  }
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 px-3 py-2">
        <Select className="field py-1" value={body.mime ?? ''} onChange={(v) => setMime(v || null)}>
          {BODY_TYPES.filter((b) => !ws || (b.mime !== 'application/x-www-form-urlencoded' && b.mime !== 'multipart/form-data')).map((b) => (
            <option key={b.label} value={b.mime ?? ''}>{t(b.label)}</option>
          ))}
          {body.mime && !BODY_TYPES.some((b) => b.mime === body.mime) && <option value={body.mime}>{body.mime}</option>}
        </Select>
        {body.mime === 'application/json' && <button className="btn btn-ghost py-1" onClick={format}>{t('Formatar')}</button>}
        {soap && headers && onSoap && (
          <label className="flex min-w-0 flex-1 items-center gap-2" title={t('Vai no header SOAPAction (1.1) ou no action= do Content-Type (1.2)')}>
            <span className="shrink-0 text-[11.5px] text-faint">SOAPAction</span>
            <input className="field min-w-0 flex-1 py-1 font-mono text-[12px]" placeholder="http://…/Operacao" value={soapAction(headers, soap)} onChange={(e) => onSoap(body, soapHeaders(headers, soap, e.target.value))} />
          </label>
        )}
      </div>
      {body.mime === null && <p className="px-3 text-faint">{ws ? t('Escolha um tipo (JSON, texto…) pra escrever a mensagem.') : t('Este request não envia body.')}</p>}
      {grpc && <GrpcSendBar reqId={grpc} />}
      {ws && body.mime !== null && (
        <div className="flex items-center gap-2 border-t border-line px-3 py-1.5 text-[11.5px]">
          <span className="text-faint">{wsOpen ? t('Ctrl+Enter manda esta mensagem ({{ variáveis }} e tags resolvidas)') : t('Conecte pra mandar a mensagem')}</span>
          <div className="flex-1" />
          <button className="btn btn-accent py-0.5 text-[12px]" disabled={!wsOpen} onClick={() => void useStore.getState().wsAction(ws, 'send')}>
            ↑ {t('Enviar mensagem')}
          </button>
        </div>
      )}
      {isForm && (
        <div className="px-3">
          <KeyValueTable
            rows={body.fields ?? []}
            onChange={(fields) => onChange({ ...body, fields })}
            allowFiles={body.mime === 'multipart/form-data'}
            onPickFile={() => api.pickFile()}
          />
        </div>
      )}
      {body.mime === 'application/graphql' && (
        <Suspense fallback={<p className="px-3 text-faint">{t('carregando editor GraphQL…')}</p>}>
          <GraphQLBody text={body.text ?? ''} onChange={(text) => onChange({ ...body, text })} ctx={gql} tags={editorTags} />
        </Suspense>
      )}
      {body.mime !== null && body.mime !== 'application/graphql' && !isForm && (
        <div className="flex min-h-0 flex-1 flex-col border-t border-line">
          <div className="min-h-0 flex-1">
            <CodeEditor value={body.text ?? ''} lang={langFor(body.mime)} onChange={(text) => onChange({ ...body, text })} tags={editorTags} jsonLint onView={(v) => (view.current = v)} />
          </div>
          {issue && (
            <div data-json-issue className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-tpink/40 bg-tpink/10 px-2 py-1 text-[11.5px]">
              <span className="min-w-0 text-tpink">
                ⚠ {t('linha {line}, col {col}', lineCol(jsonText, issue.from))} · {issue.message}
              </span>
              {issue.fix && (
                <button data-json-fix className="btn shrink-0 px-2 py-0.5 text-[11.5px] text-accent" title={t('Aplicar correção')} onClick={applyFix}>
                  ✓ {issue.fix.label}
                </button>
              )}
            </div>
          )}
          {langFor(body.mime) === 'json' && (
            <div className="flex items-center gap-2 border-t border-line px-2 py-1">
              <button
                className="btn btn-ghost px-2 py-0.5 text-[11.5px]"
                title={t('Organiza o JSON com indentação ({key} no editor); mantém {{ variáveis }} e {% tags %}', { key: kl('Ctrl+Shift+F') })}
                onClick={() => {
                  const text = body.text ?? ''
                  if (!text.trim()) return
                  try {
                    const out = beautifyJson(text)
                    if (out !== text) onChange({ ...body, text: out })
                  } catch {
                    useStore.getState().notify(t('Só dá pra formatar JSON válido'))
                  }
                }}
              >
                {'{ }'} {t('Formatar JSON')}
              </button>
              <div className="flex-1" />
              <span className="shrink-0 text-[11px] text-faint">{t('{n} caracteres', { n: (body.text ?? '').length })}</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function AuthEditor({ auth, inherited, onChange, allowInherit = true, oauthCtx }: { auth: Auth; inherited?: Auth; onChange: (a: Auth) => void; allowInherit?: boolean; oauthCtx?: { wsId: string; req: RequestDoc; envId: string | null } }) {
  const setType = (type: AuthType) => {
    if (type === auth.type) return
    if (type === 'basic') onChange({ type, username: '', password: '' })
    else if (type === 'bearer') onChange({ type, token: '' })
    else if (type === 'apikey') onChange({ type, key: '', value: '', addTo: 'header' })
    else if (type === 'digest') onChange({ type, username: '', password: '' })
    else if (type === 'awsv4') onChange({ type, accessKeyId: '', secretAccessKey: '', region: 'us-east-1', service: '' })
    else if (type === 'oauth2') onChange(newOAuth2())
    else onChange({ type })
  }
  const row = (label: string, value: string, set: (v: string) => void, secret = false) => (
    <div className="flex items-center gap-3">
      <span className="w-[90px] text-dim">{label}</span>
      <TemplateInput className="text-[12px]" password={secret} value={value} onChange={set} />
    </div>
  )
  const secretRow = (label: string, value: string, set: (v: string) => void) => (
    <div className="flex items-center gap-3">
      <span className="w-[90px] text-dim">{label}</span>
      <SecretInput value={value} onChange={set} />
    </div>
  )
  return (
    <div className="flex flex-col gap-2.5 p-3">
      <Select className="field w-[200px] py-1" value={auth.type} onChange={(v) => setType(v as AuthType)}>
        {(Object.keys(AUTH_LABEL) as AuthType[]).filter((a) => allowInherit || a !== 'inherit').map((a) => (
          <option key={a} value={a}>{t(AUTH_LABEL[a])}</option>
        ))}
      </Select>
      {auth.type === 'inherit' && <p className="text-faint">{t('Usando da pasta:')} <span className="text-dim">{inherited ? t(AUTH_LABEL[inherited.type]) : t('sem auth')}</span></p>}
      {auth.type === 'inherit' && inherited?.type === 'oauth2' && oauthCtx && <OAuthTokenPanel {...oauthCtx} />}
      {auth.type === 'oauth2' && (
        <>
          <OAuthFields auth={auth} onChange={onChange} row={row} secretRow={secretRow} />
          {oauthCtx ? <OAuthTokenPanel {...oauthCtx} /> : <p className="pl-[102px] text-[11.5px] text-faint">{t('O token é obtido no primeiro envio de um request desta pasta (ou pelo botão na aba Auth do request).')}</p>}
        </>
      )}
      {auth.type === 'basic' && (
        <>
          {row(t('Usuário'), auth.username, (username) => onChange({ ...auth, username }))}
          {secretRow(t('Senha'), auth.password, (password) => onChange({ ...auth, password }))}
        </>
      )}
      {auth.type === 'digest' && (
        <>
          {row(t('Usuário'), auth.username, (username) => onChange({ ...auth, username }))}
          {secretRow(t('Senha'), auth.password, (password) => onChange({ ...auth, password }))}
          <p className="text-[11px] text-faint">{t('No 401 com desafio Digest, o Zeno reenvia com o header calculado (MD5 ou SHA-256). Os dois saltos aparecem na linha do tempo.')}</p>
        </>
      )}
      {auth.type === 'awsv4' && (
        <>
          {row('Access key ID', auth.accessKeyId, (accessKeyId) => onChange({ ...auth, accessKeyId }))}
          {secretRow('Secret access key', auth.secretAccessKey, (secretAccessKey) => onChange({ ...auth, secretAccessKey }))}
          {secretRow(t('Token de sessão'), auth.sessionToken ?? '', (sessionToken) => onChange({ ...auth, sessionToken: sessionToken || undefined }))}
          {row(t('Região'), auth.region, (region) => onChange({ ...auth, region }))}
          {row(t('Serviço'), auth.service, (service) => onChange({ ...auth, service }))}
          <p className="text-[11px] text-faint">{t('Assina o request final (depois de variáveis e scripts), com o hash do body. Serviço: execute-api, s3, es, lambda…')}</p>
        </>
      )}
      {auth.type === 'bearer' && (
        <>
          {secretRow('Token', auth.token, (token) => onChange({ ...auth, token }))}
          {row(t('Prefixo'), auth.prefix ?? '', (prefix) => onChange({ ...auth, prefix: prefix || undefined }))}
        </>
      )}
      {auth.type === 'apikey' && (
        <>
          {row(t('Nome'), auth.key, (key) => onChange({ ...auth, key }))}
          {secretRow(t('Valor'), auth.value, (value) => onChange({ ...auth, value }))}
          <label className="flex items-center gap-3">
            <span className="w-[90px] text-dim">{t('Enviar em')}</span>
            <Select className="field py-1" value={auth.addTo} onChange={(v) => onChange({ ...auth, addTo: v as 'header' | 'query' })}>
              <option value="header">Header</option>
              <option value="query">Query string</option>
            </Select>
          </label>
        </>
      )}
    </div>
  )
}

/** ▾ ao lado do Enviar: atrasar ou repetir (Ctrl+Shift+Enter) */
function SendOptions({ reqId }: { reqId: string }) {
  const open = useStore((s) => s.sendMenu)
  const timer = useStore((s) => s.sendTimers[reqId])
  const setOpen = (v: boolean): void => useStore.setState({ sendMenu: v })
  const [sel, setSel] = useState(0)
  const selRef = useRef(0)
  selRef.current = sel
  const items: [string, () => void][] = [
    [t('Enviar agora'), () => useStore.getState().sendActive()],
    [t('Enviar depois de…'), () => askSchedule(reqId, 'delay')],
    [t('Repetir a cada…'), () => askSchedule(reqId, 'repeat')]
  ]
  if (timer) items.push([timer.mode === 'delay' ? t('Cancelar envio agendado') : t('Parar repetição'), () => stopSend(reqId)])
  useEffect(() => {
    if (!open) return
    selRef.current = 0
    setSel(0)
    const onKey = (e: KeyboardEvent): void => {
      const move = (i: number): void => {
        selRef.current = i
        setSel(i)
      }
      if (e.key === 'ArrowDown') move(Math.min(items.length - 1, selRef.current + 1))
      else if (e.key === 'ArrowUp') move(Math.max(0, selRef.current - 1))
      else if (e.key === 'Escape') setOpen(false)
      else if (e.key === 'Enter') {
        setOpen(false)
        items[selRef.current]?.[1]()
      } else return
      e.preventDefault()
      e.stopPropagation()
    }
    const close = (): void => setOpen(false)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('click', close)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('click', close)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, items.length])
  return (
    <div className="relative">
      <button
        className={`btn px-1.5 ${timer ? 'text-accent' : ''}`}
        title={t('Opções de envio ({key})', { key: kl('Ctrl+Shift+Enter') })}
        onClick={(e) => {
          e.stopPropagation()
          setOpen(!open)
        }}
      >
        {timer ? (timer.mode === 'delay' ? `⏱ ${timer.seconds}s` : `↻ ${timer.seconds}s`) : '▾'}
      </button>
      {open && (
        <div className="absolute right-0 top-[34px] z-40 min-w-[200px] rounded-lg border border-line bg-raised py-1 shadow-xl">
          {items.map(([label, fn], i) => (
            <button
              key={label}
              className={`block w-full px-3 py-1.5 text-left ${i === sel ? 'bg-line' : ''}`}
              onMouseEnter={() => setSel(i)}
              onClick={() => {
                setOpen(false)
                fn()
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** parâmetros de caminho (:id, {id}) da URL: o nome segue a URL, o valor fica no request (#149) */
function PathParams({ req, update }: { req: RequestDoc; update: (patch: Partial<RequestDoc>) => void }) {
  const names = pathParamNames(req.url)
  if (!names.length) return null
  const val = (n: string): string => req.pathParams?.find((p) => p.name === n)?.value ?? ''
  const set = (n: string, v: string): void => update({ pathParams: names.map((x) => ({ name: x, value: x === n ? v : val(x) })).filter((p) => p.value) })
  return (
    <>
      <div className="mb-1 text-[11px] text-faint">{t('Parâmetros de caminho')}</div>
      {names.map((n) => (
        <div key={n} className="flex items-center gap-1.5 border-b border-line/60 py-1">
          <span className="field min-w-0 flex-1 truncate font-mono text-[12px] text-dim" title={t('Vem da URL; edite a URL pra renomear')}>
            {n}
          </span>
          <div className="flex min-w-0 flex-[2]">
            <TemplateInput className={`text-[12px] ${val(n) ? '' : 'border-torange/60'}`} placeholder={t('valor (vazio: vai como está na URL)')} value={val(n)} onChange={(v) => set(n, v)} />
          </div>
        </div>
      ))}
      <div className="mb-1 mt-4 text-[11px] text-faint">{t('Query')}</div>
    </>
  )
}

/** configurações deste request (#151): vazio = vale o do workspace */
function RequestSettingsEditor({ req, ws, update }: { req: RequestDoc; ws: Workspace; update: (patch: Partial<RequestDoc>) => void }) {
  const set = req.settings ?? {}
  const patch = (p: Partial<RequestSettings>): void => {
    const next: Record<string, unknown> = { ...set, ...p }
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k]
    update({ settings: Object.keys(next).length ? (next as RequestSettings) : undefined })
  }
  const num = (v: string): number | undefined => (v.trim() === '' || !Number.isFinite(Number(v)) || Number(v) < 0 ? undefined : Math.round(Number(v)))
  return (
    <div className="flex max-w-[560px] flex-col gap-3 p-3 text-[12.5px]">
      <p className="text-[11.5px] text-faint">{t('Só para este request. Em branco vale o do workspace.')}</p>
      <label className="flex items-center gap-2">
        <span className="w-44 text-dim">{t('Timeout (ms)')}</span>
        <input className="field w-32 font-mono" inputMode="numeric" placeholder={String(ws.settings.timeoutMs)} value={set.timeoutMs ?? ''} onChange={(e) => patch({ timeoutMs: num(e.target.value) })} />
        <span className="text-[11px] text-faint">{t('0 = sem limite')}</span>
      </label>
      <label className="flex items-center gap-2">
        <span className="w-44 text-dim">{t('Seguir redirects')}</span>
        <input type="checkbox" checked={set.followRedirects !== false} onChange={(e) => patch({ followRedirects: e.target.checked ? undefined : false })} />
        <span className="text-[11px] text-faint">{t('desligado: a resposta é o próprio 301/302…')}</span>
      </label>
      <label className="flex items-center gap-2">
        <span className="w-44 text-dim">{t('Máximo de redirects')}</span>
        <input className="field w-32 font-mono" inputMode="numeric" placeholder="10" disabled={set.followRedirects === false} value={set.maxRedirects ?? ''} onChange={(e) => patch({ maxRedirects: num(e.target.value) || undefined })} />
      </label>
      <label className="flex items-center gap-2">
        <span className="w-44 text-dim">{t('Certificado TLS')}</span>
        <Select
          className="field w-72 py-0.5"
          value={set.insecureTLS === undefined ? '' : set.insecureTLS ? 'off' : 'on'}
          onChange={(v) => patch({ insecureTLS: v === '' ? undefined : v === 'off' })}
        >
          <option value="">{ws.settings.insecureTLS ? t('Como no workspace (não verifica)') : t('Como no workspace (verifica)')}</option>
          <option value="on">{t('Verificar')}</option>
          <option value="off">{t('Não verificar (certificado próprio/inválido)')}</option>
        </Select>
      </label>
    </div>
  )
}
