package importers

// WSDL 1.1 (#179): cada porta SOAP de cada serviço vira uma pasta; cada operação, um request POST com
// endpoint do soap:address, SOAPAction e um envelope de exemplo montado dos tipos XSD (document/literal
// e rpc). Bindings HTTP, imports externos e WSDL 2.0 ficam de fora, com aviso.

import (
	"encoding/xml"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/chmenegatti/zeno/wails/internal/doc"
	"github.com/chmenegatti/zeno/wails/internal/i18n"
)

const (
	nsWSDL    = "http://schemas.xmlsoap.org/wsdl/"
	nsWSDL20  = "http://www.w3.org/ns/wsdl"
	nsSOAP11  = "http://schemas.xmlsoap.org/wsdl/soap/"
	nsSOAP12  = "http://schemas.xmlsoap.org/wsdl/soap12/"
	nsXSD     = "http://www.w3.org/2001/XMLSchema"
	envSOAP11 = "http://schemas.xmlsoap.org/soap/envelope/"
	envSOAP12 = "http://www.w3.org/2003/05/soap-envelope"
)

// xnode: árvore XML com os prefixos em escopo (atributos como element="tns:Add" são QNames)
type xnode struct {
	name  xml.Name
	attrs map[string]string
	ns    map[string]string
	kids  []*xnode
	text  string
}

func (n *xnode) attr(k string) string { return n.attrs[k] }

func (n *xnode) all(space, local string) []*xnode {
	var out []*xnode
	for _, k := range n.kids {
		if k.name.Space == space && k.name.Local == local {
			out = append(out, k)
		}
	}
	return out
}

func (n *xnode) first(space, local string) *xnode {
	if l := n.all(space, local); len(l) > 0 {
		return l[0]
	}
	return nil
}

// qname: "tns:Add" → (namespace, "Add")
func (n *xnode) qname(v string) xml.Name {
	if i := strings.IndexByte(v, ':'); i >= 0 {
		return xml.Name{Space: n.ns[v[:i]], Local: v[i+1:]}
	}
	return xml.Name{Space: n.ns[""], Local: v}
}

func parseXML(text string) (*xnode, error) {
	d := xml.NewDecoder(strings.NewReader(text))
	d.Strict = false
	var stack []*xnode
	var root *xnode
	for {
		tok, err := d.Token()
		if err != nil {
			if root != nil && len(stack) == 0 {
				return root, nil
			}
			return nil, err
		}
		switch t := tok.(type) {
		case xml.StartElement:
			n := &xnode{name: t.Name, attrs: map[string]string{}, ns: map[string]string{}}
			if len(stack) > 0 {
				for k, v := range stack[len(stack)-1].ns {
					n.ns[k] = v
				}
			}
			for _, a := range t.Attr {
				switch {
				case a.Name.Space == "xmlns":
					n.ns[a.Name.Local] = a.Value
				case a.Name.Space == "" && a.Name.Local == "xmlns":
					n.ns[""] = a.Value
				case a.Name.Space == "":
					n.attrs[a.Name.Local] = a.Value
				}
			}
			if len(stack) > 0 {
				p := stack[len(stack)-1]
				p.kids = append(p.kids, n)
			} else {
				root = n
			}
			stack = append(stack, n)
		case xml.CharData:
			if len(stack) > 0 {
				stack[len(stack)-1].text += string(t)
			}
		case xml.EndElement:
			stack = stack[:len(stack)-1]
			if len(stack) == 0 {
				return root, nil
			}
		}
	}
}

var wsdlSniff = regexp.MustCompile(`(?s)^\s*(<\?xml[^>]*>\s*)?(<!--.*?-->\s*)*<([\w.-]+:)?(definitions|description)\b`)

// IsWSDL: texto XML cuja raiz é wsdl:definitions (1.1) ou description (2.0)
func IsWSDL(text string) bool {
	t := strings.TrimPrefix(text, "\ufeff")
	return wsdlSniff.MatchString(t) && (strings.Contains(t, nsWSDL) || strings.Contains(t, nsWSDL20))
}

// ---------- XSD ----------

type schemaItem struct {
	node      *xnode
	schemaNS  string
	qualified bool // elementFormDefault="qualified"
}

type xsdIndex struct {
	elements, complex, simple map[xml.Name]schemaItem
}

