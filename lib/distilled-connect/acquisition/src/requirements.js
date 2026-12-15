import { readFileSync } from 'node:fs';
const defaultRegistry = JSON.parse(readFileSync(new URL('../registry/partner-requirements.json', import.meta.url), 'utf8'));
const clone = x => structuredClone(x);
export const registryVersion = defaultRegistry.version;
export const allowedTypes = new Set(['bank_statement','government_id','voided_check','business_tax_return','profit_and_loss','balance_sheet','processor_statements','partner_bank_link']);
export function dateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Invalid ISO date');
  const d = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(+d) || d.toISOString().slice(0,10) !== value) throw new Error('Invalid calendar date');
  return d;
}
export const dayDiff = (a,b) => (+dateOnly(a)-+dateOnly(b))/86400000;
export const monthIndex = s => { if(typeof s!=='string'|| !/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) throw new Error('Invalid statement month'); return Number(s.slice(0,4))*12+Number(s.slice(5,7))-1; };
export const monthLabel = i => `${String(Math.floor(i/12)).padStart(4,'0')}-${String(i%12+1).padStart(2,'0')}`;
export function getProfile(productId, providerId) {
  const p=defaultRegistry.entries.find(x=>x.productId===productId && x.providerId===providerId);
  if (!p) throw new Error('Unknown canonical product/provider pair; review required');
  return clone(p);
}
export function listProfiles() { return clone(defaultRegistry.entries); }
export function assertSynthetic(context) {
  if (!context || context.environment!=='sandbox' || context.synthetic!==true || !['organizationId','applicantId','sessionId','applicationId','providerId','productId'].every(k=>typeof context[k]==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(context[k]))) throw new Error('Synthetic authorized context required');
}
export const scopeMatches = (r,c) => ['organizationId','applicantId','sessionId','applicationId','providerId','productId'].every(k=>r?.scope?.[k]===c[k]);
export function assertProfile(profile, context) {
  assertSynthetic(context);
  if(!profile || profile.providerId!==context.providerId || profile.productId!==context.productId) throw new Error('Product context mismatch');
  // Only the two explicit synthetic profiles may acquire documents. Other records are research/partner actions.
  if(profile.status!=='sandbox_ready' || profile.mode!=='document_collection' || profile.liveEnabled!==false) throw new Error('Profile is not enabled for synthetic acquisition');
}
export function conditionApplies(requirement, facts={}) {
  if(requirement.requirement==='candidate') return 'review';
  if(requirement.requirement!=='conditional') return 'yes';
  const c=requirement.condition;
  if(!c || c.field!=='requestedAmountUsd' || c.operator!=='gt' || typeof facts[c.field]!=='number' || !Number.isFinite(facts[c.field]) || facts[c.field]<0) return 'review';
  return facts[c.field]>c.value?'yes':'no';
}
// Input is internal, trusted normalized metadata, never browser-supplied proof of ownership or dates.
export function selectStatements(records, policy, asOf) {
  dateOnly(asOf);
  if(!policy || !Number.isInteger(policy.count) || policy.count<1 || policy.count>24 || !['previous_calendar_month_labels','completed_calendar_months','latest_available','closed_cycles'].includes(policy.mode) || !Number.isInteger(policy.maxLatestLagDays) || policy.maxLatestLagDays<0 || policy.maxLatestLagDays>366 || policy.singleAccount!==true || policy.requireConsecutive!==true || !['business','personal','either'].includes(policy.accountType) || !['checking','unspecified'].includes(policy.accountSubtype)) throw new Error('Unsupported statement policy');
  // Distinct hashes AND distinct provider statement refs; duplicate dates never increase count.
  const valid=records.filter(r=>r.type==='bank_statement' && r.validation?.state==='usable' && r.accountRef && (policy.accountType==='either'||r.accountType===policy.accountType) && (policy.accountSubtype==='unspecified'||r.accountSubtype===policy.accountSubtype));
  const accounts=Map.groupBy(valid,r=>r.accountRef);
  const targetMonth=monthIndex(asOf.slice(0,7))-1;
  const calendarMode=['previous_calendar_month_labels','completed_calendar_months'].includes(policy.mode);
  const results=[];
  for(const [accountRef,group] of accounts){
    const byMonth=new Map(), hashes=new Set(), refs=new Set(), seenIds=new Set();
    const eligible=group.filter(r=>{try{if(!r.period || !['provider_metadata','fixture_metadata','reviewer_confirmed'].includes(r.period.basis))return false;dateOnly(r.period.start);dateOnly(r.period.end);monthIndex(r.period.month);return r.period.month===r.period.end.slice(0,7) && r.period.start<=r.period.end && r.period.end<=asOf && (policy.mode!=='closed_cycles'||r.period.closed===true);}catch{return false;}}).sort((a,b)=>b.period.end.localeCompare(a.period.end)||a.id.localeCompare(b.id));
    for(const r of eligible){
      const idx=monthIndex(r.period.month);
      if(calendarMode && idx>targetMonth)continue;
      if(policy.mode==='completed_calendar_months'){const last=new Date(Date.UTC(Number(r.period.month.slice(0,4)),Number(r.period.month.slice(5,7)),0)).toISOString().slice(0,10);if(r.period.start!==r.period.month+'-01'||r.period.end!==last)continue;}
      if(hashes.has(r.sha256)||seenIds.has(r.id)||(r.providerStatementRef&&refs.has(r.providerStatementRef))||byMonth.has(idx))continue;
      hashes.add(r.sha256);seenIds.add(r.id);if(r.providerStatementRef)refs.add(r.providerStatementRef);byMonth.set(idx,r);
    }
    const latest=calendarMode?targetMonth:Math.max(...byMonth.keys());
    if(!Number.isFinite(latest))continue;
    const expected=Array.from({length:policy.count},(_,i)=>latest-policy.count+1+i);
    const selected=expected.map(i=>byMonth.get(i)).filter(Boolean);
    const missing=expected.filter(i=>!byMonth.has(i)).map(monthLabel);
    const latestRecord=byMonth.get(latest);
    const stale=!latestRecord||dayDiff(asOf,latestRecord.period.end)>policy.maxLatestLagDays;
    let cycleGap=false;
    for(let i=1;i<selected.length;i++){const gap=dayDiff(selected[i].period.start,selected[i-1].period.end);if(gap<=0||(policy.mode==='closed_cycles'&&gap!==1))cycleGap=true;}
    results.push({accountRef,selected,missingPeriods:missing,stale,cycleGap,complete:missing.length===0&&!stale&&!cycleGap});
  }
  results.sort((a,b)=>Number(b.complete)-Number(a.complete)||b.selected.length-a.selected.length||Number(a.stale)-Number(b.stale)||a.accountRef.localeCompare(b.accountRef));
  return results[0]||{accountRef:null,selected:[],missingPeriods:calendarMode?Array.from({length:policy.count},(_,i)=>monthLabel(targetMonth-policy.count+1+i)):[],stale:true,cycleGap:false,complete:false};
}
export function evaluate({context,documents=[],externalActions=[],facts={},asOf,statementPolicyOverride}) {
  assertSynthetic(context);dateOnly(asOf);
  const profile=getProfile(context.productId,context.providerId);
  if(documents.length>100||externalActions.length>20)throw new Error('Record count limit');
  if(profile.status==='out_of_scope')return {profile,requirements:[],state:'out_of_scope',readyForReview:false,selectedIds:[]};
  // Review-only profiles are viewable, never actionable. No collection automatically enabled.
  const scoped=documents.filter(r=>scopeMatches(r,context));
  const used=new Set(),usedHash=new Set();
  const requirements=profile.requirements.map(req=>{
    const applicable=conditionApplies(req,facts);
    const base={type:req.type,label:req.label,required:req.requirement!=='candidate',count:req.count,selectedIds:[],status:'missing',missingPeriods:[]};
    if(applicable==='no')return {...base,status:'not_applicable'};
    if(applicable==='review')return {...base,status:'needs_review'};
    if(req.kind==='external_action') {
      const proof=externalActions.find(a=>scopeMatches(a,context)&&a.type===req.type&&a.status==='confirmed'&&a.basis==='authorized_partner_confirmation');
      return {...base,status:proof?'collected':'partner_action_pending'};
    }
    if(req.kind==='statement_series') {
      // Overrides are trusted development settings only, not applicant choices. Registry remains default.
      const override=statementPolicyOverride||{};
      if(Object.keys(override).some(k=>!['mode','count','maxLatestLagDays'].includes(k)))throw new Error('Unsupported statement policy override');
      const policy={...req.statementPolicy,...override};
      if(policy.count<req.statementPolicy.countRange[0]||policy.count>req.statementPolicy.countRange[1])throw new Error('Statement count outside registry range');
      const result=selectStatements(scoped.filter(r=>!used.has(r.id)&&!usedHash.has(r.sha256)),policy,asOf);
      for(const r of result.selected){used.add(r.id);usedHash.add(r.sha256);}
      return {...base,count:policy.count,periodMode:policy.mode,policyOverride:Object.keys(override).length>0,status:result.complete?'collected':result.selected.length?'partial':scoped.some(r=>r.type===req.type&&r.validation?.state==='needs_review')?'needs_review':'missing',selectedIds:result.selected.map(r=>r.id),missingPeriods:result.missingPeriods,stale:result.stale,cycleGap:result.cycleGap};
    }
    const matching=scoped.filter(r=>r.type===req.type&&r.validation?.state==='usable'&&!used.has(r.id)&&!usedHash.has(r.sha256));
    const selected=[];
    for(const r of matching){if(usedHash.has(r.sha256)||used.has(r.id))continue;used.add(r.id);usedHash.add(r.sha256);selected.push(r.id);if(selected.length===req.count)break;}
    return {...base,status:selected.length===req.count?'collected':scoped.some(r=>r.type===req.type)?'needs_review':'missing',selectedIds:selected};
  });
  const complete=requirements.length>0&&requirements.filter(r=>r.required).every(r=>['collected','not_applicable'].includes(r.status));
  const readyForReview=profile.status==='sandbox_ready'&&complete;
  return {profile,requirements,state:profile.status==='review_required'?'profile_review_required':profile.mode==='partner_bank_link'?(complete?'partner_action_confirmed':'partner_action_pending'):readyForReview?'documents_ready_for_broker_review':'documents_incomplete',readyForReview,selectedIds:[...used]};
}
export function brokerflowProjection(result){
  // Only map existing known checklist types; no automatic RPC/task write. An export is not lender acceptance.
  const mapped={government_id:'owner_id',voided_check:'voided_check',profit_and_loss:'profit_and_loss',balance_sheet:'balance_sheet'};
  const entries=result.profile.status!=='sandbox_ready'?[]:result.requirements.flatMap(r=>{
    const type=r.type==='bank_statement'&&[3,6].includes(r.count)?`business_bank_statements_${r.count}_months`:mapped[r.type];
    if(!type||r.status==='not_applicable'||r.status==='needs_review')return [];
    return [{document_type:type,status:r.status==='collected'?'submitted':'missing'}];
  });
  return {profile_id:result.profile.id,profile_version:registryVersion,document_state:result.state,preliminary:true,submitted_documents:entries,requires_human_review:true};
}
