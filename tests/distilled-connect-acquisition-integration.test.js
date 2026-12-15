import test from 'node:test';
import assert from 'node:assert/strict';
import {createConnectivityService} from '../lib/distilled-connect/service.js';
import {createLocalVault} from '../lib/distilled-connect/local-vault.js';
import {sha256} from '../lib/distilled-connect/acquisition/src/index.js';
import {fixturePdf,statementMetadata,inspectSyntheticPdf} from './fixtures/distilled-connect-synthetic.js';
import {spawnSync} from 'node:child_process';
const popplerAvailable=['pdfinfo','pdftoppm'].every(cmd=>spawnSync(cmd,['-v'],{timeout:3000}).status===0);
const fixedDate=()=>new Date('2026-12-15T12:00:00Z');
const sessionFor=(overrides={})=>({id:'synthetic-session',organizationId:'synthetic-org',applicantId:'synthetic-applicant',applicationId:'synthetic-application',providerId:'bank-breezy',productId:'dac-corerate',environment:'sandbox',synthetic:true,status:'active',expiresAt:'2099-01-01T00:00:00Z',consent:{status:'granted',version:'test-v1',purpose:'application_completion',scope:'statements'},...overrides});
const parsed=async()=>({parsed:true,rendered:true,encrypted:false,pageCount:1});
const scopeFor=s=>({organizationId:s.organizationId,applicantId:s.applicantId,applicationId:s.applicationId,providerId:s.providerId,productId:s.productId,sessionId:s.id});
const dates=month=>statementMetadata(month,'0'.repeat(64)).period;
async function fixture(t,opts={}){
  const vault=await createLocalVault();t.after(()=>vault.close());
  const session=sessionFor(), actor='trusted-actor';let downloads=0,lists=0;
  const statements=[8,9,10,11,12].map(month=>({year:2026,month,statement_id:`fixture-2026-${String(month).padStart(2,'0')}`}));
  const provider={createLinkToken:async()=> 'link-sandbox-fixture',exchange:async()=>({accessToken:'synthetic-access-token',itemId:'synthetic-item'}),listStatements:async()=>{lists++;return [{account_id:'synthetic-checking',statements}];},downloadStatement:async(_token,id)=>{downloads++;const bytes=fixturePdf('Synthetic '+id);return {bytes,hash:sha256(bytes)};}};
  const bound=scopeFor(session);
  // This test authorizer represents trusted local host/session ownership, not real borrower identity.
  const service=createConnectivityService({provider,vault,authorize:async(a,s)=>a===actor&&s===session&&!session.revoked,documentAcquisition:{providerSource:'fixture_provider',now:fixedDate,inspectPdf:opts.inspectPdf||parsed,authorizeDocument:async(a,s,c,action,resource)=>Object.entries(bound).every(([k,v])=>c[k]===v)&&(!opts.deny||!opts.deny(action,resource))&&(action!=='account:read'||resource==='synthetic-checking'),resolveStatementMetadata:opts.resolveStatementMetadata,resolveReview:opts.resolveReview}});
  const connectionRef=await service.exchange(actor,session,'public-sandbox-fixture');
  const acq=service.acquisition;
  return {vault,provider,service,session,actor,acq,connectionRef,statements,downloads:()=>downloads,lists:()=>lists,retrieve:()=>acq.retrieveStatements(actor,session,{connectionRef,accountRef:'synthetic-checking'})};
}
const reviewEvidence=({record})=>record.type==='bank_statement'?{accepted:true,accountRef:'synthetic-checking',accountType:'business',accountSubtype:'checking',period:dates(record.reportedMonth)}:{accepted:true};
const resolved=({statement})=>({accountType:'business',accountSubtype:'checking',period:dates(`${statement.year}-${String(statement.month).padStart(2,'0')}`)});
test('existing Phase 01 service is unchanged unless explicitly opted in',async t=>{
  const f=await fixture(t),legacy=createConnectivityService({provider:f.provider,vault:f.vault,authorize:async()=>true});
  assert.equal(legacy.acquisition,undefined);
  assert.equal(await legacy.createLink(f.actor,f.session,{startDate:'2026-09-01',endDate:'2026-11-30'}),'link-sandbox-fixture');
  const refs=await legacy.retrieveStatements(f.actor,f.session,f.connectionRef,{accountRef:'synthetic-checking',monthlyStatements:3});
  assert.equal(refs.length,3);assert.equal((await f.vault.getStatement(f.session.id,refs[0])).metadata.month,12);
});
test('real provider-shaped month labels are preserved without fabricating period dates or ownership',async t=>{
  const f=await fixture(t);const r=await f.retrieve();
  assert.deepEqual(r.records.map(x=>x.reportedMonth),['2026-09','2026-10','2026-11']);
  assert.ok(r.records.every(x=>x.period===null&&x.accountType===null&&x.validation.state==='needs_review'));
  assert.equal(r.checklist.requirements[0].status,'needs_review');assert.equal(r.checklist.readyForReview,false);
  assert.equal(f.downloads(),3);await f.retrieve();assert.equal(f.downloads(),3);
  const file=await f.acq.download(f.actor,f.session,r.records[0].id);assert.equal(sha256(file.bytes),r.records[0].sha256);
  await assert.rejects(f.acq.export(f.actor,f.session),/Incomplete package/);
  assert.ok(r.records.every(x=>x.validation.providerChecksumVerified===false&&x.validation.fixtureChecksumVerified===true));
});
test('trusted reviewer resolves statement evidence and ancillary files without replacing original bytes',async t=>{
  const f=await fixture(t,{resolveReview:reviewEvidence});const r=await f.retrieve();
  for(const record of r.records){const reviewed=await f.acq.reviewDocument(f.actor,f.session,record.id);assert.equal(reviewed.id,record.id);assert.equal(reviewed.sha256,record.sha256);assert.equal(reviewed.validation.state,'usable');assert.equal(reviewed.period.month,record.reportedMonth);}
  for(const type of ['government_id','voided_check']){
    const manual=await f.acq.prepareManual(f.actor,f.session,{type,bytes:fixturePdf(type.replaceAll('_',' ')),reviewEvidence:'untrusted-claim'});
    assert.equal(manual.validation.state,'needs_review');const reviewed=await f.acq.reviewDocument(f.actor,f.session,manual.id);assert.equal(reviewed.validation.state,'usable');
  }
  const status=await f.acq.checklist(f.actor,f.session);assert.equal(status.result.readyForReview,true);assert.equal(status.brokerflow.requires_human_review,true);
  const zipped=await f.acq.export(f.actor,f.session);assert.equal(zipped.manifest.documents.length,5);assert.equal(zipped.manifest.partnerSubmission,'not_sent');assert.equal(zipped.bytes.readUInt32LE(0),0x04034b50);
  assert.ok(zipped.manifest.documents.every(d=>!d.validation.authenticityEstablished&&!d.validation.malwareScreened));
});
test('registry chooses three prior month labels and reports absent month instead of pulling older ones',async t=>{
  const f=await fixture(t,{resolveStatementMetadata:resolved});f.statements.splice(f.statements.findIndex(s=>s.month===10),1);
  const r=await f.retrieve();assert.deepEqual(r.missingReportedMonths,['2026-10']);assert.equal(f.downloads(),2);assert.equal(r.checklist.requirements[0].status,'partial');
  const partial=await f.acq.export(f.actor,f.session,{allowPartial:true});assert.equal(partial.manifest.documents.length,2);
});
test('different references for same month fail before any downloads',async t=>{
  const f=await fixture(t);f.statements.push({year:2026,month:9,statement_id:'another-September'});
  await assert.rejects(f.retrieve(),/Ambiguous/);assert.equal(f.downloads(),0);
});
test('checksum failure does not store document or call metadata resolver',async t=>{
  let resolvedCalls=0;const f=await fixture(t,{resolveStatementMetadata:()=>{resolvedCalls++;return {};}});
  f.provider.downloadStatement=async()=>({bytes:fixturePdf('Checksum failure'),hash:'0'.repeat(64)});
  await assert.rejects(f.retrieve(),/checksum/);assert.equal(resolvedCalls,0);assert.deepEqual(f.vault.listDocuments(scopeFor(f.session)),[]);
});
test('duplicate bytes across distinct statement IDs fail rather than inflate counts',async t=>{
  const f=await fixture(t);const bytes=fixturePdf('Same synthetic bytes');f.provider.downloadStatement=async()=>({bytes,hash:sha256(bytes)});
  await assert.rejects(f.retrieve(),/Duplicate content/);assert.equal(f.vault.listDocuments(scopeFor(f.session)).length,1);
});
test('denies unknown actor, wrong tenant, unconsented session and unapproved account before provider use',async t=>{
  const f=await fixture(t);const request={connectionRef:f.connectionRef,accountRef:'synthetic-checking'};
  await assert.rejects(f.acq.retrieveStatements('other-actor',f.session,request));
  await assert.rejects(f.acq.retrieveStatements(f.actor,{...f.session,organizationId:'other-org'},request));
  await assert.rejects(f.acq.retrieveStatements(f.actor,f.session,{...request,accountRef:'other-account'}));
  f.session.consent.status='revoked';await assert.rejects(f.retrieve());assert.equal(f.lists(),0);assert.equal(f.downloads(),0);
});
test('provider-only Giggle and review-only profiles cannot acquire documents',async t=>{
  const f=await fixture(t);for(const productId of ['dac-giggle','dac-loc','dac-canada']){f.session.productId=productId;await assert.rejects(f.retrieve());}assert.equal(f.downloads(),0);
});
test('vault enforces all scope dimensions, rejects org mismatch, and clones metadata',async t=>{
  const f=await fixture(t);const r=await f.retrieve(),id=r.records[0].id,scope=scopeFor(f.session);
  for(const key of Object.keys(scope)){const foreign={...scope,[key]:'different'};assert.equal(await f.vault.getDocument(foreign,id),null);assert.deepEqual(f.vault.listDocuments(foreign),[]);}
  assert.equal(await f.vault.getConnection({organizationId:'other-org',sessionId:f.session.id,connectionRef:f.connectionRef}),null);
  const record=f.vault.listDocuments(scope)[0];record.scope.applicantId='tampered';assert.ok(await f.vault.getDocument(scope,id));
});
test('review and partial export have explicit distinct authorization',async t=>{
  const f=await fixture(t,{resolveStatementMetadata:resolved,resolveReview:reviewEvidence,deny:action=>['document:review','export:partial'].includes(action)});
  const r=await f.retrieve();await assert.rejects(f.acq.reviewDocument(f.actor,f.session,r.records[0].id),/Access denied/);await assert.rejects(f.acq.export(f.actor,f.session,{allowPartial:true}),/Access denied/);
});
test('revoked vault sessions cannot read or resurrect document bytes',async t=>{
  const f=await fixture(t);const r=await f.retrieve(),item=await f.acq.download(f.actor,f.session,r.records[0].id);
  await f.vault.clearSession(f.session.id);f.session.revoked=true;
  assert.equal(await f.vault.getDocument(scopeFor(f.session),item.record.id),null);await assert.rejects(f.vault.saveDocument(item.record,item.bytes),/denied/);await assert.rejects(f.acq.download(f.actor,f.session,item.record.id));
});
test('revocation while a download is pending prevents storing new records',async t=>{
  const f=await fixture(t);f.provider.downloadStatement=async()=>{const bytes=fixturePdf('Revoked');f.session.revoked=true;await f.vault.clearSession(f.session.id);return {bytes,hash:sha256(bytes)};};
  await assert.rejects(f.retrieve());assert.deepEqual(f.vault.listDocuments(scopeFor(f.session)),[]);
});
test('no trusted review adapter means pending manual files cannot become usable',async t=>{
  const f=await fixture(t);const r=await f.acq.prepareManual(f.actor,f.session,{type:'government_id',bytes:fixturePdf('Unreviewed ID')});
  assert.equal(r.validation.state,'needs_review');await assert.rejects(f.acq.reviewDocument(f.actor,f.session,r.id),/reviewer adapter/);
});
test('integrated provider fixture path parses and renders generated PDF and exports verified original bytes',{skip:!popplerAvailable},async t=>{
  const f=await fixture(t,{inspectPdf:inspectSyntheticPdf,resolveStatementMetadata:resolved});const r=await f.retrieve();
  assert.equal(r.checklist.requirements[0].status,'collected');const original=await f.acq.download(f.actor,f.session,r.records[0].id);assert.equal(sha256(original.bytes),r.records[0].sha256);const p=await f.acq.export(f.actor,f.session,{allowPartial:true});assert.equal(p.manifest.documents.length,3);
});
