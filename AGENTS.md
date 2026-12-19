# 跨倉庫驗收

在此倉庫根目錄執行離線檢查，測試使用模擬資料，無須提供正式憑證。

```sh
node --input-type=module --check < _worker.js
node --test work-products/tests/*.test.mjs
```

若調整共用介面，在相鄰的 `../CGAX-Pages` 執行同一組 Node 測試，在 `../BestCfCdn` 執行以下 Windows 指令。

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s work-products/tests -p test_chain_proxy.py -v
```

這些檢查只涵蓋本機程式碼，無法證明正式部署已完成。
