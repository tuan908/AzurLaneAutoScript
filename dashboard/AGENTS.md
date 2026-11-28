# Dashboard development guidance

Before using ui-sdk, follow the `ui-sdk` skill if it is installed and read `node_modules/@ui-sdk/react/docs/llms.txt`.

When building a new component with ui-sdk, also search `node_modules/@ui-sdk/react/docs/core.md` by heading for relevant guidance and read `node_modules/@ui-sdk/react/docs/rendering.md`.

## Component state

Follow ui-sdk's state model (the same as Base UI's):

- Keep state inside the component until a parent needs to read or set it. Then make it controllable with `useControllableState` (`src/shared/hooks`): `x` / `defaultX` / `onXChange(next, details)`, where `details.reason` names what asked for the change and `details.cancel()` refuses it. `LogViewer`'s `follow` and `CommandPalette`'s `open` and `query` are the examples.
- Derive values instead of syncing copies of them in state or effects. To start a component's state over, change its `key`.
- A text box whose value lives in the URL goes through `useUrlState`, so typing shows at once and does not wait for navigation, as ui-sdk's "Control the Value" asks.
- Shared state for a component's parts goes in a context its root provides, read with `use()`. Parts don't take it as props.
