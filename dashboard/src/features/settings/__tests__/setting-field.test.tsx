import { createAgent } from "@ui-sdk/react/agent";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import type { ConfigField, ConfigValue } from "@/api/client";

import { SettingField } from "../setting-field";

const agent = createAgent();

const field = (overrides: Partial<ConfigField> = {}): ConfigField => ({
  path: "Alas.Emulator.Serial",
  type: "input",
  label: "Serial",
  help: "",
  default: "auto",
  readOnly: false,
  ...overrides,
});

async function renderField(
  props: Partial<Parameters<typeof SettingField>[0]> & { field?: ConfigField } = {},
) {
  const onChange = vi.fn<(v: ConfigValue) => void>();
  const screen = await render(
    <SettingField
      field={field()}
      value="auto"
      edited={false}
      changed={false}
      showKey={false}
      disabled={false}
      error={undefined}
      onChange={onChange}
      {...props}
    />,
  );
  return { screen, onChange };
}

describe("SettingField", () => {
  it("reports what is typed", async () => {
    const { screen, onChange } = await renderField();
    await screen.getByRole("textbox", { name: "Serial" }).fill("127.0.0.1:5555");
    // The value alone: callers get no ui-sdk change details
    expect(onChange.mock.calls.at(-1)).toEqual(["127.0.0.1:5555"]);
  });

  it("keeps the Changed badge and Reset out of the name, and resets to the default", async () => {
    const { screen, onChange } = await renderField({ value: "127.0.0.1:5555", changed: true });
    await expect
      .element(screen.getByRole("textbox", { name: "Serial", exact: true }))
      .toBeInTheDocument();
    await expect.element(screen.getByText("Changed")).toBeVisible();
    await screen.getByRole("button", { name: "Reset Serial to default (auto)" }).click();
    expect(onChange).toHaveBeenCalledWith("auto");
  });

  it("has no Reset while disabled", async () => {
    const { screen } = await renderField({ value: "x", changed: true, disabled: true });
    expect(screen.getByRole("button", { name: /^Reset/ }).elements()).toHaveLength(0);
    await expect.element(screen.getByRole("textbox", { name: "Serial" })).toBeDisabled();
  });

  it("marks an error and reads it after the path", async () => {
    const { screen } = await renderField({ error: "Enter a serial like 127.0.0.1:5555" });
    const input = screen.getByRole("textbox", { name: "Serial" });
    await expect.element(input).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(input)
      .toHaveAccessibleDescription("Alas.Emulator.Serial Enter a serial like 127.0.0.1:5555");
  });

  it("switches a checkbox setting", async () => {
    const { screen, onChange } = await renderField({
      field: field({
        path: "Alas.Optimization.Enable",
        type: "checkbox",
        label: "Enable",
        default: false,
      }),
      value: false,
    });
    const toggle = screen.getByRole("switch", { name: "Enable", exact: true });
    await expect.element(toggle).toHaveAttribute("id", "f-Alas.Optimization.Enable");
    await expect.element(toggle).toHaveAccessibleDescription("Alas.Optimization.Enable");
    await toggle.click();
    expect(onChange.mock.calls).toEqual([[true]]);
  });

  it("picks an option and reports its typed value", async () => {
    const { screen, onChange } = await renderField({
      field: field({
        path: "Alas.Emulator.ScreenshotMethod",
        type: "select",
        label: "Screenshot method",
        default: "auto",
        options: [
          { value: "auto", label: "Auto" },
          { value: 3, label: "Three" },
        ],
      }),
      value: "auto",
    });
    const select = screen.getByRole("combobox", { name: "Screenshot method" });
    await expect.element(select).toHaveAttribute("id", "f-Alas.Emulator.ScreenshotMethod");
    await screen.getByRole("button", { name: "Show options for Screenshot method" }).click();
    await screen.getByRole("option", { name: "Three" }).click();
    expect(onChange).toHaveBeenCalledWith(3);
  });

  it("filters with the keyboard and commits only the selected typed option", async () => {
    const { screen, onChange } = await renderField({
      field: field({
        type: "select",
        options: [
          { value: "3", label: "Text three" },
          { value: 3, label: "Numeric three" },
        ],
      }),
      value: "3",
      error: "Choose a valid value",
    });
    const input = screen.getByRole("combobox", { name: "Serial" });
    await expect.element(input).toHaveValue("Text three");
    await expect
      .element(input)
      .toHaveAccessibleDescription("Alas.Emulator.Serial Choose a valid value");
    await input.fill("numeric");
    await expect.element(screen.getByRole("option", { name: "Numeric three" })).toBeVisible();
    await expect
      .element(screen.getByRole("option", { name: "Text three" }))
      .not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onChange.mock.calls).toEqual([[3]]);
  });

  it("exposes the named control and its choices through the UI SDK bridge", async () => {
    const setting = field({
      type: "select",
      options: [
        { value: "auto", label: "Auto" },
        { value: 3, label: "Three" },
      ],
    });
    function ControlledSetting() {
      const [value, setValue] = useState<ConfigValue>("auto");
      return (
        <SettingField
          field={setting}
          value={value}
          edited={value !== "auto"}
          changed={value !== "auto"}
          showKey={false}
          disabled={false}
          onChange={setValue}
        />
      );
    }
    const screen = await render(<ControlledSetting />);
    const entry = agent.snapshot().find((item) => item.component === "combobox");
    expect(entry?.label).toBe("Serial");
    const option = entry?.items?.find((item) => item.label === "Three");
    if (!entry || !option) throw new Error("The named choice was not discoverable");
    const result = await agent.act({
      steps: [{ ref: entry.ref, action: "setValue", args: [option.value] }],
    });
    expect(result.ok, result.error?.message).toBe(true);
    await expect.element(screen.getByRole("combobox", { name: "Serial" })).toHaveValue("Three");
  });

  it("restores an unlisted saved value when a search is dismissed", async () => {
    const { screen, onChange } = await renderField({
      field: field({ type: "select", options: [{ value: "auto", label: "Auto" }] }),
      value: "legacy",
    });
    const input = screen.getByRole("combobox", { name: "Serial" });
    await expect.element(input).toHaveValue("legacy");
    await input.fill("unmatched");
    await expect.element(screen.getByText("No matching options.")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(input).toHaveValue("legacy");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps a disabled select out of keyboard editing", async () => {
    const { screen } = await renderField({
      field: field({ type: "select", options: [{ value: "auto", label: "Auto" }] }),
      disabled: true,
    });
    await expect.element(screen.getByRole("combobox", { name: "Serial" })).toBeDisabled();
  });

  it("shows a read-only value as text", async () => {
    const { screen } = await renderField({
      field: field({ readOnly: true }),
      value: "emulator-5554",
    });
    await expect.element(screen.getByText("emulator-5554")).toBeVisible();
    expect(screen.getByRole("textbox").elements()).toHaveLength(0);
  });
});
