-- 資産をどこまで見せるかを、エージェントのトークンごとに選べるようにする (docs/stage-4.md の「資産を見せる範囲」)。
-- 1 つ前のコードは、列の名前を並べて書くので、足した列を知らないまま動く

-- none は見せない、prices は値段の更新だけ、all は全部。
-- NULL は、持ち主がまだ選んでいない。前からあるトークンも、前の画面が作ったトークンもこうなり、none と同じに扱う
ALTER TABLE agent_tokens ADD COLUMN asset_scope TEXT CHECK (asset_scope IN ('none', 'prices', 'all'));