func indexSchemas(types *xnode, w *warner) xsdIndex {
	ix := xsdIndex{map[xml.Name]schemaItem{}, map[xml.Name]schemaItem{}, map[xml.Name]schemaItem{}}
	if types == nil {
		return ix
	}
	for _, s := range types.all(nsXSD, "schema") {
		tns := s.attr("targetNamespace")
		q := s.attr("elementFormDefault") == "qualified"
		for _, k := range s.kids {
			if k.name.Space != nsXSD {
				continue
			}
			key := xml.Name{Space: tns, Local: k.attr("name")}
			it := schemaItem{k, tns, q}
			switch k.name.Local {
			case "element":
				ix.elements[key] = it
			case "complexType":
				ix.complex[key] = it
			case "simpleType":
				ix.simple[key] = it
			case "import", "include", "redefine":
				if loc := k.attr("schemaLocation"); loc != "" {
					w.warn(i18n.T("WSDL: esquema externo não importado (%s); os exemplos podem ficar incompletos", loc))
				}
			}
		}
	}
	return ix
}

// xsdSample: valor de exemplo de um tipo simples do XSD
func xsdSample(local string) string {
	switch local {
	case "int", "integer", "long", "short", "byte", "nonNegativeInteger", "nonPositiveInteger", "negativeInteger",
		"unsignedInt", "unsignedLong", "unsignedShort", "unsignedByte":
		return "0"
	case "positiveInteger":
		return "1"
	case "decimal", "float", "double":
		return "0.0"
	case "boolean":
		return "false"
	case "dateTime":
		return "2026-01-01T00:00:00"
	case "date":
		return "2026-01-01"
	case "time":
		return "00:00:00"
	case "base64Binary", "hexBinary":
		return ""
	}
	return "?"
}

// envelope: monta o XML com prefixos por namespace (tns pro namespace do WSDL)
type envelope struct {
	ix       xsdIndex
	tns      string
	prefixes map[string]string
	order    []string
	b        strings.Builder
}

func (e *envelope) prefix(ns string) string {
	if ns == "" {
		return ""
	}
	if e.prefixes == nil {
		e.prefixes = map[string]string{}
	}
	p, ok := e.prefixes[ns]
	if !ok {
		p = "tns"
		if ns != e.tns {
			p = fmt.Sprintf("ns%d", len(e.order)+1)
		}
		e.prefixes[ns] = p
		e.order = append(e.order, ns)
	}
	return p + ":"
}

func (e *envelope) line(depth int, s string) {
	e.b.WriteString(strings.Repeat("   ", depth))
	e.b.WriteString(s)
	e.b.WriteByte('\n')
}

// leaf: valor de exemplo de um tipo (builtin ou simpleType nomeado/inline)
func (e *envelope) leafValue(n *xnode, typ xml.Name) string {
	if typ.Space == nsXSD {
		return xsdSample(typ.Local)
	}
	if st, ok := e.ix.simple[typ]; ok {
		return e.simpleValue(st.node)
	}
	return "?"
}

func (e *envelope) simpleValue(st *xnode) string {
	r := st.first(nsXSD, "restriction")
	if r == nil {
		return "?"
	}
	if en := r.first(nsXSD, "enumeration"); en != nil {
		return en.attr("value")
	}
	if b := r.attr("base"); b != "" {
		return e.leafValue(r, r.qname(b))
	}
	return "?"
}

// element: um xsd:element (global ou local) com seu conteúdo
func (e *envelope) element(el *xnode, ns string, qualified bool, depth int, seen map[xml.Name]bool) {
	if ref := el.attr("ref"); ref != "" {
		q := el.qname(ref)
		if g, ok := e.ix.elements[q]; ok {
			e.optional(el, depth)
			e.element(g.node, g.schemaNS, true, depth, seen)
		}
		return
	}
	if el.attr("minOccurs") == "0" {
		e.optional(el, depth)
	}
	name := el.attr("name")
	if qualified || el.attr("form") == "qualified" {
		name = e.prefix(ns) + name
	}
	if depth > 12 {
		e.line(depth, "<"+name+"/>")
		return
	}
	if t := el.attr("type"); t != "" {
		q := el.qname(t)
		if ct, ok := e.ix.complex[q]; ok {
			if seen[q] {
				e.line(depth, "<"+name+"/>")
				return
			}
			seen[q] = true
			e.complexElement(name, ct.node, ct.schemaNS, ct.qualified, depth, seen)
			delete(seen, q)
			return
		}
		e.line(depth, "<"+name+">"+xmlEscape(e.leafValue(el, q))+"</"+name+">")
		return
	}
	if ct := el.first(nsXSD, "complexType"); ct != nil {
		e.complexElement(name, ct, ns, qualified, depth, seen)
		return
	}
	if st := el.first(nsXSD, "simpleType"); st != nil {
		e.line(depth, "<"+name+">"+xmlEscape(e.simpleValue(st))+"</"+name+">")
		return
	}
	e.line(depth, "<"+name+">?</"+name+">")
}

