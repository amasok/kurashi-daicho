import {
  type FoundManual,
  hasManual,
  type ManualFailure,
  manualToFetch,
} from '@torisetsu/domain/library';
import type { FetchKind, Take } from './fetching.ts';
import { type CheckedPdf, checkPdfBytes, PdfRefused, type PdfPort } from './pdf.ts';
import { type LibraryApi, LibraryError, ManualRefused } from './ports.ts';

type ManualKind = FetchKind<FoundManual, CheckedPdf, ManualFailure>;

/** エージェントが渡した URL の、説明書の PDF */
export const manualKind = ({
  api,
  pdf,
  ...rest
}: {
  readonly api: Pick<LibraryApi, 'manual' | 'usage'>;
  readonly pdf: PdfPort;
} & Pick<ManualKind, 'keep' | 'giveUp'>): ManualKind => ({
  ...rest,
  waiting: (product) => (hasManual(product) ? undefined : manualToFetch(product)),

  async take({ url }, signal) {
    const failed = (
      reason: ManualFailure,
      retryable: boolean,
    ): Take<CheckedPdf, ManualFailure> => ({
      status: 'failed',
      reason,
      retryable,
    });
    try {
      const bytes = await api.manual(url, signal);
      if (signal.aborted) return failed('unreachable', true);
      if (!bytes) {
        // 途中で切れた。自分の電波が切れていれば、ここで失敗する
        await api.usage();
        return failed('unreachable', true);
      }
      const taken = await checkPdfBytes(pdf, bytes, signal);
      return { status: 'taken', taken, bytes: bytes.length };
    } catch (error) {
      if (error instanceof ManualRefused) return failed(error.reason, error.retryable);
      if (error instanceof PdfRefused) {
        const { problem } = error;
        if (problem === 'unavailable') throw new LibraryError('trouble');
        if (problem === 'stalled') return failed('broken', true);
        return failed(FAILURES[problem], false);
      }
      throw error;
    }
  },
});

const FAILURES = {
  'not-pdf': 'not_pdf',
  'too-large': 'too_large',
  password: 'password',
  broken: 'broken',
} as const;
