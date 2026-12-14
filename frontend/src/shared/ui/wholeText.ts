/**
 * For tests: the innermost element whose whole text is `text`, even when a name inside it sits in its own <bdi translate="no">
 * (PT-8, #1233), which getByText's default matcher would split.
 */
export function wholeText(text: string) {
  return (_: string, element: Element | null) =>
    element?.textContent === text && ![...element.children].some((child) => child.textContent === text);
}
