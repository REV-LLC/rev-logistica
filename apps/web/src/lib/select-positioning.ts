import type { ComboboxProps } from "@mantine/core";

export const viewportComboboxProps: ComboboxProps = {
  withinPortal: true,
  position: "bottom-start",
  floatingStrategy: "fixed",
  offset: 6,
  zIndex: 3200,
  middlewares: {
    flip: { padding: 8 },
    shift: { padding: 8, crossAxis: false },
    size: {
      padding: 8,
      apply({ availableHeight, elements }) {
        elements.floating.style.setProperty(
          "--select-available-height",
          `${Math.max(0, Math.min(280, availableHeight - 12))}px`,
        );
      },
    },
  },
};
