# Separate retry of case 2

The full run recorded a model request failure for the Mumbai Jain lunch. The retry passed and is excluded from the original 39/40 score.

`npm run eval -- --hosted --ids 2 --concurrency 1`

Mumbai · “get me a light jain lunch” · ordered after a yes

| Measure | Result |
|---|---|
| Model | openai/gpt-oss-20b (hybrid) |
| Date | 2026-12-24 |
| Task success | 1 of 1 (100%) |
| Intents ending with an order | 1 |
| Mean chat time per intent | 9095 ms |
| Constraint violations | 0 |
| Average tool calls per intent | 4 |
| Latency per turn, median / p95 | 7.81 s / 7.81 s |
| Total model calls | 1 |
| Average tokens per intent | 651 |
| Average cost per intent | unavailable |
