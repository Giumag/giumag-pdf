import { readFile } from 'node:fs/promises';

// Chromium/Linux only. Aggregate RSS is the sum of resident pages reported
// by the OS for the browser processes, including workers and WASM allocations.
// Shared pages may be counted more than once. Sampling can miss short peaks.
export async function startBrowserRssMonitor(browser) {
  const session = await browser.newBrowserCDPSession();
  let baseline = 0, peak = 0, samples = 0, sampleError = null;
  let active = null;
  async function sample() {
    const {processInfo} = await session.send('SystemInfo.getProcessInfo');
    const ids = [...new Set(processInfo.map(p=>p.id))];
    const readings = await Promise.all(ids.map(async pid=>{
      try {
        const status = await readFile('/proc/'+pid+'/status','utf8');
        const match = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
        return match ? Number(match[1]) : null;
      } catch(error) {
        if(error.code==='ENOENT'||error.code==='ESRCH') return null;
        throw error;
      }
    }));
    const present = readings.filter(n=>n!==null);
    if(!present.length)throw Error('No browser RSS samples available');
    const total = present.reduce((a,b)=>a+b,0);
    peak = Math.max(peak,total);
    samples++;
    return total;
  }
  try {
    baseline = await sample();
  } catch(error) {
    await session.detach();
    throw error;
  }
  const timer = setInterval(()=>{
    if(active) return;
    active = sample().catch(error=>{sampleError=error;}).finally(()=>{active=null;});
  },100);
  return {
    async stop() {
      clearInterval(timer);
      try {
        await active;
        await sample();
        if(sampleError) throw sampleError;
        return {baselineKiB:baseline,peakKiB:peak,deltaKiB:peak-baseline,samples};
      } finally {
        await session.detach();
      }
    },
  };
}