func (e *envelope) optional(el *xnode, depth int) {
	if el.attr("minOccurs") == "0" {
		e.line(depth, "<!--Optional:-->")
	}
}

func (e *envelope) complexElement(name string, ct *xnode, ns string, qualified bool, depth int, seen map[xml.Name]bool) {
	if sc := ct.first(nsXSD, "simpleContent"); sc != nil {
		v := "?"
		for _, k := range sc.kids {
			if b := k.attr("base"); b != "" {
				v = e.leafValue(k, k.qname(b))
			}
		}
		e.line(depth, "<"+name+">"+xmlEscape(v)+"</"+name+">")
		return
	}
	mark := e.b.Len()
	e.line(depth, "<"+name+">")
	inner := e.b.Len()
	e.content(ct, ns, qualified, depth+1, seen)
	if e.b.Len() == inner {
		// sem filhos: <Nome/>
		s := e.b.String()[:mark]
		e.b.Reset()
		e.b.WriteString(s)
		e.line(depth, "<"+name+"/>")
		return
	}
	e.line(depth, "</"+name+">")
}

// content: filhos de complexType (sequence/all/choice, extensão de tipo base)
func (e *envelope) content(n *xnode, ns string, qualified bool, depth int, seen map[xml.Name]bool) {
	for _, k := range n.kids {
		if k.name.Space != nsXSD {
			continue
		}
		switch k.name.Local {
		case "sequence", "all":
			e.content(k, ns, qualified, depth, seen)
		case "choice":
			for _, c := range k.kids {
				if c.name.Space == nsXSD && c.name.Local != "annotation" {
					e.line(depth, "<!--"+i18n.T("Escolha um destes:")+"-->")
					tmp := &xnode{name: k.name, kids: []*xnode{c}}
					e.content(tmp, ns, qualified, depth, seen)
					break
				}
			}
		case "element":
			e.element(k, ns, qualified, depth, seen)
		case "complexContent":
			for _, x := range k.kids {
				if x.name.Space != nsXSD || (x.name.Local != "extension" && x.name.Local != "restriction") {
					continue
				}
				if x.name.Local == "extension" {
					if b := x.attr("base"); b != "" {
						q := x.qname(b)
						if base, ok := e.ix.complex[q]; ok && !seen[q] {
							seen[q] = true
							e.content(base.node, base.schemaNS, base.qualified, depth, seen)
							delete(seen, q)
						}
					}
				}
				e.content(x, ns, qualified, depth, seen)
			}
		}
	}
}

