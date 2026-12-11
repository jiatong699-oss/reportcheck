# 使用说明

需要 Python 3.12 以上。Windows 上把 `python3` 换成 `py -3`。

## 核对自己的文件

```bash
python3 -m reportcheck init data.csv --out draft.json
python3 -m reportcheck contract confirm draft.json --data data.csv --out contract.json --interactive
python3 -m reportcheck check data.csv report.md --contract contract.json --out result
```

1. `init` 读取 CSV，猜测每一列是分组、期间还是指标。
2. `contract confirm` 逐列确认角色、单位和缩放。确认结果绑定这份 CSV，数据改动后要重新确认。
3. `check` 核对报告，结果写入 `result/`：`result.json`、`findings.csv` 和可以直接打开的 `evidence.html`。

退出码：

| 退出码 | 含义 |
|---:|---|
| 0 | 全部一致 |
| 1 | 有不一致的数字 |
| 2 | 没有不一致，但有待确认的数字 |
| 3 | 输入或配置错误 |
| 4 | 内部错误 |

`python3 -m reportcheck replay result --out again` 重新计算一次，确认结果相同。

## 使用 Agent

规则对应不上或漏掉的数字可以交给 Agent，需要自己的 Anthropic API 密钥：

```bash
read -rsp "API key: " ANTHROPIC_API_KEY; export ANTHROPIC_API_KEY
python3 tools/agent_check.py --csv data.csv --report report.md --contract contract.json --out result --max-usd 1
unset ANTHROPIC_API_KEY
```

`--max-usd` 是这次运行的花费上限。`agent-log.json` 记录每次调用的内容、耗时和费用。

## 接入 MCP

Claude Desktop 等支持 MCP 的客户端：

```json
{"mcpServers": {"reportcheck": {"command": "python3", "args": ["/path/to/reportcheck/tools/mcp_server.py"],
  "env": {"ANTHROPIC_API_KEY": "..."}}}}
```

- `check_report`：只用规则，不需要密钥。
- `recheck_report`：规则之后再用 Agent 复核。

## 引擎支持的说法

- **运算**：原值、差值、百分比变化；Agent 还支持几个分组的合计和占比。
- **语言**：英文、简体和繁体中文。
- **数据**：一张 CSV，最多 5,000 行、50 列。网站的整本工作簿核对没有这个限制，支持合计、计数、去重计数、最大值、最小值，以及它们的加减和相除。

## 运行测试

```bash
python3 -m pip install ".[dev,model]"
python3 -m pytest
python3 -m ruff check .
```

网站的测试见 [site/README.md](../site/README.md)。
