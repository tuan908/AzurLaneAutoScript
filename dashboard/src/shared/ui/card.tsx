import type { PartProps } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";

import { part } from "./part";

// A panel with an optional header. `heading`, `description` and `action` build the usual
// header; a card that needs another one composes it from the parts instead.

function Root(props: PartProps<"section">) {
  return part("section", "rounded-alas border border-edge bg-panel px-4.5 py-4 shadow-alas", props);
}

function Header(props: PartProps<"div">) {
  return part("div", "mb-3 flex flex-wrap items-center gap-2.5", props);
}

function Title(props: PartProps<"h3">) {
  return part("h3", "", props);
}

function Description(props: PartProps<"span">) {
  return part("span", "text-xs text-subtle", props);
}

function Action(props: PartProps<"div">) {
  return part("div", "ml-auto", props);
}

type CardProps = Omit<PartProps<"section">, "children"> & {
  heading?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
};

export function Card({ heading, description, action, children, ...props }: CardProps) {
  return (
    <Root {...props}>
      {heading != null && (
        <Header>
          <Title>{heading}</Title>
          {description && <Description>{description}</Description>}
          {action && <Action>{action}</Action>}
        </Header>
      )}
      {children}
    </Root>
  );
}

Card.Root = Root;
Card.Header = Header;
Card.Title = Title;
Card.Description = Description;
Card.Action = Action;
