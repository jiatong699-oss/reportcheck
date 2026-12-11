# 数据来源与许可

代码按 [MIT](LICENSE) 许可发布。仓库里的公开统计数据按各自发布方的许可使用，下表按发布方汇总。每个数据集的访问日期、原始链接和处理方式记在所在目录的 `meta.json` 或 `README.md` 里。这些 CSV 和摘录都经过整理，不是发布方的官方版本，也不代表发布方认可本项目。

## 公开统计数据

| 发布方 | 数据 | 位置 | 许可 |
|---|---|---|---|
| NOAA Global Monitoring Laboratory | 全球 CO₂、CH₄、N₂O 年均值 | `bench/natural/` | 美国政府作品，公有领域（[说明](https://gml.noaa.gov/about/disclaimer.html)） |
| U.S. Bureau of Labor Statistics | Current Population Survey 派生表 | `bench/natural/` | 美国政府作品，公有领域（[说明](https://www.bls.gov/bls/linksite.htm)） |
| NOAA National Centers for Environmental Information | 2026 年 9 月美国气温与降水 | `bench/realworld/noaa-ncei-us-climate-2026-09/` | 美国政府作品，公有领域（[说明](https://www.noaa.gov/information-technology/open-data-dissemination)） |
| U.S. Energy Information Administration | Short-Term Energy Outlook，2026 年 10 月 | `bench/realworld/eia-steo-2026-10/` | 美国政府作品，公有领域（[说明](https://www.eia.gov/about/copyrights_reuse.php)） |
| USDA Economic Research Service | Food Price Outlook，2026 年 10 月 | `bench/realworld/usda-ers-food-2026-10/` | 美国政府作品，公有领域（[说明](https://www.ers.usda.gov/about-ers/policies-and-standards)） |
| Australian Bureau of Statistics（© Commonwealth of Australia） | Labour Force, Australia，2026 年 9 月 | `bench/realworld/abs-lf-2026-09/` | [CC BY 4.0](https://www.abs.gov.au/website-privacy-copyright-and-disclaimer) |
| Eurostat | 企业使用人工智能（2025 年数据） | `bench/realworld/eurostat-ai-enterprises-2025/` | [Eurostat 再利用政策（CC BY 4.0）](https://ec.europa.eu/eurostat/help/copyright-notice) |
| Office for National Statistics | 英国 CPI，2026 年 9 月 | `bench/realworld/ons-cpi-2026-09/` | [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) |
| Department for Environment, Food & Rural Affairs | 英格兰各地区农业概况 2026 | `bench/realworld/defra-agri-regional-2026/` | [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) |
| Statistics Canada | Labour Force Survey，2026 年 10 月 | `bench/realworld/statcan-lfs-2026-10/` | [Statistics Canada Open Licence](https://www.statcan.gc.ca/en/terms-conditions/open-licence) |
| 香港特别行政区政府统计处（C&SD） | 2026 年 9 月消费物价指数；2026 年 7–9 月失业及就业不足统计 | `bench/realworld/hk-csd-*` | [注明来源后可再使用](https://www.censtatd.gov.hk/en./page_31.html) |

署名：

- Contains public sector information licensed under the Open Government Licence v3.0.
- Source: Australian Bureau of Statistics. © Commonwealth of Australia, CC BY 4.0.
- Source: Eurostat. Adapted under CC BY 4.0.
- Source: Statistics Canada. Adapted and reproduced under the Statistics Canada Open Licence.
- Source: Census and Statistics Department, Hong Kong SAR.
- Data provided by NOAA Global Monitoring Laboratory, Carbon Cycle and Greenhouse Gases group, Boulder, Colorado, USA.

## 项目自建数据

`bench/mvp/`、`bench/mvp-reports/`、`examples/`、`site/samples-src/` 里的数据和报告是项目自己编写的合成数据，随代码一起按 MIT 许可发布。

## 字体

Noto Sans SC、IBM Plex Sans、IBM Plex Mono 按 SIL Open Font License 1.1 使用，许可全文在 `docs/licenses/`。
