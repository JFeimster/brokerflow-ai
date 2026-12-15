import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { assertSynthetic, assertProfile, getProfile, dateOnly, monthIndex, scopeMatches } from './requirements.js';
export const MAX_PDF_BYTES=10*1024*1024;
export const sha256=b=>createHash('sha256').update(b).digest('hex');
export const matchesDigest=(a,b)=>typeof a==='string'&&typeof b==='string'&&/^[a-f0-9]{64}$/.test(a)&&/^[a-f0-9]{64}$/.test(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const safeRef=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(s);
export function basicPdfCheck(bytes){
  if(!Buffer.isBuffer(bytes)||bytes.length<20||bytes.length>MAX_PDF_BYTES)throw new Error('PDF size or type rejected');
  if(!/^%PDF-\d\.\d/.test(bytes.subarray(0,16).toString('ascii'))||! /%%EOF[\x00\t\n\r\f ]*$/.test(bytes.subarray(-1024).toString('latin1')))throw new Error('PDF signature or EOF invalid');
  return {size:bytes.length,sha256:sha256(bytes)};
}
export function makeDocumentKit({authorize,inspectPdf}){
  if(typeof authorize!=='function'||typeof inspectPdf!=='function')throw new Error('Trusted authorization and PDF inspection adapters required');
  async function requireAccess(context,action,resource){assertSynthetic(context);if(await authorize(context,action,resource)!==true)throw new Error('Access denied');}
  // metadata and verification evidence must be provided by authenticated server adapters, not raw request fields.
  async function prepareDocument({context,bytes,type,source,metadata={}}){
    await requireAccess(context,'document:prepare');
    const profile=getProfile(context.productId,context.providerId);assertProfile(profile,context);
    if(!profile.requirements.some(r=>r.type===type&&r.kind!=='external_action'))throw new Error('Document type not requested');
    if(!['plaid_sandbox','fixture_provider','manual_synthetic'].includes(source))throw new Error('Unsupported synthetic source');
    const providerSource=['plaid_sandbox','fixture_provider'].includes(source);
    if(providerSource&&type!=='bank_statement')throw new Error('Provider source supports statements only');
    const checked=basicPdfCheck(bytes);
    if(providerSource&&!matchesDigest(checked.sha256,metadata.expectedSha256))throw new Error('Provider checksum mismatch or absent');
    const parsed=await inspectPdf(Buffer.from(bytes));
    if(!parsed||parsed.parsed!==true||parsed.rendered!==true||!Number.isInteger(parsed.pageCount)||parsed.pageCount<1||parsed.pageCount>200||parsed.encrypted!==false)throw new Error('PDF inspection failed');
    let period=null,accountRef=null,accountType=null,accountSubtype=null,providerStatementRef=null,reportedMonth=null;
    let trusted=providerSource||metadata.reviewEvidence==='trusted_synthetic_reviewer';
    if(type==='bank_statement'&&trusted){
      if(!safeRef(metadata.accountRef))throw new Error('Trusted account association missing');
      if(await authorize(context,'account:read',metadata.accountRef)!==true)throw new Error('Account access denied');
      accountRef=metadata.accountRef;
      accountType=['business','personal'].includes(metadata.accountType)?metadata.accountType:null;
      accountSubtype=['checking','savings','unknown'].includes(metadata.accountSubtype)?metadata.accountSubtype:null;
      if(providerSource){
        if(!safeRef(metadata.providerStatementRef))throw new Error('Provider statement reference missing');
        providerStatementRef=metadata.providerStatementRef;
        if(metadata.reportedMonth!=null){monthIndex(metadata.reportedMonth);reportedMonth=metadata.reportedMonth;}
      }
      // Plaid's year/month labels are not dates. An actual period needs explicit trusted
      // provenance, even if a server adapter supplied a candidate period object.
      const m=source==='plaid_sandbox'&&metadata.periodBasis!=='provider_metadata'&&!(metadata.periodBasis==='reviewer_confirmed'&&metadata.reviewEvidence==='trusted_synthetic_reviewer')?null:metadata.period;
      if(m){
        dateOnly(m.start);dateOnly(m.end);monthIndex(m.month);
        if(m.start>m.end||m.month!==m.end.slice(0,7)||(reportedMonth&&reportedMonth!==m.month))throw new Error('Invalid period');
        const basis=source==='fixture_provider'?'fixture_metadata':source==='plaid_sandbox'&&metadata.periodBasis==='provider_metadata'?'provider_metadata':'reviewer_confirmed';
        // Month labels alone never establish actual period dates or closure.
        period={start:m.start,end:m.end,month:m.month,closed:m.closed===true,basis};
      }
      if(!period||!accountType||!accountSubtype)trusted=false;
      if(!period&&!reportedMonth)throw new Error('Period evidence missing');
    }
    await requireAccess(context,'document:prepare');
    const scope=Object.fromEntries(['organizationId','applicantId','sessionId','applicationId','providerId','productId'].map(k=>[k,context[k]]));
    return {id:randomUUID(),scope,type,source,sha256:checked.sha256,size:checked.size,accountRef,accountType,accountSubtype,providerStatementRef,reportedMonth,period,validation:{state:trusted?'usable':'needs_review',pdfParsed:true,pdfRendered:true,pageCount:parsed.pageCount,providerChecksumVerified:source==='plaid_sandbox',fixtureChecksumVerified:source==='fixture_provider',authenticityEstablished:false,malwareScreened:false},createdAt:new Date().toISOString()};
  }
  return {prepareDocument,requireAccess};
}
export function verifyStoredBytes(record,context,bytes){
  if(!scopeMatches(record,context))throw new Error('Document scope mismatch');
  const checked=basicPdfCheck(bytes);
  if(checked.size!==record.size||!matchesDigest(checked.sha256,record.sha256))throw new Error('Stored bytes do not match manifest');
  return checked;
}
