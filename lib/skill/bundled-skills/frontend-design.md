# From a use case to a working frontend

First settle who the page serves, its primary action and what done looks like. For a plugin management page, for example, the core is finding the target, seeing the current version, acting and confirming it took effect. In an existing project, start from the closest page, components and color and spacing variables. A new page follows the existing language; a standalone project can pick one deliberate layout and visual direction around its content.

- Lay out with real-length titles, counts, units and button text. Express the information hierarchy through content order, type size, whitespace and alignment. Put status explanations where they change the user's next step. Navigation, submit, cancel and retry must all be wired to real behavior.
- For data-dense interfaces, first decide which columns the user compares, and align numbers and units; on small screens keep the main task first and give secondary details an accessible way in. A brand or showcase page organizes its first screen around one main visual, keeps the text readable and keeps the layout stable once loaded.
- A submission must distinguish unsaved, submitting, saved and failed. A failure keeps the input, and repeated clicks do not submit twice; on asynchronous updates, confirm the current object still matches the request.
- At acceptance, at least walk through the main action, then pick narrow screens, long text, empty states, keyboard use or failure recovery by the page's risks. Record what you actually observed. Load `deep-ptc-local-web-testing` when you need to drive a browser; when developing DSH's own interface, read the actual slots and theme from Cordis Inspect.

### A runnable slice of interface

Open the attached [build-record example](examples/frontend-states.html) in a browser. Typing `empty` shows no results, typing `error` shows a recoverable error. Search `slow` and switch to `main` at once: even when the old query returns last, the screen should stay on main. When you reuse this implementation, replace lookup with the project's data source and keep the request-token check and the status area. A search may be changed freely; a payment or an order submission keeps its button disabled until the confirmation arrives, and the server uses an idempotency key.

When the same data becomes two kinds of page: an admin list puts the name and status on one line first, uses tabular figures in numeric columns and puts filters above the list; a public showcase page first decides the claim and the representative image a visitor should take in, then places the call-to-action button. Check the main action and focus order in a browser at 375px and 1280px widths.

For visual direction (color, type, spacing, light and dark themes) load `deep-ptc-ui-visual-design`. Written for Deep PTC; visual design reference: [Anthropic's frontend-design](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md).
