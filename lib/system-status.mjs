import { readFile, statfs } from 'node:fs/promises';
import { freemem, hostname, totalmem } from 'node:os';

const kib=value=>Math.max(0,Number(value) || 0)*1024;

async function linuxMemory(){
  try{
    const text=await readFile('/proc/meminfo','utf8'),values={};
    for(const line of text.split(/\r?\n/u)){
      const match=line.match(/^([A-Za-z_()]+):\s+(\d+)\s+kB$/u);if(match)values[match[1]]=kib(match[2]);
    }
    if(!values.MemTotal)return null;
    return {totalBytes:values.MemTotal,availableBytes:values.MemAvailable || values.MemFree || 0,freeBytes:values.MemFree || 0,swapTotalBytes:values.SwapTotal || 0,swapFreeBytes:values.SwapFree || 0};
  }catch{return null;}
}

async function diskStatus(path='/app/data'){
  try{
    const value=await statfs(path,{bigint:true}),blockSize=value.bsize,totalBytes=Number(blockSize*value.blocks),freeBytes=Number(blockSize*value.bfree),availableBytes=Number(blockSize*value.bavail),usedBytes=Math.max(0,totalBytes-freeBytes),availablePercent=totalBytes?Math.round(availableBytes/totalBytes*1000)/10:0,usedPercent=totalBytes?Math.round(usedBytes/totalBytes*1000)/10:0;
    const pressure=availableBytes<2*1024**3 || availablePercent<8?'critical':availableBytes<5*1024**3 || availablePercent<15?'warning':'healthy';
    return {path,totalBytes,availableBytes,freeBytes,usedBytes,availablePercent,usedPercent,pressure};
  }catch{return null;}
}

export async function readSystemStatus(){
  const detected=await linuxMemory(),totalBytes=detected?.totalBytes || totalmem(),availableBytes=Math.min(totalBytes,detected?.availableBytes ?? freemem()),freeBytes=Math.min(totalBytes,detected?.freeBytes ?? freemem()),usedBytes=Math.max(0,totalBytes-availableBytes),availablePercent=totalBytes?Math.round(availableBytes/totalBytes*1000)/10:0,usedPercent=totalBytes?Math.round(usedBytes/totalBytes*1000)/10:0;
  const pressure=availableBytes<256*1024*1024 || availablePercent<10?'critical':availableBytes<512*1024*1024 || availablePercent<20?'warning':'healthy';
  return {hostname:hostname(),observedAt:new Date().toISOString(),memory:{totalBytes,availableBytes,freeBytes,usedBytes,availablePercent,usedPercent,pressure,swapTotalBytes:detected?.swapTotalBytes || 0,swapFreeBytes:detected?.swapFreeBytes || 0,processRssBytes:process.memoryUsage().rss},disk:await diskStatus() || await diskStatus(process.cwd())};
}
