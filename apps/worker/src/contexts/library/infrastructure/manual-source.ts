import { MAX_FILE_BYTES } from '@torisetsu/domain/library';
import type { ManualSource } from '../application/ports.ts';
import type { FileKind, Outside } from './outside.ts';

/** `%PDF-` */
const MARK = [0x25, 0x50, 0x44, 0x46, 0x2d];

const PDF: FileKind<'not_pdf'> = {
  accept: 'application/pdf',
  markBytes: MARK.length,
  matches: (head) => MARK.every((byte, index) => head[index] === byte),
  mismatch: 'not_pdf',
  maxBytes: MAX_FILE_BYTES,
};

/** 説明書の PDF。取りに行くのは outside.ts */
export const manualSource = (outside: Outside): ManualSource => ({
  accepts: (url) => outside.read(url) !== undefined,
  check: (url) => outside.check(url, PDF),
  open: (url) => outside.open(url, PDF),
});
