#!/usr/bin/env node
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { companyIdentityConflict, companyKey, now, targetCompany } from '../lib/domain.mjs';

const directory=resolve(process.argv[2] || process.env.PATENT_TRACE_DATA_DIR || 'data'),databasePath=join(directory,'patent-trace.sqlite');
if(!existsSync(databasePath))throw new Error(`数据库不存在：${databasePath}`);

const vendors=[
  {name:'Ericsson',aliases:'爱立信',website:'https://www.ericsson.com/en',categories:'传统RAN、Open RAN',priority:'high',markets:'全球',productLines:'4G/5G RAN、5G-Advanced、Cloud RAN、Radio System、核心网'},
  {name:'Nokia',aliases:'诺基亚',website:'https://www.nokia.com/',categories:'传统RAN、Open RAN',priority:'high',markets:'全球',productLines:'4G/5G RAN、AirScale、Cloud RAN、核心网、IP与光网络'},
  {name:'Samsung Networks',aliases:'Samsung、三星',website:'https://www.samsung.com/us/business/networking/',categories:'传统RAN、Open RAN',priority:'normal',markets:'全球',productLines:'4G/5G RAN、vRAN、Radio Unit、Massive MIMO、核心网'},
  {name:'Cisco',aliases:'Cisco Systems、思科',website:'https://www.cisco.com/',categories:'企业网络/Wi-Fi、专用网络',priority:'normal',markets:'全球',productLines:'企业网络、无线接入、Wi-Fi、路由交换、专用网络'},
  {name:'KATHREIN',aliases:'Kathrein',website:'https://www.kathrein.com/en/',categories:'天线/DAS',priority:'normal',markets:'全球',productLines:'广播天线、5G Broadcast、Passive DAS、射频与网络技术'},
  {name:'Ceragon Networks',aliases:'Ceragon、Ceragon Networks Ltd.、Ceargon',website:'https://www.ceragon.com/',categories:'无线传输',priority:'normal',markets:'全球',productLines:'4G/5G无线传输、微波与毫米波、前传中传回传、固定无线接入'},
  {name:'NEC',aliases:'NEC Corporation、日本电气',website:'https://www.nec.com/en/global/',categories:'传统RAN、Open RAN',priority:'high',markets:'全球',productLines:'5G基站、Open RAN、vRAN、Radio Unit、Massive MIMO'},
  {name:'Fujitsu',aliases:'Fujitsu Limited、富士通',website:'https://www.fujitsu.com/global/',categories:'传统RAN、Open RAN',priority:'high',markets:'全球',productLines:'5G Open RAN、Radio Unit、Massive MIMO、网络传输'},
  {name:'Mavenir',aliases:'Mavenir Systems',website:'https://www.mavenir.com/',categories:'Open RAN、核心网、网络软件',priority:'high',markets:'全球',productLines:'Open vRAN、5G Core、IMS、Small Cell、RIC'},
  {name:'Rakuten Symphony',aliases:'Rakuten Symphony Inc',website:'https://symphony.rakuten.com/',categories:'Open RAN、网络软件',priority:'high',markets:'全球',productLines:'4G/5G Open RAN、RIC、云原生网络、网络自动化'},
  {name:'Airspan Networks',aliases:'Airspan',website:'https://airspan.com/',categories:'Open RAN、Small Cell',priority:'high',markets:'全球',productLines:'4G/5G Open RAN、Small Cell、Radio Unit、FWA、专用网络'},
  {name:'Parallel Wireless',aliases:'Parallel Wireless Inc',website:'https://www.parallelwireless.com/',categories:'Open RAN、网络软件',priority:'high',markets:'全球',productLines:'2G/3G/4G/5G Open RAN、vRAN、SON、Small Cell'},
  {name:'CommScope',aliases:'CommScope Holding、康普',website:'https://www.commscope.com/',categories:'天线/DAS、企业网络/Wi-Fi',priority:'normal',markets:'全球',productLines:'基站天线、射频基础设施、DAS、Small Cell、无线网络'},
  {name:'Comba Telecom',aliases:'Comba、京信通信',website:'https://www.comba-telecom.com/',categories:'天线/DAS、Open RAN、Small Cell',priority:'high',markets:'全球',productLines:'4G/5G天线、DAS、Small Cell、Open RAN、专用网络'},
  {name:'Ciena',aliases:'Ciena Corporation',website:'https://www.ciena.com/',categories:'承载/光传输',priority:'normal',markets:'全球',productLines:'4G/5G xHaul、光网络、路由交换、网络自动化'}
];

const db=new DatabaseSync(databasePath),active=db.prepare('SELECT body FROM scan_runs').all().map(row=>JSON.parse(row.body)).find(run=>['queued','running','cancelling'].includes(run.status));
if(active)throw new Error(`扫描任务 ${active.id} 正在运行，请任务结束后再整理厂商库`);
const row=db.prepare("SELECT body FROM workspace_scope WHERE id='default'").get(),scope=row?JSON.parse(row.body):{id:'default',targetCompanies:[]};
scope.targetCompanies ||= [];
mkdirSync(directory,{recursive:true});
const stamp=now().replaceAll(':','-'),backupPath=join(directory,`target-companies-before-normalize-${stamp}.json`);
writeFileSync(backupPath,JSON.stringify(scope,null,2),{mode:0o600});

const removed=scope.targetCompanies.filter(company=>companyKey(company.name)==='通信厂商合集');
scope.targetCompanies=scope.targetCompanies.filter(company=>companyKey(company.name)!=='通信厂商合集');
const added=[],merged=[];
for(const input of vendors){
  const candidate=targetCompany(input),conflict=companyIdentityConflict(scope.targetCompanies,candidate);
  if(!conflict){scope.targetCompanies.push(candidate);added.push(candidate.name);continue;}
  const existing=conflict.company,aliases=[...(existing.aliases || []),candidate.name,...candidate.aliases].filter(value=>companyKey(value)!==companyKey(existing.name));
  const updated=targetCompany({
    aliases:[...new Set(aliases)].join('、'),categories:[...(existing.categories || []),...candidate.categories].join('、'),website:existing.website || candidate.website,
    markets:[...(existing.markets || []),...candidate.markets].join('、'),productLines:[...(existing.productLines || []),...candidate.productLines].join('、'),
    priority:existing.priority || candidate.priority,status:existing.status || 'active',notes:existing.notes || `全球通信厂商库标准化于 ${now()}`
  },existing);
  scope.targetCompanies[scope.targetCompanies.findIndex(company=>company.id===existing.id)]=updated;merged.push(updated.name);
}
scope.updatedAt=now();
db.exec('BEGIN IMMEDIATE');
try{db.prepare('INSERT OR REPLACE INTO workspace_scope (id,body) VALUES (?,?)').run('default',JSON.stringify(scope));db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}finally{db.close();}
console.log(JSON.stringify({backupPath,removed:removed.map(company=>company.name),added,merged,total:scope.targetCompanies.length},null,2));
