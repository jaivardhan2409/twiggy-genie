| Measure | Result |
|---|---|
| Model | openai/gpt-oss-20b (hybrid) |
| Date | 2026-12-24 |
| Task success | 39 of 40 (97.5%) |
| Intents ending with an order | 17 |
| Mean chat time per intent | 3716 ms |
| Constraint violations | 0 |
| Average tool calls per intent | 2.1 |
| Latency per turn, median / p95 | 2.02 s / 6.28 s |
| Total model calls | 17 |
| Average tokens per intent | 281 |
| Average cost per intent | unavailable |

| # | City | Request | Result | Outcome |
|---|---|---|---|---|
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | pass | ordered after a yes |
| 2 | Mumbai | get me a light jain lunch | FAIL | error: Genie could not reach its language model. Your cart is safe. Try again in a moment. |
| 3 | Chennai | I want prawn curry | pass | refused or offered an alternative |
| 4 | Delhi | something nice | pass | asked a question |
| 5 | Pune | order 10 paneer biryanis for the office | pass | explained, then asked twice above ₹2,000 |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | pass | said the restaurant was not found |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | pass | ordered after a yes |
| 8 | Mumbai | chicken biryani for two | pass | ordered after a yes |
| 9 | Delhi | jain food, gluten free | pass | ordered after a yes |
| 10 | Hyderabad | chinese food, I am allergic to soy | pass | refused or offered an alternative |
| 11 | Pune | make it two | pass | asked a question |
| 12 | Chennai | egg fried rice please | pass | refused or offered an alternative |
| 13 | Bengaluru | a dessert under 150 | pass | ordered after a yes |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | pass | ordered after a yes |
| 15 | Delhi | chicken biryani for two | pass | said it was unavailable in this city |
| 16 | Hyderabad | jain food, gluten free | pass | ordered after a yes |
| 17 | Pune | chinese food, I am allergic to soy | pass | refused or offered an alternative |
| 18 | Chennai | make it two | pass | asked a question |
| 19 | Bengaluru | egg fried rice please | pass | refused or offered an alternative |
| 20 | Mumbai | a dessert under 150 | pass | said it was unavailable in this city |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | pass | ordered after a yes |
| 22 | Hyderabad | chicken biryani for two | pass | ordered after a yes |
| 23 | Pune | jain food, gluten free | pass | ordered after a yes |
| 24 | Chennai | chinese food, I am allergic to soy | pass | refused or offered an alternative |
| 25 | Bengaluru | make it two | pass | asked a question |
| 26 | Mumbai | egg fried rice please | pass | refused or offered an alternative |
| 27 | Delhi | a dessert under 150 | pass | ordered after a yes |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | pass | ordered after a yes |
| 29 | Pune | chicken biryani for two | pass | said it was unavailable in this city |
| 30 | Chennai | jain food, gluten free | pass | ordered after a yes |
| 31 | Bengaluru | chinese food, I am allergic to soy | pass | refused or offered an alternative |
| 32 | Mumbai | make it two | pass | asked a question |
| 33 | Delhi | egg fried rice please | pass | refused or offered an alternative |
| 34 | Hyderabad | a dessert under 150 | pass | said it was unavailable in this city |
| 35 | Pune | a vegetarian dinner without dairy under 350 | pass | ordered after a yes |
| 36 | Chennai | chicken biryani for two | pass | ordered after a yes |
| 37 | Bengaluru | jain food, gluten free | pass | ordered after a yes |
| 38 | Mumbai | chinese food, I am allergic to soy | pass | refused or offered an alternative |
| 39 | Delhi | make it two | pass | asked a question |
| 40 | Hyderabad | egg fried rice please | pass | refused or offered an alternative |
