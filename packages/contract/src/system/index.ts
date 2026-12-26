import { z } from 'zod';

export const environmentSchema = z.enum(['local', 'development', 'production']);

export const healthResponseSchema = z.strictObject({
  status: z.literal('ok'),
  environment: environmentSchema,
  version: z.string().min(1),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

/** すべての API に共通の失敗の形。理由の詳しい中身は入れない。 */
export const errorResponseSchema = z.strictObject({
  error: z.enum(['not_found', 'internal_error']),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;
