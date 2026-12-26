import type { Context } from 'hono';
import type { z } from 'zod';

/** 要求の本文を確かめて読む。形が違えば undefined で、どこが違うかは持たない */
export async function readJson<Schema extends z.ZodType>(
  c: Context,
  schema: Schema,
): Promise<z.output<Schema> | undefined> {
  let body: unknown;
  try {
    body = JSON.parse(await c.req.text());
  } catch {
    return undefined;
  }
  return schema.safeParse(body).data;
}
