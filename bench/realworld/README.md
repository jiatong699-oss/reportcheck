# 官方发布摘录

11 份官方统计发布的摘录，英文 9 份、繁体中文 2 份，用来防止改动引擎时出现误报。

每个目录里有 `report.md`（原文摘录）、`data.csv`（同一发布的数据）和 `meta.json`（来源、许可、列的含义）。`manifest.json` 记录文件哈希。

- `anchors.json`：已知能核验的 17 个位置，改动引擎后必须仍然一致。
- `mutations.json`：在这些位置上预先写好的 44 处数值改动，改动后必须判为不一致。

```bash
python3 tools/realworld_mutation.py
```

各份数据的许可见 [DATA_SOURCES.md](../../DATA_SOURCES.md)。Statistics Canada 的数据：Reproduced and distributed on an "as is" basis with the permission of Statistics Canada.
