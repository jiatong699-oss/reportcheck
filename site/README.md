# 网站

React 页面。引擎是 `reportcheck/` 里的同一套 Python 代码，用 Pyodide 在浏览器里运行。需要 Node 22 和 Python 3.12 以上。

## 本机运行

```bash
cd site
npm ci --ignore-scripts
npm run dev
```

没有部署中转时，在页面的「设置」里填入自己的 Anthropic API 密钥，就能使用摘要、复核和问答。密钥只保存在当前页面。

## 目录

| 目录 | 内容 |
|---|---|
| `src/views/` | 每个页面一个文件 |
| `src/lib/` | 读取各种文件、解释结论、调用模型 |
| `src/results/` | 评测结果和展示它们的组件 |
| `engine-py/` | 页面和引擎之间的桥，以及摘要、问答、工作簿核对 |
| `worker/` | 模型中转 |
| `samples-src/` | 示例报告 |

## 测试

```bash
npm run engine                     # 准备浏览器用的引擎文件
node scripts/parity.mjs            # 浏览器版和原生引擎的结果逐字节相同
node scripts/relay-test.mjs        # 中转只转发本站的请求
for t in apierror import review noise book fault; do
  node --experimental-strip-types --no-warnings scripts/$t-test.mjs
done
```

`fault` 用真实引擎、写好的模型回复和注入的故障测试复核。加上 `--measure` 输出耗时和完成率。

## 部署到 Cloudflare

1. 复制 `wrangler.example.jsonc` 为 `wrangler.jsonc`。
2. 运行 `npx wrangler kv namespace create RC_RELAY`，把返回的 id 填进去。
3. 运行 `npm run build`，再运行 `npx wrangler deploy`。
4. 要让访客不填密钥也能使用模型，运行 `npx wrangler secret put ANTHROPIC_API_KEY` 设置中转的密钥。

全站和每个访客每天的花费上限在 `worker/index.js` 开头。修改提示词或输出格式后，运行 `python3 ../tools/relay_allowlist.py` 更新中转的允许列表。
