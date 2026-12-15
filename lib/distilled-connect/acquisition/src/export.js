import { evaluate, assertProfile, scopeMatches, registryVersion } from './requirements.js';
import { verifyStoredBytes } from './documents.js';
const MAX_ZIP=40*1024*1024;
const crcTable=Uint32Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=(n&1)?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function crc32(buf){let c=0xffffffff;for(const b of buf)c=crcTable[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
// Small bounded ZIP32 store-only writer for the standalone demo; integration may replace with existing yazl.
export function zipStored(entries){
  if(!Array.isArray(entries)||entries.length<1||entries.length>100)throw new Error('ZIP entry limit');
  const names=new Set();let offset=0;const chunks=[],central=[];
  for(const {name,bytes} of entries){
    if(typeof name!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/.test(name)||name.includes('..')||names.has(name)||!Buffer.isBuffer(bytes))throw new Error('Unsafe or duplicate ZIP entry');
    names.add(name);const n=Buffer.from(name),crc=crc32(bytes);const l=Buffer.alloc(30);l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(33,12);l.writeUInt32LE(crc,14);l.writeUInt32LE(bytes.length,18);l.writeUInt32LE(bytes.length,22);l.writeUInt16LE(n.length,26);
    const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(33,14);c.writeUInt32LE(crc,16);c.writeUInt32LE(bytes.length,20);c.writeUInt32LE(bytes.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);
    offset+=l.length+n.length+bytes.length;if(offset>MAX_ZIP)throw new Error('ZIP byte limit');chunks.push(l,n,bytes);central.push(c,n);
  }
  const dir=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);if(offset+dir.length+end.length>MAX_ZIP)throw new Error('ZIP byte limit');return Buffer.concat([...chunks,dir,end]);
}
export async function exportPackage({kit,context,documents,readDocument,asOf,allowPartial=false,statementPolicyOverride}){
  if(typeof readDocument!=='function')throw new Error('Authorized storage adapter required');
  await kit.requireAccess(context,'export:prepare');
  const result=evaluate({context,documents,asOf,statementPolicyOverride});assertProfile(result.profile,context);
  if(!result.readyForReview && allowPartial!==true)throw new Error('Incomplete package requires explicit partial-export authorization');
  if(!result.readyForReview)await kit.requireAccess(context,'export:partial');
  if(!result.selectedIds.length)throw new Error('No eligible documents');
  const files=[],manifestDocs=[];let totalBytes=0;
  for(const id of result.selectedIds){
    const record=documents.find(r=>r.id===id&&scopeMatches(r,context));if(!record)throw new Error('Missing selected document');
    await kit.requireAccess(context,'document:download',id);
    if(!Number.isInteger(record.size)||record.size<20||record.size>10*1024*1024||totalBytes+record.size>MAX_ZIP)throw new Error('Export byte limit');
    totalBytes+=record.size;
    const raw=await readDocument(context,id);if(!Buffer.isBuffer(raw))throw new Error('Storage adapter must return bytes');const bytes=Buffer.from(raw);verifyStoredBytes(record,context,bytes);
    const name=record.type==='bank_statement'?`${record.period.month}_Bank_Statement.pdf`:`${record.type}_${manifestDocs.length+1}.pdf`;
    files.push({name,bytes});manifestDocs.push({file:name,type:record.type,source:record.source,sha256:record.sha256,size:record.size,period:record.period?{start:record.period.start,end:record.period.end,month:record.period.month,basis:record.period.basis}:null,validation:{pdfParsed:record.validation.pdfParsed,pdfRendered:record.validation.pdfRendered,providerChecksumVerified:record.validation.providerChecksumVerified,fixtureChecksumVerified:record.validation.fixtureChecksumVerified,authenticityEstablished:false,malwareScreened:false}});
  }
  const manifest={schemaVersion:'0.1.0',registryVersion,providerId:result.profile.providerId,productId:result.profile.productId,environment:'sandbox',synthetic:true,asOf,state:result.state,documents:manifestDocs,requirements:result.requirements.map(({type,count,status,missingPeriods,periodMode,policyOverride})=>({type,count,status,missingPeriods,...(periodMode?{periodMode,policyOverride}: {})})),partnerSubmission:'not_sent',humanReviewRequired:true};
  files.push({name:'Document_Manifest.json',bytes:Buffer.from(JSON.stringify(manifest,null,2)+'\n')});
  files.push({name:'Completion_Checklist.txt',bytes:Buffer.from('SYNTHETIC SANDBOX ONLY — NOT FOR LENDER SUBMISSION\n'+result.requirements.map(r=>`${r.label}: ${r.status}${r.missingPeriods.length?' ('+r.missingPeriods.join(', ')+')':''}`).join('\n')+'\nBroker review required. No lending decision or partner submission.\n')});
  return {filename:`${result.profile.productId}_Sandbox_Documents.zip`,manifest,bytes:zipStored(files)};
}
