# Navidog

基于 Electron、React 和 CodeMirror 6 的 SQLite 和 MySQL 桌面客户端。开发环境使用 Node 22.24 和 npm。

```bash
eval "$(fnm env --shell bash)"
fnm use 22
npm ci
npm run dev
```

在「连接」中选择 SQLite 文件或填写新文件的绝对路径，保存后即可在侧栏打开表。

MySQL 连接可配置主机、端口、用户、密码、默认库和 SSL。远程连接建议开启 SSL 并校验证书。仅对 127.0.0.1 和 ::1 允许非 TLS 的 RSA 公钥自动获取。主进程使用 Electron safeStorage 加密密码。系统加密不可用或后端为 basic_text 时，密码仅本次有效，重启后选择连接并重新输入密码。

MySQL 侧栏可按库浏览表，不会切换查询会话的库。「查询」中的当前库下拉菜单执行 USE，编辑器也可以直接执行 USE。事务和会话变量保留在同一连接。「停止」通过独立连接发送 KILL QUERY，不会主动回滚事务。

在「查询」中按 ⌘ Enter 或 Ctrl + Enter 运行选中文本或全部 SQL。批量执行遇错停止，结果区显示最后一条语句的结果，最多展示 1000 行。

「历史日志」可按连接、关键词和执行状态筛选，导出当前筛选结果时按执行顺序排列，失败 SQL 逐行注释。日志包含原始 SQL 和错误信息，可能含有敏感数据。

## 数据与验证

数据库访问集中在 Electron 的 utilityProcess 内。应用库 `navidog.db` 默认放在 Electron 的 userData 目录，可设置 `NAVIDOG_DATA_DIR` 覆盖。连接、对象浏览、打开表和编辑器提交的目标库 SQL 共用同一条日志路径。应用库自身的管理读写不递归写入日志。

```bash
npm run typecheck && npm run lint && npm test && npm run selftest
# 另需 Docker 和 mysql:8.4 镜像
npm run test:mysql
```

自检先构建应用，再用临时数据目录启动无头 Electron。自检使用的 `--no-sandbox` 仅传给测试实例。结束后脚本清理临时数据库和导出的 SQL 文件。
