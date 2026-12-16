import IORedis from 'ioredis';
import { Queue } from 'bullmq';

export const QUEUE_NAME = 'stock-load';
export const connection = new IORedis(process.env.REDIS_URL ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
export const loadQueue = new Queue(QUEUE_NAME, { connection });
export interface LoadJob { runId: string; companyId: string; slug: string; filePath: string }
