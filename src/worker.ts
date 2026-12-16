import { Worker } from 'bullmq';
import { connection, QUEUE_NAME, type LoadJob } from './queue';
import { runLoad } from './loader';

const worker = new Worker<LoadJob>(QUEUE_NAME, async (job) => {
  const { runId, companyId, slug, filePath } = job.data;
  console.log(`[worker] job ${job.id} starting run ${runId}`);
  await runLoad(runId, companyId, filePath, slug, (d, t) => job.updateProgress(Math.round((d / t) * 100)));
  console.log(`[worker] job ${job.id} finished`);
}, { connection, concurrency: 1 });          // one load at a time: two loads must not race

worker.on('failed', (job, err) => console.error(`[worker] job ${job?.id} failed:`, err.message));
console.log('[worker] waiting for jobs on queue', QUEUE_NAME);
