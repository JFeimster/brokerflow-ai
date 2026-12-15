import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Generates a real, minimal, renderable one-page synthetic PDF, never a real bank statement.
export function fixturePdf(label){
  if(!/^[A-Za-z0-9 -]{1,80}$/.test(label))throw new Error('Invalid synthetic label');
  const stream=`BT /F1 18 Tf 40 720 Td (SYNTHETIC TEST DOCUMENT - NOT A BANK RECORD) Tj 0 -30 Td (${label}) Tj ET\n`;
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`];
  let out='%PDF-1.4\n';const offsets=[0];objects.forEach((o,i)=>{offsets.push(Buffer.byteLength(out));out+=`${i+1} 0 obj\n${o}\nendobj\n`;});const xref=Buffer.byteLength(out);out+=`xref\n0 ${offsets.length}\n0000000000 65535 f \n`+offsets.slice(1).map(n=>`${String(n).padStart(10,'0')} 00000 n \n`).join('')+`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;return Buffer.from(out);
}
// This adapter is strictly for generated fixtures. Never run untrusted PDFs through an unsandboxed parser.
export async function inspectSyntheticPdf(bytes){
  const folder=mkdtempSync(join(tmpdir(),'dc-fixture-'));try{
    const path=join(folder,'fixture.pdf');writeFileSync(path,bytes,{mode:0o600});
    const info=spawnSync('pdfinfo',[path],{encoding:'utf8',timeout:5000,maxBuffer:65536});
    const pages=Number(info.stdout?.match(/^Pages:\s+(\d+)/m)?.[1]);const encrypted= !/^Encrypted:\s+no/m.test(info.stdout||'');
    if(info.status!==0||!Number.isInteger(pages)||pages<1||pages>200||encrypted)return {parsed:false,rendered:false,pageCount:0,encrypted};
    const image=spawnSync('pdftoppm',['-f','1','-l','1','-r','36','-png',path,join(folder,'render')],{timeout:5000,maxBuffer:65536});
    return {parsed:true,rendered:image.status===0,pageCount:pages,encrypted:false};
  }finally{rmSync(folder,{recursive:true,force:true});}
}
export const contextFor=(overrides={})=>({organizationId:'synthetic-org',applicantId:'synthetic-applicant',sessionId:'synthetic-session',applicationId:'synthetic-application',providerId:'bank-breezy',productId:'dac-corerate',environment:'sandbox',synthetic:true,...overrides});
export const statementMetadata=(month,sha,overrides={})=>{const [y,m]=month.split('-').map(Number);const end=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);return {accountRef:'synthetic-checking',accountType:'business',accountSubtype:'checking',providerStatementRef:'fixture-'+month,expectedSha256:sha,period:{month,start:month+'-01',end,closed:true},...overrides};};
