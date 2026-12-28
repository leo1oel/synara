import "../index.css";

import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { ContentCard } from "./ContentCard";

const corners = (element: Element) => {
  const style = getComputedStyle(element);
  return [
    style.borderTopLeftRadius,
    style.borderTopRightRadius,
    style.borderBottomRightRadius,
    style.borderBottomLeftRadius,
  ];
};

describe("ContentCard", () => {
  afterEach(() => document.documentElement.removeAttribute("data-synara-embed"));

  // Approved 2.7.1 merge plan: the host owns the embedded panel's outer geometry.
  it.each(["expanded", "collapsed"])(
    "fills the embedded frame with square corners when the panel is %s",
    async (panel) => {
      document.documentElement.setAttribute("data-synara-embed", "true");
      const screen = await render(
        <div data-testid="host" data-sidebar-layout="rail" data-shell-sidebar-state={panel}>
          <ContentCard aria-label="card" />
        </div>,
      );
      const card = screen.getByLabelText("card").element();
      const clip = card.parentElement!;
      const frame = clip.parentElement!;
      const host = screen.getByTestId("host").element().getBoundingClientRect();

      for (const layer of [frame, clip, card]) {
        expect(corners(layer)).toEqual(["0px", "0px", "0px", "0px"]);
        expect(layer.getBoundingClientRect().toJSON()).toEqual(host.toJSON());
      }
      expect(host.height).toBe(window.innerHeight);
    },
  );

  it.each([
    { panel: "expanded", squareLeft: true },
    { panel: "collapsed", squareLeft: false },
  ])("clips with one radius and keeps its box when the panel is $panel", async (state) => {
    const screen = await render(
      <div data-sidebar-layout="rail" data-shell-sidebar-state={state.panel}>
        <ContentCard aria-label="card" />
      </div>,
    );
    const card = screen.getByLabelText("card").element();
    const clip = card.parentElement!;
    const frame = clip.parentElement!;

    expect(new Set(corners(clip)).size).toBe(1);
    expect(corners(clip)[0]).not.toBe("0px");

    const cardBox = card.getBoundingClientRect();
    const frameBox = frame.getBoundingClientRect();
    expect(cardBox.toJSON()).toEqual(frameBox.toJSON());

    const clipBox = clip.getBoundingClientRect();
    const radius = Number.parseFloat(corners(clip)[0]!);
    expect(frameBox.top - clipBox.top).toBeCloseTo(radius);
    expect(frameBox.left - clipBox.left).toBeCloseTo(state.squareLeft ? radius : 0);
    expect(clipBox.bottom).toBeCloseTo(frameBox.bottom);
    expect(clipBox.right).toBeCloseTo(frameBox.right);
  });
});
