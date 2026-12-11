// Teste ponta a ponta da versão Go (#86): roda no app pelos mesmos canais da interface (window.zeno).
// Cofre (chaveiro do sistema) e GitHub (conta) ficam de fora; têm testes próprios.
(async () => {
  const w = (ms) => new Promise((r) => setTimeout(r, ms))
  while (!window.zeno || !document.body.innerText) await w(50)
  await w(1000)
  const z = window.zeno
  const B = 'http://127.0.0.1:4777'
  let pass = 0, fail = 0
  const ok = (name, cond, detail = '') => {
    if (cond) pass++
    else fail++
    console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' :: ' + detail))
  }
  const safe = async (name, fn) => {
    try {
      await fn()
    } catch (e) {
      ok(name, false, 'exceção ' + e)
    }
  }
  const find = (wss, id) => {
    const walk = (ns) => {
      for (const n of ns) {
        if (n.id === id) return n
        if (n.children) {
          const f = walk(n.children)
          if (f) return f
        }
      }
    }
    for (const ws of wss) {
      const f = walk(ws.children)
      if (f) return f
    }
  }
  let wss = (await z.createWorkspace('E2E'))
  let ws = wss.find((x) => x.name === 'E2E')
  const wsId = ws.id
  const reload = async () => ((wss = (await z.load()).workspaces), (ws = wss.find((x) => x.id === wsId)))
  const base = ws.environments.find((e) => e.parentId === null)
  await z.saveEnvironment(wsId, { ...base, data: { base: B, user: 'ana', token: 'tk-e2e' } })
  await z.saveEnvironment(wsId, { id: 'env_dev_e2e', name: 'Dev', parentId: base.id, data: { user: 'bia' }, sortKey: 1 })
  const fld = await z.createFolder(wsId, 'API')
  await reload()
  const folder = find(wss, fld.id)
  await z.saveFolder({ ...folder, headers: [{ name: 'X-Pasta', value: 'p1', enabled: true }], auth: { type: 'bearer', token: '{{ token }}' } })
  const mk = async (name, patch) => {
    const c = await z.createRequest(fld.id, name)
    await reload()
    const r = { ...find(wss, c.id), ...patch }
    await z.saveRequest(r)
    await reload()
    return find(wss, c.id)
  }
  const send = async (r, env = null) => {
    const res = await z.send(wsId, r, env)
    return { res, rec: res.history[0], body: (() => { try { return JSON.parse(res.history[0].body) } catch { return null } })() }
  }

  await safe('HTTP + variáveis + herança', async () => {
    const r = await mk('eco', { method: 'GET', url: '{{ base }}/echo', params: [{ name: 'q', value: '{{ user }}', enabled: true }] })
    let { body } = await send(r)
    ok('variável do base', body?.query?.q === 'ana', JSON.stringify(body?.query))
    ;({ body } = await send(r, 'env_dev_e2e'))
    ok('sub-ambiente vence o base', body?.query?.q === 'bia', JSON.stringify(body?.query))
    ok('header herdado da pasta', body?.headers?.['x-pasta'] === 'p1')
    ok('auth bearer herdada da pasta', body?.headers?.authorization === 'Bearer tk-e2e', body?.headers?.authorization)
  })
  await safe('bodies', async () => {
    const j = await mk('json', { method: 'POST', url: '{{ base }}/echo', body: { mime: 'application/json', text: '{"nome":"{{ user }}"}' } })
    let { body } = await send(j)
    ok('POST JSON com variável', body?.method === 'POST' && body?.body === '{"nome":"ana"}' && /json/.test(body?.headers?.['content-type']), body?.body)
    const f = await mk('form', { method: 'PUT', url: '{{ base }}/echo', body: { mime: 'application/x-www-form-urlencoded', fields: [{ name: 'a b', value: 'x&y', enabled: true }] } })
    ;({ body } = await send(f))
    ok('PUT form urlencoded', body?.body === 'a+b=x%26y', body?.body)
    const m = await mk('multipart', { method: 'PATCH', url: '{{ base }}/echo', body: { mime: 'multipart/form-data', fields: [{ name: 'campo', value: 'v', enabled: true }, { name: 'arq', value: '', file: '/etc/hostname', enabled: true }] } })
    ;({ body } = await send(m))
    ok('PATCH multipart com arquivo', /name="campo"[\s\S]*v[\s\S]*name="arq"; filename="hostname"/.test(body?.body || ''), (body?.body || '').slice(0, 120))
    const x = await mk('xml', { method: 'POST', url: '{{ base }}/echo', body: { mime: 'application/xml', text: '<a>1</a>' } })
    ;({ body } = await send(x))
    ok('XML', body?.body === '<a>1</a>' && /xml/.test(body?.headers?.['content-type']))
  })
  await safe('auth', async () => {
    const b = await mk('basic', { url: '{{ base }}/echo', auth: { type: 'basic', username: 'ana', password: 's3' } })
    let { body } = await send(b)
    ok('Basic', body?.headers?.authorization === 'Basic ' + btoa('ana:s3'))
    const k = await mk('apikey', { url: '{{ base }}/echo', auth: { type: 'apikey', key: 'api_key', value: 'K1', addTo: 'query' } })
    ;({ body } = await send(k))
    ok('API key na query', body?.query?.api_key === 'K1')
  })
  await safe('OAuth 2.0', async () => {
    const r = await mk('oauth', { url: '{{ base }}/echo', auth: { type: 'oauth2', grantType: 'client_credentials', tokenUrl: '{{ base }}/token', clientId: 'cliente', clientSecret: 'segredo' } })
    const { body } = await send(r)
    ok('OAuth 2.0 client credentials', body?.headers?.authorization === 'Bearer oauth-e2e', body?.headers?.authorization)
    const st = await z.oauthStatus(wsId, r, null)
    ok('token em cache', st && st.valid, JSON.stringify(st))
  })
  await safe('GraphQL', async () => {
    const text = '{\n  "query": "query P($id: ID!) { produto(id: $id) { nome } }",\n  "operationName": "P",\n  "variables": { "id": "{{ user }}" }\n}'
    const r = await mk('graphql', { method: 'POST', url: '{{ base }}/graphql', body: { mime: 'application/graphql', text } })
    const { rec } = await send(r)
    const out = JSON.parse(rec.body || '{}')
    ok('GraphQL com variáveis', out?.data?.produto?.nome === 'Caneta ana', rec.body)
    const intro = await z.graphqlIntrospect(wsId, { ...r, body: { mime: 'application/json', text: JSON.stringify({ query: '{ __schema { queryType { name } } }' }) } }, null, false)
    ok('introspecção sem histórico', JSON.parse(intro.body)?.data?.__schema?.queryType?.name === 'Query' && (await z.responses(r.id)).length === 1, intro.body)
  })
  await safe('exportar', async () => {
    const ins = await z.exportPreview([wsId], 'insomnia', false)
    ok('prévia Insomnia', ins.name === 'E2E.insomnia.json' && ins.size > 500, JSON.stringify(ins))
    const zp = await z.exportPreview([wsId], 'zeno', false)
    ok('prévia zip Zeno', zp.name === 'E2E.zeno.zip' && zp.size > 200, JSON.stringify(zp))
    const pm = await z.exportPreview([wsId], 'postman', false)
    ok('prévia Postman', /^E2E\.postman(\.zip|_collection\.json)$/.test(pm.name) && pm.warnings.length > 0, JSON.stringify(pm))
    ok('status GitHub sem conta', JSON.stringify(await z.githubWsStatus()) === '{}')
  })
  await safe('SSE', async () => {
    const r = await mk('sse', { url: '{{ base }}/sse' })
    const seen = []
    const off = z.onSseEvent((id, e) => id === r.id && seen.push(e))
    const { rec } = await send(r)
    off()
    ok('SSE eventos ao vivo', seen.length === 3 && seen[2].data === '{"n":3}' && seen[0].event === 'tick' && seen[0].atMs < seen[2].atMs, JSON.stringify(seen))
    ok('SSE body no histórico', rec.status === 200 && (rec.body.match(/event: tick/g) || []).length === 3, rec.body)
  })
  await safe('WebSocket', async () => {
    const r = await mk('ws', { url: 'ws://127.0.0.1:4777/ws', auth: { type: 'bearer', token: '{{ token }}' } })
    const evs = []
    const off = z.onWsEvent((e) => e.reqId === r.id && evs.push(e))
    const until = async (f) => { for (let i = 0; i < 50 && !f(); i++) await w(100) }
    await z.wsConnect(wsId, r, null)
    await until(() => evs.some((e) => e.kind === 'open'))
    const open = evs.find((e) => e.kind === 'open')
    ok('WS conecta com auth', open && open.status === 101 && (open.headers || []).some(([k, v]) => /x-auth-echo/i.test(k) && v === 'Bearer tk-e2e'), JSON.stringify(open))
    ok('WS aberto', await z.wsIsOpen(r.id))
    await z.wsSend(wsId, r, null, 'oi {{ user }}')
    await until(() => evs.some((e) => e.kind === 'in'))
    ok('WS eco com variável', evs.some((e) => e.kind === 'out' && e.data === 'oi ana') && evs.some((e) => e.kind === 'in' && e.data === 'eco: oi ana'), JSON.stringify(evs))
    await z.wsClose(r.id)
    await until(() => evs.some((e) => e.kind === 'close'))
    ok('WS fecha', evs.some((e) => e.kind === 'close') && !(await z.wsIsOpen(r.id)), JSON.stringify(evs.at(-1)))
    off()
  })
  await safe('mock server', async () => {
    const u = await mk('usuario', { url: '{{ base }}/echo?u={{ user }}' })
    const { rec } = await send(u)
    const ex = await z.exampleFromResponse(u.id, rec.id)
    ok('exemplo da resposta', ex.status === 200 && ex.body.includes('"method":"GET"') && !ex.headers.some((h) => /content-length|date/i.test(h.name)), JSON.stringify(ex).slice(0, 200))
    await z.saveRequest({ ...find(wss, u.id), examples: [ex, { id: 'ex_e2e', name: 'criado', status: 201, headers: [{ name: 'X-Mock', value: 'sim', enabled: true }], body: '{"id":"novo"}', delayMs: 50, default: true }] })
    await reload()
    await z.saveWorkspace({ id: ws.id, name: ws.name, description: ws.description, settings: { ...ws.settings, mock: { port: 4791 } } })
    await reload()
    const st = await z.mockStart(wsId)
    ok('mock liga', st.running && st.port === 4791 && st.routes.some((r) => r.path === '/echo'), JSON.stringify(st))
    const m = await mk('pelo mock', { url: 'http://127.0.0.1:4791/echo?x=1' })
    const r1 = (await send(m)).rec
    ok('mock responde a rota com o exemplo padrão', r1.status === 201 && r1.body === '{"id":"novo"}' && r1.headers.some(([k, v]) => k.toLowerCase() === 'x-mock' && v === 'sim'), JSON.stringify(r1).slice(0, 300))
    const m2 = await mk('sem rota', { url: 'http://127.0.0.1:4791/nada' })
    ok('mock 404 sem exemplo', (await send(m2)).rec.status === 404)
    const off = await z.mockStop(wsId)
    ok('mock para', !off.running && (await send(m)).rec.status === 0)
  })
  await safe('gRPC', async () => {
    const r = await mk('grpc', { url: 'grpc://127.0.0.1:4778', auth: { type: 'bearer', token: '{{ token }}' }, body: { mime: 'application/json', text: '{"id": "{{ user }}"}' } })
    const svcs = await z.grpcDescribe(wsId, r, null)
    ok('gRPC reflection', svcs.length === 1 && svcs[0].name === 'loja.Loja' && svcs[0].methods.length === 4, JSON.stringify(svcs).slice(0, 200))
    const evs = []
    const off = z.onGrpcEvent((e) => e.reqId === r.id && evs.push(e))
    const until = async (f) => { for (let i = 0; i < 50 && !f(); i++) await w(100) }
    const call = async (method, patch = {}) => {
      evs.length = 0
      const req = { ...r, grpc: { service: 'loja.Loja', method }, ...patch }
      await z.grpcStart(wsId, req, null)
      return req
    }
    await call('ObterProduto')
    await until(() => evs.some((e) => e.kind === 'status'))
    const msg = JSON.parse(evs.find((e) => e.kind === 'message')?.data ?? '{}')
    const st = evs.find((e) => e.kind === 'status')
    ok('gRPC unary com variáveis e auth', msg.nome === 'Caneta ana' && msg.auth === 'Bearer tk-e2e' && st.code === 0 && st.codeName === 'OK', JSON.stringify(evs).slice(0, 400))
    await call('Contar', { body: { mime: 'application/json', text: '{"ate": 3}' } })
    await until(() => evs.some((e) => e.kind === 'status'))
    const ms = evs.filter((e) => e.kind === 'message')
    ok('gRPC server streaming com horário', ms.length === 3 && ms[2].at - ms[0].at >= 150, JSON.stringify(ms.map((m) => m.at)))
    const s = await call('Somar')
    await until(() => evs.some((e) => e.kind === 'start'))
    await z.grpcSend(wsId, s, null, '{"n": 2}')
    await z.grpcSend(wsId, s, null, '{"n": 5}')
    await z.grpcCloseSend(r.id)
    await until(() => evs.some((e) => e.kind === 'status'))
    ok('gRPC client streaming', evs.filter((e) => e.kind === 'sent').length === 2 && /"7"/.test(evs.find((e) => e.kind === 'message')?.data ?? ''), JSON.stringify(evs).slice(0, 400))
    off()
  })
  await safe('redirect e cookies', async () => {
    const r = await mk('redirect', { url: '{{ base }}/redirect' })
    const { body, rec } = await send(r)
    ok('segue redirect', body?.query?.from === 'redirect' && rec.status === 200)
    ok('cookie entre hops', body?.headers?.cookie === 'sessao=abc123', body?.headers?.cookie)
    const ck = await z.cookiesList(wsId)
    ok('jar do workspace', ck.some((c) => c.key === 'sessao' && c.value === 'abc123'))
    const dg = await mk('digest', { url: '{{ base }}/digest', auth: { type: 'digest', username: 'ana', password: 's3nha' } })
    const d2 = await send(dg)
    ok('auth Digest', d2.rec.status === 200 && d2.body?.digest === 'ok' && d2.rec.timeline?.hops?.length === 2, d2.rec.status)
    const parado = await mk('sem redirect', { url: '{{ base }}/redirect', settings: { followRedirects: false } })
    const s2 = await send(parado)
    ok('opção do request: sem seguir redirect', s2.rec.status === 302 && find(wss, parado.id)?.settings?.followRedirects === false, s2.rec.status)
  })
  await safe('cancelar', async () => {
    const r = await mk('lento', { url: '{{ base }}/slow' })
    const p = send(r)
    await w(300)
    await z.cancel(r.id)
    const { rec } = await p
    ok('cancela envio', !!rec.error && rec.status === 0, rec.error)
  })
  let login
  await safe('scripts, asserções e encadeamento', async () => {
    login = await mk('login', { method: 'POST', url: '{{ base }}/login', auth: { type: 'none' }, scripts: { post: "zeno.environment.set('visto', 'sim'); zeno.test('tem token', () => zeno.expect(zeno.response.json().token).to.equal('tk-e2e'))" } })
    const r1 = await send(login)
    ok('zeno.test', r1.res.scripts?.tests?.some((t) => t.name === 'tem token' && t.ok), JSON.stringify(r1.res.scripts))
    await reload()
    const env = ws.environments.find((e) => e.parentId === null)
    ok('script grava no ambiente', env.data.visto === 'sim', JSON.stringify(env.data))
    const me = await mk('me', { url: '{{ base }}/me', auth: { type: 'bearer', token: "{% response 'body', '" + login.id + "', 'b64::" + btoa('$.token') + "', 'never' %}" }, assertions: [{ enabled: true, source: 'status', op: 'eq', value: '200' }, { enabled: true, source: 'json', path: '$.nome', op: 'eq', value: 'Ana' }, { enabled: true, source: 'header', path: 'content-type', op: 'contains', value: 'json' }] })
    const r2 = await send(me)
    ok('tag {% response %} (body/JSONPath)', r2.rec.status === 200, r2.rec.status)
    ok('asserções status/JSON/header', (r2.res.scripts?.tests || []).length === 3 && r2.res.scripts.tests.every((t) => t.ok), JSON.stringify(r2.res.scripts?.tests))
    const pv = await z.tagPreview("{% uuid 'v4' %}", false)
    ok('função uuid', /^[0-9a-f-]{36}$/.test(pv.value || ''), JSON.stringify(pv))
  })
  await safe('executor', async () => {
    const steps = []
    const off = z.onRunStep((s) => steps.push(s.name))
    const rep = await z.runCollection({ wsId, folderId: fld.id, envId: null, iterations: 1, delayMs: 0, data: [{ user: 'x' }, { user: 'y' }] })
    off()
    ok('executor com dados (2 iterações)', rep.steps.length > 0 && rep.steps.some((s) => s.iteration === 2), rep.steps.length)
    ok('eventos run:step', steps.length === rep.steps.length, steps.length + '/' + rep.steps.length)
  })
  await safe('gerar código', async () => {
    const r = find(wss, (await reload(), wss.find((x) => x.id === wsId).children[0].children.find((c) => c.name === 'json').id))
    const inp = await z.codeInput(wsId, r, null, true)
    ok('request pronto pro código', inp.url === B + '/echo' && inp.body.kind === 'text' && inp.body.text === '{"nome":"ana"}', JSON.stringify(inp).slice(0, 160))
  })
  await safe('organização', async () => {
    const d = await z.duplicate(login.id)
    ok('duplicar', !!find(d.workspaces, d.id))
    let list = await z.moveNode(d.id, wsId, 99)
    ok('mover pra raiz', ws && list.find((x) => x.id === wsId).children.some((c) => c.id === d.id))
    const del = await z.deleteNode(d.id)
    ok('excluir vai pra lixeira', !find(del.workspaces, d.id) && !!del.id && (await z.listTrash(wsId)).some((x) => x.id === del.id))
    const back = await z.restoreTrash(del.id)
    ok('restaurar da lixeira', back.id === d.id && !!find(back.workspaces, d.id))
    list = (await z.deleteNode(d.id)).workspaces
    const cp = await z.duplicateWorkspace(wsId)
    const copy = cp.workspaces.find((x) => x.id === cp.id)
    ok('duplicar workspace', copy && /^E2E \((cópia|copy)\)$/.test(copy.name) && copy.id !== wsId && copy.children.length === ws.children.length, copy && copy.name)
    await z.deleteWorkspace(cp.id)
  })
  await safe('importação', async () => {
    for (const [nome, url] of [['Insomnia v5', B + '/fx/loja.insomnia-v5.yaml'], ['OpenAPI', B + '/fx/loja-openapi.yaml'], ['Postman', B + '/fx/loja.postman_collection.json']]) {
      const pv = await z.importPreview({ url })
      ok('prévia ' + nome, pv && pv.workspaces.length > 0, JSON.stringify(pv).slice(0, 120))
      if (pv) {
        const after = await z.importRun(pv.workspaces.map((x) => x.id), false)
        ok('importa ' + nome, pv.workspaces.every((p) => after.some((a) => a.id === p.id)))
      }
    }
  })
  await safe('SOAP + WSDL', async () => {
    const pv = await z.importPreview({ url: B + '/calc?wsdl' })
    ok('prévia WSDL', pv && pv.workspaces.length === 1 && pv.workspaces[0].requests === 4 && pv.warnings.length === 1, JSON.stringify(pv).slice(0, 200))
    const after = await z.importRun(pv.workspaces.map((x) => x.id), false)
    const cw = after.find((a) => a.id === pv.workspaces[0].id)
    ok('pasta por porta SOAP, request por operação', cw.children.length === 2 && cw.children.every((f) => f.children.length === 2))
    const fill = (r, a, b) => ({ ...r, body: { ...r.body, text: r.body.text.replace(/<tns:a>0</, `<tns:a>${a}<`).replace(/<tns:b>0</, `<tns:b>${b}<`) }, assertions: [{ enabled: true, source: 'status', op: 'eq', value: '200' }] })
    const [somar, dividir] = cw.children[0].children
    let r = await z.send(cw.id, fill(somar, 2, 3), null)
    ok('Somar (SOAP 1.1)', /<SomarResult>5<\/SomarResult>/.test(r.history[0].body) && r.scripts?.tests.every((x) => x.ok), r.history[0].body.slice(0, 200))
    r = await z.send(cw.id, fill(cw.children[1].children[0], 4, 6), null)
    ok('Somar (SOAP 1.2, action no Content-Type)', /<SomarResult>10<\/SomarResult>/.test(r.history[0].body), r.history[0].body.slice(0, 200))
    r = await z.send(cw.id, { ...fill(dividir, 1, 0), assertions: [{ enabled: true, source: 'time', op: 'lt', value: '60000' }] }, null)
    ok('Fault reprova a asserção', r.history[0].status === 500 && r.scripts?.tests.some((x) => !x.ok && /divisão por zero/.test(x.error ?? '')), JSON.stringify(r.scripts?.tests))
  })
  await safe('git', async () => {
    let st = await z.gitInit(wsId)
    ok('git init', st.repo, JSON.stringify(st).slice(0, 100))
    ok('status lista os YAML', st.files.length > 0)
    st = await z.gitCommit(wsId, 'primeiro')
    ok('commit', st.files.length === 0 && st.repo, JSON.stringify(st.files))
    const r = find(wss, login.id)
    await z.saveRequest({ ...r, url: '{{ base }}/login?v=2' })
    st = await z.gitStatus(wsId)
    const f = st.files[0]
    const diff = f ? await z.gitDiff(wsId, f.path) : ''
    ok('diff por request', /login\?v=2/.test(diff), diff.slice(0, 100))
  })
  await safe('arquivos vivos', async () => {
    let changed = false
    z.onChanged(() => (changed = true))
    console.log('EDITAR-AGORA ' + (await z.load()).dataDir)
    for (let i = 0; i < 60 && !changed; i++) await w(100)
    ok('recarrega quando o YAML muda por fora', changed)
  })
  await safe('plugins e estado', async () => {
    const pl = await z.pluginsList()
    ok('lista de plugins', Array.isArray(pl))
    const st = (await z.load()).state
    await z.setState({ ...st, activeWorkspaceId: wsId })
    ok('estado salvo', (await z.load()).state.activeWorkspaceId === wsId)
  })
  await safe('aviso de versão nova', async () => {
    const u = await z.checkUpdate('1.0.0')
    ok('versão nova encontrada', u && u.version === '99.0.0' && u.url.endsWith('/gh/v99'), JSON.stringify(u))
    ok('em dia não avisa', (await z.checkUpdate('99.0.0')) === null)
  })
  await safe('Esc fecha a camada de cima', async () => {
    // editor de ambientes + menu de texto por cima: 1º Esc fecha o menu, 2º o modal (#207)
    const key = (el, k, o = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }))
    const until = async (f) => { for (let i = 0; i < 30 && !f(); i++) await w(50); return f() }
    key(document.body, 'e', { code: 'KeyE', ctrlKey: true })
    ok('Ctrl+E abre ambientes', await until(() => document.querySelector('[data-env]')))
    const input = document.querySelector('.fixed.inset-0 input.field')
    input.focus()
    input.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60, button: 2 }))
    ok('menu de texto aberto', await until(() => document.querySelector('[data-textmenu]')))
    key(input, 'Escape')
    ok('1º Esc fecha só o menu', (await until(() => !document.querySelector('[data-textmenu]'))) && !!document.querySelector('[data-env]'))
    key(input, 'Escape')
    ok('2º Esc fecha o modal', await until(() => !document.querySelector('[data-env]')))
  })
  await safe('menu de texto', async () => {
    // campo avulso: botão direito → selecionar tudo → copiar; outro campo: colar
    // fixo no canto: focar não rola a página (rolagem fecha o menu)
    const mk = (v) => Object.assign(document.body.appendChild(document.createElement('input')), { value: v, style: 'position:fixed;top:0;left:0' })
    const a = mk('texto-e2e-189'), b = mk('x')
    const menu = async (el, act) => {
      el.focus()
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50, button: 2 }))
      let m
      for (let i = 0; i < 30 && !(m = document.querySelector(`[data-textmenu] [data-act="${act}"]`)); i++) await w(50)
      if (!m) throw new Error('item ' + act + ' sumiu')
      if (m.disabled) throw new Error('item ' + act + ' desabilitado')
      m.click()
      await w(200)
    }
    await menu(a, 'all')
    ok('selecionar tudo', a.selectionStart === 0 && a.selectionEnd === a.value.length)
    await menu(a, 'copy')
    ok('copiar', (await z.readText()) === 'texto-e2e-189')
    b.select()
    await menu(b, 'paste')
    ok('colar', b.value === 'texto-e2e-189', b.value)
    a.remove(), b.remove()
  })
  await safe('ambientes abrem no ativo', async () => {
    // escolhe "Dev" no seletor da lateral e abre o editor (Ctrl+E): cai no Dev, não no Base (#206)
    const pick = async (sel, txt) => {
      for (let i = 0; i < 40 && !document.querySelector(sel); i++) await w(50)
      document.querySelector(sel).click()
      await w(150)
      const o = [...document.querySelectorAll('[role=option]')].find((x) => x.firstChild?.textContent.trim() === txt)
      if (!o) throw new Error('opção ' + txt + ' sumiu')
      o.click()
      await w(200)
    }
    // workspace E2E ativo na interface (o menu do topo da lateral)
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.trim().endsWith('▾'))?.click()
    await w(150)
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'E2E')?.click()
    await w(300)
    await pick('[data-hk="env"]', 'Dev')
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true }))
    let cur
    for (let i = 0; i < 30 && !(cur = document.querySelector('[data-env][aria-current]')); i++) await w(50)
    ok('editor de ambientes no ativo', cur && cur.dataset.env === 'env_dev_e2e', cur ? cur.dataset.env : 'sem modal')
    document.querySelector('.fixed.inset-0 button.btn-ghost')?.click()
    await w(200)
  })
  await safe('sugestões de variável e função', async () => {
    // abre o request "eco" pela paleta; botão direito na URL → "Inserir variável ou função…" (#208)
    const until = async (f) => { for (let i = 0; i < 40 && !f(); i++) await w(50); return f() }
    const key = (el, k, o = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }))
    const type = (el, v) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v)
      el.setSelectionRange(v.length, v.length)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    key(document.body, 'p', { code: 'KeyP', ctrlKey: true })
    const q = await until(() => document.querySelector('.fixed.inset-0 input'))
    type(q, 'eco')
    await w(150)
    key(q, 'Enter')
    const url = await until(() => document.querySelector('[data-hk="url"] [data-template], [data-hk="url"][data-template]'))
    ok('URL com badges', url && url.tagName === 'DIV', url ? url.tagName : 'sem campo')
    url.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 60, button: 2 }))
    const it = await until(() => document.querySelector('[data-textmenu] [data-act="suggest"]'))
    ok('menu oferece inserir variável', !!it)
    it.click()
    const box = await until(() => document.querySelector('[data-suggest]'))
    ok('sugestões abertas', box && !!box.querySelector('[data-item="base"]') && /Functions|Funções/.test(box.textContent), box ? box.textContent.slice(0, 120) : 'nada')
    const input = document.querySelector('input[data-template]')
    const orig = input.value
    type(input, orig + '{%')
    await w(150)
    const fn = document.querySelector('[data-suggest]')
    ok('{% lista só funções', fn && !fn.querySelector('[data-item="base"]') && !!fn.querySelector(`[data-item="{% uuid 'v4' %}"]`), fn ? fn.textContent.slice(0, 120) : 'nada')
    key(input, 'Escape')
    ok('Esc fecha as sugestões', await until(() => !document.querySelector('[data-suggest]')))
    type(input, orig)
    input.blur()
    await w(700)
  })
  await safe('validação do JSON do body', async () => {
    // request "json" pela paleta → Body → JSON com vírgula sobrando → aviso + "Remover a vírgula" (#219)
    const until = async (f) => { for (let i = 0; i < 60 && !f(); i++) await w(50); return f() }
    const key = (el, k, o = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }))
    key(document.body, 'p', { code: 'KeyP', ctrlKey: true })
    const q = await until(() => document.querySelector('.fixed.inset-0 input'))
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(q, 'json')
    q.dispatchEvent(new Event('input', { bubbles: true }))
    await w(150)
    key(q, 'Enter')
    await w(300)
    ;[...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Body'))?.click()
    const cm = await until(() => document.querySelector('.cm-content[data-template]'))
    if (!cm) throw new Error('sem editor do body')
    const set = (text) => {
      cm.focus()
      document.execCommand('selectAll')
      document.execCommand('insertText', false, text)
    }
    const orig = cm.textContent
    set('{"a": 1,}')
    const bar = await until(() => document.querySelector('[data-json-issue]'))
    ok('aponta o erro do JSON', bar && /col 8/.test(bar.textContent), bar ? bar.textContent : 'sem aviso')
    const fix = document.querySelector('[data-json-fix]')
    ok('sugere a correção', fix && /vírgula|comma/i.test(fix.textContent), fix ? fix.textContent : 'sem botão')
    fix?.click()
    const gone = await until(() => !document.querySelector('[data-json-issue]'))
    ok('aplica a correção', gone && cm.textContent === '{"a": 1}', cm.textContent)
    set(orig)
    await w(700)
  })
  console.log('RESULTADO ' + pass + ' ok, ' + fail + ' falhas')
})()
