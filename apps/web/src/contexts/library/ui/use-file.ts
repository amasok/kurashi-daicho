import type { ProductFile } from '@torisetsu/domain/library';
import { useEffect, useState } from 'react';
import type { OpenedFile } from '../application/documents.ts';
import type { Library } from '../application/library.ts';

/** 書類の 1 つのファイルを開く。開いている間は null */
export function useFile(
  library: Library,
  productId: string,
  { id, key, type, size, pages }: ProductFile,
  /** 変わったら、開けなかったものだけを、もう一度開く */
  trigger: unknown,
): OpenedFile | null {
  const [found, setFound] = useState<{ id: string; file: OpenedFile } | null>(null);
  const current = found?.id === id ? found.file : null;
  const opened = current?.status === 'opened';
  useEffect(() => {
    if (opened) return;
    let stale = false;
    void library.openFile(productId, { id, key, type, size, pages }).then((file) => {
      if (!stale) setFound({ id, file });
    });
    return () => {
      stale = true;
    };
  }, [library, productId, id, key, type, size, pages, opened, trigger]);
  return current;
}
