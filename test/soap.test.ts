import { describe, expect, it } from 'vitest'
import { soapAction, soapFault, soapHeaders, soapVersion } from '../src/shared/soap'

const kv = (name: string, value: string) => ({ name, value, enabled: true })

describe('soap', () => {
  it('versão pelo mime', () => {
    expect(soapVersion('text/xml')).toBe('1.1')
    expect(soapVersion('application/soap+xml; charset=utf-8')).toBe('1.2')
    expect(soapVersion('application/xml')).toBeNull()
  })

  it('action nos headers das duas versões', () => {
    const h11 = soapHeaders([kv('Accept', '*/*')], '1.1', 'urn:Somar')
    expect(h11).toEqual([kv('Accept', '*/*'), kv('Content-Type', 'text/xml; charset=utf-8'), kv('SOAPAction', '"urn:Somar"')])
    expect(soapAction(h11, '1.1')).toBe('urn:Somar')
    // troca pra 1.2: action vai pro Content-Type, SOAPAction sai
    const h12 = soapHeaders(h11, '1.2', soapAction(h11, '1.1'))
    expect(h12).toEqual([kv('Accept', '*/*'), kv('Content-Type', 'application/soap+xml; charset=utf-8; action="urn:Somar"')])
    expect(soapAction(h12, '1.2')).toBe('urn:Somar')
    expect(soapAction([kv('content-type', 'application/soap+xml;action=urn:x;charset=utf-8')], '1.2')).toBe('urn:x')
  })

  it('Fault 1.1 e 1.2', () => {
    const f11 = `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><faultcode>s:Client</faultcode><faultstring>divisão por zero</faultstring><detail><e>b = 0</e></detail></s:Fault></s:Body></s:Envelope>`
    expect(soapFault(f11)).toEqual({ code: 's:Client', reason: 'divisão por zero', detail: 'b = 0' })
    const f12 = `<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope"><env:Body><env:Fault><env:Code><env:Value>env:Sender</env:Value></env:Code><env:Reason><env:Text xml:lang="pt">não &amp; sim</env:Text></env:Reason></env:Fault></env:Body></env:Envelope>`
    expect(soapFault(f12)).toEqual({ code: 'env:Sender', reason: 'não & sim', detail: '' })
    expect(soapFault('<s:Envelope><s:Body><r>1</r></s:Body></s:Envelope>')).toBeNull()
    expect(soapFault('<Fault/>')).toBeNull()
  })
})
