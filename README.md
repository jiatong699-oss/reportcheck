# ReportCheck

核对报告里的数字和它引用的数据是否一致。每个数字给出一致、不一致或待确认，并附上单元格和计算过程。

模型只负责看懂一句话指的是哪些数据；取数、计算和判定由程序完成。

**在线使用：[reportcheck.jiatong.dev](https://reportcheck.jiatong.dev)**，不用注册，也不用密钥。

*ReportCheck checks every number in a report against the data it cites. A model works out which data a sentence means; the program reads the cells, does exact arithmetic and decides. The site is available in English.*

![一份报告的摘要、重点数字和计算证据](docs/images/reportcheck.png)

## 能做什么

- **读懂报告**：先给出摘要和最多 10 个重点数字，再逐个核对。
- **核对整本工作簿**：上传一个 Excel，总览表当报告，其他工作表当数据；需要时自动加总，也能跨表计算。
- **核对用原始数据做出的表**：汇总表和原始数据分别上传。摘要解释每一列的意思；可以问任意一个数字由哪几部分组成，回答会标出用到的行。
- **追溯来源**：每个结论都能点开，看到算式、用到的行和列。
- **导出**：核验结果、数据表和评测表格都能导出为 Excel、Word 或 PDF。
- **提问**：可以问一个数字出自哪里、怎么算的，或让它汇总数据。模型通过工具调用（function calling）查数据，引用的行由程序核对。
- **支持的文件**：报告可用 Word、PDF、PowerPoint、RTF、OpenDocument、网页和文本；数据可用 Excel、OpenDocument 表格、CSV 等分隔文本。GBK、Big5 编码自动识别。

## 怎么工作

```
报告 ──► 规则抽出数字，对应到数据 ──► 对应唯一 ─────────────────────► 程序取数、精确计算、判定
                                  └─► 定不下来或漏掉 ──► Agent 找对应 ──┘
```

- 规则和计算在浏览器里运行（Pyodide 加载同一套 Python 引擎）。
- 核对数字时，模型只收到遮住数字的句子、列名和取值名。它看不到报告里的数字，也就不会为了对上而凑答案。
- 写摘要和回答问题时，模型会收到报告文字；回答问题时还会收到查到的数据行。
- 计算用分数精确进行，按报告写出的精度比较。

细节见[设计说明](docs/design.md)。

## 评测

报告里的说法先由人工标注并冻结，再运行各种方法。端到端正确指结论和对应的数据都与人工一致。

| 方法 | 注入错误的报告：端到端正确 | 其中抓到的错误 | 其中误报 | 爱尔兰统计局报告：端到端正确 |
|---|---:|---:|---:|---:|
| 纯规则 | 20/140 | 0/60 | 0/60 | 6/20 |
| 规则加模型 | 105/140 | 45/60 | 2/60 | 4/20 |
| 直接问模型 | 129/140 | 54/60 | 1/60 | 19/20 |
| 规则加 Agent v5 | 114/140 | 52/60 | 0/60 | 10/20 |
| 规则加 Agent v6 | 132/140 | 58/60 | 0/60 | 16/20 |

Agent v5 另外核验了 48 个合计和占比说法，全部正确。命令行使用 v6；网站把报告和数据一律交给工作簿核对，见[设计说明](docs/design.md)。材料、指标和完整结果见[评测说明](docs/evaluation.md)。

检索实验：在 20 张表、106 个标注数字上比较 BM25、多语言向量和混合检索，再比较 Claude 读取全部表与只读检索结果。全部表加提示缓存 61/61、0.22 美元，检索前 3 张表 57/61、0.58 美元。见 [experiments/rag](experiments/rag/README.md)。

## 在本机使用

需要 Python 3.12 以上，没有其他依赖。

```bash
git clone https://github.com/jiatong699-oss/reportcheck.git
cd reportcheck
python3 -m reportcheck review                    # 打开本机网页
python3 -m reportcheck demo --out my-first-run   # 或运行一个示例
```

- 核对自己的文件、使用 Agent、接入 MCP：见[使用说明](docs/usage.md)。
- 运行或部署网站：见 [site/README.md](site/README.md)。

## 目录

| 目录 | 内容 |
|---|---|
| `reportcheck/` | 核验引擎和命令行 |
| `tools/` | Agent、MCP 服务 |
| `site/` | 网站和模型中转 |
| `web/` | 本机网页的源码 |
| `bench/` | 测试用的数据和报告 |
| `experiments/` | 检索实验 |
| `tests/` | 测试 |

## 许可

代码使用 [MIT](LICENSE) 许可。公开统计数据的来源和许可见 [DATA_SOURCES.md](DATA_SOURCES.md)。
