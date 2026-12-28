#!/bin/bash
# テストのブラウザを入れる。CI だけで使う。使い方: install-browsers.sh chromium [webkit firefox]
# apt やダウンロードが返ってこないことがあるので、150 秒で切り、2 回まで試す
set -u
for try in 1 2; do
  timeout --kill-after=10 150 npx playwright install --with-deps --only-shell "$@" && exit 0
  echo "ブラウザの準備に失敗 ($try 回目)"
  # 切っても root の apt は残り、次の回がその鍵を待ち続ける
  sudo pkill -KILL -x 'apt|apt-get|dpkg' || true
  sudo dpkg --configure -a || true
done
# apt の配布元が遅いだけなら、ブラウザだけ入れて進む。要る部品は、GitHub の機械にほぼ初めから入っている。
# 足りなければ、ブラウザが起動せずにテストが落ちる
echo "::warning::apt の部品を入れずに、ブラウザだけで進みます"
timeout --kill-after=10 150 npx playwright install --only-shell "$@"
