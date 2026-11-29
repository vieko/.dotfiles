// The queue's consumer: Vercel delivers every session's messages here (vercel.json has the trigger).
import { flowHandler } from 'durable-harness';
import '../lib/agent.mjs';

export const POST = flowHandler();
