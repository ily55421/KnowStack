import { runNativeJob } from './native-memory.mjs';
import { createMemoryAccess } from './memory-editor.mjs';

// 仅供未声明能力的旧宿主和原生兼容测试使用；JSON 生产入口不加载本模块。
export function startLegacyNativeWorker(bridge, call, { isStopped = () => false, schedule = setTimeout, unschedule = clearTimeout } = {}) {
  const access = createMemoryAccess(bridge);
  let stopped = false, polling = false, timer = null;
  const inactive = () => stopped || isStopped();
  const lanePath = value => {
    const path = String(value ?? '').replaceAll('\\', '/').replace(/\/+$/, '');
    return /^[a-z]:\//i.test(path) ? path.toLowerCase() : path;
  };
  const jobLane = job => {
    if (job.operation === 'session') return `session:${job.sessionId}`;
    if (job.binding?.identity) return `${job.binding.kind}:${lanePath(job.binding.identity)}`;
    if (job.projectGroupId) return `${job.projectGroupLegacy === true ? 'legacy' : 'group'}:${lanePath(job.projectGroupId)}`;
    return `path:${lanePath(job.projectPath)}`;
  };
  const later = delay => {
    if (inactive() || polling || timer !== null) return;
    timer = schedule(() => { timer = null; void poll(); }, delay);
    timer?.unref?.();
  };
  const poll = async () => {
    if (inactive() || polling) return;
    polling = true;
    let failed = false;
    try {
      while (!inactive()) {
        const job = await call('next', { waitMs: 1000 });
        if (!job || inactive()) break;
        void (async () => {
          let result;
          try {
            const task = () => runNativeJob(bridge, job, { isStopped: inactive, authorize: async current => {
              const auth = await call('authorize', { id: current.id });
              if (!auth?.allowed) throw Object.assign(new Error(auth?.errorCode || 'AUTHORIZATION_FAILED'), { code: auth?.errorCode || 'AUTHORIZATION_FAILED' });
              return true;
            } });
            const readOnly = ['session', 'read'].includes(job.operation);
            result = readOnly && !job.serial ? await access.runConcurrent(task) : await access.run(task, jobLane(job));
          } catch (error) {
            // 读取失败仍须回报；写入不重放，也不伪造确定结果。
            if (['session', 'read'].includes(job.operation)) {
              const code = /^[A-Z_]{1,64}$/.test(error?.code) ? error.code : 'RENDERER_JOB_FAILED';
              result = { status: 'failed', saved: [], skipped: [], errorCode: code };
            }
          } finally { later(0); }
          if (result && !inactive()) await call('report', { id: job.id, result }).catch(() => {});
        })();
      }
    } catch { failed = true; }
    finally {
      polling = false;
      if (!inactive()) later(failed ? 300 : 0);
    }
  };
  void poll();
  return () => { stopped = true; unschedule(timer); timer = null; access.stop(); };
}
