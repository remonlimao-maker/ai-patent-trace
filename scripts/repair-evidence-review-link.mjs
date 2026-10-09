import { DatabaseSync } from 'node:sqlite';
import { chmodSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args=process.argv.slice(2),option=name=>{const index=args.indexOf(name);return index>=0?String(args[index+1] || '').trim():'';};
const directory=resolve(args[0] && !args[0].startsWith('--')?args[0]:process.env.PATENT_TRACE_DATA_DIR || 'data');
const databasePath=join(directory,'patent-trace.sqlite'),evidenceCaseId=option('--case'),fromPatent=option('--from'),toPatent=option('--to'),apply=args.includes('--apply');
if(!evidenceCaseId || !fromPatent || !toPatent)throw new Error('用法：node scripts/repair-evidence-review-link.mjs <data目录> --case <证据ID> --from <错误专利号> --to <正确专利号> [--apply]');

const db=new DatabaseSync(databasePath),parse=row=>row?JSON.parse(row.body):null;
const projects=db.prepare('SELECT body FROM projects').all().map(parse),normalize=value=>String(value || '').trim().toUpperCase();
const fromProject=projects.find(project=>normalize(project.patentNumber)===normalize(fromPatent)),toProject=projects.find(project=>normalize(project.patentNumber)===normalize(toPatent));
if(!fromProject || !toProject)throw new Error('无法按专利号找到迁移双方');
const evidenceCase=parse(db.prepare('SELECT body FROM evidence_cases WHERE id=?').get(evidenceCaseId));
if(!evidenceCase)throw new Error('证据包不存在');
const sourceReview=parse(db.prepare('SELECT body FROM evidence_relation_reviews WHERE evidence_case_id=? AND project_id=?').get(evidenceCaseId,fromProject.id));
const targetReview=parse(db.prepare('SELECT body FROM evidence_relation_reviews WHERE evidence_case_id=? AND project_id=?').get(evidenceCaseId,toProject.id));
if(!sourceReview)throw new Error('错误专利下没有待迁移的人工意见');
if(targetReview)throw new Error('正确专利下已经存在人工意见，拒绝覆盖');
let scan=null;try{scan=parse(db.prepare('SELECT body FROM scan_items WHERE id=?').get(evidenceCase.scanItemId));}catch{/* Evidence package remains authoritative. */}
const candidates=scan?.screening || evidenceCase.candidates || [];
if(!candidates.some(candidate=>candidate.projectId===toProject.id))throw new Error('正确专利不是该资料的候选专利，拒绝迁移');
if(!String(sourceReview.humanReview?.note || '').includes(toProject.patentNumber))throw new Error('人工意见未明确写出目标专利号，拒绝自动迁移');
const documents=db.prepare('SELECT id,body FROM evidence_documents').all().map(row=>({id:row.id,document:parse(row)})).filter(row=>row.document.scanItemId===evidenceCase.scanItemId && (row.document.intakeProjectIds || []).includes(fromProject.id));
const plan={apply,evidenceCaseId,title:evidenceCase.title,from:{id:fromProject.id,patentNumber:fromProject.patentNumber},to:{id:toProject.id,patentNumber:toProject.patentNumber},reviewer:sourceReview.humanReview?.reviewer || '',reviewedAt:sourceReview.humanReview?.reviewedAt || null,documents:documents.map(row=>({id:row.id,title:row.document.title}))};
if(!apply){console.log(JSON.stringify(plan,null,2));db.close();process.exit(0);}

const stamp=new Date().toISOString(),safeStamp=stamp.replaceAll(':','-'),backupPath=join(directory,`review-link-repair-${evidenceCaseId}-${safeStamp}.json`);
writeFileSync(backupPath,JSON.stringify({...plan,sourceReview,documents:documents.map(row=>row.document)},null,2),{mode:0o600});chmodSync(backupPath,0o600);
const repairedReview={...sourceReview,projectId:toProject.id,updatedAt:stamp,linkRepairHistory:[...(sourceReview.linkRepairHistory || []),{fromProjectId:fromProject.id,toProjectId:toProject.id,fromPatentNumber:fromProject.patentNumber,toPatentNumber:toProject.patentNumber,repairedAt:stamp,reason:'人工意见明确写出另一候选专利号，修正历史关联错位'}]};
db.exec('BEGIN IMMEDIATE');
try{
  db.prepare('INSERT INTO evidence_relation_reviews (evidence_case_id,project_id,body) VALUES (?,?,?)').run(evidenceCaseId,toProject.id,JSON.stringify(repairedReview));
  db.prepare('DELETE FROM evidence_relation_reviews WHERE evidence_case_id=? AND project_id=?').run(evidenceCaseId,fromProject.id);
  const saveDocument=db.prepare('UPDATE evidence_documents SET body=? WHERE id=?');
  for(const {id,document} of documents){
    document.intakeProjectIds=[...new Set((document.intakeProjectIds || []).map(projectId=>projectId===fromProject.id?toProject.id:projectId))];
    document.intakeProjectRepairHistory=[...(document.intakeProjectRepairHistory || []),{fromProjectId:fromProject.id,toProjectId:toProject.id,repairedAt:stamp,reason:'人工复查专利关系纠正'}];document.updatedAt=stamp;
    saveDocument.run(JSON.stringify(document),id);
  }
  db.exec('COMMIT');
}catch(error){db.exec('ROLLBACK');throw error;}finally{db.close();}
console.log(JSON.stringify({...plan,backupPath,repairedAt:stamp},null,2));
