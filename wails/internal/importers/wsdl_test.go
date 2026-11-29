package importers

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chmenegatti/zeno/wails/internal/doc"
)

func TestWSDLCalculadora(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("testdata", "calculadora.wsdl"))
	if err != nil {
		t.Fatal(err)
	}
	if !IsWSDL(string(b)) {
		t.Fatal("não reconheceu o WSDL")
	}
	r, err := ParseSources([]Source{{Name: "calculadora.wsdl", Text: string(b)}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Workspaces) != 1 {
		t.Fatalf("workspaces: %d", len(r.Workspaces))
	}
	ws := r.Workspaces[0]
	if ws.Str("name") != "Calculadora" || ws.Str("description") != "Calculadora de exemplo" {
		t.Fatalf("workspace: %s / %q", ws.Str("name"), ws.Str("description"))
	}
	folders := ws.List("children")
	if len(folders) != 2 {
		t.Fatalf("pastas: %d (o binding HTTP deveria ficar de fora)", len(folders))
	}
	if len(r.Warnings) != 1 || !strings.Contains(r.Warnings[0], "CalculadoraHttpGet") {
		t.Fatalf("avisos: %v", r.Warnings)
	}
	f11, f12 := folders[0].(*doc.Doc), folders[1].(*doc.Doc)
	if f11.Str("name") != "CalculadoraSoap" || f12.Str("name") != "CalculadoraSoap12" {
		t.Fatalf("pastas: %s, %s", f11.Str("name"), f12.Str("name"))
	}
	reqs := f11.List("children")
	if len(reqs) != 2 {
		t.Fatalf("requests: %d", len(reqs))
	}
	somar := reqs[0].(*doc.Doc)
	if somar.Str("name") != "Somar" || somar.Str("method") != "POST" || somar.Str("url") != "http://127.0.0.1:4777/calc" || somar.Str("description") != "Soma dois inteiros" {
		t.Fatalf("Somar: %s %s %s %q", somar.Str("name"), somar.Str("method"), somar.Str("url"), somar.Str("description"))
	}
	h := map[string]string{}
	for _, x := range somar.List("headers") {
		d := x.(*doc.Doc)
		h[d.Str("name")] = d.Str("value")
	}
	if h["SOAPAction"] != `"http://exemplo.zeno/calc/Somar"` || h["Content-Type"] != "text/xml; charset=utf-8" {
		t.Fatalf("headers 1.1: %v", h)
	}
	body := somar.Map("body")
	want := `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tns="http://exemplo.zeno/calc">
   <soapenv:Header/>
   <soapenv:Body>
      <tns:Somar>
         <tns:a>0</tns:a>
         <tns:b>0</tns:b>
      </tns:Somar>
   </soapenv:Body>
</soapenv:Envelope>
`
	if body.Str("mime") != "text/xml" || body.Str("text") != want {
		t.Fatalf("body %s:\n%s", body.Str("mime"), body.Str("text"))
	}
	// opcional marcado e enum com o primeiro valor
	div := reqs[1].(*doc.Doc).Map("body").Str("text")
	if !strings.Contains(div, "<!--Optional:-->\n         <tns:modo>inteira</tns:modo>") {
		t.Fatalf("Dividir:\n%s", div)
	}
	// SOAP 1.2: envelope novo e action no Content-Type, sem SOAPAction
	s12 := f12.List("children")[0].(*doc.Doc)
	hs := s12.List("headers")
	if len(hs) != 1 || hs[0].(*doc.Doc).Str("value") != `application/soap+xml; charset=utf-8; action="http://exemplo.zeno/calc/Somar"` {
		t.Fatalf("headers 1.2: %v", hs)
	}
	if b := s12.Map("body"); b.Str("mime") != "application/soap+xml" || !strings.HasPrefix(b.Str("text"), `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"`) {
		t.Fatalf("body 1.2: %s\n%s", b.Str("mime"), b.Str("text"))
	}
}

func TestWSDLRPC(t *testing.T) {
	const src = `<definitions xmlns="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:tns="urn:eco" targetNamespace="urn:eco" name="Eco">
  <message name="EcoIn"><part name="texto" type="xsd:string"/><part name="vezes" type="xsd:int"/></message>
  <portType name="EcoPT"><operation name="Ecoar"><input message="tns:EcoIn"/></operation></portType>
  <binding name="EcoB" type="tns:EcoPT"><soap:binding style="rpc" transport="http://schemas.xmlsoap.org/soap/http"/>
    <operation name="Ecoar"><soap:operation soapAction=""/><input><soap:body use="encoded" namespace="urn:eco:rpc"/></input></operation></binding>
  <service name="EcoService"><port name="EcoPort" binding="tns:EcoB"><soap:address location="http://x/eco"/></port></service>
</definitions>`
	r, err := ConvertWSDL(src, "")
	if err != nil {
		t.Fatal(err)
	}
	req := r.Workspaces[0].List("children")[0].(*doc.Doc).List("children")[0].(*doc.Doc)
	text := req.Map("body").Str("text")
	for _, s := range []string{`xmlns:ns1="urn:eco:rpc"`, "<ns1:Ecoar>", "<texto>?</texto>", "<vezes>0</vezes>", "</ns1:Ecoar>"} {
		if !strings.Contains(text, s) {
			t.Fatalf("falta %s em:\n%s", s, text)
		}
	}
}

func TestWSDL20(t *testing.T) {
	_, err := ConvertWSDL(`<description xmlns="http://www.w3.org/ns/wsdl"/>`, "")
	if err == nil || !strings.Contains(err.Error(), "2.0") {
		t.Fatal(err)
	}
}
