# Navidog

基于 Electron、React 和 CodeMirror 6 的轻量级 **MySQL** 桌面客户端。开发环境使用 Node 22.24 和 npm。

```bash
eval "$(fnm env --shell bash)"
fnm use 22
npm ci
npm run dev
```

## 主要功能

- **连接管理**：支持 MySQL 直连、SSL/TLS（证书校验与自定义 CA）、SSH 跳板机隧道（密码/私钥）、测试连接、分组与颜色标记、编辑/删除/断开连接。密码与 SSH 凭据由 Electron `safeStorage` 加密保存。
- **对象与结构管理**：浏览表、视图、函数、存储过程、触发器、事件与用户；右侧信息面板提供「常规 / DDL / 用法」三视图；支持可视化新建表、设计表（实时预览 `CREATE TABLE` / `ALTER TABLE`）、复制表结构、清空表、删除表及右键上下文菜单。
- **可编辑表数据网格**：多标签页同时打开多个表；支持服务端分页、可视化 `WHERE` 筛选芯片、列排序、单元格内联编辑、增删行、未提交修改高亮与 `⌘S`/`Ctrl+S` 提交、手动事务（BEGIN / COMMIT / ROLLBACK）以及网格/表单视图切换。
- **SQL 查询编辑器**：支持多查询标签页、表名/列名智能补全、MySQL `DELIMITER` 存储过程脚本拆分、多结果集切换、停止长查询（`KILL QUERY`）、执行计划（`EXPLAIN`）、耗时剖析（`SHOW PROFILE`）、SQL 格式化、打开/保存 `.sql` 文件与本地查询库。
- **导入与导出**：支持导出表数据、整库 SQL 或查询结果为 Excel（`.xlsx`）、CSV、SQL 脚本、JSON；支持从 CSV / JSON / SQL 脚本导入数据并自定义字段映射。
- **历史日志**：记录所有目标库操作，支持按 SQL 类型（查询/数据修改/结构变更/失败）、时间范围、连接与关键词筛选，一键复制或重新在编辑器打开，并可导出为 `.sql` 或 `.xlsx`。
- **工作台工具**：内置数据库 SQL 快照备份与还原、本地计划自动运行任务、基于外键关系的交互式 ER 模型图（支持导出 SVG）、查询/表数据快速图表（柱状图/折线图/饼图）以及手动浅色/深色/跟随系统主题切换。

## 验证

所有数据库访问隔离在 Electron `utilityProcess` 中；应用本地配置与日志保存在 `navidog.db`（可通过 `NAVIDOG_DATA_DIR` 覆盖）。

```bash
npm run typecheck && npm run lint && npm test && npm run selftest
# 另需 Docker 和 mysql:8.4 镜像（运行 MySQL 集成测试与真实窗口自检）
npm run test:mysql
```
