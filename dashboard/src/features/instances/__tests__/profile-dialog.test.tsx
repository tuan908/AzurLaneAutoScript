import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithQuery } from "@/__tests__/render";
import { instanceService } from "@/api/client";
import { instanceFixture } from "@/api/test-fixtures";

import ProfileDialog from "../profile-dialog";

afterEach(() => vi.restoreAllMocks());

const instances = [instanceFixture({ id: "alas" }), instanceFixture({ id: "farm" })];

async function open() {
  const onClose = vi.fn();
  const onCreate = vi.fn();
  const create = vi
    .spyOn(instanceService, "create")
    .mockImplementation(async (id) => instanceFixture({ id }));
  const { screen } = await renderWithQuery(
    <ProfileDialog instances={instances} onClose={onClose} onCreate={onCreate} />,
  );
  return { screen, create, onClose, onCreate };
}

describe("ProfileDialog", () => {
  it("creates a profile from the default settings", async () => {
    const { screen, create, onClose, onCreate } = await open();
    await screen.getByLabelText("Profile name").fill("farm2");
    await screen.getByRole("button", { name: "Create" }).click();
    await vi.waitFor(() => expect(onCreate).toHaveBeenCalledWith("farm2"));
    expect(create).toHaveBeenCalledWith("farm2", null);
    expect(onClose).toHaveBeenCalled();
  });

  it("copies an existing profile", async () => {
    const { screen, create } = await open();
    await screen.getByLabelText("Profile name").fill("farm2");
    await screen.getByRole("combobox", { name: "Copy from" }).click();
    await screen.getByRole("option", { name: "farm" }).click();
    await screen.getByRole("button", { name: "Create" }).click();
    await vi.waitFor(() => expect(create).toHaveBeenCalledWith("farm2", "farm"));
  });

  it("refuses an invalid name before asking the server", async () => {
    const { screen, create } = await open();
    const name = screen.getByLabelText("Profile name");
    await name.fill("bad name");
    await screen.getByRole("button", { name: "Create" }).click();
    await expect.element(screen.getByRole("alert")).toHaveTextContent(/letters, digits/);
    await expect.element(name).toHaveAttribute("aria-invalid", "true");
    expect(create).not.toHaveBeenCalled();
  });

  it("shows the server's refusal", async () => {
    const { screen, create } = await open();
    create.mockRejectedValue(new Error("A profile with that name already exists"));
    await screen.getByLabelText("Profile name").fill("alas2");
    await screen.getByRole("button", { name: "Create" }).click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("A profile with that name already exists");
  });
});
