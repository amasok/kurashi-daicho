import { useState } from 'react';
import type { ProductsFile } from '../application/export.ts';

/** まだ送っていない変更を、ファイルに書き出す。暗号化が外れることを、先に伝える */
export function ExportUnsent({
  make,
  sendable = true,
  onSaved,
}: {
  make: () => ProductsFile | Promise<ProductsFile>;
  /** この端末から、これから送れる */
  sendable?: boolean;
  onSaved?: (file: ProductsFile) => void;
}) {
  const [result, setResult] = useState<ProductsFile | 'failed' | null>(null);
  const save = async () => {
    try {
      const file = await make();
      if (file.count > 0) saveFile(file.json);
      setResult(file);
      if (file.count > 0) onSaved?.(file);
    } catch {
      setResult('failed');
    }
  };
  return (
    <div className="section">
      <p className="text">
        書き出したファイルは、暗号化されていません。人に見られない場所に置いてください。
      </p>
      <button type="button" className="button" onClick={() => void save()}>
        ファイルに書き出す
      </button>
      <div role="status">
        {result !== null && (
          <p className="note">
            {result === 'failed'
              ? '書き出せませんでした。もう一度押してください。'
              : [
                  result.count > 0 &&
                    `${String(result.count)} 件を書き出しました。ファイルを保存できたことを確かめてください。`,
                  result.missing > 0 &&
                    `${String(result.missing)} 件は読めないので、入っていません。`,
                  result.photos > 0 &&
                    `まだ送っていない写真 ${String(result.photos)} 枚は、入っていません。${sendable ? '写真を残すには、つながっているときに送ってください。' : '写真は、もう取り出せません。'}`,
                ]
                  .filter(Boolean)
                  .join('')}
          </p>
        )}
      </div>
    </div>
  );
}

function saveFile(json: string): void {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'torisetsu-unsent.json';
  link.click();
  // 押した後すぐに消すと、保存が始まらないブラウザがある
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
}
