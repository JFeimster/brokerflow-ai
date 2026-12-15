// Phase 02C: opt-in server-side acquisition over the existing Sandbox provider and vault.
// Never instantiate from raw request fields. No public HTTP handlers are added.
import { assertSynthetic, assertProfile, scopeMatches, getProfile, evaluate, brokerflowProjection, makeDocumentKit, verifyStoredBytes, exportPackage, monthIndex, monthLabel, matchesDigest, basicPdfCheck } from './acquisition/src/index.js';
const ref = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const providerMonth = statement => Number.isInteger(statement?.year) && statement.year >= 1900 && statement.year <= 9999 && Number.isInteger(statement.month) && statement.month >= 1 && statement.month <= 12 ? `${statement.year}-${String(statement.month).padStart(2,'0')}` : null;
const fields = ['organizationId','applicantId','sessionId','applicationId','providerId','productId'];
function fromSession(s) {
  return Object.freeze({ organizationId:s?.organizationId, applicantId:s?.applicantId, sessionId:s?.id, applicationId:s?.applicationId, providerId:s?.providerId, productId:s?.productId, environment:s?.environment, synthetic:s?.synthetic });
}
export function createAcquisitionService({ provider, vault, access, authorizeDocument, inspectPdf, resolveStatementMetadata, resolveReview, providerSource, now = () => new Date() }) {
  if (typeof access !== 'function' || typeof authorizeDocument !== 'function' || typeof inspectPdf !== 'function' || !['plaid_sandbox','fixture_provider'].includes(providerSource) || !['saveDocument','getDocument','listDocuments','replaceDocumentRecord','getConnection'].every(k => typeof vault?.[k] === 'function')) throw new Error('Explicit trusted document adapters required');
  const date = () => now().toISOString().slice(0,10);
  function contextFor(actor,session) {
    const context=fromSession(session);assertSynthetic(context);
    const authorize=async(candidate,action,resource)=>{
      if (process.env.NODE_ENV==='production'||process.env.VERCEL_ENV==='production') throw new Error('Sandbox acquisition disabled');
      const current=fromSession(session);
      if(!fields.every(k=>candidate[k]===context[k]&&current[k]===context[k]))throw new Error('Document context mismatch');
      await access(actor,session,action);
      if(session.revoked||await authorizeDocument(actor,session,context,action,resource)!==true)return false;
      await access(actor,session,action);
      return !session.revoked&&fields.every(k=>fromSession(session)[k]===context[k]);
    };
    return {context,kit:makeDocumentKit({authorize,inspectPdf})};
  }
  const activeProfile = context => {const p=getProfile(context.productId,context.providerId);assertProfile(p,context);return p;};
  async function load(kit,context,id,action='document:download'){
    if(!ref(id))throw new Error('Invalid document reference');
    await kit.requireAccess(context,action,id);
    const item=await vault.getDocument(context,id);
    if(!item||!scopeMatches(item.record,context))throw new Error('Document unavailable');
    verifyStoredBytes(item.record,context,item.bytes);
    return item;
  }
  const locks=new Set();
  async function exclusive(context,fn){
    // Serializes mutation/retrieval for a session in the ephemeral local process.
    const key=context.sessionId;
    if(locks.has(key))throw new Error('Document operation already in progress');
    locks.add(key);try{return await fn();}finally{locks.delete(key);}
  }
  async function persist(kit,context,record,bytes){
    await kit.requireAccess(context,'document:prepare');
    const existing=vault.listDocuments(context);
    const duplicate=existing.find(r=>r.sha256===record.sha256);
    if(duplicate){
      if(duplicate.type!==record.type||duplicate.accountRef!==record.accountRef||duplicate.providerStatementRef!==record.providerStatementRef)throw new Error('Duplicate content conflicts with existing document');
      await kit.requireAccess(context,'document:download',duplicate.id);return duplicate;
    }
    if(existing.length>=100)throw new Error('Document count limit');
    await vault.saveDocument(record,bytes);
    await kit.requireAccess(context,'document:download',record.id);
    return record;
  }
  return {
    // The registry, not a browser-selected count, defines the requested statement series.
    async retrieveStatements(actor,session,{connectionRef,accountRef}){
      const {context,kit}=contextFor(actor,session);await kit.requireAccess(context,'account:read',accountRef);
      const profile=activeProfile(context),policy=profile.requirements.find(r=>r.kind==='statement_series')?.statementPolicy;
      if(!policy||policy.mode!=='previous_calendar_month_labels'||!ref(connectionRef)||!ref(accountRef))throw new Error('Unsupported acquisition policy or reference');
      return exclusive(context,async()=>{
        const connection=await vault.getConnection({organizationId:context.organizationId,sessionId:context.sessionId,connectionRef});
        if(!connection||connection.organizationId!==context.organizationId||connection.sessionId!==context.sessionId||!connection.accessToken)throw new Error('Connection unavailable');
        await kit.requireAccess(context,'account:read',accountRef);
        const accounts=await provider.listStatements(connection.accessToken);
        if(!Array.isArray(accounts)||accounts.length>100)throw new Error('Account list unavailable');
        const matching=accounts.filter(a=>a?.account_id===accountRef);
        if(matching.length!==1)throw new Error('Account unavailable or ambiguous');
        const account=matching[0];
        if(!Array.isArray(account.statements)||account.statements.length>300)throw new Error('Statement list unavailable');
        const last=monthIndex(date().slice(0,7))-1;
        const months=Array.from({length:policy.count},(_,i)=>monthLabel(last-policy.count+1+i));
        const candidates=new Map();
        for(const month of months){
          const possible=account.statements.filter(s=>providerMonth(s)===month&&ref(s.statement_id));
          // Ambiguous same-month provider results are not silently picked.
          if(new Set(possible.map(s=>s.statement_id)).size>1)throw new Error('Ambiguous statement month; review required');
          if(possible.length)candidates.set(month,possible[0]);
        }
        if(new Set([...candidates.values()].map(s=>s.statement_id)).size!==candidates.size)throw new Error('Duplicate provider statement references');
        const records=[];
        for(const [month,statement] of candidates){
          await kit.requireAccess(context,'account:read',accountRef);
          const existing=vault.listDocuments(context).find(r=>r.accountRef===accountRef&&r.providerStatementRef===statement.statement_id);
          if(existing){if(existing.reportedMonth!==month)throw new Error('Statement reference period conflict');await kit.requireAccess(context,'document:download',existing.id);records.push(existing);continue;}
          const pdf=await provider.downloadStatement(connection.accessToken,statement.statement_id);
          // Hash and byte validation precedes any trusted metadata resolver.
          const expected=typeof pdf.hash==='string'?pdf.hash.toLowerCase():'';
          if(!matchesDigest(basicPdfCheck(pdf.bytes).sha256,expected))throw new Error('Provider checksum mismatch');
          await kit.requireAccess(context,'account:read',accountRef);
          const evidence=resolveStatementMetadata?await resolveStatementMetadata({context,account,statement,bytes:Buffer.from(pdf.bytes)}):{};
          const metadata={accountRef,providerStatementRef:statement.statement_id,reportedMonth:month,expectedSha256:expected,accountType:evidence?.accountType,accountSubtype:evidence?.accountSubtype,period:evidence?.period,periodBasis:evidence?.periodBasis,reviewEvidence:evidence?.periodBasis==='reviewer_confirmed'&&evidence?.reviewAccepted===true?'trusted_synthetic_reviewer':undefined};
          const record=await kit.prepareDocument({context,type:'bank_statement',source:providerSource,bytes:pdf.bytes,metadata});
          records.push(await persist(kit,context,record,pdf.bytes));
        }
        await kit.requireAccess(context,'checklist:read');
        return {records,missingReportedMonths:months.filter(m=>!candidates.has(m)),checklist:evaluate({context,documents:vault.listDocuments(context),asOf:date()})};
      });
    },
    async prepareManual(actor,session,{type,bytes}){
      const {context,kit}=contextFor(actor,session);await kit.requireAccess(context,'document:prepare');activeProfile(context);
      return exclusive(context,async()=>{
        // Input is already obtained through a trusted synthetic-only source. No reviewer claims are accepted here.
        const copy=Buffer.isBuffer(bytes)?Buffer.from(bytes):bytes;
        const record=await kit.prepareDocument({context,type,source:'manual_synthetic',bytes:copy});
        return persist(kit,context,record,copy);
      });
    },
    async reviewDocument(actor,session,id){
      const {context,kit}=contextFor(actor,session);await kit.requireAccess(context,'document:review',id);activeProfile(context);
      if(typeof resolveReview!=='function')throw new Error('Trusted reviewer adapter unavailable');
      return exclusive(context,async()=>{
        const {record,bytes}=await load(kit,context,id,'document:review');
        const evidence=await resolveReview({context,record:structuredClone(record),bytes:Buffer.from(bytes)});
        if(evidence?.accepted!==true)throw new Error('Document remains under review');
        const metadata={reviewEvidence:'trusted_synthetic_reviewer',accountRef:record.source==='manual_synthetic'?evidence.accountRef:record.accountRef,accountType:evidence.accountType,accountSubtype:evidence.accountSubtype,period:evidence.period,periodBasis:'reviewer_confirmed',providerStatementRef:record.providerStatementRef,reportedMonth:record.reportedMonth,expectedSha256:record.sha256};
        const replacement=await kit.prepareDocument({context,type:record.type,source:record.source,bytes,metadata});
        if(replacement.validation.state!=='usable')throw new Error('Document evidence remains incomplete');
        const next={...replacement,id:record.id,createdAt:record.createdAt,reportedMonth:record.reportedMonth};
        await kit.requireAccess(context,'document:review',id);
        vault.replaceDocumentRecord(context,record,next);return next;
      });
    },
    async checklist(actor,session){
      const {context,kit}=contextFor(actor,session);await kit.requireAccess(context,'checklist:read');
      const result=evaluate({context,documents:vault.listDocuments(context),asOf:date()});return {result,brokerflow:brokerflowProjection(result)};
    },
    async download(actor,session,id){
      const {context,kit}=contextFor(actor,session);activeProfile(context);
      const result=await load(kit,context,id);await kit.requireAccess(context,'document:download',id);return result;
    },
    async export(actor,session,{allowPartial=false}={}){
      const {context,kit}=contextFor(actor,session);await kit.requireAccess(context,'export:prepare');activeProfile(context);
      return exclusive(context,async()=>{
        const result=await exportPackage({kit,context,documents:vault.listDocuments(context),asOf:date(),allowPartial,readDocument:async(_c,id)=>(await load(kit,context,id)).bytes});
        await kit.requireAccess(context,'export:prepare');return result;
      });
    },
  };
}
