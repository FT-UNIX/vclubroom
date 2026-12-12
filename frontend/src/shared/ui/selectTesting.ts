import { act, fireEvent, screen } from "@testing-library/react";

/** Picks an option in a ChoiceSelect (base-ui Select) the way a person does: open the list, click the option. */
export async function choose(trigger: HTMLElement, option: string | RegExp) {
  await act(async () => {
    fireEvent.pointerDown(trigger, { pointerType: "mouse", button: 0 });
    fireEvent.mouseDown(trigger, { button: 0 });
    fireEvent.click(trigger);
  });
  const item = await screen.findByRole("option", { name: option });
  // base-ui ignores a release right after the press that opened the list (drag to pick), so wait past it
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
  await act(async () => {
    fireEvent.pointerDown(item, { pointerType: "mouse", button: 0 });
    fireEvent.pointerUp(item, { pointerType: "mouse", button: 0 });
    fireEvent.mouseUp(item, { button: 0 });
    fireEvent.click(item);
  });
}

/** The option labels of a ChoiceSelect, read by opening its list. */
export async function optionsOf(trigger: HTMLElement) {
  await act(async () => {
    fireEvent.pointerDown(trigger, { pointerType: "mouse", button: 0 });
    fireEvent.mouseDown(trigger, { button: 0 });
    fireEvent.click(trigger);
  });
  return (await screen.findAllByRole("option")).map((o) => o.textContent);
}