func xmlEscape(s string) string {
	var b strings.Builder
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

// ---------- WSDL ----------

type wsdlPart struct {
	name         string
	element, typ xml.Name
	node         *xnode
}

type wsdlBindingOp struct {
	action, style, bodyNS string
}

type wsdlBinding struct {
	version  string // "1.1", "1.2" ou "" (não SOAP)
	style    string
	portType string
	ops      map[string]wsdlBindingOp
}

// ConvertWSDL: WSDL 1.1 → workspace
func ConvertWSDL(text, sourceURL string) (Result, error) {
	root, err := parseXML(strings.TrimPrefix(text, "\ufeff"))
	if err != nil {
		return Result{}, errors.New(i18n.T("WSDL inválido: %s", err.Error()))
	}
	if root.name.Space == nsWSDL20 {
		return Result{}, errors.New(i18n.T("WSDL 2.0 ainda não é suportado; use WSDL 1.1"))
	}
	if root.name.Space != nsWSDL || root.name.Local != "definitions" {
		return Result{}, errors.New(i18n.T("WSDL inválido: raiz %s", root.name.Local))
	}
	w := &warner{uniq: true}
	tns := root.attr("targetNamespace")
	for _, im := range root.all(nsWSDL, "import") {
		w.warn(i18n.T("WSDL: import não seguido (%s)", im.attr("location")))
	}
	ix := indexSchemas(root.first(nsWSDL, "types"), w)

	messages := map[string][]wsdlPart{}
	for _, m := range root.all(nsWSDL, "message") {
		var parts []wsdlPart
		for _, p := range m.all(nsWSDL, "part") {
			wp := wsdlPart{name: p.attr("name"), node: p}
			if v := p.attr("element"); v != "" {
				wp.element = p.qname(v)
			}
			if v := p.attr("type"); v != "" {
				wp.typ = p.qname(v)
			}
			parts = append(parts, wp)
		}
		messages[m.attr("name")] = parts
	}
	type ptOp struct{ input, doc string }
	portTypes := map[string]map[string]ptOp{}
	portOrder := map[string][]string{}
	for _, pt := range root.all(nsWSDL, "portType") {
		ops := map[string]ptOp{}
		for _, op := range pt.all(nsWSDL, "operation") {
			o := ptOp{}
			if in := op.first(nsWSDL, "input"); in != nil {
				o.input = in.qname(in.attr("message")).Local
			}
			if d := op.first(nsWSDL, "documentation"); d != nil {
				o.doc = nodeText(d)
			}
			ops[op.attr("name")] = o
			portOrder[pt.attr("name")] = append(portOrder[pt.attr("name")], op.attr("name"))
		}
		portTypes[pt.attr("name")] = ops
	}
	bindings := map[string]wsdlBinding{}
	for _, b := range root.all(nsWSDL, "binding") {
		wb := wsdlBinding{portType: b.qname(b.attr("type")).Local, ops: map[string]wsdlBindingOp{}}
		soapNS := ""
		if sb := b.first(nsSOAP11, "binding"); sb != nil {
			wb.version, wb.style, soapNS = "1.1", sb.attr("style"), nsSOAP11
		} else if sb := b.first(nsSOAP12, "binding"); sb != nil {
			wb.version, wb.style, soapNS = "1.2", sb.attr("style"), nsSOAP12
		}
		if wb.style == "" {
			wb.style = "document"
		}
		for _, op := range b.all(nsWSDL, "operation") {
			o := wsdlBindingOp{style: wb.style}
			if so := op.first(soapNS, "operation"); soapNS != "" && so != nil {
				o.action = so.attr("soapAction")
				if s := so.attr("style"); s != "" {
					o.style = s
				}
			}
			if in := op.first(nsWSDL, "input"); in != nil && soapNS != "" {
				if sb := in.first(soapNS, "body"); sb != nil {
					o.bodyNS = sb.attr("namespace")
				}
			}
			wb.ops[op.attr("name")] = o
		}
		bindings[b.attr("name")] = wb
	}

	title := root.attr("name")
	services := root.all(nsWSDL, "service")
	if title == "" && len(services) > 0 {
		title = services[0].attr("name")
	}
	if title == "" {
		title = "WSDL"
	}
	wsID := StableID("wrk", "wsdl", tns, title)
	var children []any
	order := 0
	for _, svc := range services {
		for _, port := range svc.all(nsWSDL, "port") {
			bname := port.qname(port.attr("binding")).Local
			b, ok := bindings[bname]
			if !ok {
				continue
			}
			if b.version == "" {
				w.warn(i18n.T("WSDL: porta %s não é SOAP (binding HTTP); ignorada", port.attr("name")))
				continue
			}
			addr := ""
			for _, ns := range []string{nsSOAP11, nsSOAP12} {
				if a := port.first(ns, "address"); a != nil {
					addr = a.attr("location")
				}
			}
			if addr == "" {
				addr = sourceURL
			}
			fid := StableID("fld", wsID, svc.attr("name"), port.attr("name"))
			f := doc.New("kind", "folder", "id", fid, "name", port.attr("name"))
			f.Set("description", fmt.Sprintf("%s · SOAP %s · %s", svc.attr("name"), b.version, addr))
			f.Set("sortKey", int64(order))
			order++
			f.Set("headers", []any{})
			f.Set("auth", doc.New("type", "inherit"))
			f.Set("vars", doc.New())
			var reqs []any
			for i, opName := range portOrder[b.portType] {
				pto := portTypes[b.portType][opName]
				bo := b.ops[opName]
				env := soapEnvelope(ix, tns, b.version, bo, opName, messages[pto.input])
				req := doc.New("kind", "request", "id", StableID("req", fid, opName), "name", opName)
				if pto.doc != "" {
					req.Set("description", pto.doc)
				}
				req.Set("method", "POST")
				req.Set("url", addr)
				req.Set("params", []any{})
				req.Set("headers", soapHeaders(b.version, bo.action))
				mime := "text/xml"
				if b.version == "1.2" {
					mime = "application/soap+xml"
				}
				req.Set("body", doc.New("mime", mime, "text", env))
				req.Set("auth", doc.New("type", "inherit"))
				req.Set("sortKey", int64(i))
				reqs = append(reqs, req)
			}
			f.Set("children", reqs)
			children = append(children, f)
		}
	}
	if len(children) == 0 {
		return Result{}, errors.New(i18n.T("WSDL sem porta SOAP para importar"))
	}
	ws := doc.New("id", wsID, "name", title)
	if d := root.first(nsWSDL, "documentation"); d != nil {
		if s := nodeText(d); s != "" {
			ws.Set("description", s)
		}
	}
	ws.Set("settings", doc.New("insecureTLS", false, "timeoutMs", int64(30000)))
	ws.Set("environments", []any{doc.New("id", StableID("env", wsID, "base"), "name", "Base", "parentId", nil, "data", doc.New(), "sortKey", int64(0))})
	ws.Set("children", children)
	return Result{Workspaces: []*Doc{ws}, Warnings: w.list}, nil
}

// soapHeaders: Content-Type (com action= no SOAP 1.2) e SOAPAction (1.1)
func soapHeaders(version, action string) []any {
	kv := func(n, v string) any { return doc.New("name", n, "value", v, "enabled", true) }
	if version == "1.2" {
		ct := "application/soap+xml; charset=utf-8"
		if action != "" {
			ct += `; action="` + action + `"`
		}
		return []any{kv("Content-Type", ct)}
	}
	return []any{kv("Content-Type", "text/xml; charset=utf-8"), kv("SOAPAction", `"`+action+`"`)}
}

func soapEnvelope(ix xsdIndex, tns, version string, bo wsdlBindingOp, opName string, parts []wsdlPart) string {
	e := &envelope{ix: ix, tns: tns}
	seen := map[xml.Name]bool{}
	depth := 2
	rpc := bo.style == "rpc"
	wrapper := ""
	if rpc {
		ns := bo.bodyNS
		if ns == "" {
			ns = tns
		}
		wrapper = e.prefix(ns) + opName
		e.line(depth, "<"+wrapper+">")
		depth++
	}
	for _, p := range parts {
		switch {
		case p.element.Local != "":
			if g, ok := ix.elements[p.element]; ok {
				e.element(g.node, g.schemaNS, true, depth, seen)
			} else {
				n := e.prefix(p.element.Space) + p.element.Local
				e.line(depth, "<"+n+">?</"+n+">")
			}
		case p.typ.Local != "":
			el := &xnode{attrs: map[string]string{"name": p.name}, ns: p.node.ns}
			if ct, ok := ix.complex[p.typ]; ok {
				e.complexElement(p.name, ct.node, ct.schemaNS, ct.qualified, depth, seen)
			} else {
				e.line(depth, "<"+p.name+">"+xmlEscape(e.leafValue(el, p.typ))+"</"+p.name+">")
			}
		}
	}
	if rpc {
		e.line(depth-1, "</"+wrapper+">")
	}
	envNS, envP := envSOAP11, "soapenv"
	if version == "1.2" {
		envNS, envP = envSOAP12, "soap"
	}
	var out strings.Builder
	out.WriteString("<" + envP + ":Envelope xmlns:" + envP + `="` + envNS + `"`)
	for _, ns := range e.order {
		out.WriteString(" xmlns:" + e.prefixes[ns] + `="` + ns + `"`)
	}
	out.WriteString(">\n   <" + envP + ":Header/>\n   <" + envP + ":Body>\n")
	out.WriteString(e.b.String())
	out.WriteString("   </" + envP + ":Body>\n</" + envP + ":Envelope>\n")
	return out.String()
}

// nodeText: texto de <documentation> (sem tags)
func nodeText(n *xnode) string {
	return strings.TrimSpace(n.text)
}
