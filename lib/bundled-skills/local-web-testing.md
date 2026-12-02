# Verifying a local web interaction

For verifying one specific behavior in a real browser, for example that submitting a form produces exactly one notification. First look for the repository's existing browser test entry point and a usable Playwright environment.

1. Pin down one action and one observable result. Reuse an existing test address when there is one; when you start the service yourself, record this task's background job ID and the address.
2. Open the page and wait until the target control is visible and enabled. A desktop plugin's page may keep a long-lived connection; wait for a specific control or state instead. Select elements by role, visible name or test ID on the current page.
3. Perform the action and assert the state the user sees. For duplicate-submission problems, also check how many requests were sent or messages received. Record relevant console errors, failed requests or one screenshot that shows the problem.
4. Close the pages and temporary services you created. When you deliver, separate the paths actually verified in the browser from the paths only component tests cover.

Written for DSH on its own. Workflow reference: [Anthropic's webapp-testing](https://github.com/anthropics/skills/blob/main/skills/webapp-testing/SKILL.md).
