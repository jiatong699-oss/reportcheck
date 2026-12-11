# 温室气体和就业数据

评测里的 NOAA 报告使用前三张表。每张表旁边的 `.contract.json` 记录列的角色、单位和缩放。

| 文件 | 内容 | 来源 | 访问日期 |
|---|---|---|---|
| `co2.csv` | NOAA global annual carbon dioxide mean, 2015–2024 | [来源](https://gml.noaa.gov/ccgg/trends/global.html) | 2026-10-29 |
| `ch4.csv` | NOAA global annual methane mean, 2015–2024 | [来源](https://gml.noaa.gov/ccgg/trends_ch4/) | 2026-10-29 |
| `n2o.csv` | NOAA global annual nitrous oxide mean, 2015–2024 | [来源](https://gml.noaa.gov/ccgg/trends_n2o/) | 2026-10-29 |
| `bls-labor.csv` | BLS US monthly employment and unemployment, seasonally adjusted, 2023–2024 | [来源](https://www.bls.gov/cps/) | 2026-10-29 |

CSV 从官方文件中选取年份和均值两列（就业数据为月份、失业率和就业人数），数值没有改动。
