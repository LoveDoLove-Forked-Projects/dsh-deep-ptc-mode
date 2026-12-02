# Evaluating how well an agent uses its tools

For when a tool can already be called, and you need to judge whether the model picks the right tool, fills in its arguments and finishes the task. Prepare a fixed set of inputs that can be recreated, keep expected results a machine can check, and use the instructions and tool entry points that agent actually sees.

Example: to test reading project cards, create two cards with the same title and different IDs, one of them revised. Give the model a natural-language task, "find the conventions in force now and give me their item numbers and the basis", and have the grader check the card ID, the item ID, the version and the content separately. Do not name the tool in the question.

- Record each case's input, initial state, allowed tools and acceptance predicate. Cover a normal task, ambiguity, missing information, an empty result and recovery after one failure. Use resettable fake data whenever the case writes.
- When comparing an old and a new version, fix the model, the settings, the available tools and the test data; start a new conversation for each case. Record completions/runs and the call trace. Models are random: one green run is one sample.
- Attribute a failure to its first deviation: the tool was not found, the wrong object was chosen, an argument was wrong, the result lacked a field, it was misread, or the tool's implementation was wrong. Fix that point and rerun the same cases.
- Deliver the case table, how it was verified, both versions' results and one representative failing trace. Label static schema checks, simulated calls and real model runs separately.

Reference: [Anthropic's MCP tool evaluation guide](https://github.com/anthropics/skills/blob/main/skills/mcp-builder/reference/evaluation.md).
