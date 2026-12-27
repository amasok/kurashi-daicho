// e2e/room/amount-field.spec.ts から使う試しの頁。配るものには入らない
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { HiddenAmountsProvider } from '../../src/contexts/library/ui/amount.tsx';
import { AmountField } from '../../src/contexts/library/ui/fields.tsx';

function Page() {
  const [hidden, setHidden] = useState(true);
  const [value, setValue] = useState('734519');
  return (
    <HiddenAmountsProvider value={hidden}>
      <AmountField
        {...{ name: 'amount', invalid: false, problemId: 'problem', label: '金額' }}
        value={value}
        onChange={setValue}
      />
      <output>{value}</output>
      <button
        type="button"
        onClick={() => {
          setHidden(!hidden);
        }}
      >
        切り替える
      </button>
    </HiddenAmountsProvider>
  );
}

const root = document.createElement('div');
document.body.append(root);
createRoot(root).render(<Page />);
